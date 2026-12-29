import type { EnvVar } from '@podkiln/shared';
import { Plus, X } from 'lucide-react';
import { useI18n } from '../i18n/index.tsx';
import type { MaskedEnvVar } from '../lib/types.ts';
import { Button, IconButton, Select } from './kit.tsx';

export type EnvRow = MaskedEnvVar & { key: string };
let next = 0;
export const envRow = (e: MaskedEnvVar): EnvRow => ({ ...e, key: `env-${next++}` });

/** What the server expects. A stored secret nobody touched is sent without a value, which keeps it. */
export const toEnv = (rows: EnvRow[]): EnvVar[] =>
  rows.map(({ name, kind, value, set }) => {
    if (kind === 'secret' && !value) return set ? { name, kind } : { name, kind, value: '' };
    return { name, kind, value: value ?? '' };
  });

export function EnvEditor({
  rows,
  onChange,
  disabled = false,
  error,
}: {
  rows: EnvRow[];
  onChange(rows: EnvRow[]): void;
  disabled?: boolean;
  error?: string | undefined;
}) {
  const { t } = useI18n();
  const change = (key: string, patch: Partial<EnvRow>) =>
    onChange(rows.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  return (
    <div className="env">
      {rows.length === 0 && <p className="empty">{t.env.empty}</p>}
      {rows.map((r) => (
        <div className="er" key={r.key}>
          <input
            type="text"
            className="mono"
            aria-label={t.env.name}
            placeholder={t.env.name}
            value={r.name}
            disabled={disabled}
            spellCheck={false}
            autoCapitalize="off"
            onChange={(e) => change(r.key, { name: e.target.value, set: false })}
          />
          <input
            type={r.kind === 'secret' ? 'password' : 'text'}
            className="mono"
            aria-label={`${t.env.value} ${r.name}`}
            placeholder={r.kind === 'secret' && r.set ? t.env.keep : t.env.value}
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
            onChange={(e) => change(r.key, { kind: e.target.value as EnvVar['kind'], set: false })}
          />
          <IconButton
            icon={X}
            label={`${t.common.remove} ${r.name}`}
            disabled={disabled}
            onClick={() => onChange(rows.filter((x) => x.key !== r.key))}
          />
        </div>
      ))}
      {error && <small className="bad">{error}</small>}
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
