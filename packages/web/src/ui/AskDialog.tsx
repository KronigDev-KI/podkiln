import { Dialog } from '@base-ui/react/dialog';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useI18n } from '../i18n/index.tsx';
import { ApiError, api } from '../lib/api.ts';
import { type PodView, refresh, useApps, usePodViews, useRequests } from '../lib/data.ts';
import { Button, Glyph, useStateNote } from './kit.tsx';
import { type Ask, useAppState } from './state.tsx';
import { useToast } from './toast.tsx';

type Part = { key: string; mb: number; color?: string; kind?: string };
const Bar = ({ parts }: { parts: Part[] }) => (
  <span className="bar" aria-hidden="true">
    {parts.map(({ key, mb, color, kind }) => (
      <i key={key} className={kind ?? ''} style={{ flex: `${Math.max(0, mb)} 0 0`, background: color }} />
    ))}
  </span>
);

/** "X needs memory, choose what stops". Works on live data, so it follows whatever changes meanwhile. */
export function AskDialog({ ask }: { ask: Ask }) {
  const { t, f } = useI18n();
  const client = useQueryClient();
  const toast = useToast();
  const note = useStateNote();
  const { setAsk, setLeaving } = useAppState();
  const { list, host } = usePodViews();
  const { data: apps } = useApps();
  const { data: requests, dataUpdatedAt } = useRequests();
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set(ask.proposal));
  const [busy, setBusy] = useState(false);
  const opened = useRef(Date.now());
  const confirm = useRef<HTMLButtonElement>(null);

  const pod = list.find((p) => p.id === ask.podId);
  const running = useMemo(
    () =>
      list.filter((p): p is PodView & { live: NonNullable<PodView['live']> } => p.live !== null && p.id !== ask.podId),
    [list, ask.podId],
  );
  // Only what runs can be stopped; a pod that is stopping already frees its memory by itself.
  const stop = useMemo(
    () => new Set(running.filter((p) => chosen.has(p.id) && p.state === 'ready').map((p) => p.id)),
    [running, chosen],
  );
  useEffect(() => {
    setLeaving(stop);
    return () => setLeaving(new Set());
  }, [stop, setLeaving]);

  // Started, cancelled or expired somewhere else.
  const state = requests?.find((r) => r.id === ask.requestId)?.state;
  const over = !busy && dataUpdatedAt > opened.current && state !== 'needs_confirmation';
  const goesOn = pod && ['queued', 'starting', 'ready'].includes(pod.state);
  useEffect(() => {
    if (!over) return;
    if (!goesOn) toast.info(t.ask.over);
    setAsk(null);
  }, [over, goesOn, setAsk, toast, t]);

  if (!pod || !host) return null;
  const { freeMB, totalMB } = host.memory;
  const need = Math.min(pod.need.mb, totalMB);
  const kept = running.filter((p) => !stop.has(p.id));
  const left = freeMB + running.filter((p) => stop.has(p.id)).reduce((sum, p) => sum + p.live.usedMB, 0) - need;
  // The server allows for small differences when everything stops.
  const possible = left >= 0 || (running.length > 0 && kept.length === 0);

  const close = async (decline: boolean) => {
    setAsk(null);
    if (!decline) return;
    await api.post(`/admin/requests/${ask.requestId}/cancel`).catch(() => {});
    await refresh(client);
  };
  const go = async () => {
    setBusy(true);
    try {
      await api.post(`/admin/requests/${ask.requestId}/confirm`, { stop: [...stop] });
      setAsk(null);
    } catch (e) {
      if (e instanceof ApiError && (e.code === 'needs_confirmation' || e.code === 'invalid_input')) {
        if (Array.isArray(e.details.proposal)) setChosen(new Set(e.details.proposal as string[]));
        toast.info(t.ask.changed);
      } else {
        toast.error(e);
        if (e instanceof ApiError && e.code !== 'offline') setAsk(null);
      }
    } finally {
      await refresh(client);
      setBusy(false);
    }
  };

  const app = !ask.manual && apps?.find((a) => a.id === ask.appId);
  return (
    <Dialog.Root open onOpenChange={(open) => !open && void close(ask.manual)}>
      <Dialog.Portal>
        <Dialog.Backdrop className="veil" />
        <Dialog.Popup className="dlg" initialFocus={confirm}>
          <header>
            <Glyph icon={pod.icon} adapter={pod.adapter} color={pod.color} />
            <div>
              <Dialog.Title>{t.ask.title(pod.name, f.gb(need))}</Dialog.Title>
              <Dialog.Description>
                {need > freeMB ? t.ask.lead(f.gb(freeMB), f.gb(need - freeMB)) : t.ask.enough}
              </Dialog.Description>
              {app && <p>{t.ask.by(app.name)}</p>}
            </div>
          </header>
          <div className="cmp">
            <span>{t.ask.now}</span>
            <Bar
              parts={[
                ...running.map((p) => ({
                  key: p.id,
                  mb: p.live.usedMB,
                  color: p.color,
                  kind: stop.has(p.id) ? 'go' : '',
                })),
                { key: 'free', mb: freeMB, kind: 'fr' },
              ]}
            />
            <span>{t.ask.after}</span>
            <Bar
              parts={[
                ...kept.map((p) => ({ key: p.id, mb: p.live.usedMB, color: p.color })),
                { key: 'new', mb: need, color: pod.color, kind: 'new' },
                { key: 'free', mb: left, kind: 'fr' },
              ]}
            />
          </div>
          <div className="ch">
            {running.map((p) => {
              const lost = stop.has(p.id) && p.status === 'busy';
              return (
                <label key={p.id}>
                  <input
                    type="checkbox"
                    checked={stop.has(p.id)}
                    disabled={p.state !== 'ready'}
                    onChange={(e) => {
                      const next = new Set(chosen);
                      if (e.target.checked) next.add(p.id);
                      else next.delete(p.id);
                      setChosen(next);
                    }}
                  />
                  <Glyph icon={p.icon} adapter={p.adapter} color={p.color} />
                  <span>
                    <b>{p.name}</b>
                    <small className={lost ? 'bad' : ''}>
                      {[lost ? t.ask.cuts : (note(p) ?? t.state[p.status]), p.protected && t.ask.protected]
                        .filter(Boolean)
                        .join(', ')}
                    </small>
                  </span>
                  <em>{f.gb(p.live.usedMB)}</em>
                </label>
              );
            })}
          </div>
          <footer>
            <p className={possible ? '' : 'bad'} role="status">
              {possible ? t.ask.leaves(f.gb(Math.max(0, left))) : t.ask.short(f.gb(-left))}
            </p>
            <Button onClick={() => void close(true)}>{ask.manual ? t.common.cancel : t.ask.decline}</Button>
            <button
              ref={confirm}
              type="button"
              className="b pri"
              disabled={!possible || busy}
              aria-busy={busy || undefined}
              onClick={go}
            >
              {stop.size > 0 ? t.ask.confirm : t.ask.start}
            </button>
          </footer>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
