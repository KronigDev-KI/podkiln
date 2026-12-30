import {
  groupFiles,
  guessFolder,
  isModelFile,
  modelName,
  PodkilnError,
  RemoteFile,
  type RemoteModel,
  splitPart,
} from '@podkiln/shared';
import { fetchSource } from './source.ts';

type Entry = { type: string; path: string; size: number; lfs?: { oid: string; size: number } };
type Place = { repo: string; revision: string; path: string };

const refuse = (message: string) => new PodkilnError('not_a_model', message);

/** Turns the answer of a file server into our errors. */
export function checkAnswer(res: Response): void {
  if (res.ok) return;
  void res.body?.cancel().catch(() => {});
  const details = { status: res.status };
  // The hub also says 401 for repositories that do not exist.
  if (res.status === 401 || res.status === 403)
    throw new PodkilnError('source_forbidden', 'The source refused access', details);
  if (res.status === 404 || res.status === 410)
    throw new PodkilnError('source_not_found', 'There is nothing at this address', details);
  throw new PodkilnError('source_unreachable', `The source answered with status ${res.status}`, details);
}

/** Understands `owner/repo` and the addresses the hub shows in the browser. */
export function parseHubAddress(address: string, hub: string): Place | null {
  const text = address.trim();
  let path: string;
  if (/^[\w.-]+\/[\w.-]+$/.test(text)) path = text;
  else {
    if (!URL.canParse(text)) return null;
    const url = new URL(text);
    if (
      url.origin !== hub &&
      !(hub === 'https://huggingface.co' && /^(www\.)?(hf\.co|huggingface\.co)$/.test(url.host))
    )
      return null;
    path = url.pathname.replace(/^\/|\/$/g, '');
  }
  const [owner, name, kind, revision, ...rest] = path.split('/').map(decode);
  if (!owner || !name || ['datasets', 'spaces', 'api'].includes(owner)) throw refuse('This is not a model repository');
  if (kind && !['tree', 'blob', 'resolve'].includes(kind)) throw refuse('This is not a page with model files');
  return { repo: `${owner}/${name}`, revision: revision ?? 'main', path: rest.join('/') };
}

const encode = (path: string) => path.split('/').map(encodeURIComponent).join('/');

export async function inspectHub({ repo, revision, path }: Place, hub: string, token?: string | null) {
  const headers = token ? { authorization: `Bearer ${token}` } : {};
  let next: string | null = `${hub}/api/models/${repo}/tree/${encodeURIComponent(revision)}?recursive=true`;
  const entries: Entry[] = [];
  for (let page = 0; next && page < 20; page++) {
    const res: Response = await fetch(next, { headers, signal: AbortSignal.timeout(20_000) }).catch((e) => {
      throw new PodkilnError('source_unreachable', `The source cannot be reached: ${e.message}`);
    });
    checkAnswer(res);
    entries.push(...((await res.json()) as Entry[]));
    const link: string | undefined = /<([^>]+)>;\s*rel="next"/.exec(res.headers.get('link') ?? '')?.[1];
    next = link && new URL(link).origin === new URL(hub).origin ? link : null;
  }
  const { whole } = splitPart(path);
  const wanted = entries.filter(
    (e) =>
      e.type === 'file' &&
      isModelFile(e.path) &&
      (!path || e.path === path || splitPart(e.path).whole === whole || e.path.startsWith(`${path}/`)),
  );
  return groupFiles(wanted)
    .flatMap((group): RemoteModel[] => {
      const files = group.files.map((e) =>
        RemoteFile.safeParse({
          url: `${hub}/${repo}/resolve/${encodeURIComponent(revision)}/${encode(e.path)}`,
          name: e.path.split('/').at(-1),
          sizeBytes: e.lfs?.size ?? e.size,
          sha256: e.lfs?.oid ?? null,
        }),
      );
      const good = files.flatMap((f) => (f.success ? [f.data] : []));
      if (good.length < files.length) return [];
      return [
        {
          name: modelName(group.path),
          folder: guessFolder(group.path),
          sizeBytes: good.reduce((sum, f) => sum + (f.sizeBytes ?? 0), 0),
          files: good,
        },
      ];
    })
    .sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }));
}

/** Any other address: one file, looked at without loading it. */
export async function inspectDirect(address: string): Promise<RemoteModel[]> {
  if (!URL.canParse(address) || !/^https?:$/.test(new URL(address).protocol)) throw refuse('This is not a web address');
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), 20_000);
  try {
    const res = await fetchSource(address, {
      headers: { 'accept-encoding': 'identity' },
      signal: abort.signal,
    }).catch((e) => {
      if (e instanceof PodkilnError) throw e;
      throw new PodkilnError('source_unreachable', `The source cannot be reached: ${e.message}`);
    });
    checkAnswer(res);
    const disposition = res.headers.get('content-disposition') ?? '';
    const starred = /filename\*=(?:UTF-8'')([^;]+)/i.exec(disposition)?.[1];
    const plain = /filename="?([^";]+)"?/i.exec(disposition)?.[1];
    const last = new URL(address).pathname.split('/').at(-1) ?? '';
    const name = starred ? decode(starred) : (plain ?? decode(last));
    const size = Number(res.headers.get('content-length')) || null;
    const file = RemoteFile.safeParse({ url: address, name, sizeBytes: size });
    if (!file.success || res.headers.get('content-type')?.includes('text/html'))
      throw refuse('There is no model file at this address');
    return [{ name: modelName(name), folder: guessFolder(name), sizeBytes: size, files: [file.data] }];
  } finally {
    clearTimeout(timer);
    abort.abort();
  }
}

function decode(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}
