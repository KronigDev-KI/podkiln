import { lstat, readlink, realpath } from 'node:fs/promises';
import { dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path';
import { PodkilnError } from '@podkiln/shared';

/** Follows symlinks as far as the path exists; the rest is appended unchanged. */
async function realish(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch (e) {
    // Only what does not exist yet may be created. A link into nowhere exists, and nobody knows where it will lead.
    const there = await lstat(path).catch((x: NodeJS.ErrnoException) => (x.code === 'ENOENT' ? null : x));
    if (there) throw e;
    const parent = dirname(path);
    if (parent === path) return path;
    return join(await realish(parent), relative(parent, path));
  }
}

const inside = (root: string, path: string) => {
  const rel = relative(root, path);
  return rel === '' || (!isAbsolute(rel) && rel.split(/[\\/]/)[0] !== '..');
};

/** Returns the absolute host path, or throws when it leaves the allowed folders. */
export async function checkMount(path: string, roots: string[]): Promise<string> {
  const absolute = resolve(roots[0] ?? '/', path);
  const real = await realish(absolute).catch(() => null);
  for (const root of roots) {
    if (real !== null && inside(resolve(root), absolute) && inside(await realish(resolve(root)), real)) return absolute;
  }
  throw new PodkilnError('path_not_allowed', `"${path}" is outside the folders pods may use`, { path });
}

type Volume = { host: string; readOnly: boolean };

/** Every place the system passes on the way to a folder, links included. The last one is the folder itself. */
async function way(path: string): Promise<string[]> {
  const seen: string[] = [];
  let at = parse(path).root;
  let rest = relative(at, path).split(sep).filter(Boolean);
  for (let links = 0; rest.length > 0; ) {
    // Taken one by one as the system does: ".." after a link leaves the folder the link leads to.
    const next = join(at, rest.shift() ?? '');
    seen.push(next);
    const found = await lstat(next).catch((e: NodeJS.ErrnoException) => {
      if (e.code === 'ENOENT') return null;
      throw e;
    });
    if (!found?.isSymbolicLink()) {
      at = next;
      continue;
    }
    if (++links > 40) throw new Error('too many links');
    const target = await readlink(next);
    const { root } = parse(target);
    if (root) at = resolve(root);
    rest = [...target.slice(root.length).split(sep).filter(Boolean), ...rest];
  }
  return seen;
}

/**
 * Refuses folders whose way leads through one that a pod may write to. That
 * pod could swap a part of the way for a link while another pod starts, and
 * Docker would follow it anywhere on the machine. A folder whose way cannot be
 * followed is refused too, unless `strict` is off.
 */
export async function checkBeside(volumes: Volume[], others: Volume[], roots: string[], strict = true): Promise<void> {
  const ways = (list: Volume[]) =>
    Promise.all(list.map((v) => way(resolve(roots[0] ?? '/', v.host)).catch(() => null)));
  const outer = (await ways(others.filter((v) => !v.readOnly))).flatMap((w) => w?.at(-1) ?? []);
  const inner = await ways(volumes);
  volumes.forEach((v, i) => {
    const steps = inner[i];
    if (!steps && strict)
      throw new PodkilnError('path_not_allowed', `"${v.host}" cannot be followed`, { path: v.host });
    const found = outer.find((o) => steps?.some((step) => step !== o && inside(o, step)));
    if (found)
      throw new PodkilnError('path_not_allowed', `"${v.host}" is inside "${found}", which a pod may change`, {
        path: v.host,
      });
  });
}

/** Checks all folders of a pod and returns their host paths. Two pods of the same template share them. */
export async function checkVolumes<V extends Volume>(volumes: V[], roots: string[]): Promise<V[]> {
  const found = await Promise.all(volumes.map(async (v) => ({ ...v, host: await checkMount(v.host, roots) })));
  await checkBeside(found, found, roots);
  return found;
}
