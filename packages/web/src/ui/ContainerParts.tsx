import type { VolumeSpec } from '@podkiln/shared';
import { Plus, X } from 'lucide-react';
import { useState } from 'react';
import { useI18n } from '../i18n/index.tsx';
import type { Errors } from '../lib/validate.ts';
import { Button, Field, IconButton } from './kit.tsx';

export type Keyed<T> = T & { key: string };
let next = 0;
export const keyed = <T extends object>(value: T): Keyed<T> => ({ ...value, key: `row-${next++}` });
export const plain = <T extends object>(rows: Keyed<T>[]): T[] =>
  rows.map(({ key: _, ...value }) => value as unknown as T);

/** A list whose rows can be added, changed and removed. */
export type Rows<T> = {
  rows: Keyed<T>[];
  add(value: T): void;
  change(key: string, patch: Partial<T>): void;
  remove(key: string): void;
};
type Update<T> = (old: Keyed<T>[]) => Keyed<T>[];
export const rowsOf = <T extends object>(rows: Keyed<T>[], update: (next: Update<T>) => void): Rows<T> => ({
  rows,
  add: (value) => update((old) => [...old, keyed(value)]),
  change: (key, patch) => update((old) => old.map((r) => (r.key === key ? { ...r, ...patch } : r))),
  remove: (key) => update((old) => old.filter((r) => r.key !== key)),
});
export function useRows<T extends object>(initial: T[]) {
  const [rows, setRows] = useState<Keyed<T>[]>(() => initial.map(keyed));
  return { ...rowsOf(rows, setRows), values: plain<T>(rows) };
}

/** Folders of the server a container uses. */
export function Folders({ list, errors, at }: { list: Rows<VolumeSpec>; errors: Errors; at: string }) {
  const { t } = useI18n();
  const c = t.templateForm;
  return (
    <>
      {list.rows.map((r, i) => (
        <div className="vol" key={r.key}>
          <Field label={c.host} error={errors[`${at}.${i}.host`]}>
            {(p) => (
              <input
                {...p}
                type="text"
                className="mono"
                value={r.host}
                spellCheck={false}
                onChange={(e) => list.change(r.key, { host: e.target.value })}
              />
            )}
          </Field>
          <Field label={c.container} error={errors[`${at}.${i}.container`]}>
            {(p) => (
              <input
                {...p}
                type="text"
                className="mono"
                value={r.container}
                spellCheck={false}
                onChange={(e) => list.change(r.key, { container: e.target.value })}
              />
            )}
          </Field>
          <label className="inline">
            <input
              type="checkbox"
              checked={r.readOnly}
              onChange={(e) => list.change(r.key, { readOnly: e.target.checked })}
            />
            {c.readOnly}
          </label>
          <IconButton icon={X} label={`${t.common.remove} ${r.host}`} onClick={() => list.remove(r.key)} />
        </div>
      ))}
      <Button small icon={Plus} onClick={() => list.add({ host: '', container: '/data', readOnly: false })}>
        {t.common.add}
      </Button>
    </>
  );
}

/** What a container runs, one field per argument. */
export function Command({ list }: { list: Rows<{ text: string }> }) {
  const { t } = useI18n();
  return (
    <>
      {list.rows.map((r, i) => (
        <div className="row top-row" key={r.key}>
          <textarea
            className="mono g"
            aria-label={`${t.templateForm.argument} ${i + 1}`}
            rows={Math.min(8, r.text.split('\n').length)}
            value={r.text}
            spellCheck={false}
            onChange={(e) => list.change(r.key, { text: e.target.value })}
          />
          <IconButton icon={X} label={`${t.common.remove} ${i + 1}`} onClick={() => list.remove(r.key)} />
        </div>
      ))}
      <Button small icon={Plus} onClick={() => list.add({ text: '' })}>
        {t.common.add}
      </Button>
    </>
  );
}
