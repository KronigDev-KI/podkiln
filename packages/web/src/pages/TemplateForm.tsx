import { type AdapterName, type GpuProfile, ModelRole, TemplateInput } from '@podkiln/shared';
import { useQueryClient } from '@tanstack/react-query';
import { Plus, X } from 'lucide-react';
import { useState } from 'react';
import { useLocation } from 'wouter';
import { useI18n } from '../i18n/index.tsx';
import { api } from '../lib/api.ts';
import { refresh, useTemplates } from '../lib/data.ts';
import type { Template } from '../lib/types.ts';
import { type Errors, validate } from '../lib/validate.ts';
import { EnvEditor, envProblems, envRow, toEnv } from '../ui/EnvEditor.tsx';
import { Form, Section, showFirstError } from '../ui/Form.tsx';
import { Button, ButtonLink, Empty, Field, IconButton, Loaded, NumberInput, Select } from '../ui/kit.tsx';
import { Page } from '../ui/Shell.tsx';
import { useToast } from '../ui/toast.tsx';

export function TemplatePage({ id }: { id?: string }) {
  const { t } = useI18n();
  const templates = useTemplates();
  const template = templates.data?.find((x) => x.id === id);
  return (
    <Page title={id ? t.templates.edit : t.templates.new}>
      <Loaded query={templates}>
        {id && !template ? (
          <Empty title={t.errors.not_found} lead={t.common.notFound}>
            <ButtonLink href="/templates">{t.nav.templates}</ButtonLink>
          </Empty>
        ) : (
          <TemplateForm key={id} template={template} />
        )}
      </Loaded>
    </Page>
  );
}

let next = 0;
const keyed = <T extends object>(value: T) => ({ ...value, key: `row-${next++}` });
type Keyed<T> = T & { key: string };

/** A list whose rows can be added, changed and removed. */
function useRows<T extends object>(initial: T[]) {
  const [rows, setRows] = useState<Keyed<T>[]>(() => initial.map(keyed));
  return {
    rows,
    values: rows.map(({ key: _, ...value }) => value as unknown as T),
    add: (value: T) => setRows((old) => [...old, keyed(value)]),
    change: (key: string, patch: Partial<T>) =>
      setRows((old) => old.map((r) => (r.key === key ? { ...r, ...patch } : r))),
    remove: (key: string) => setRows((old) => old.filter((r) => r.key !== key)),
  };
}

function TemplateForm({ template }: { template: Template | undefined }) {
  const { t } = useI18n();
  const c = t.templateForm;
  const client = useQueryClient();
  const toast = useToast();
  const [, navigate] = useLocation();
  const spec = template?.spec;
  const [name, setName] = useState(template?.name ?? '');
  const [image, setImage] = useState(spec?.image ?? '');
  const [description, setDescription] = useState(spec?.description ?? '');
  const [icon, setIcon] = useState(spec?.icon ?? '');
  const [adapter, setAdapter] = useState<AdapterName>(spec?.adapter ?? 'generic');
  const [gpu, setGpu] = useState<GpuProfile>(spec?.gpu ?? 'none');
  const [mb, setMb] = useState<number | null>(spec ? spec.memoryMB : 4096);
  const [roles, setRoles] = useState<ModelRole[]>(spec?.modelRoles ?? []);
  const [health, setHealth] = useState(spec?.healthPath ?? '');
  const [timeout, setTimeoutSec] = useState<number | null>(spec?.startTimeoutSec ?? 600);
  const [grace, setGrace] = useState<number | null>(spec?.graceSec ?? 15);
  const [env, setEnv] = useState(() => (spec?.env ?? []).map((e) => envRow(e)));
  const ports = useRows<{ container: number | null; web: boolean }>(spec?.ports ?? [{ container: null, web: true }]);
  const volumes = useRows(spec?.volumes ?? []);
  const command = useRows((spec?.command ?? []).map((text) => ({ text })));
  const [errors, setErrors] = useState<Errors>({});
  const [busy, setBusy] = useState(false);
  const icons: Record<string, string> = {
    '': c.iconAuto,
    ...c.icons,
    ...(icon && !(icon in c.icons) && { [icon]: icon }),
  };

  const save = async () => {
    const input = {
      name,
      spec: {
        image: image.trim(),
        ...(icon && { icon }),
        ...(description.trim() && { description: description.trim() }),
        ...(command.values.length > 0 && { command: command.values.map((x) => x.text) }),
        env: toEnv(env),
        ports: ports.values,
        volumes: volumes.values,
        gpu,
        adapter,
        modelRoles: roles,
        memoryMB: mb,
        ...(health.trim() && { healthPath: health.trim() }),
        startTimeoutSec: timeout,
        graceSec: grace,
      },
    };
    const checked = validate(TemplateInput, input, t);
    const moved = Object.keys(envProblems(env, t)).length > 0 && { env: t.invalid.env };
    if ('errors' in checked || moved) {
      setErrors({ ...('errors' in checked && checked.errors), ...moved });
      return showFirstError();
    }
    setErrors({});
    setBusy(true);
    try {
      await (template
        ? api.put(`/admin/templates/${template.id}`, checked.data)
        : api.post('/admin/templates', checked.data));
      await refresh(client, ['templates']);
      toast.info(t.common.saved);
      navigate('/templates');
    } catch (e) {
      toast.error(e);
      setBusy(false);
    }
  };

  return (
    <Form
      back="/templates"
      busy={busy}
      errors={errors}
      submit={template ? t.common.save : t.common.create}
      onSubmit={() => void save()}
    >
      {template && <p className="lead">{t.templates.existing}</p>}
      <Section title={c.general}>
        <Field label={t.common.name} error={errors.name}>
          {(p) => <input {...p} type="text" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />}
        </Field>
        <Field label={c.image} hint={c.imageHint} error={errors['spec.image']}>
          {(p) => (
            <input
              {...p}
              type="text"
              className="mono"
              value={image}
              spellCheck={false}
              autoCapitalize="off"
              onChange={(e) => setImage(e.target.value)}
            />
          )}
        </Field>
        <Field label={`${c.description} (${t.common.optional})`} error={errors['spec.description']}>
          {(p) => (
            <textarea
              {...p}
              rows={2}
              maxLength={500}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          )}
        </Field>
        <div className="two">
          <Field label={c.adapter} hint={c.adapterHint}>
            {(p) => (
              <Select
                {...p}
                options={c.adapters}
                value={adapter}
                onChange={(e) => setAdapter(e.target.value as AdapterName)}
              />
            )}
          </Field>
          <Field label={c.icon}>
            {(p) => <Select {...p} options={icons} value={icon} onChange={(e) => setIcon(e.target.value)} />}
          </Field>
        </div>
      </Section>
      <Section title={c.memory} lead={c.memoryHint}>
        <div className="two">
          <Field label={c.memory} error={errors['spec.memoryMB']}>
            {(p) => <NumberInput {...p} value={mb} onChange={setMb} scale={1024} min={0} step={0.5} unit="GB" />}
          </Field>
          <Field label={c.gpu}>
            {(p) => (
              <Select {...p} options={c.gpus} value={gpu} onChange={(e) => setGpu(e.target.value as GpuProfile)} />
            )}
          </Field>
        </div>
      </Section>
      <Section title={c.env}>
        <EnvEditor rows={env} onChange={setEnv} error={errors.env} />
      </Section>
      <Section title={c.ports} lead={c.portsHint}>
        {ports.rows.map((r, i) => (
          <Field key={r.key} label={c.port} error={errors[`spec.ports.${i}.container`]}>
            {(p) => (
              <div className="row">
                <NumberInput
                  {...p}
                  value={r.container}
                  min={1}
                  max={65535}
                  onChange={(container) => ports.change(r.key, { container })}
                />
                <label className="inline">
                  <input
                    type="checkbox"
                    checked={r.web}
                    onChange={(e) => ports.change(r.key, { web: e.target.checked })}
                  />
                  {c.web}
                </label>
                {ports.rows.length > 1 && (
                  <IconButton icon={X} label={t.common.remove} onClick={() => ports.remove(r.key)} />
                )}
              </div>
            )}
          </Field>
        ))}
        {ports.rows.length < 8 && (
          <Button small icon={Plus} onClick={() => ports.add({ container: null, web: false })}>
            {t.common.add}
          </Button>
        )}
      </Section>
      <Section title={c.volumes} lead={c.volumesHint}>
        {volumes.rows.map((r, i) => (
          <div className="vol" key={r.key}>
            <Field label={c.host} error={errors[`spec.volumes.${i}.host`]}>
              {(p) => (
                <input
                  {...p}
                  type="text"
                  className="mono"
                  value={r.host}
                  spellCheck={false}
                  onChange={(e) => volumes.change(r.key, { host: e.target.value })}
                />
              )}
            </Field>
            <Field label={c.container} error={errors[`spec.volumes.${i}.container`]}>
              {(p) => (
                <input
                  {...p}
                  type="text"
                  className="mono"
                  value={r.container}
                  spellCheck={false}
                  onChange={(e) => volumes.change(r.key, { container: e.target.value })}
                />
              )}
            </Field>
            <label className="inline">
              <input
                type="checkbox"
                checked={r.readOnly}
                onChange={(e) => volumes.change(r.key, { readOnly: e.target.checked })}
              />
              {c.readOnly}
            </label>
            <IconButton icon={X} label={`${t.common.remove} ${r.host}`} onClick={() => volumes.remove(r.key)} />
          </div>
        ))}
        <Button small icon={Plus} onClick={() => volumes.add({ host: '', container: '/data', readOnly: false })}>
          {t.common.add}
        </Button>
      </Section>
      <details className="adv">
        <summary>{c.advanced}</summary>
        <Section title={c.command} lead={c.commandHint}>
          {command.rows.map((r, i) => (
            <div className="row top-row" key={r.key}>
              <textarea
                className="mono g"
                aria-label={`${c.argument} ${i + 1}`}
                rows={Math.min(8, r.text.split('\n').length)}
                value={r.text}
                spellCheck={false}
                onChange={(e) => command.change(r.key, { text: e.target.value })}
              />
              <IconButton icon={X} label={`${t.common.remove} ${i + 1}`} onClick={() => command.remove(r.key)} />
            </div>
          ))}
          <Button small icon={Plus} onClick={() => command.add({ text: '' })}>
            {t.common.add}
          </Button>
        </Section>
        <Section title={c.roles}>
          <div className="checks">
            {ModelRole.options.map((role) => (
              <label className="inline" key={role}>
                <input
                  type="checkbox"
                  checked={roles.includes(role)}
                  onChange={(e) => setRoles(e.target.checked ? [...roles, role] : roles.filter((r) => r !== role))}
                />
                {c.role[role]}
              </label>
            ))}
          </div>
        </Section>
        <Section title={t.settings.timing}>
          <Field label={`${c.health} (${t.common.optional})`} error={errors['spec.healthPath']}>
            {(p) => (
              <input
                {...p}
                type="text"
                className="mono"
                placeholder="/health"
                value={health}
                onChange={(e) => setHealth(e.target.value)}
              />
            )}
          </Field>
          <div className="two">
            <Field label={c.timeout} error={errors['spec.startTimeoutSec']}>
              {(p) => (
                <NumberInput {...p} value={timeout} onChange={setTimeoutSec} min={5} max={7200} unit={c.seconds} />
              )}
            </Field>
            <Field label={c.grace} error={errors['spec.graceSec']}>
              {(p) => <NumberInput {...p} value={grace} onChange={setGrace} min={0} max={300} unit={c.seconds} />}
            </Field>
          </div>
        </Section>
      </details>
    </Form>
  );
}
