import { Dialog } from '@base-ui/react/dialog';
import { MODEL_FOLDERS, type RemoteModel } from '@podkiln/shared';
import { useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { useI18n } from '../i18n/index.tsx';
import { api, errorText } from '../lib/api.ts';
import { refresh } from '../lib/data.ts';
import { Button, Field, Select } from './kit.tsx';

/** First an address, then a choice of what was found there. */
export function DownloadDialog({ freeBytes, onClose }: { freeBytes: number | null; onClose(): void }) {
  const { t, f } = useI18n();
  const m = t.models;
  const client = useQueryClient();
  const [address, setAddress] = useState('');
  const [found, setFound] = useState<RemoteModel[] | null>(null);
  const [index, setIndex] = useState(0);
  const [folder, setFolder] = useState('');
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const chosen = found?.[index];
  const tooBig = freeBytes !== null && (chosen?.sizeBytes ?? 0) > freeBytes;

  const choose = (list: RemoteModel[], i: number) => {
    setIndex(i);
    setFolder(list[i]?.folder ?? 'text');
  };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!address.trim()) return setError(t.invalid.required);
    setError(undefined);
    setBusy(true);
    try {
      if (chosen) {
        await api.post('/admin/downloads', { folder, files: chosen.files });
        await refresh(client, ['models']);
        return onClose();
      }
      const list = await api.post<RemoteModel[]>('/admin/models/inspect', { address });
      if (list.length === 0) setError(m.nothing);
      else {
        setFound(list);
        choose(list, 0);
      }
    } catch (e) {
      setError(errorText(e, t));
    }
    setBusy(false);
  };

  return (
    <Dialog.Root open onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Backdrop className="veil" />
        <Dialog.Popup className="dlg">
          <form noValidate onSubmit={submit}>
            <header>
              <div>
                <Dialog.Title>{m.add}</Dialog.Title>
              </div>
            </header>
            <div className="body">
              <Field label={m.address} hint={m.addressHint} error={error}>
                {(p) => (
                  <input
                    {...p}
                    type="text"
                    inputMode="url"
                    className="mono"
                    placeholder="owner/model"
                    autoComplete="off"
                    autoCapitalize="off"
                    spellCheck={false}
                    value={address}
                    onChange={(e) => {
                      setAddress(e.target.value);
                      setFound(null);
                    }}
                  />
                )}
              </Field>
            </div>
            {found && (
              <>
                <fieldset className="ch" aria-label={m.pick}>
                  {found.map((x, i) => (
                    <label key={`${x.files[0]?.url}`}>
                      <input type="radio" name="model" checked={i === index} onChange={() => choose(found, i)} />
                      <span>
                        <b title={x.name}>{x.name}</b>
                        {x.files.length > 1 && <small>{m.parts(x.files.length)}</small>}
                      </span>
                      <em>{f.bytes(x.sizeBytes)}</em>
                    </label>
                  ))}
                </fieldset>
                <div className="body">
                  <Field label={m.folder} hint={m.folderHint}>
                    {(p) => (
                      <Select
                        {...p}
                        options={Object.fromEntries(MODEL_FOLDERS.map((x) => [x, m.folders[x]]))}
                        value={folder}
                        onChange={(e) => setFolder(e.target.value)}
                      />
                    )}
                  </Field>
                </div>
              </>
            )}
            <footer>
              <p className="bad" role="alert">
                {tooBig && t.errors.disk_full}
              </p>
              <Button onClick={onClose}>{t.common.cancel}</Button>
              <Button type="submit" kind="primary" busy={busy} disabled={tooBig}>
                {found ? m.load : t.common.search}
              </Button>
            </footer>
          </form>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
