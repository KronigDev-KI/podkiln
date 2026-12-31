import type { GpuProfile, VolumeSpec } from '@podkiln/shared';
import { X } from 'lucide-react';
import type { ReactNode } from 'react';
import { type Messages, useI18n } from '../i18n/index.tsx';
import type { Sidecar } from '../lib/types.ts';
import type { Errors } from '../lib/validate.ts';
import { Command, Folders, type Keyed, keyed, plain, rowsOf } from './ContainerParts.tsx';
import { EnvEditor, type EnvRow, envProblems, envRow, toEnv } from './EnvEditor.tsx';
import { Field, IconButton, NumberInput, Select } from './kit.tsx';

/** A container next to the program, as the form holds it. */
export type SidecarDraft = {
  name: string;
  image: string;
  command: Keyed<{ text: string }>[];
  env: EnvRow[];
  volumes: Keyed<VolumeSpec>[];
  gpu: GpuProfile;
  port: number | null;
  healthPath: string;
  /** The name under which the server keeps the secrets of this container. */
  kept: string | null;
};

export const sidecarDraft = (c?: Sidecar): SidecarDraft => ({
  name: c?.name ?? '',
  image: c?.image ?? '',
  command: (c?.command ?? []).map((text) => keyed({ text })),
  env: (c?.env ?? []).map((e) => envRow(e)),
  volumes: (c?.volumes ?? []).map(keyed),
  gpu: c?.gpu ?? 'none',
  port: c?.port ?? null,
  healthPath: c?.healthPath ?? '',
  kept: c?.name ?? null,
});

/** What the server expects. */
export const toSidecar = (d: SidecarDraft) => ({
  name: d.name.trim(),
  image: d.image.trim(),
  ...(d.command.length > 0 && { command: d.command.map((x) => x.text) }),
  env: toEnv(d.env),
  volumes: plain<VolumeSpec>(d.volumes),
  gpu: d.gpu,
  ...(d.port !== null && { port: d.port }),
  ...(d.healthPath.trim() && { healthPath: d.healthPath.trim() }),
});

/** Secrets stay with the name of their container, so with a new name they have to be entered again. */
const renamed = (d: SidecarDraft) => d.kept !== null && d.kept !== d.name.trim();
export const sidecarProblems = (d: SidecarDraft, t: Messages) => envProblems(d.env, t, renamed(d));

export function SidecarEditor({
  value: d,
  onChange,
  onRemove,
  errors,
  at,
}: {
  value: SidecarDraft;
  onChange(patch: Partial<SidecarDraft>): void;
  onRemove(): void;
  errors: Errors;
  /** Where its errors are, such as `spec.sidecars.0`. */
  at: string;
}) {
  const { t } = useI18n();
  const c = t.templateForm;
  const part = (title: string, content: ReactNode) => (
    <div className="fields">
      <h4>{title}</h4>
      {content}
    </div>
  );
  return (
    <fieldset className="sidecar fields" aria-label={d.name || c.addSidecar}>
      <header className="row">
        <h3 className="g">{d.name || t.pods.container}</h3>
        <IconButton icon={X} label={`${t.common.remove} ${d.name}`} onClick={onRemove} />
      </header>
      <div className="two">
        <Field label={t.common.name} error={errors[`${at}.name`]}>
          {(p) => (
            <input
              {...p}
              type="text"
              className="mono"
              placeholder="db"
              maxLength={32}
              value={d.name}
              spellCheck={false}
              autoCapitalize="off"
              onChange={(e) => onChange({ name: e.target.value })}
            />
          )}
        </Field>
        <Field label={c.image} error={errors[`${at}.image`]}>
          {(p) => (
            <input
              {...p}
              type="text"
              className="mono"
              placeholder="ghcr.io/name/tool:1.2"
              value={d.image}
              spellCheck={false}
              autoCapitalize="off"
              onChange={(e) => onChange({ image: e.target.value })}
            />
          )}
        </Field>
        <Field label={`${c.sidecarPort} (${t.common.optional})`} hint={c.sidecarPortHint} error={errors[`${at}.port`]}>
          {(p) => <NumberInput {...p} value={d.port} min={1} max={65535} onChange={(port) => onChange({ port })} />}
        </Field>
        <Field label={`${c.health} (${t.common.optional})`} error={errors[`${at}.healthPath`]}>
          {(p) => (
            <input
              {...p}
              type="text"
              className="mono"
              placeholder="/health"
              value={d.healthPath}
              onChange={(e) => onChange({ healthPath: e.target.value })}
            />
          )}
        </Field>
        <Field label={c.gpu}>
          {(p) => (
            <Select
              {...p}
              options={c.gpus}
              value={d.gpu}
              onChange={(e) => onChange({ gpu: e.target.value as GpuProfile })}
            />
          )}
        </Field>
      </div>
      {part(
        c.env,
        <EnvEditor rows={d.env} moved={renamed(d)} onChange={(env) => onChange({ env })} error={errors[`${at}.env`]} />,
      )}
      {part(
        c.volumes,
        <Folders
          list={rowsOf(d.volumes, (next) => onChange({ volumes: next(d.volumes) }))}
          errors={errors}
          at={`${at}.volumes`}
        />,
      )}
      {part(c.command, <Command list={rowsOf(d.command, (next) => onChange({ command: next(d.command) }))} />)}
    </fieldset>
  );
}
