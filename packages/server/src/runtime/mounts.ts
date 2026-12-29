import { realpath } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { PodkilnError } from '@podkiln/shared';

/** Follows symlinks as far as the path exists; the rest is appended unchanged. */
async function realish(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch {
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
  const real = await realish(absolute);
  for (const root of roots) {
    if (inside(resolve(root), absolute) && inside(await realish(resolve(root)), real)) return absolute;
  }
  throw new PodkilnError('path_not_allowed', `"${path}" is outside the folders pods may use`, { path });
}
