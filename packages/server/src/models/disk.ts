import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, open, readdir, readFile, rename, rm, stat, statfs, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  groupFiles,
  isModelFile,
  isSafePiece,
  modelName,
  PodkilnError,
  type RemoteFile,
  splitPart,
} from '@podkiln/shared';
import { checkMount } from '../runtime/mounts.ts';
import { checkAnswer, inspectDirect, inspectHub, parseHubAddress } from './hub.ts';
import type { FetchOptions, FoundModel, ModelStore } from './types.ts';

type Options = { hub: string; retryMs: number; stallMs: number; tries: number };

const sizeOf = async (path: string): Promise<number | null> => {
  try {
    const info = await stat(path);
    return info.isFile() ? info.size : null;
  } catch {
    return null;
  }
};

/** Real files, real network. */
export class DiskStore implements ModelStore {
  readonly #root: string;
  readonly #o: Options;

  constructor(root: string, options: Partial<Options> = {}) {
    this.#root = root;
    this.#o = { hub: 'https://huggingface.co', retryMs: 2000, stallMs: 60_000, tries: 6, ...options };
  }

  async inspect(address: string, token?: string | null) {
    const place = parseHubAddress(address, this.#o.hub);
    return place ? inspectHub(place, this.#o.hub, token) : inspectDirect(address.trim());
  }

  async fetch(path: string, file: RemoteFile, { signal, token, onBytes, onChecking }: FetchOptions): Promise<void> {
    const target = await this.#at(path);
    const there = await sizeOf(target);
    if (there !== null) return onBytes?.(there);
    const part = `${target}.part`;
    await folder(dirname(target));
    // A dropped connection is normal with files this large. Only attempts without any progress count.
    for (let failed = 0; ; ) {
      const before = (await sizeOf(part)) ?? 0;
      try {
        await this.#attempt(part, file, { signal, ...(token && { token }), ...(onBytes && { onBytes }) });
        break;
      } catch (e) {
        signal.throwIfAborted();
        const { code } = e as NodeJS.ErrnoException;
        if (code === 'ENOSPC' || code === 'EDQUOT') throw new PodkilnError('disk_full', 'The disk is full');
        if (e instanceof PodkilnError && e.code !== 'source_unreachable') throw e;
        failed = ((await sizeOf(part)) ?? 0) > before ? 0 : failed + 1;
        if (failed >= this.#o.tries) {
          if (e instanceof PodkilnError) throw e;
          throw new PodkilnError('source_unreachable', `The download broke off: ${(e as Error).message}`);
        }
        await sleep(this.#o.retryMs * 2 ** Math.max(0, failed - 1), undefined, { signal });
      }
    }
    if (file.sha256) {
      onChecking?.();
      const hash = createHash('sha256');
      for await (const chunk of createReadStream(part, { signal, highWaterMark: 1 << 20 })) hash.update(chunk);
      if (hash.digest('hex') !== file.sha256) {
        await this.discard(path);
        throw new PodkilnError('checksum_mismatch', 'The file arrived damaged');
      }
    }
    await rename(part, target);
    await rm(`${part}.tag`, { force: true });
  }

  async #attempt(part: string, file: RemoteFile, { signal, token, onBytes }: FetchOptions): Promise<void> {
    const tag = await readFile(`${part}.tag`, 'utf8').catch(() => '');
    // Without a mark from the server nobody knows whether the rest still fits, unless a checksum tells later.
    let have = tag || file.sha256 ? ((await sizeOf(part)) ?? 0) : 0;
    if (have > 0 && have === file.sizeBytes) return onBytes?.(have);

    const stall = new AbortController();
    let timer = setTimeout(() => stall.abort(new Error('no data')), this.#o.stallMs);
    try {
      const own = token && new URL(file.url).origin === new URL(this.#o.hub).origin;
      const res = await fetch(file.url, {
        signal: AbortSignal.any([signal, stall.signal]),
        headers: {
          'accept-encoding': 'identity',
          ...(own && { authorization: `Bearer ${token}` }),
          ...(have > 0 && { range: `bytes=${have}-`, ...(tag && { 'if-range': tag }) }),
        },
      });
      if (res.status === 416) {
        // What is here does not fit the file any more.
        await rm(part, { force: true });
        throw new Error('the server cannot continue');
      }
      checkAnswer(res);
      if (res.headers.get('content-type')?.includes('text/html')) {
        void res.body?.cancel().catch(() => {});
        throw new PodkilnError('not_a_model', 'The address leads to a web page, not to a file');
      }
      if (res.status !== 206 || !res.headers.get('content-range')?.startsWith(`bytes ${have}-`)) have = 0;
      const length = Number(res.headers.get('content-length')) || null;
      const total = file.sizeBytes ?? (length === null ? null : have + length);
      await writeFile(`${part}.tag`, strongTag(res));

      const out = await open(part, have > 0 ? 'r+' : 'w');
      try {
        for await (const chunk of res.body ?? []) {
          clearTimeout(timer);
          timer = setTimeout(() => stall.abort(new Error('no data')), this.#o.stallMs);
          await out.write(chunk, 0, chunk.length, have);
          have += chunk.length;
          onBytes?.(have);
        }
        await out.sync();
      } finally {
        await out.close();
      }
      if (total !== null && have < total) throw new Error('the connection ended early');
      if (total !== null && have > total) {
        await rm(part, { force: true });
        throw new PodkilnError('checksum_mismatch', 'The file is larger than announced');
      }
    } finally {
      clearTimeout(timer);
    }
  }

  async discard(path: string): Promise<void> {
    const target = await this.#at(path);
    await rm(`${target}.part`, { force: true });
    await rm(`${target}.part.tag`, { force: true });
  }

  async exists(path: string): Promise<boolean> {
    return (await sizeOf(await this.#at(path))) !== null;
  }

  async scan(): Promise<FoundModel[]> {
    const files: { path: string; sizeBytes: number }[] = [];
    const walk = async (at: string) => {
      const entries = await readdir(join(this.#root, at), { withFileTypes: true }).catch(() => []);
      for (const e of entries) {
        // Names we could not pass on to a pod safely are skipped, linked folders too.
        if (!isSafePiece(e.name)) continue;
        const path = at ? `${at}/${e.name}` : e.name;
        if (e.isDirectory()) await walk(path);
        else if (e.isFile() && isModelFile(e.name))
          files.push({ path, sizeBytes: (await sizeOf(join(this.#root, path))) ?? 0 });
      }
    };
    await walk('');
    return groupFiles(files)
      .map((g) => ({
        path: g.path,
        name: modelName(g.path),
        sizeBytes: g.files.reduce((sum, f) => sum + f.sizeBytes, 0),
      }))
      .sort((a, b) => a.path.localeCompare(b.path));
  }

  async remove(path: string): Promise<void> {
    const target = await this.#at(path);
    const { whole, of } = splitPart(target);
    if (of === 1) return rm(target, { force: true });
    for (const name of await readdir(dirname(target)).catch(() => [])) {
      const file = join(dirname(target), name);
      if (splitPart(file).whole === whole && splitPart(file).of === of) await rm(file, { force: true });
    }
  }

  async space() {
    let at = this.#root;
    // Before the first download the folder may not exist yet.
    while ((await stat(at).catch(() => null)) === null && dirname(at) !== at) at = dirname(at);
    const { bavail, blocks, bsize } = await statfs(at);
    return { freeBytes: bavail * bsize, totalBytes: blocks * bsize };
  }

  #at(path: string): Promise<string> {
    return checkMount(path, [this.#root]);
  }
}

/** Only strong marks may be used to continue a file. */
const strongTag = (res: Response) => {
  const tag = res.headers.get('etag') ?? '';
  return tag.startsWith('W/') ? '' : tag;
};

async function folder(path: string): Promise<void> {
  try {
    await mkdir(path, { recursive: true });
  } catch (e) {
    const { code } = e as NodeJS.ErrnoException;
    throw new PodkilnError('folder_not_available', `Podkiln cannot create "${path}" (${code})`, { path });
  }
}
