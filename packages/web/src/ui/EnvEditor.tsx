import { EnvVar } from '@podkiln/shared';
import { Plus, X } from 'lucide-react';
import { type Messages, useI18n } from '../i18n/index.tsx';
import type { MaskedEnvVar } from '../lib/types.ts';
import { Button, IconButton, Select } from './kit.tsx';

export type EnvRow = MaskedEnvVar & {
  key: string;
  /** The name under which the server keeps a secret value for this row. */
  kept: string | null;
  /** The secret of the template this row stands in for. */
  instead: string | null;
};
let next = 0;
export const envRow = (e: MaskedEnvVar, instead = false): EnvRow => ({
  ...e,
  key: `env-${next++}`,
  kept: e.kind === 'secret' && e.set ? e.name : null,
  instead: instead && e.kind === 'secret' ? e.name : null,
});
const isKept = (r: EnvRow, moved: boolean) => !moved && r.kind === 'secret' && r.kept !== null && r.name === r.kept;

/** What the server expects. A secret without a new value is sent without one, which keeps a stored one. */
export const toEnv = (rows: EnvRow[]): EnvVar[] =>
  rows.map(({ name, kind, value }) =>
    kind === 'secret' && !value ? { name, kind } : { name, kind, value: value ?? '' },
  );

/** What is wrong with which row. With `moved`, the server no longer finds any of the stored secrets. */
export function envProblems(rows: EnvRow[], t: Messages, moved = false): Record<string, string> {
  const seen = new Set<string>();
  const problems: Record<string, string> = {};
  for (const r of rows) {
    if (!EnvVar.safeParse({ name: r.name, kind: r.kind }).success || seen.has(r.name)) problems[r.key] = t.invalid.env;
    // The server knows the value only under its old name, and nobody else knows it at all.
    else if (r.kept !== null && !isKept(r, moved) && !r.value) problems[r.key] = t.invalid.secretMoved;
    else if (r.instead === r.name && !r.value) problems[r.key] = t.invalid.secretEmpty;
    seen.add(r.name);
  }
  return problems;
}

export function EnvEditor({
  rows,
  onChange,
  disabled = false,
  moved = false,
  error,
}: {
  rows: EnvRow[];
  onChange(rows: EnvRow[]): void;
  disabled?: boolean;
  /** The container has another name than the one its secrets are stored under. */
  moved?: boolean;
  error?: string | undefined;
}) {
  const { t } = useI18n();
  const problems = error ? envProblems(rows, t, moved) : {};
  const change = (key: string, patch: Partial<EnvRow>) =>
    onChange(rows.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  return (
    <div className="env">
      {rows.length === 0 && <p className="empty">{t.env.empty}</p>}
      {rows.map((r) => (
        <div className="er" key={r.key}>
          <input
            aria-invalid={Boolean(problems[r.key])}
            aria-describedby={problems[r.key] && `${r.key}-problem`}
            type="text"
            className="mono"
            aria-label={t.env.name}
            placeholder={t.env.name}
            value={r.name}
            disabled={disabled}
            spellCheck={false}
            autoCapitalize="off"
            onChange={(e) => change(r.key, { name: e.target.value })}
          />
          <input
            type={r.kind === 'secret' ? 'password' : 'text'}
            className="mono"
            aria-label={`${t.env.value} ${r.name}`}
            placeholder={isKept(r, moved) ? t.env.keep : t.env.value}
            value={r.value ?? ''}
            disabled={disabled}
            spellCheck={false}
            autoCapitalize="off"
            autoComplete="new-password"
            onChange={(e) => change(r.key, { value: e.target.value })}
          />
          <Select
            aria-label={`${t.env.kind} ${r.name}`}
            options={t.env.kinds}
            value={r.kind}
            disabled={disabled}
            onChange={(e) => change(r.key, { kind: e.target.value as EnvVar['kind'] })}
          />
          <IconButton
            icon={X}
            label={`${t.common.remove} ${r.name}`}
            disabled={disabled}
            onClick={() => onChange(rows.filter((x) => x.key !== r.key))}
          />
          {problems[r.key] && (
            <small className="bad" id={`${r.key}-problem`}>
              {problems[r.key]}
            </small>
          )}
        </div>
      ))}
      <Button
        small
        icon={Plus}
        disabled={disabled}
        onClick={() => onChange([...rows, envRow({ name: '', kind: 'plain', value: '' })])}
      >
        {t.env.add}
      </Button>
    </div>
  );
}
