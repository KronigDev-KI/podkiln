import { lstat, realpath } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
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

/**
 * Checks all folders of a pod and returns their host paths. A folder inside
 * another one that the pod may write to is refused: a second pod of the same
 * template could swap it for a link while this one starts, and Docker would
 * follow it anywhere on the machine.
 */
export async function checkVolumes<V extends { host: string; readOnly: boolean }>(
  volumes: V[],
  roots: string[],
): Promise<V[]> {
  const found = await Promise.all(volumes.map(async (v) => ({ ...v, host: await checkMount(v.host, roots) })));
  const real = await Promise.all(found.map((v) => realish(v.host)));
  found.forEach((inner, i) => {
    const outer = found.find((o, j) => !o.readOnly && real[i] !== real[j] && inside(real[j] ?? '', real[i] ?? ''));
    if (outer)
      throw new PodkilnError(
        'path_not_allowed',
        `"${inner.host}" is inside "${outer.host}", which the pod may change`,
        {
          path: inner.host,
        },
      );
  });
  return found;
}
