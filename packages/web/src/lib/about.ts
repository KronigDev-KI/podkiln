import { en, type Messages } from '../i18n/en.ts';
import type { Template } from './types.ts';

/** Included templates speak the user's language, as long as nobody rewrote them. */
export function about({ name, builtin, spec }: Pick<Template, 'name' | 'builtin' | 'spec'>, t: Messages) {
  const key = builtin as keyof Messages['builtins'];
  const [own, original] = [t.builtins[key], en.builtins[key]];
  return {
    name: original?.name === name ? own.name : name,
    text: original?.text === spec.description ? own?.text : spec.description,
  };
}
