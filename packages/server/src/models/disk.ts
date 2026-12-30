import { createHash } from 'node:crypto';
import { constants, createReadStream } from 'node:fs';
import {
  type FileHandle,
  lstat,
  mkdir,
  open,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  statfs,
  writeFile,
} from 'node:fs/promises';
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
import { fetchSource, leadsHome } from './source.ts';
import { type FetchOptions, type FoundModel, type ModelStore, SPARE_BYTES } from './types.ts';

type Options = {
  hub: string;
  retryMs: number;
  stallMs: number;
  tries: number;
  spareBytes: number;
  /** Many servers limit each connection, not the visitor. Several at once use the whole line. */
  connections: number;
  pieceBytes: number;
};

/** What is still missing of a file, from the first byte up to but without the last. */
type Gap = { at: number; end: number };
/** What is known about an unfinished file. Kept next to it, because it has holes while several pieces load. */
type State = { tag: string; gaps: Gap[] };
/** What every connection of a download needs to know. */
type Access = { token?: string | null; home: boolean };
type Look = Pick<FetchOptions, 'signal' | 'onBytes'> & Access;

/** Free space is looked at again after this much, for files that do not say how large they are. */
const LOOK_BYTES = 128 * 1024 ** 2;
/** How often the state of an unfinished file is written down. */
const SAVE_MS = 3000;
/** Windows does not know it. */
const NO_LINK = constants.O_NOFOLLOW ?? 0;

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
    this.#o = {
      hub: 'https://huggingface.co',
      retryMs: 2000,
      stallMs: 60_000,
      tries: 6,
      spareBytes: SPARE_BYTES,
      connections: 8,
      pieceBytes: 64 * 1024 ** 2,
      ...options,
    };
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
    // Pods may write into this folder. A link they put here would lead our writing elsewhere.
    for (const path of [part, `${part}.tag`])
      if ((await lstat(path).catch(() => null))?.isFile() === false) await rm(path, { recursive: true });
    // A dropped connection is normal with files this large. Only attempts that get no further than ever before count.
    // Decided once: a name on the internet must not turn into one of your devices halfway through.
    const home = await leadsHome(new URL(file.url));
    let best = received(await this.#state(part, file), file.sizeBytes);
    for (let failed = 0; ; ) {
      try {
        await this.#attempt(part, file, { signal, home, ...(token && { token }), ...(onBytes && { onBytes }) });
        break;
      } catch (e) {
        signal.throwIfAborted();
        const { code } = e as NodeJS.ErrnoException;
        if (code === 'ENOSPC' || code === 'EDQUOT') throw new PodkilnError('disk_full', 'The disk is full');
        if (e instanceof PodkilnError && e.code !== 'source_unreachable') throw e;
        const have = received(await this.#state(part, file), file.sizeBytes);
        failed = have > best ? 0 : failed + 1;
        best = Math.max(best, have);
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

  /** What is here already. Files from before version 0.3.0 grew from the start to the end and only have a mark. */
  async #state(part: string, file: RemoteFile): Promise<State> {
    const text = await readFile(`${part}.tag`, 'utf8').catch(() => '');
    const size = await sizeOf(part);
    const all = { at: 0, end: file.sizeBytes ?? Number.POSITIVE_INFINITY };
    if (size === null) return { tag: '', gaps: [all] };
    if (text.startsWith('{')) {
      try {
        const { tag, gaps } = JSON.parse(text) as { tag: string; gaps: [number, number | null][] };
        return { tag, gaps: gaps.map(([at, end]) => ({ at, end: end ?? Number.POSITIVE_INFINITY })) };
      } catch {
        return { tag: '', gaps: [all] };
      }
    }
    // Without a mark from the server nobody knows whether the rest still fits, unless a checksum tells later.
    if (!text && !file.sha256) return { tag: '', gaps: [all] };
    return { tag: text, gaps: size === all.end ? [] : [{ at: size, end: Math.max(size, all.end) }] };
  }

  async #save(part: string, { tag, gaps }: State): Promise<void> {
    const text = JSON.stringify({
      tag,
      gaps: joined(gaps).map((g) => [g.at, Number.isFinite(g.end) ? g.end : null]),
    });
    // In one step, so a power cut leaves either the old or the new state. Also replaces a link instead of following it.
    await rm(`${part}.new`, { recursive: true, force: true });
    await writeFile(`${part}.new`, text, { flag: 'wx' });
    await rename(`${part}.new`, `${part}.tag`);
  }

  async #ask(file: RemoteFile, { at, end }: Gap, tag: string, { token, home }: Access, signal: AbortSignal) {
    const own = token && new URL(file.url).origin === new URL(this.#o.hub).origin;
    const res = await fetchSource(file.url, {
      signal,
      home,
      headers: {
        'accept-encoding': 'identity',
        ...(own && { authorization: `Bearer ${token}` }),
        range: `bytes=${at}-${Number.isFinite(end) ? end - 1 : ''}`,
        ...(at > 0 && tag && { 'if-range': tag }),
      },
    });
    return { res, range: /^bytes (\d+)-\d+\/(\d+)$/.exec(res.headers.get('content-range') ?? '') };
  }

  async #attempt(part: string, file: RemoteFile, { signal, onBytes, ...access }: Look): Promise<void> {
    const state = await this.#state(part, file);
    const [first] = state.gaps;
    if (!first) return onBytes?.(received(state, file.sizeBytes));
    const stop = new AbortController();
    const patience = () => new Patience(AbortSignal.any([signal, stop.signal]), this.#o.stallMs);

    // The first answer tells everything about the file, and its connection stays in use.
    const lead = patience();
    let out: FileHandle | undefined;
    try {
      // One piece is enough when the rest may come over other connections. Otherwise the answer has to hold everything.
      const piece = Math.min(first.end, first.at + this.#o.pieceBytes);
      const inPieces = (state.tag || file.sha256) && (first.end > piece || state.gaps.length > 1);
      const end = inPieces ? piece : Number.POSITIVE_INFINITY;
      const { res, range } = await this.#ask(file, { at: first.at, end }, state.tag, access, lead.signal);
      if (res.status === 416) {
        // What is here does not fit the file any more.
        await this.#forget(part);
        throw new Error('the server cannot continue');
      }
      checkAnswer(res);
      if (res.headers.get('content-type')?.includes('text/html')) {
        void res.body?.cancel().catch(() => {});
        throw new PodkilnError('not_a_model', 'The address leads to a web page, not to a file');
      }
      const tag = strongTag(res);
      if (res.status === 206 && state.tag && tag && tag !== state.tag) {
        await this.#forget(part);
        throw new Error('the file was replaced');
      }
      const goesOn = res.status === 206 && Number(range?.[1]) === first.at;
      if (res.status === 206 && !goesOn) {
        void res.body?.cancel().catch(() => {});
        await this.#forget(part);
        throw new Error('the server sent another part');
      }
      const length = res.headers.has('content-encoding') ? null : Number(res.headers.get('content-length')) || null;
      const whole = goesOn ? Number(range?.[2]) : length;
      if (file.sizeBytes !== null && whole !== null && whole !== file.sizeBytes) {
        await this.#forget(part);
        throw new PodkilnError('source_changed', 'The file is not the one that was announced');
      }
      const total = file.sizeBytes ?? whole;
      if (!goesOn) state.gaps = [{ at: 0, end: total ?? Number.POSITIVE_INFINITY }];
      else if (total !== null) for (const g of state.gaps) g.end = Math.min(g.end, total);
      state.tag = tag || (goesOn ? state.tag : '');
      const known = () => received(state, total);
      await this.#checkSpace(total === null ? 0 : total - known());

      await this.#save(part, state);
      const { O_WRONLY, O_CREAT, O_TRUNC } = constants;
      out = await open(part, O_WRONLY | O_CREAT | NO_LINK | (known() > 0 ? 0 : O_TRUNC));
      // Pieces of different versions must never mix, so something has to prove that they belong together.
      const many = goesOn && total !== null && Boolean(state.tag || file.sha256);
      const load = new Load(state, many ? this.#o.pieceBytes : Number.POSITIVE_INFINITY);
      const target = out;
      let looked = known();
      let saved = Date.now();
      let saving = false;
      const wrote = async () => {
        if (known() - looked >= LOOK_BYTES) {
          looked = known();
          await this.#checkSpace(0);
        }
        if (!saving && Date.now() - saved >= SAVE_MS) {
          saving = true;
          // Only what is safely on the disk may count as there.
          const now = { tag: state.tag, gaps: state.gaps.map((g) => ({ ...g })) };
          await target.datasync();
          await this.#save(part, now);
          saved = Date.now();
          saving = false;
        }
        onBytes?.(known());
      };

      const leading = async () => {
        await load.fill(load.take() as Gap, res, lead, target, wrote);
        for (let gap = load.take(); gap; gap = load.take())
          await this.#piece(load, gap, file, access, patience(), target, wrote);
      };
      /** Extra connections are a bonus. One the server refuses is given up, and the others do its work. */
      const helping = async () => {
        for (let failed = 0; failed < 3; ) {
          const gap = load.take();
          if (!gap) return;
          const before = gap.at;
          try {
            await this.#piece(load, gap, file, access, patience(), target, wrote);
            failed = 0;
          } catch (e) {
            load.giveBack(gap);
            if (stop.signal.aborted || signal.aborted) return;
            if (isFinal(e)) throw e;
            failed = gap.at > before ? 1 : failed + 1;
            await sleep(this.#o.retryMs * 2 ** (failed - 1), undefined, { signal: stop.signal }).catch(() => {});
          }
        }
      };
      const helpers = many ? Math.min(this.#o.connections, load.pieces()) - 1 : 0;
      const work = [leading(), ...Array.from({ length: Math.max(0, helpers) }, helping)].map((w) =>
        w.catch((e) => {
          stop.abort(e);
          throw e;
        }),
      );
      const ended = await Promise.allSettled(work);
      await out.sync();
      await this.#save(part, state);
      const problem = ended.find((e) => e.status === 'rejected');
      if (problem) throw stop.signal.reason ?? problem.reason;
      if (total !== null && state.gaps.some((g) => g.at < g.end)) throw new Error('the connection ended early');
    } finally {
      lead.end();
      stop.abort();
      await out?.close();
    }
  }

  async #piece(
    load: Load,
    gap: Gap,
    file: RemoteFile,
    access: Access,
    patience: Patience,
    out: FileHandle,
    wrote: () => Promise<void>,
  ): Promise<void> {
    try {
      const { res, range } = await this.#ask(file, gap, load.state.tag, access, patience.signal);
      checkAnswer(res);
      if (res.status !== 206 || Number(range?.[1]) !== gap.at) {
        void res.body?.cancel().catch(() => {});
        throw new Error('the server cannot continue');
      }
      const tag = strongTag(res);
      if (tag && load.state.tag && tag !== load.state.tag) {
        void res.body?.cancel().catch(() => {});
        throw new Error('the file was replaced');
      }
      await load.fill(gap, res, patience, out, wrote);
    } finally {
      patience.end();
    }
  }

  async #forget(part: string): Promise<void> {
    await rm(part, { force: true });
    await rm(`${part}.tag`, { force: true });
    await rm(`${part}.new`, { force: true });
  }

  async #checkSpace(needed: number): Promise<void> {
    const { freeBytes } = await this.space();
    if (needed + this.#o.spareBytes > freeBytes)
      throw new PodkilnError('disk_full', 'There is not enough free disk space', { needed, freeBytes });
  }

  async discard(path: string, { finished = false } = {}): Promise<void> {
    const target = await this.#at(path);
    if (finished) await rm(target, { force: true });
    await this.#forget(`${target}.part`);
  }

  async exists(path: string): Promise<boolean> {
    return (await sizeOf(await this.#at(path))) !== null;
  }

  async scan(): Promise<FoundModel[]> {
    const files: { path: string; sizeBytes: number }[] = [];
    const walk = async (at: string) => {
      const entries = await readdir(join(this.#root, at), { withFileTypes: true }).catch((e: NodeJS.ErrnoException) => {
        // Without this, a folder nobody may read would look as if all models were deleted.
        if (e.code === 'ENOENT') return [];
        throw e;
      });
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

/** Ends a request when nothing arrives for a while. */
class Patience {
  readonly signal: AbortSignal;
  readonly #stall = new AbortController();
  readonly #ms: number;
  #timer: NodeJS.Timeout | undefined;

  constructor(signal: AbortSignal, ms: number) {
    this.#ms = ms;
    this.signal = AbortSignal.any([signal, this.#stall.signal]);
    this.renew();
  }
  renew(): void {
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => this.#stall.abort(new Error('no data')), this.#ms);
  }
  end(): void {
    clearTimeout(this.#timer);
  }
}

/** Hands out the gaps of one file in pieces, so several connections can fill them at the same time. */
class Load {
  readonly state: State;
  readonly #pieceBytes: number;
  readonly #taken = new Set<Gap>();

  constructor(state: State, pieceBytes: number) {
    this.state = state;
    this.#pieceBytes = pieceBytes;
  }

  pieces(): number {
    return this.state.gaps.reduce((sum, g) => sum + Math.ceil((g.end - g.at) / this.#pieceBytes), 0);
  }

  take(): Gap | undefined {
    const { gaps } = this.state;
    const i = gaps.findIndex((g) => g.at < g.end && !this.#taken.has(g));
    const gap = gaps[i];
    if (!gap) return;
    if (gap.end - gap.at > this.#pieceBytes) {
      gaps.splice(i + 1, 0, { at: gap.at + this.#pieceBytes, end: gap.end });
      gap.end = gap.at + this.#pieceBytes;
    }
    this.#taken.add(gap);
    return gap;
  }

  giveBack(gap: Gap): void {
    this.#taken.delete(gap);
  }

  /** Writes an answer into its gap and hangs up when the gap is full. */
  async fill(gap: Gap, res: Response, patience: Patience, out: FileHandle, wrote: () => Promise<void>): Promise<void> {
    const last = this.state.gaps.every((g) => g === gap || g.end <= gap.at);
    const announced = Number(res.headers.get('content-length') ?? Number.POSITIVE_INFINITY);
    let got = 0;
    for await (const chunk of res.body ?? []) {
      patience.renew();
      got += chunk.length;
      if (last && chunk.length > gap.end - gap.at)
        throw new PodkilnError('checksum_mismatch', 'The file is larger than announced');
      const wanted = Math.min(chunk.length, gap.end - gap.at);
      // A nearly full disk may take only a part.
      for (let done = 0; done < wanted; ) {
        const { bytesWritten } = await out.write(chunk, done, wanted - done, gap.at);
        done += bytesWritten;
        gap.at += bytesWritten;
      }
      await wrote();
      // Breaking off costs the connection. An answer read to its end leaves it for the next piece.
      if (gap.at >= gap.end && !last && got < announced) break;
    }
    // Without a size, the end of the answer is the end of the file.
    if (gap.end === Number.POSITIVE_INFINITY) gap.end = gap.at;
    if (gap.at < gap.end) throw new Error('the connection ended early');
  }
}

/** Bytes that are here. Without a known size only the start is, up to the one gap that has no end. */
const received = ({ gaps }: State, total: number | null): number => {
  const end = total ?? gaps.at(-1)?.end ?? 0;
  if (!Number.isFinite(end)) return gaps.at(-1)?.at ?? 0;
  return end - gaps.reduce((sum, g) => sum + Math.max(0, g.end - g.at), 0);
};

/** Without the full ones, and with neighbours as one. */
const joined = (gaps: Gap[]): Gap[] => {
  const all: Gap[] = [];
  for (const g of gaps) {
    if (g.at >= g.end) continue;
    const before = all.at(-1);
    if (before?.end === g.at) before.end = g.end;
    else all.push({ ...g });
  }
  return all;
};

/** Problems another try cannot solve. */
const isFinal = (e: unknown) =>
  ['ENOSPC', 'EDQUOT', 'disk_full', 'checksum_mismatch'].includes((e as NodeJS.ErrnoException).code ?? '');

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
