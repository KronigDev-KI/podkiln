import { Dialog } from '@base-ui/react/dialog';
import { VolumeInput } from '@podkiln/shared';
import { useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { useI18n } from '../i18n/index.tsx';
import { api, errorText } from '../lib/api.ts';
import { refresh } from '../lib/data.ts';
import type { Volume } from '../lib/types.ts';
import { validate } from '../lib/validate.ts';
import { Button, Field } from './kit.tsx';

/** Creates a volume, or renames the given one. */
export function VolumeDialog({
  volume,
  onDone,
  onClose,
}: {
  volume?: Volume;
  onDone?(volume: Volume): void;
  onClose(): void;
}) {
  const { t } = useI18n();
  const client = useQueryClient();
  const [name, setName] = useState(volume?.name ?? '');
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    // It is opened from the form of a pod, which must not be sent with it.
    e.stopPropagation();
    const checked = validate(VolumeInput, { name }, t);
    if ('errors' in checked) return setError(checked.errors.name);
    setError(undefined);
    setBusy(true);
    try {
      const saved = volume
        ? await api.put<Volume>(`/admin/volumes/${volume.id}`, checked.data)
        : await api.post<Volume>('/admin/volumes', checked.data);
      await refresh(client, ['volumes', 'pods']);
      onDone?.(saved);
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
        <Dialog.Popup className="dlg narrow">
          <form noValidate onSubmit={submit}>
            <header>
              <div>
                <Dialog.Title>{volume ? t.volumes.rename : t.volumes.new}</Dialog.Title>
              </div>
            </header>
            <div className="body">
              <Field label={t.common.name} hint={volume ? t.volumes.renameHint : t.volumes.nameHint} error={error}>
                {(p) => (
                  <input
                    {...p}
                    type="text"
                    maxLength={80}
                    autoComplete="off"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                  />
                )}
              </Field>
            </div>
            <footer>
              <span className="g" />
              <Button onClick={onClose}>{t.common.cancel}</Button>
              <Button kind="primary" type="submit" busy={busy}>
                {volume ? t.common.save : t.common.create}
              </Button>
            </footer>
          </form>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
