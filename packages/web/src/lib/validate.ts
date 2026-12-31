import type { Messages } from '../i18n/en.ts';

type Issue = { path: PropertyKey[] };
type Schema<T> = {
  safeParse(value: unknown): { success: true; data: T } | { success: false; error: { issues: Issue[] } };
};
export type Errors = Record<string, string>;

const has = (value: unknown, path: PropertyKey[]): unknown =>
  path.reduce<unknown>(
    (v, key) => (v === null || v === undefined ? v : (v as Record<PropertyKey, unknown>)[key]),
    value,
  );

/** Checks with the same rules as the server, and says in the user's language what is wrong. */
export function validate<T>(schema: Schema<T>, value: unknown, t: Messages): { data: T } | { errors: Errors } {
  const result = schema.safeParse(value);
  if (result.success) return { data: result.data };
  const errors: Errors = {};
  for (const { path } of result.error.issues) {
    const field = String(path.at(-1) ?? '');
    const input = has(value, path);
    const i = t.invalid;
    let text = i.generic;
    if (path.includes('env')) text = i.env;
    else if (field === 'sidecars') text = i.containers;
    // The list itself is wrong only when two volumes want the same place.
    else if (field === 'volumes') text = i.mountTwice;
    else if (input === '' || input === null || input === undefined) text = i.required;
    else if (field === 'image') text = i.image;
    else if (field === 'slug') text = i.slug;
    else if (field === 'webhookUrl') text = i.url;
    else if (field === 'git') text = i.git;
    else if (field === 'host' && path.length === 1) text = i.registry;
    else if (field === 'name' && path.includes('sidecars')) text = i.containerName;
    // Pods and templates have other rules for the same name.
    else if (path[0] === 'volumes' && field === 'container') text = i.mount;
    else if (field === 'healthPath' || (field === 'container' && typeof input === 'string')) text = i.path;
    // All variables of one container share a place, and those of the program itself are simply "env".
    const env = path.includes('sidecars') ? path.slice(0, path.indexOf('env') + 1).join('.') : 'env';
    errors[path.includes('env') ? env : path.join('.')] ??= text;
  }
  return { errors };
}
