import { Dialog } from '@base-ui/react/dialog';
import { type Policy, Settings as Schema } from '@podkiln/shared';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowUpRight, LogOut, Plus, Trash2 } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { useI18n } from '../i18n/index.tsx';
import { api } from '../lib/api.ts';
import { refresh, useApps, useKeys, useModels, useSettings } from '../lib/data.ts';
import type { ApiKey } from '../lib/types.ts';
import { type Errors, validate } from '../lib/validate.ts';
import { Section, showFirstError } from '../ui/Form.tsx';
import { Button, Confirm, CopyButton, Field, IconButton, Loaded, NumberInput, Select } from '../ui/kit.tsx';
import { Page } from '../ui/Shell.tsx';
import { useToast } from '../ui/toast.tsx';

export function Settings() {
  const { t } = useI18n();
  const settings = useSettings();
  return (
    <Page title={t.nav.settings}>
      <Loaded query={settings}>{settings.data && <General value={settings.data} />}</Loaded>
      <Token />
      <Keys />
      <Account />
    </Page>
  );
}

function General({ value }: { value: Schema }) {
  const { t } = useI18n();
  const s = t.settings;
  const client = useQueryClient();
  const toast = useToast();
  const [draft, setDraft] = useState<Record<keyof Schema, string | number | null>>(value);
  const [errors, setErrors] = useState<Errors>({});
  const [busy, setBusy] = useState(false);
  const set = (key: keyof Schema) => (next: string | number | null) => setDraft((d) => ({ ...d, [key]: next }));
  const minutes = (key: 'holdSec' | 'askExpirySec' | 'apiExpirySec', label: string, hint: string) => (
    <Field label={label} hint={hint} error={errors[key]}>
      {(p) => (
        <NumberInput
          {...p}
          min={0}
          value={draft[key] === null ? null : Number(draft[key]) / 60}
          onChange={(min) => set(key)(min === null ? null : Math.round(min * 60))}
          unit={t.podForm.minutes}
        />
      )}
    </Field>
  );
  const changed = JSON.stringify(draft) !== JSON.stringify(value);

  const save = async (e: FormEvent) => {
    e.preventDefault();
    const checked = validate(Schema, { ...draft, webhookUrl: String(draft.webhookUrl ?? '').trim() || null }, t);
    if ('errors' in checked) {
      setErrors(checked.errors);
      return showFirstError();
    }
    setErrors({});
    setBusy(true);
    try {
      const saved = await api.put<Schema>('/admin/settings', checked.data);
      client.setQueryData(['settings'], saved);
      setDraft(saved);
      toast.info(t.common.saved);
      await refresh(client, ['host']);
    } catch (error) {
      toast.error(error);
    }
    setBusy(false);
  };

  return (
    <form className="form" noValidate onSubmit={save}>
      <Section title={s.memory}>
        <Field label={s.rule} hint={s.ruleHint}>
          {(p) => (
            <Select
              {...p}
              options={
                { rule: t.policy.rule, ask: t.policy.ask, replace: t.policy.replace } satisfies Record<Policy, string>
              }
              value={String(draft.policy)}
              onChange={(e) => set('policy')(e.target.value)}
            />
          )}
        </Field>
        <Field label={s.reserve} hint={s.reserveHint} error={errors.reserveMB}>
          {(p) => (
            <NumberInput
              {...p}
              min={0}
              step={0.5}
              value={draft.reserveMB === null ? null : Number(draft.reserveMB) / 1024}
              onChange={(gb) => set('reserveMB')(gb === null ? null : Math.round(gb * 1024))}
              unit="GB"
            />
          )}
        </Field>
      </Section>
      <Section title={s.timing}>
        {minutes('holdSec', s.hold, s.holdHint)}
        {minutes('askExpirySec', s.ask, s.askHint)}
        {minutes('apiExpirySec', s.api, s.apiHint)}
        <Field label={`${s.webhook} (${t.common.optional})`} hint={s.webhookHint} error={errors.webhookUrl}>
          {(p) => (
            <input
              {...p}
              type="url"
              value={String(draft.webhookUrl ?? '')}
              onChange={(e) => set('webhookUrl')(e.target.value || null)}
            />
          )}
        </Field>
      </Section>
      <footer className="bottom">
        <span className="g" />
        <Button type="submit" kind="primary" busy={busy} disabled={!changed}>
          {t.common.save}
        </Button>
      </footer>
    </form>
  );
}

function Token() {
  const { t } = useI18n();
  const s = t.settings;
  const client = useQueryClient();
  const toast = useToast();
  const { data } = useModels();
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  const store = async (value: string | null) => {
    setBusy(true);
    try {
      await api.put('/admin/models/token', { token: value });
      setToken('');
      toast.info(t.common.saved);
    } catch (e) {
      toast.error(e);
    }
    await refresh(client, ['models']);
    setBusy(false);
  };
  return (
    <Section title={s.hub} lead={s.hubLead}>
      <form
        className="fields"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          if (token.trim()) void store(token.trim());
        }}
      >
        <Field label={`${s.token} (${t.common.optional})`} hint={data?.hasToken ? s.tokenSet : s.tokenHint}>
          {(p) => (
            <input
              {...p}
              type="password"
              autoComplete="off"
              value={token}
              maxLength={500}
              onChange={(e) => setToken(e.target.value)}
            />
          )}
        </Field>
        <div className="row">
          <Button type="submit" busy={busy} disabled={!token.trim()}>
            {t.common.save}
          </Button>
          {data?.hasToken && (
            <Button kind="ghost" disabled={busy} onClick={() => void store(null)}>
              {t.common.remove}
            </Button>
          )}
        </div>
      </form>
    </Section>
  );
}

function Keys() {
  const { t, f } = useI18n();
  const s = t.settings;
  const client = useQueryClient();
  const toast = useToast();
  const keys = useKeys();
  const { data: apps } = useApps();
  const [open, setOpen] = useState(false);
  const [gone, setGone] = useState<ApiKey | null>(null);
  return (
    <Section title={s.keys} lead={s.keysLead}>
      <Loaded query={keys}>
        {keys.data?.length === 0 && <p className="empty">{s.noKeys}</p>}
        <ul className="list tight">
          {keys.data?.map((k) => (
            <li key={k.id}>
              <div className="g">
                <h3>{k.name}</h3>
                <small>
                  <code>{k.prefix}…</code>
                  <span>
                    {k.scope === 'admin' ? s.keyAdmin : s.keyApp(apps?.find((a) => a.id === k.appId)?.name ?? '–')}
                  </span>
                  <span>{k.lastUsedAt ? s.lastUsed(f.dateTime(k.lastUsedAt)) : s.neverUsed}</span>
                </small>
              </div>
              <IconButton icon={Trash2} label={`${t.common.delete} ${k.name}`} onClick={() => setGone(k)} />
            </li>
          ))}
        </ul>
      </Loaded>
      <div className="row">
        <Button icon={Plus} onClick={() => setOpen(true)}>
          {s.newKey}
        </Button>
        <a className="b ghost" href="/api/openapi.json" target="_blank" rel="noreferrer">
          <span>{s.apiDocs}</span>
          <ArrowUpRight className="ic" aria-hidden />
        </a>
      </div>
      {open && <NewKey onClose={() => setOpen(false)} />}
      <Confirm
        open={gone !== null}
        title={s.deleteKeyTitle(gone?.name ?? '')}
        text={s.deleteKeyText}
        action={t.common.delete}
        onClose={() => setGone(null)}
        onConfirm={async () => {
          try {
            await api.remove(`/admin/keys/${gone?.id}`);
          } catch (e) {
            toast.error(e);
          }
          await refresh(client, ['keys']);
        }}
      />
    </Section>
  );
}

function NewKey({ onClose }: { onClose(): void }) {
  const { t } = useI18n();
  const s = t.settings;
  const client = useQueryClient();
  const toast = useToast();
  const { data: apps } = useApps();
  const [name, setName] = useState('');
  const [scope, setScope] = useState('admin');
  const [key, setKey] = useState<string | null>(null);
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const create = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return setError(t.invalid.required);
    setBusy(true);
    try {
      const input = scope === 'admin' ? { name, scope } : { name, scope: 'app', appId: scope };
      setKey((await api.post<{ key: string }>('/admin/keys', input)).key);
      await refresh(client, ['keys']);
    } catch (e) {
      toast.error(e);
    }
    setBusy(false);
  };
  return (
    // A click next to it must not throw away a key that is shown only once.
    <Dialog.Root open onOpenChange={(open) => !open && onClose()} disablePointerDismissal={key !== null}>
      <Dialog.Portal>
        <Dialog.Backdrop className="veil" />
        <Dialog.Popup className="dlg narrow">
          <form noValidate onSubmit={create}>
            <header>
              <div>
                <Dialog.Title>{s.newKey}</Dialog.Title>
                {key && <Dialog.Description>{s.keyCreated}</Dialog.Description>}
              </div>
            </header>
            <div className="body">
              {key ? (
                <div className="row secret">
                  <code className="g">{key}</code>
                  <CopyButton text={key} label={t.common.copy} />
                </div>
              ) : (
                <>
                  <Field label={t.common.name} error={error}>
                    {(p) => (
                      <input {...p} type="text" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
                    )}
                  </Field>
                  <Field label={s.keyScope}>
                    {(p) => (
                      <Select
                        {...p}
                        options={{
                          admin: s.keyAdmin,
                          ...Object.fromEntries((apps ?? []).map((a) => [a.id, s.keyApp(a.name)])),
                        }}
                        value={scope}
                        onChange={(e) => setScope(e.target.value)}
                      />
                    )}
                  </Field>
                </>
              )}
            </div>
            <footer>
              <span className="g" />
              {key ? (
                <Button kind="primary" onClick={onClose}>
                  {s.done}
                </Button>
              ) : (
                <>
                  <Button onClick={onClose}>{t.common.cancel}</Button>
                  <Button type="submit" kind="primary" busy={busy}>
                    {t.common.create}
                  </Button>
                </>
              )}
            </footer>
          </form>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function Account() {
  const { t } = useI18n();
  const s = t.settings;
  const client = useQueryClient();
  const toast = useToast();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const change = async (e: FormEvent) => {
    e.preventDefault();
    if (next.length < 10) return setError(t.auth.passwordHint);
    setError(undefined);
    setBusy(true);
    try {
      await api.post('/auth/password', { current, next });
      setCurrent('');
      setNext('');
      toast.info(s.changed);
    } catch (e) {
      toast.error(e);
    }
    setBusy(false);
  };
  const leave = async () => {
    try {
      await api.post('/auth/logout');
      client.clear();
      await client.invalidateQueries();
      location.assign('/');
    } catch (e) {
      toast.error(e);
    }
  };
  return (
    <Section title={s.account}>
      <form className="fields" noValidate onSubmit={change}>
        <Field label={s.current}>
          {(p) => (
            <input
              {...p}
              type="password"
              autoComplete="current-password"
              value={current}
              onChange={(e) => setCurrent(e.target.value)}
            />
          )}
        </Field>
        <Field label={t.auth.newPassword} hint={t.auth.passwordHint} error={error}>
          {(p) => (
            <input
              {...p}
              type="password"
              autoComplete="new-password"
              value={next}
              onChange={(e) => setNext(e.target.value)}
            />
          )}
        </Field>
        <div className="row">
          <Button type="submit" busy={busy} disabled={!current || !next}>
            {s.changePassword}
          </Button>
          <span className="g" />
          <Button icon={LogOut} kind="ghost" onClick={leave}>
            {t.auth.signOut}
          </Button>
        </div>
      </form>
    </Section>
  );
}
