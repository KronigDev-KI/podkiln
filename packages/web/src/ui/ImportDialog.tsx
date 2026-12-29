import { Dialog } from '@base-ui/react/dialog';
import type { TemplateExport } from '@podkiln/shared';
import { type ReactNode, useState } from 'react';
import { useI18n } from '../i18n/index.tsx';
import { Button } from './kit.tsx';

/** A template from elsewhere decides what runs on this machine, so it is shown before it is saved. */
export function ImportDialog({
  file,
  onClose,
  onConfirm,
}: {
  file: TemplateExport;
  onClose(): void;
  onConfirm(): Promise<unknown>;
}) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const { spec } = file;
  const f = t.templateForm;
  const lines = (items: string[]): ReactNode =>
    items.length ? items.map((x) => <code key={x}>{x}</code>) : t.common.none;
  const rows: [string, ReactNode][] = [
    [f.image, <code key="i">{spec.image}</code>],
    [f.volumes, lines(spec.volumes.map((v) => `${v.host} → ${v.container}${v.readOnly ? ` (${f.readOnly})` : ''}`))],
    [f.gpu, f.gpus[spec.gpu]],
    [f.ports, spec.ports.map((p) => p.container).join(', ')],
    [f.command, spec.command?.length ? <pre key="c">{spec.command.join(' ')}</pre> : t.common.none],
    [f.env, lines(spec.env.map((e) => (e.value ? `${e.name}=${e.value}` : e.name)))],
  ];
  return (
    <Dialog.Root open onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Backdrop className="veil" />
        <Dialog.Popup className="dlg">
          <header>
            <div>
              <Dialog.Title>{t.templates.importTitle(file.name)}</Dialog.Title>
              <Dialog.Description>{t.templates.importText}</Dialog.Description>
            </div>
          </header>
          <div className="body">
            <dl className="dl facts">
              {rows.map(([k, v]) => (
                <div key={k}>
                  <dt>{k}</dt>
                  <dd>{v}</dd>
                </div>
              ))}
            </dl>
          </div>
          <footer>
            <span className="g" />
            <Button onClick={onClose}>{t.common.cancel}</Button>
            <Button
              kind="primary"
              busy={busy}
              onClick={async () => {
                setBusy(true);
                await onConfirm();
                onClose();
              }}
            >
              {t.templates.import}
            </Button>
          </footer>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
