import { PodSpec } from '@podkiln/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useLocation, useSearchParams } from 'wouter';
import { useI18n } from '../i18n/index.tsx';
import { api } from '../lib/api.ts';
import { refresh, usePods, useTemplates } from '../lib/data.ts';
import type { Pod, Template } from '../lib/types.ts';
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
  const pod = pods.data?.find((p) => p.id === id);
  const query = { isPending: pods.isPending || templates.isPending, error: pods.error ?? templates.error };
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
          <PodForm key={id} pod={pod} templates={templates.data ?? []} />
        )}
      </Loaded>
    </Page>
  );
}

function PodForm({ pod, templates }: { pod: Pod | undefined; templates: Template[] }) {
  const { t, f } = useI18n();
  const client = useQueryClient();
  const toast = useToast();
  const [, navigate] = useLocation();
  const [search] = useSearchParams();
  const { select } = useAppState();
  const [name, setName] = useState(pod?.name ?? '');
  const [templateId, setTemplateId] = useState(pod?.templateId ?? search.get('template') ?? templates[0]?.id ?? '');
  const [env, setEnv] = useState(() => (pod?.env ?? []).map(envRow));
  const [envChanged, setEnvChanged] = useState(false);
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
    const models = pod?.models.map((m) => ({ modelId: m.id, role: m.role })) ?? [];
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
        if (envChanged) await api.put(`/admin/pods/${pod.id}/config`, { env: toEnv(env), models });
        await api.patch(`/admin/pods/${pod.id}`, { ...patch, name: checked.data.name });
        toast.info(t.common.saved);
        select(pod.id);
      } else {
        select((await api.post<Pod>('/admin/pods', checked.data)).id);
      }
      await refresh(client);
      navigate('/pods');
    } catch (e) {
      toast.error(e);
      setBusy(false);
    }
  };

  return (
    <Form
      back="/pods"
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
                  if (!manual && next) setGb(Math.round((next.spec.memoryMB / 1024) * 10) / 10);
                }}
              />
            )}
          </Field>
        )}
      </Section>
      <Section title={t.podForm.env} lead={running ? t.pods.stopFirst : t.podForm.envLead}>
        <EnvEditor
          rows={env}
          disabled={running}
          error={errors.env}
          onChange={(rows) => {
            setEnv(rows);
            setEnvChanged(true);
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
                    setEnvChanged(true);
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
              : `${f.gb(template?.spec.memoryMB)}, ${t.pods.source.estimate}`}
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
