import { PodkilnError } from './errors.ts';
import type { EnvVar } from './schemas.ts';

export type Vars = Record<string, string>;

/**
 * Fills in `{{name}}`. `{{#model.image}}…{{/model.image}}` is kept only when
 * at least one variable below that prefix exists.
 */
export function renderText(text: string, vars: Vars): string {
  const has = (prefix: string) => Object.keys(vars).some((k) => k === prefix || k.startsWith(`${prefix}.`));
  return text
    .replace(/\{\{#([\w.]+)\}\}([\s\S]*?)\{\{\/\1\}\}/g, (_all, name: string, body: string) => (has(name) ? body : ''))
    .replace(/\{\{([\w.]+)\}\}/g, (_all, name: string) => {
      const value = vars[name];
      if (value === undefined) throw new PodkilnError('unknown_placeholder', `Unknown placeholder "${name}"`, { name });
      return value;
    });
}

export function renderEnv(env: EnvVar[], vars: Vars): Record<string, string> {
  return Object.fromEntries(
    env.map((e) => [e.name, e.kind === 'placeholder' ? renderText(e.value ?? '', vars) : (e.value ?? '')]),
  );
}
