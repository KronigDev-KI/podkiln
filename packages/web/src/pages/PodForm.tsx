import { type ModelRole, PodSpec } from '@podkiln/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useLocation, useSearchParams } from 'wouter';
import { useI18n } from '../i18n/index.tsx';
import { api } from '../lib/api.ts';
import { refresh, useApps, useModels, usePods, useTemplates } from '../lib/data.ts';
import type { App, Model, Pod, Template } from '../lib/types.ts';
import { type Errors, validate } from '../lib/validate.ts';
import { EnvEditor, envRow, toEnv } from '../ui/EnvEditor.tsx';
import { Form, Section, showFirstError } from '../ui/Form.tsx';
import { Button, ButtonLink, Empty, Field, Loaded, NumberInput, Select, Toggle } from '../ui/kit.tsx';
import { Page } from '../ui/Shell.tsx';
import { useAppState } from '../ui/state.tsx';
import { useToast } from '../ui/toast.tsx';

export function PodPage({ id }: { id?: string }) {
  const { t } = useI18n();
  const pods = usePods();
  const templates = useTemplates();
  const models = useModels();
  const apps = useApps();
  const [search] = useSearchParams();
  const app = id ? undefined : apps.data?.find((a) => a.id === search.get('app'));
  const pod = pods.data?.find((p) => p.id === id);
  const all = [pods, templates, models, apps];
  const query = { isPending: all.some((q) => q.isPending), error: all.find((q) => q.error)?.error ?? null };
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
          <PodForm key={id} pod={pod} app={app} templates={templates.data ?? []} library={models.data?.models ?? []} />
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
}: {
  pod: Pod | undefined;
  /** The new pod is for this app. */
  app: App | undefined;
  templates: Template[];
  library: Model[];
}) {
  const { t, f } = useI18n();
  const client = useQueryClient();
  const toast = useToast();
  const [, navigate] = useLocation();
  const [search] = useSearchParams();
  const { select } = useAppState();
  const [name, setName] = useState(pod?.name ?? '');
  const [templateId, setTemplateId] = useState(pod?.templateId ?? search.get('template') ?? templates[0]?.id ?? '');
  const [env, setEnv] = useState(() => (pod?.env ?? []).map(envRow));
  const [configChanged, setConfigChanged] = useState(false);
  const [models, setModels] = useState(() => (pod?.models ?? []).map((m) => ({ modelId: m.id, role: m.role })));
  const [manual, setManual] = useState(pod ? pod.manualMB !== null : false);
  const template = templates.find((x) => x.id === templateId);
  const [gb, setGb] = useState<number | null>(
    Math.round(((pod?.manualMB ?? pod?.need.mb ?? template?.spec.memoryMB ?? 0) / 1024) * 10) / 10,
  );
  const [guarded, setGuarded] = useState(pod?.protected ?? false);
  const [idleMin, setIdleMin] = useState<number | null>((pod?.idleLimitSec ?? 600) / 60);
  const [stopMin, setStopMin] = useState<number | null>(pod?.idleStopSec ? pod.idleStopSec / 60 : 30);
  const [autoStop, setAutoStop] = useState(Boolean(pod?.idleStopSec));
  const [errors, setErrors] = useState<Errors>({});
  const [busy, setBusy] = useState(false);

  const running = pod !== undefined && pod.state !== 'stopped' && pod.state !== 'error';
  // A pod keeps the roles it was made with, even when its template is gone.
  const roles = [...new Set([...(template?.spec.modelRoles ?? []), ...models.map((m) => m.role)])];
  const files = models.reduce((sum, m) => sum + (library.find((x) => x.id === m.modelId)?.sizeBytes ?? 0), 0);
  // The same estimate the server makes.
  const estimate = (template?.spec.memoryMB ?? 0) + Math.ceil((files * 1.08) / 1024 ** 2);
  const inherited = template?.spec.env.filter((e) => !env.some((own) => own.name === e.name)) ?? [];

  const save = async () => {
    const seconds = (min: number | null) => (min === null ? Number.NaN : Math.round(min * 60));
    const patch = {
      name,
      protected: guarded,
      idleLimitSec: seconds(idleMin),
      idleStopSec: autoStop ? seconds(stopMin) : null,
      manualMB: manual ? (gb === null ? Number.NaN : Math.round(gb * 1024)) : null,
    };
    // The template of an existing pod may be gone; it is not sent then.
    const known = templateId || '00000000-0000-4000-8000-000000000000';
    const checked = validate(PodSpec, { ...patch, templateId: known, env: toEnv(env), models }, t);
    if ('errors' in checked) {
      setErrors(checked.errors);
      return showFirstError();
    }
    setErrors({});
    setBusy(true);
    try {
      if (pod) {
        if (configChanged) await api.put(`/admin/pods/${pod.id}/config`, { env: toEnv(env), models });
        await api.patch(`/admin/pods/${pod.id}`, { ...patch, name: checked.data.name });
        toast.info(t.common.saved);
        select(pod.id);
      } else {
        const made = await api.post<Pod>('/admin/pods', checked.data);
        if (app) {
          const { name, slug, policy, wakeOnRequest, defaultPodId } = app;
          const podIds = [...app.podIds, made.id];
          const spec = { name, slug, policy, wakeOnRequest, podIds, defaultPodId: defaultPodId ?? made.id };
          await api.put(`/admin/apps/${app.id}`, spec);
        } else select(made.id);
      }
      await refresh(client, ['pods', 'host', 'apps', 'audit', 'models']);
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
                  if (!manual && next) setGb(Math.round((next.spec.memoryMB / 1024) * 10) / 10);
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
                    setEnv([...env, envRow({ name: e.name, kind: e.kind, value: e.value ?? '' })]);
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
            {(p) => <NumberInput {...p} value={gb} onChange={setGb} min={0} step={0.5} unit="GB" />}
          </Field>
        ) : (
          <p className="ro">
            {pod
              ? `${f.gb(pod.need.mb)}, ${t.pods.source[pod.need.source]}`
              : `${f.gb(estimate)}, ${t.pods.source.estimate}`}
          </p>
        )}
      </Section>
      <Section title={t.podForm.behaviour}>
        <Toggle label={t.podForm.protected} hint={t.podForm.protectedHint} checked={guarded} onChange={setGuarded} />
        <Field label={t.podForm.idleLimit} hint={t.podForm.idleLimitHint} error={errors.idleLimitSec}>
          {(p) => <NumberInput {...p} value={idleMin} onChange={setIdleMin} min={0} unit={t.podForm.minutes} />}
        </Field>
        <Toggle label={t.podForm.idleStop} hint={t.podForm.idleStopHint} checked={autoStop} onChange={setAutoStop} />
        {autoStop && (
          <Field label={t.podForm.after} error={errors.idleStopSec}>
            {(p) => <NumberInput {...p} value={stopMin} onChange={setStopMin} min={1} unit={t.podForm.minutes} />}
          </Field>
        )}
      </Section>
    </Form>
  );
}
