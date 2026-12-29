import { AppSpec } from '@podkiln/shared';
import { useQueryClient } from '@tanstack/react-query';
import { Plus, RotateCw, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useLocation } from 'wouter';
import { useI18n } from '../i18n/index.tsx';
import { api } from '../lib/api.ts';
import { type PodView, refresh, useApps, usePodViews } from '../lib/data.ts';
import type { App } from '../lib/types.ts';
import { type Errors, validate } from '../lib/validate.ts';
import { Form, Section, showFirstError } from '../ui/Form.tsx';
import { Button, ButtonLink, Confirm, CopyButton, Empty, Field, Glyph, Loaded, Select, Toggle } from '../ui/kit.tsx';
import { Page } from '../ui/Shell.tsx';
import { useToast } from '../ui/toast.tsx';
import { useEndpoint } from './Apps.tsx';

export const slugOf = (name: string) =>
  name
    .toLowerCase()
    .replace(/ä/g, 'ae')
    .replace(/ö/g, 'oe')
    .replace(/ü/g, 'ue')
    .replace(/ß/g, 'ss')
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .slice(0, 40)
    .replace(/^-+|-+$/g, '');

export function AppPage({ id }: { id?: string }) {
  const { t } = useI18n();
  const apps = useApps();
  const pods = usePodViews();
  const app = apps.data?.find((a) => a.id === id);
  return (
    <Page title={id ? t.apps.edit : t.apps.new}>
      <Loaded query={{ isPending: apps.isPending || pods.isPending, error: apps.error ?? pods.error }}>
        {id && !app ? (
          <Empty title={t.errors.app_not_found} lead={t.common.notFound}>
            <ButtonLink href="/apps">{t.nav.apps}</ButtonLink>
          </Empty>
        ) : (
          <AppForm key={id} app={app} pods={pods.list} />
        )}
      </Loaded>
    </Page>
  );
}

function AppForm({ app, pods }: { app: App | undefined; pods: PodView[] }) {
  const { t, f } = useI18n();
  const client = useQueryClient();
  const toast = useToast();
  const [, navigate] = useLocation();
  const [name, setName] = useState(app?.name ?? '');
  const [ownSlug, setSlug] = useState(app?.slug ?? null);
  const slug = ownSlug ?? slugOf(name);
  const [podIds, setPodIds] = useState(app?.podIds ?? []);
  const [first, setFirst] = useState(app?.defaultPodId ?? null);
  const [policy, setPolicy] = useState(app?.policy ?? null);
  const [wake, setWake] = useState(app?.wakeOnRequest ?? true);
  const [errors, setErrors] = useState<Errors>({});
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  const chosen = pods.filter((p) => podIds.includes(p.id));
  const defaultPodId = chosen.some((p) => p.id === first) ? first : (chosen[0]?.id ?? null);

  const save = async () => {
    const spec = {
      name,
      slug,
      policy,
      wakeOnRequest: wake,
      podIds: chosen.map((p) => p.id),
      defaultPodId,
    };
    const checked = validate(AppSpec, spec, t);
    if ('errors' in checked) {
      setErrors(checked.errors);
      return showFirstError();
    }
    setErrors({});
    setBusy(true);
    try {
      await (app ? api.put(`/admin/apps/${app.id}`, checked.data) : api.post('/admin/apps', checked.data));
      await refresh(client);
      toast.info(t.common.saved);
      navigate('/apps');
    } catch (e) {
      toast.error(e);
      setBusy(false);
    }
  };

  return (
    <Form
      back="/apps"
      busy={busy}
      errors={errors}
      submit={app ? t.common.save : t.common.create}
      onSubmit={() => void save()}
      extra={
        app && (
          <Button icon={Trash2} kind="ghost" onClick={() => setAsking(true)}>
            {t.common.delete}
          </Button>
        )
      }
    >
      <Section title={t.templateForm.general}>
        <Field label={t.common.name} error={errors.name}>
          {(p) => <input {...p} type="text" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />}
        </Field>
        <Field label={t.apps.slug} hint={t.apps.slugHint} error={errors.slug}>
          {(p) => (
            <input
              {...p}
              type="text"
              className="mono"
              value={slug}
              maxLength={40}
              spellCheck={false}
              autoCapitalize="off"
              onChange={(e) => setSlug(e.target.value)}
            />
          )}
        </Field>
      </Section>
      <Section title={t.apps.pods} lead={t.apps.podsHint}>
        {pods.length === 0 && <p className="empty">{t.pods.empty}</p>}
        <div className="ch">
          {pods.map((p) => (
            <label key={p.id}>
              <input
                type="checkbox"
                checked={podIds.includes(p.id)}
                onChange={(e) =>
                  setPodIds(e.target.checked ? [...podIds, p.id] : podIds.filter((other) => other !== p.id))
                }
              />
              <Glyph icon={p.icon} adapter={p.adapter} color={p.color} />
              <span>
                <b>{p.name}</b>
              </span>
              <em>{f.gb(p.need.mb)}</em>
            </label>
          ))}
        </div>
        {app && (
          <div className="row">
            <ButtonLink href={`/pods/new?app=${app.id}`} icon={Plus} small>
              {t.pods.new}
            </ButtonLink>
          </div>
        )}
        {chosen.length > 0 && (
          <Field label={t.apps.default}>
            {(p) => (
              <Select
                {...p}
                options={Object.fromEntries(chosen.map((x) => [x.id, x.name]))}
                value={defaultPodId ?? ''}
                onChange={(e) => setFirst(e.target.value)}
              />
            )}
          </Field>
        )}
      </Section>
      <Section title={t.podForm.behaviour}>
        <Field label={t.apps.rule}>
          {(p) => (
            <Select
              {...p}
              options={t.policy}
              value={policy ?? 'global'}
              onChange={(e) => setPolicy(e.target.value === 'global' ? null : (e.target.value as App['policy']))}
            />
          )}
        </Field>
        <Toggle label={t.apps.wake} hint={t.apps.wakeHint} checked={wake} onChange={setWake} />
      </Section>
      {app && <Address app={app} />}
      {app && (
        <Confirm
          open={asking}
          title={t.apps.deleteTitle(app.name)}
          text={t.apps.deleteText}
          action={t.common.delete}
          onClose={() => setAsking(false)}
          onConfirm={async () => {
            try {
              await api.remove(`/admin/apps/${app.id}`);
              navigate('/apps');
            } catch (e) {
              toast.error(e);
            }
            await refresh(client);
          }}
        />
      )}
    </Form>
  );
}

function Address({ app }: { app: App }) {
  const { t } = useI18n();
  const client = useQueryClient();
  const toast = useToast();
  const [asking, setAsking] = useState(false);
  const { data } = useEndpoint(app.id);
  return (
    <Section title={t.apps.address} lead={t.apps.secretHint}>
      <div className="row">
        <code className="g">{data ? `${location.host}${data.path.slice(0, 7)}••••••••` : '…'}</code>
        <CopyButton text={data && `${location.origin}${data.path}`} label={t.apps.copyAddress} />
        <Button small icon={RotateCw} onClick={() => setAsking(true)}>
          {t.apps.rotate}
        </Button>
      </div>
      <Confirm
        open={asking}
        title={t.apps.rotateTitle}
        text={t.apps.rotateText}
        action={t.apps.rotate}
        onClose={() => setAsking(false)}
        onConfirm={async () => {
          try {
            client.setQueryData(['endpoint', app.id], await api.post(`/admin/apps/${app.id}/endpoint`));
            toast.info(t.apps.rotated);
          } catch (e) {
            toast.error(e);
          }
        }}
      />
    </Section>
  );
}
