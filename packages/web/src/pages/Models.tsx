import { useQueryClient } from '@tanstack/react-query';
import { FolderSearch, Plus, Trash2, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useI18n } from '../i18n/index.tsx';
import { api } from '../lib/api.ts';
import { refresh, useModels } from '../lib/data.ts';
import { duration } from '../lib/format.ts';
import type { Download, Model, ModelOverview } from '../lib/types.ts';
import { DownloadDialog } from '../ui/DownloadDialog.tsx';
import { Button, Confirm, Empty, IconButton, Loaded } from '../ui/kit.tsx';
import { Page } from '../ui/Shell.tsx';
import { useToast } from '../ui/toast.tsx';

export function Models() {
  const { t, f } = useI18n();
  const m = t.models;
  const client = useQueryClient();
  const toast = useToast();
  const models = useModels();
  const [adding, setAdding] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [gone, setGone] = useState<Model | null>(null);
  const { data } = models;

  // Files copied in by hand appear without a click. If this fails, the list is still right as far as it goes.
  useEffect(() => {
    api
      .post<ModelOverview>('/admin/models/scan')
      .then((seen) => client.setQueryData(['models'], seen))
      .catch(() => {});
  }, [client]);

  const scan = async () => {
    setScanning(true);
    try {
      const seen = await api.post<ModelOverview>('/admin/models/scan');
      client.setQueryData(['models'], seen);
      toast.info(m.scanned(seen.models.filter((x) => !x.missing).length));
    } catch (e) {
      toast.error(e);
    }
    setScanning(false);
  };

  return (
    <Page
      title={t.nav.models}
      actions={
        <>
          <Button icon={FolderSearch} busy={scanning} onClick={() => void scan()} aria-label={m.scan}>
            {m.scan}
          </Button>
          <Button icon={Plus} kind="primary" onClick={() => setAdding(true)} aria-label={m.add}>
            {m.add}
          </Button>
        </>
      }
    >
      <Loaded query={models}>
        {data && (
          <>
            <p className="lead">
              {m.lead}
              {data.space && ` ${m.space(f.bytes(data.space.freeBytes), f.bytes(data.space.totalBytes))}`}
            </p>
            {data.downloads.length > 0 && (
              <section className="loads" aria-label={m.downloads}>
                <h2>{m.downloads}</h2>
                <ul className="list">
                  {data.downloads.map((d) => (
                    <DownloadRow key={d.id} download={d} />
                  ))}
                </ul>
              </section>
            )}
            {data.models.length === 0 ? (
              data.downloads.length === 0 && (
                <Empty title={m.empty} lead={m.emptyLead}>
                  <Button icon={Plus} kind="primary" onClick={() => setAdding(true)}>
                    {m.add}
                  </Button>
                </Empty>
              )
            ) : (
              <ul className="list flat" aria-label={t.nav.models}>
                {data.models.map((x) => (
                  <li key={x.id}>
                    <div className="g">
                      <h3>{x.name}</h3>
                      <small>
                        <code>{x.path}</code>
                        {x.missing && <span className="bad">{m.missing}</span>}
                        {x.pods.length > 0 && <span>{m.usedBy(x.pods.map((p) => p.name).join(', '))}</span>}
                      </small>
                    </div>
                    <span className="size">{f.bytes(x.sizeBytes)}</span>
                    <IconButton
                      icon={Trash2}
                      label={`${t.common.delete}: ${x.name}`}
                      onClick={() =>
                        x.pods.length ? toast.error(m.inUse(x.pods.map((p) => p.name).join(', '))) : setGone(x)
                      }
                    />
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </Loaded>
      {adding && <DownloadDialog freeBytes={data?.space?.freeBytes ?? null} onClose={() => setAdding(false)} />}
      <Confirm
        open={gone !== null}
        title={m.deleteTitle(gone?.name ?? '')}
        text={m.deleteText(f.bytes(gone?.sizeBytes))}
        action={t.common.delete}
        onClose={() => setGone(null)}
        onConfirm={async () => {
          try {
            await api.remove(`/admin/models/${gone?.id}`);
          } catch (e) {
            toast.error(e);
          }
          await refresh(client, ['models']);
        }}
      />
    </Page>
  );
}

function DownloadRow({ download: d }: { download: Download }) {
  const { t, f } = useI18n();
  const m = t.models;
  const client = useQueryClient();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const act = async (action: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await action();
    } catch (e) {
      toast.error(e);
    }
    await refresh(client, ['models']);
    setBusy(false);
  };
  const part = d.totalBytes ? Math.min(1, d.receivedBytes / d.totalBytes) : null;
  const left = d.totalBytes && d.bytesPerSec ? (d.totalBytes - d.receivedBytes) / d.bytesPerSec : null;
  const amount = d.totalBytes
    ? m.amount(f.bytes(d.receivedBytes), f.bytes(d.totalBytes))
    : f.bytes(d.receivedBytes || null);
  return (
    <li className="load">
      <div className="g">
        <h3>{d.name}</h3>
        <div
          className={`track ${d.state}`}
          role="progressbar"
          aria-label={d.name}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={part === null ? undefined : Math.floor(part * 100)}
        >
          <i style={{ transform: `scaleX(${part ?? 0})` }} />
        </div>
        <small>
          {d.state === 'failed' ? (
            <span className="bad" role="alert">
              {(t.errors as Record<string, string>)[d.error ?? ''] ?? t.errors.internal}
            </span>
          ) : (
            <span>{m.state[d.state]}</span>
          )}
          <span>{amount}</span>
          {d.state === 'running' && Boolean(d.bytesPerSec) && <span>{f.bytes(d.bytesPerSec)}/s</span>}
          {d.state === 'running' && left !== null && <span>{m.left(duration(left, t))}</span>}
        </small>
      </div>
      {d.state === 'failed' && (
        <Button busy={busy} onClick={() => void act(() => api.post(`/admin/downloads/${d.id}/retry`))}>
          {t.common.retry}
        </Button>
      )}
      <IconButton
        icon={X}
        label={`${t.common.cancel}: ${d.name}`}
        disabled={busy}
        onClick={() => void act(() => api.remove(`/admin/downloads/${d.id}`))}
      />
    </li>
  );
}
