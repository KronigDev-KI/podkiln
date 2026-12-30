import { Dialog } from '@base-ui/react/dialog';
import { useQueryClient } from '@tanstack/react-query';
import { Download } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { useI18n } from '../i18n/index.tsx';
import { api, errorText } from '../lib/api.ts';
import { apiFile, type ExportedApp } from '../lib/api-file.ts';
import { refresh, useApps, usePods } from '../lib/data.ts';
import type { OpenApi } from '../lib/openapi.ts';
import { fileName, saveFile } from '../lib/save.ts';
import { Button, Field, Select, Toggle } from './kit.tsx';

const guides = { en: () => import('../wiki/en.ts'), de: () => import('../wiki/de.ts') };

/** Saves the whole description as one file, for another person or an AI. */
export function ApiFileDialog({
  doc,
  words,
  onClose,
}: {
  doc: OpenApi;
  words(text?: string): string;
  onClose(): void;
}) {
  const { t, f, lang } = useI18n();
  const x = t.reference.file;
  const client = useQueryClient();
  const apps = useApps();
  const pods = usePods();
  const [appId, setAppId] = useState('');
  const [withAccess, setWithAccess] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const app = apps.data?.find((a) => a.id === appId);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(undefined);
    try {
      const date = f.day(new Date());
      const files = (await guides[lang]()).default;
      const guide = Object.entries(files).find(([path]) => path.endsWith('/api.md'))?.[1] ?? '';
      let only: ExportedApp | undefined;
      if (app) {
        only = { app, pods: (pods.data ?? []).filter((p) => app.podIds.includes(p.id)) };
        if (withAccess) {
          const { path } = await api.get<{ path: string }>(`/admin/apps/${app.id}/endpoint`);
          const input = { name: x.keyName(app.name), scope: 'app', appId: app.id };
          const { key } = await api.post<{ key: string }>('/admin/keys', input);
          only.access = { address: `${location.origin}${path}`, key };
          await refresh(client, ['keys']);
        }
      }
      const text = apiFile({ doc, guide, origin: location.origin, date, t, words, ...(only && { only }) });
      saveFile(`podkiln-api${app ? `-${fileName(app.name)}` : ''}.md`, text, 'text/markdown');
      onClose();
    } catch (e) {
      setError(errorText(e, t));
      setBusy(false);
    }
  };

  return (
    <Dialog.Root open onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Backdrop className="veil" />
        <Dialog.Popup className="dlg">
          <form noValidate onSubmit={submit}>
            <header>
              <div>
                <Dialog.Title>{x.dialog}</Dialog.Title>
                <Dialog.Description>{x.dialogLead}</Dialog.Description>
              </div>
            </header>
            <div className="body">
              <Field label={x.scope} hint={app ? x.scopeApp : x.scopeAll}>
                {(p) => (
                  <Select
                    {...p}
                    options={{ '': x.all, ...Object.fromEntries((apps.data ?? []).map((a) => [a.id, a.name])) }}
                    value={appId}
                    onChange={(e) => setAppId(e.target.value)}
                  />
                )}
              </Field>
              {app && <Toggle label={x.access} hint={x.accessHint} checked={withAccess} onChange={setWithAccess} />}
            </div>
            <footer>
              <p className="bad" role="alert">
                {error}
              </p>
              <Button onClick={onClose}>{t.common.cancel}</Button>
              <Button type="submit" kind="primary" icon={Download} busy={busy} disabled={!apps.data || !pods.data}>
                {x.save}
              </Button>
            </footer>
          </form>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
