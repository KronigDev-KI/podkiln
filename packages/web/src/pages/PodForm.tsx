import { type ModelRole, mountPath, PodSpec } from '@podkiln/shared';
import { useQueryClient } from '@tanstack/react-query';
import { Plus, X } from 'lucide-react';
import { useState } from 'react';
import { useLocation, useSearchParams } from 'wouter';
import { useI18n } from '../i18n/index.tsx';
import { api } from '../lib/api.ts';
import { refresh, together, useApps, useModels, usePods, useTemplates, useVolumes } from '../lib/data.ts';
import type { App, Model, Pod, Template, Volume } from '../lib/types.ts';
import { type Errors, validate } from '../lib/validate.ts';
import { EnvEditor, envProblems, envRow, toEnv } from '../ui/EnvEditor.tsx';
import { Form, Section, showFirstError } from '../ui/Form.tsx';
import { Button, ButtonLink, Empty, Field, IconButton, Loaded, NumberInput, Select, Toggle } from '../ui/kit.tsx';
import { Page } from '../ui/Shell.tsx';
import { useAppState } from '../ui/state.tsx';
import { useToast } from '../ui/toast.tsx';
import { VolumeDialog } from '../ui/VolumeDialog.tsx';

export function PodPage({ id }: { id?: string }) {
  const { t } = useI18n();
  const pods = usePods();
  const templates = useTemplates();
  const models = useModels();
  const apps = useApps();
  const volumes = useVolumes();
  const [search] = useSearchParams();
  const app = id ? undefined : apps.data?.find((a) => a.id === search.get('app'));
  const pod = pods.data?.find((p) => p.id === id);
  const query = together(pods, templates, models, apps, volumes);
  return (
    <Page title={id ? t.pods.edit : t.pods.new}>
      <Loaded query={query}>
        {id && !pod ? (
          <Empty title={t.errors.pod_not_found} lead={t.common.notFound}>
            <ButtonLink href="/pods">{t.nav.pods}</ButtonLink>
          </Empty>
        ) : !pod && templates.data?.length === 0 ? (
          <Empty title={t.templates.empty} lead={t.podForm.noTemplates}>
            <ButtonLink href="/templates/new" kind="primary">
              {t.templates.new}
            </ButtonLink>
          </Empty>
        ) : (
          <PodForm
            key={id}
            pod={pod}
            app={app}
            templates={templates.data ?? []}
            library={models.data?.models ?? []}
            volumes={volumes.data ?? []}
          />
        )}
      </Loaded>
    </Page>
  );
}

/** Models from the folder made for a role come first; any other can still be chosen. */
const FOLDERS: Record<ModelRole, string[]> = {
  text: ['text'],
  mmproj: ['mmproj'],
  vae: ['vae'],
  image: ['checkpoints', 'diffusion_models'],
  other: [],
};
const suits = (role: ModelRole, m: Model) => FOLDERS[role].includes(m.path.split('/')[0] ?? '');

function PodForm({
  pod,
  app,
  templates,
  library,
  volumes,
}: {
  pod: Pod | undefined;
  /** The new pod is for this app. */
  app: App | undefined;
  templates: Template[];
  library: Model[];
  volumes: Volume[];
}) {
  const { t, f } = useI18n();
  const client = useQueryClient();
  const toast = useToast();
  const [, navigate] = useLocation();
  const [search] = useSearchParams();
  const { select } = useAppState();
  const [name, setName] = useState(pod?.name ?? '');
  const [templateId, setTemplateId] = useState(pod?.templateId ?? search.get('template') ?? templates[0]?.id ?? '');
  const [env, setEnv] = useState(() => (pod?.env ?? []).map((e) => envRow(e)));
  const [configChanged, setConfigChanged] = useState(false);
  const [models, setModels] = useState(() => (pod?.models ?? []).map((m) => ({ modelId: m.id, role: m.role })));
  const [mounts, setMounts] = useState(() =>
    (pod?.volumes ?? []).map(({ name: _, ...v }) => ({ ...v, key: crypto.randomUUID() })),
  );
  const [mountsChanged, setMountsChanged] = useState(false);
  const [creating, setCreating] = useState(false);
  const [manual, setManual] = useState(pod ? pod.manualMB !== null : false);
  const template = templates.find((x) => x.id === templateId);
  // An existing pod runs with its own copy of the template.
  const base = pod?.template ?? template?.spec;
  const [mb, setMb] = useState<number | null>(pod?.manualMB ?? pod?.need.mb ?? template?.spec.memoryMB ?? 0);
  const [guarded, setGuarded] = useState(pod?.protected ?? false);
  const [idle, setIdle] = useState<number | null>(pod?.idleLimitSec ?? 600);
  const [stopAfter, setStopAfter] = useState<number | null>(pod?.idleStopSec ?? 1800);
  const [autoStop, setAutoStop] = useState(Boolean(pod?.idleStopSec));
  const [wake, setWake] = useState(pod?.wakeOnVisit ?? true);
  const [open, setOpen] = useState(pod?.openAccess ?? false);
  const [autoStart, setAutoStart] = useState(pod?.autoStart ?? false);
  const [errors, setErrors] = useState<Errors>({});
  const [busy, setBusy] = useState(false);

  const running = pod !== undefined && pod.state !== 'stopped' && pod.state !== 'error';
  // A pod keeps the roles it was made with, even when its template is gone.
  const roles = [...new Set([...(base?.modelRoles ?? []), ...models.map((m) => m.role)])];
  const files = models.reduce((sum, m) => sum + (library.find((x) => x.id === m.modelId)?.sizeBytes ?? 0), 0);
  // The same estimate the server makes.
  const estimate = (base?.memoryMB ?? 0) + Math.ceil((files * 1.08) / 1024 ** 2);
  const inherited = base?.env.filter((e) => !env.some((own) => own.name === e.name)) ?? [];

  const sidecars = base?.sidecars ?? [];
  const hasPage = pod ? pod.port !== null : Boolean(template?.spec.ports.some((p) => p.web));
  // Every container has its own folders, so the same path can be there more than once.
  const place = (sidecar: string | null, container: string) => `${sidecar ?? ''}:${mountPath(container)}`;
  const taken = new Set(mounts.map((v) => place(v.sidecar, v.container)));
  const folders = [
    ...(base?.volumes ?? []).map((v) => ({ ...v, sidecar: null as string | null })),
    ...sidecars.flatMap((c) => c.volumes.map((v) => ({ ...v, sidecar: c.name }))),
  ].filter((v) => !taken.has(place(v.sidecar, v.container)));
  const wanted = mounts.map(({ key: _, ...v }) => v);
  const change = (next: typeof mounts) => {
    setMounts(next);
    setMountsChanged(true);
  };
  const add = (volumeId: string) => {
    // A folder of the template is what a volume most often takes over.
    const { sidecar, container } = folders.find((v) => !v.readOnly && v.host !== 'models') ?? {
      sidecar: null,
      container: taken.has(place(null, '/data')) ? '' : '/data',
    };
    change([...mounts, { key: crypto.randomUUID(), volumeId, container, readOnly: false, sidecar }]);
  };

  const save = async () => {
    const patch = {
      name,
      protected: guarded,
      idleLimitSec: idle ?? Number.NaN,
      idleStopSec: autoStop ? (stopAfter ?? Number.NaN) : null,
      manualMB: manual ? (mb ?? Number.NaN) : null,
      autoStart,
      wakeOnVisit: wake,
      openAccess: open,
    };
    // The template of an existing pod may be gone; it is not sent then.
    const known = templateId || '00000000-0000-4000-8000-000000000000';
    const checked = validate(PodSpec, { ...patch, templateId: known, env: toEnv(env), models, volumes: wanted }, t);
    const moved = Object.keys(envProblems(env, t)).length > 0 && { env: t.invalid.env };
    if ('errors' in checked || moved) {
      setErrors({ ...('errors' in checked && checked.errors), ...moved });
      return showFirstError();
    }
    setErrors({});
    setBusy(true);
    try {
      if (pod) {
        if (mountsChanged) await api.put(`/admin/pods/${pod.id}/volumes`, { volumes: wanted });
        if (configChanged) await api.put(`/admin/pods/${pod.id}/config`, { env: toEnv(env), models });
        await api.patch(`/admin/pods/${pod.id}`, { ...patch, name: checked.data.name });
        toast.info(t.common.saved);
        select(pod.id);
      } else {
        const made = await api.post<Pod>('/admin/pods', { ...checked.data, ...(app && { appId: app.id }) });
        if (!app) select(made.id);
      }
      await refresh(client, ['pods', 'host', 'apps', 'audit', 'models', 'volumes']);
      navigate(app ? '/apps' : '/pods');
    } catch (e) {
      toast.error(e);
      setBusy(false);
    }
  };

  return (
    <Form
      back={app ? '/apps' : '/pods'}
      busy={busy}
      errors={errors}
      submit={pod ? t.common.save : t.common.create}
      onSubmit={() => void save()}
    >
      <Section title={t.templateForm.general}>
        <Field label={t.common.name} error={errors.name}>
          {(p) => <input {...p} type="text" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />}
        </Field>
        {!pod && (
          <Field label={t.podForm.template} hint={template?.spec.description} error={errors.templateId}>
            {(p) => (
              <Select
                {...p}
                options={Object.fromEntries(templates.map((x) => [x.id, x.name]))}
                value={templateId}
                onChange={(e) => {
                  setTemplateId(e.target.value);
                  const next = templates.find((x) => x.id === e.target.value);
                  setModels(models.filter((m) => next?.spec.modelRoles.includes(m.role)));
                  if (!manual && next) setMb(next.spec.memoryMB);
                  const known = next?.spec.sidecars.map((c) => c.name) ?? [];
                  setMounts(mounts.map((v) => (v.sidecar && !known.includes(v.sidecar) ? { ...v, sidecar: null } : v)));
                }}
              />
            )}
          </Field>
        )}
      </Section>
      {roles.length > 0 && (
        <Section title={t.nav.models} lead={running ? t.pods.stopFirst : t.podForm.modelsLead}>
          {roles.map((role) => {
            const mine = models.find((m) => m.role === role)?.modelId ?? '';
            const usable = library.filter((m) => !m.missing || m.id === mine);
            const sorted = [...usable.filter((m) => suits(role, m)), ...usable.filter((m) => !suits(role, m))];
            return (
              <Field key={role} label={t.templateForm.role[role]}>
                {(p) => (
                  <Select
                    {...p}
                    disabled={running}
                    options={{
                      '': t.podForm.noModel,
                      ...Object.fromEntries(sorted.map((m) => [m.id, `${m.name} (${f.bytes(m.sizeBytes)})`])),
                    }}
                    value={mine}
                    onChange={(e) => {
                      const others = models.filter((m) => m.role !== role);
                      setModels(e.target.value ? [...others, { modelId: e.target.value, role }] : others);
                      setConfigChanged(true);
                    }}
                  />
                )}
              </Field>
            );
          })}
          {library.length === 0 && <p className="empty">{t.podForm.noModels}</p>}
        </Section>
      )}
      <Section title={t.nav.volumes} lead={running ? t.pods.stopFirst : t.podForm.volumesLead}>
        {mounts.map((r, i) => {
          const set = (patch: Partial<typeof r>) =>
            change(mounts.map((x) => (x.key === r.key ? { ...x, ...patch } : x)));
          return (
            <div className={sidecars.length > 0 ? 'vol which-one' : 'vol'} key={r.key}>
              <Field label={t.podForm.volume} error={errors[`volumes.${i}.volumeId`]}>
                {(p) => (
                  <Select
                    {...p}
                    disabled={running}
                    options={Object.fromEntries(volumes.map((v) => [v.id, v.name]))}
                    value={r.volumeId}
                    onChange={(e) => set({ volumeId: e.target.value })}
                  />
                )}
              </Field>
              <Field label={t.templateForm.container} error={errors[`volumes.${i}.container`]}>
                {(p) => (
                  <input
                    {...p}
                    type="text"
                    className="mono"
                    placeholder="/data"
                    disabled={running}
                    value={r.container}
                    spellCheck={false}
                    onChange={(e) => set({ container: e.target.value })}
                  />
                )}
              </Field>
              {sidecars.length > 0 && (
                <Field label={t.pods.container}>
                  {(p) => (
                    <Select
                      {...p}
                      disabled={running}
                      options={{ '': t.pods.program, ...Object.fromEntries(sidecars.map((c) => [c.name, c.name])) }}
                      value={r.sidecar ?? ''}
                      onChange={(e) => set({ sidecar: e.target.value || null })}
                    />
                  )}
                </Field>
              )}
              <label className="inline">
                <input
                  type="checkbox"
                  disabled={running}
                  checked={r.readOnly}
                  onChange={(e) => set({ readOnly: e.target.checked })}
                />
                {t.templateForm.readOnly}
              </label>
              <IconButton
                icon={X}
                disabled={running}
                label={`${t.common.remove} ${volumes.find((v) => v.id === r.volumeId)?.name ?? ''}`}
                onClick={() => change(mounts.filter((x) => x.key !== r.key))}
              />
            </div>
          );
        })}
        {errors.volumes && (
          <p className="bad" role="alert">
            {errors.volumes}
          </p>
        )}
        <div className="row">
          {volumes.length > 0 && (
            <Button
              small
              icon={Plus}
              disabled={running}
              onClick={() =>
                add(volumes.find((v) => !mounts.some((m) => m.volumeId === v.id))?.id ?? volumes[0]?.id ?? '')
              }
            >
              {t.podForm.addVolume}
            </Button>
          )}
          <Button small icon={Plus} disabled={running} onClick={() => setCreating(true)}>
            {t.volumes.new}
          </Button>
        </div>
        {folders.length > 0 && (
          <div className="inherited">
            <h3>{t.podForm.fromTemplate}</h3>
            {folders.map((v) => (
              <div key={place(v.sidecar, v.container)}>
                <code>{v.host}</code>
                <code>
                  {v.sidecar && `${v.sidecar}: `}
                  {v.container}
                </code>
                <span>{v.readOnly ? t.templateForm.readOnly : ''}</span>
              </div>
            ))}
          </div>
        )}
        {creating && <VolumeDialog onDone={(v) => add(v.id)} onClose={() => setCreating(false)} />}
      </Section>
      <Section title={t.podForm.env} lead={running ? t.pods.stopFirst : t.podForm.envLead}>
        <EnvEditor
          rows={env}
          disabled={running}
          error={errors.env}
          onChange={(rows) => {
            setEnv(rows);
            setConfigChanged(true);
          }}
        />
        {inherited.length > 0 && (
          <div className="inherited">
            <h3>{t.podForm.fromTemplate}</h3>
            {inherited.map((e) => (
              <div key={e.name}>
                <code>{e.name}</code>
                <code>{e.kind === 'secret' ? (e.set ? t.pods.secretSet : t.pods.secretEmpty) : e.value || '–'}</code>
                <Button
                  small
                  kind="ghost"
                  disabled={running}
                  aria-label={`${t.podForm.override} ${e.name}`}
                  onClick={() => {
                    setEnv([...env, envRow({ name: e.name, kind: e.kind, value: e.value ?? '' }, e.set)]);
                    setConfigChanged(true);
                  }}
                >
                  {t.podForm.override}
                </Button>
              </div>
            ))}
          </div>
        )}
      </Section>
      <Section title={t.podForm.memory} lead={t.podForm.memoryHint}>
        <Toggle label={t.podForm.memoryManual} checked={manual} onChange={setManual} />
        {manual ? (
          <Field label={t.podForm.memory} error={errors.manualMB}>
            {(p) => <NumberInput {...p} value={mb} onChange={setMb} scale={1024} min={0} step={0.5} unit="GB" />}
          </Field>
        ) : (
          <p className="ro">
            {pod
              ? configChanged
                ? `${f.gb(estimate)}, ${t.pods.source.estimate}`
                : `${f.gb(pod.need.mb)}, ${t.pods.source[pod.need.source]}`
              : `${f.gb(estimate)}, ${t.pods.source.estimate}`}
          </p>
        )}
      </Section>
      <Section title={t.podForm.opening}>
        {hasPage && (
          <>
            <Toggle label={t.podForm.wakeOnVisit} hint={t.podForm.wakeOnVisitHint} checked={wake} onChange={setWake} />
            <Toggle
              label={t.podForm.openAccess}
              hint={wake ? t.podForm.openAccessWakes : t.podForm.openAccessHint}
              checked={open}
              onChange={setOpen}
            />
          </>
        )}
        <Toggle
          label={t.podForm.autoStart}
          hint={t.podForm.autoStartHint}
          checked={autoStart}
          onChange={setAutoStart}
        />
      </Section>
      <Section title={t.podForm.behaviour}>
        <Toggle label={t.podForm.protected} hint={t.podForm.protectedHint} checked={guarded} onChange={setGuarded} />
        <Field label={t.podForm.idleLimit} hint={t.podForm.idleLimitHint} error={errors.idleLimitSec}>
          {(p) => <NumberInput {...p} value={idle} onChange={setIdle} scale={60} min={0} unit={t.podForm.minutes} />}
        </Field>
        <Toggle label={t.podForm.idleStop} hint={t.podForm.idleStopHint} checked={autoStop} onChange={setAutoStop} />
        {autoStop && (
          <Field label={t.podForm.after} error={errors.idleStopSec}>
            {(p) => (
              <NumberInput
                {...p}
                value={stopAfter}
                onChange={setStopAfter}
                scale={60}
                min={1}
                unit={t.podForm.minutes}
              />
            )}
          </Field>
        )}
      </Section>
    </Form>
  );
}
