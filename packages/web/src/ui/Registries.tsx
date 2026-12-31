import { Dialog } from '@base-ui/react/dialog';
import { RegistryInput } from '@podkiln/shared';
import { useQueryClient } from '@tanstack/react-query';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { useI18n } from '../i18n/index.tsx';
import { api, errorText } from '../lib/api.ts';
import { refresh, useRegistries } from '../lib/data.ts';
import type { Registry } from '../lib/types.ts';
import { type Errors, validate } from '../lib/validate.ts';
import { Section } from './Form.tsx';
import { Button, Confirm, Field, IconButton, Loaded } from './kit.tsx';
import { useToast } from './toast.tsx';

/** Sign-ins for private images, as a part of the settings. */
export function Registries() {
  const { t } = useI18n();
  const r = t.settings.registries;
  const client = useQueryClient();
  const toast = useToast();
  const registries = useRegistries();
  const [editing, setEditing] = useState<Registry | 'new' | null>(null);
  const [gone, setGone] = useState<Registry | null>(null);
  return (
    <Section title={r.title} lead={r.lead}>
      <Loaded query={registries}>
        {registries.data?.length === 0 && <p className="empty">{r.none}</p>}
        <ul className="list tight">
          {registries.data?.map((x) => (
            <li key={x.id}>
              <div className="g">
                <h3>{x.host}</h3>
                <small>{x.username}</small>
              </div>
              <IconButton icon={Pencil} label={`${r.edit}: ${x.host}`} onClick={() => setEditing(x)} />
              <IconButton icon={Trash2} label={`${t.common.delete}: ${x.host}`} onClick={() => setGone(x)} />
            </li>
          ))}
        </ul>
      </Loaded>
      <Button icon={Plus} onClick={() => setEditing('new')}>
        {r.add}
      </Button>
      {editing && <SignIn {...(editing !== 'new' && { registry: editing })} onClose={() => setEditing(null)} />}
      <Confirm
        open={gone !== null}
        title={r.deleteTitle(gone?.host ?? '')}
        text={r.deleteText}
        action={t.common.delete}
        onClose={() => setGone(null)}
        onConfirm={async () => {
          try {
            await api.remove(`/admin/registries/${gone?.id}`);
          } catch (e) {
            toast.error(e);
          }
          await refresh(client, ['registries']);
        }}
      />
    </Section>
  );
}

function SignIn({ registry, onClose }: { registry?: Registry; onClose(): void }) {
  const { t } = useI18n();
  const r = t.settings.registries;
  const client = useQueryClient();
  const [host, setHost] = useState(registry?.host ?? 'ghcr.io');
  const [username, setUsername] = useState(registry?.username ?? '');
  const [password, setPassword] = useState('');
  const [errors, setErrors] = useState<Errors>({});
  const [failed, setFailed] = useState<string>();
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setFailed(undefined);
    // Left empty, a new sign-in lacks its password, and an old one keeps it.
    const input = { host, username, ...((password || !registry) && { password }) };
    const checked = validate(RegistryInput, input, t);
    if ('errors' in checked) return setErrors(checked.errors);
    setErrors({});
    setBusy(true);
    try {
      if (registry) await api.put(`/admin/registries/${registry.id}`, checked.data);
      else await api.post('/admin/registries', checked.data);
      await refresh(client, ['registries']);
      onClose();
    } catch (e) {
      setFailed(errorText(e, t));
      setBusy(false);
    }
  };

  return (
    <Dialog.Root open onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Backdrop className="veil" />
        <Dialog.Popup className="dlg narrow">
          <form noValidate onSubmit={submit}>
            <header>
              <div>
                <Dialog.Title>{registry ? r.edit : r.add}</Dialog.Title>
              </div>
            </header>
            <div className="body">
              <Field label={r.host} hint={r.hostHint} error={errors.host}>
                {(p) => (
                  <input
                    {...p}
                    type="text"
                    className="mono"
                    autoComplete="off"
                    autoCapitalize="off"
                    spellCheck={false}
                    value={host}
                    onChange={(e) => setHost(e.target.value)}
                  />
                )}
              </Field>
              <Field label={r.user} error={errors.username}>
                {(p) => (
                  <input
                    {...p}
                    type="text"
                    autoComplete="off"
                    autoCapitalize="off"
                    spellCheck={false}
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                  />
                )}
              </Field>
              <Field label={r.password} hint={registry ? r.passwordKept : r.passwordHint} error={errors.password}>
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
              {failed && (
                <p className="bad" role="alert">
                  {failed}
                </p>
              )}
            </div>
            <footer>
              <span className="g" />
              <Button onClick={onClose}>{t.common.cancel}</Button>
              <Button type="submit" kind="primary" busy={busy}>
                {t.common.save}
              </Button>
            </footer>
          </form>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
