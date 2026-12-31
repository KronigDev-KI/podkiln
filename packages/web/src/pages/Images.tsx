import { Dialog } from '@base-ui/react/dialog';
import { useQueryClient } from '@tanstack/react-query';
import { Plus, Trash2, X } from 'lucide-react';
import { useState } from 'react';
import { useI18n } from '../i18n/index.tsx';
import { api } from '../lib/api.ts';
import { refresh, useImages } from '../lib/data.ts';
import type { Build, Image } from '../lib/types.ts';
import { ImageDialog } from '../ui/ImageDialog.tsx';
import { Button, Confirm, Empty, IconButton, Loaded } from '../ui/kit.tsx';
import { LogView } from '../ui/LogView.tsx';
import { Page } from '../ui/Shell.tsx';
import { useToast } from '../ui/toast.tsx';

export function Images() {
  const { t, f } = useI18n();
  const m = t.images;
  const client = useQueryClient();
  const toast = useToast();
  const images = useImages();
  const [adding, setAdding] = useState(false);
  const [gone, setGone] = useState<Image | null>(null);
  const [shown, setShown] = useState<Build | null>(null);
  const { data } = images;
  const users = (x: Image) => [...new Set([...x.pods, ...x.templates].map((u) => u.name))].join(', ');
  const remove = async (path: string) => {
    try {
      await api.remove(path);
    } catch (e) {
      toast.error(e);
    }
    await refresh(client, ['images']);
  };
  const add = (
    <Button icon={Plus} kind="primary" onClick={() => setAdding(true)} aria-label={m.add}>
      {m.add}
    </Button>
  );

  return (
    <Page title={t.nav.images} actions={add}>
      <Loaded query={images}>
        {data && (
          <>
            <p className="lead">{m.lead}</p>
            {data.builds.length > 0 && (
              <section className="loads" aria-label={m.builds}>
                <h2>{m.builds}</h2>
                <ul className="list flat">
                  {data.builds.map((b) => (
                    <li key={b.id}>
                      <div className="g">
                        <h3>{b.image}</h3>
                        <small>
                          <span className={b.state === 'failed' ? 'bad' : ''}>{m.state[b.state]}</span>
                          <span>{f.dateTime(b.startedAt)}</span>
                          {b.source ? <code>{b.source}</code> : <span>{m.fromFiles}</span>}
                        </small>
                      </div>
                      <Button small onClick={() => setShown(b)} aria-label={`${m.log}: ${b.image}`}>
                        {m.log}
                      </Button>
                      <IconButton
                        icon={X}
                        label={`${b.state === 'running' ? t.common.cancel : t.common.remove}: ${b.image}`}
                        onClick={() => void remove(`/admin/images/builds/${b.id}`)}
                      />
                    </li>
                  ))}
                </ul>
              </section>
            )}
            {data.images.length === 0 ? (
              data.builds.length === 0 && (
                <Empty title={m.empty} lead={m.emptyLead}>
                  {add}
                </Empty>
              )
            ) : (
              <ul className="list flat" aria-label={t.nav.images}>
                {data.images.map((x) => (
                  <li key={x.name}>
                    <div className="g">
                      <h3>{x.name}</h3>
                      <small>
                        <span>{users(x) ? m.usedBy(users(x)) : m.unused}</span>
                      </small>
                    </div>
                    <span className="size">{f.bytes(x.sizeBytes)}</span>
                    <IconButton
                      icon={Trash2}
                      label={`${t.common.delete}: ${x.name}`}
                      onClick={() => (users(x) ? toast.error(m.inUse(users(x))) : setGone(x))}
                    />
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </Loaded>
      {adding && <ImageDialog onClose={() => setAdding(false)} onBuild={setShown} />}
      {shown && <BuildLog build={shown} onClose={() => setShown(null)} />}
      <Confirm
        open={gone !== null}
        title={m.deleteTitle(gone?.name ?? '')}
        text={m.deleteText}
        action={t.common.delete}
        onClose={() => setGone(null)}
        onConfirm={() => remove(`/admin/images?${new URLSearchParams({ image: gone?.name ?? '' })}`)}
      />
    </Page>
  );
}

function BuildLog({ build, onClose }: { build: Build; onClose(): void }) {
  const { t } = useI18n();
  const m = t.images;
  const { data } = useImages();
  const { state, error } = data?.builds.find((b) => b.id === build.id) ?? build;
  return (
    <Dialog.Root open onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Backdrop className="veil" />
        <Dialog.Popup className="dlg broad">
          <header>
            <div>
              <Dialog.Title>{m.logTitle(build.image)}</Dialog.Title>
              <Dialog.Description className={state === 'failed' ? 'bad' : ''}>
                {m.state[state]}
                {error && `: ${error}`}
              </Dialog.Description>
            </div>
          </header>
          <div className="lines">
            <LogView path={`/admin/images/builds/${build.id}/log`} live={false} empty={m.noLog} ended={m.logEnded} />
          </div>
          <footer>
            <span className="g" />
            <Button onClick={onClose}>{t.common.close}</Button>
          </footer>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
