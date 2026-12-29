import { type FormEvent, type ReactNode, useEffect, useState } from 'react';
import { useI18n } from '../i18n/index.tsx';
import { api, errorText } from '../lib/api.ts';
import { Button, Field } from '../ui/kit.tsx';
import { LanguageSwitch, Logo } from '../ui/Shell.tsx';

export function Gate({ title, lead, children }: { title: string; lead?: string; children: ReactNode }) {
  useEffect(() => {
    const before = document.title;
    document.title = `${title} · Podkiln`;
    // The page behind it is still there after signing in again.
    return () => {
      document.title = before;
    };
  }, [title]);
  return (
    <div className="gate">
      <header>
        <span className="brand">
          <Logo />
          <b>Podkiln</b>
        </span>
        <LanguageSwitch />
      </header>
      <main>
        <h1>{title}</h1>
        {lead && <p className="lead">{lead}</p>}
        {children}
      </main>
    </div>
  );
}

function useSubmit(path: string, onDone: () => Promise<unknown>) {
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const send = async (e: FormEvent, body: unknown) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.post(path, body);
      await onDone();
    } catch (e) {
      setError(e);
    }
    setBusy(false);
  };
  return { error, busy, send };
}

export function Login({ onDone }: { onDone(): Promise<unknown> }) {
  const { t } = useI18n();
  const [password, setPassword] = useState('');
  const { error, busy, send } = useSubmit('/auth/login', onDone);
  return (
    <Gate title={t.auth.signIn}>
      <form className="fields" noValidate onSubmit={(e) => send(e, { password })}>
        <Field label={t.auth.password} error={error ? errorText(error, t) : undefined}>
          {(p) => (
            <input
              {...p}
              type="password"
              autoComplete="current-password"
              // biome-ignore lint/a11y/noAutofocus: the only field of the page
              autoFocus
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          )}
        </Field>
        <Button type="submit" kind="primary" busy={busy} disabled={!password}>
          {t.auth.signIn}
        </Button>
      </form>
    </Gate>
  );
}

export function Setup({ onDone }: { onDone(): Promise<unknown> }) {
  const { t } = useI18n();
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const { error, busy, send } = useSubmit('/auth/setup', onDone);
  return (
    <Gate title={t.auth.setupTitle} lead={t.auth.setupLead}>
      <form className="fields" noValidate onSubmit={(e) => send(e, { code: code.trim(), password })}>
        <Field label={t.auth.code} hint={t.auth.codeHint} error={error ? errorText(error, t) : undefined}>
          {(p) => (
            <input
              {...p}
              type="text"
              className="mono"
              autoComplete="one-time-code"
              spellCheck={false}
              value={code}
              onChange={(e) => setCode(e.target.value)}
            />
          )}
        </Field>
        <Field label={t.auth.newPassword} hint={t.auth.passwordHint}>
          {(p) => (
            <input
              {...p}
              type="password"
              autoComplete="new-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          )}
        </Field>
        <Button type="submit" kind="primary" busy={busy} disabled={!code.trim() || password.length < 10}>
          {t.auth.finish}
        </Button>
      </form>
    </Gate>
  );
}
