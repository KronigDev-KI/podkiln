import { useQueryClient } from '@tanstack/react-query';
import { createContext, type ReactNode, useCallback, useContext, useMemo, useRef, useState } from 'react';
import { ApiError, api } from '../lib/api.ts';
import { refresh, useLiveEvents } from '../lib/data.ts';
import { useToast } from './toast.tsx';

export type Ask = { requestId: string; podId: string; appId: string | null; manual: boolean; proposal: string[] };

type Value = {
  /** Whether the numbers on screen are current. */
  live: boolean;
  /** Percent of images that are being downloaded, per pod. */
  pulls: Record<string, number>;
  selected: string | null;
  select(podId: string | null): void;
  ask: Ask | null;
  setAsk(ask: Ask | null): void;
  /** What the open question would stop, so the chip can show it. */
  leaving: ReadonlySet<string>;
  setLeaving(pods: ReadonlySet<string>): void;
  palette: boolean;
  setPalette(open: boolean): void;
  /** Pods whose start was just asked for. */
  asking: ReadonlySet<string>;
  /** Starts a pod, for an app when given; asks when others have to stop. */
  start(podId: string, appId?: string | null): Promise<void>;
  stop(podId: string): Promise<void>;
};

const Context = createContext<Value | null>(null);
const NONE: ReadonlySet<string> = new Set();

export function useAppState() {
  const value = useContext(Context);
  if (!value) throw new Error('AppState is missing');
  return value;
}

export function AppState({ children }: { children: ReactNode }) {
  const client = useQueryClient();
  const toast = useToast();
  const [selected, select] = useState<string | null>(null);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [leaving, setLeaving] = useState(NONE);
  const [asking, setAsking] = useState(NONE);
  const running = useRef(new Set<string>());
  const [palette, setPalette] = useState(false);
  const [pulls, setPulls] = useState<Record<string, number>>({});
  const onPull = useCallback(
    (podId: string, percent: number | null) =>
      setPulls((old) => {
        if (percent === null && !(podId in old)) return old;
        const { [podId]: _, ...rest } = old;
        return percent === null ? rest : { ...rest, [podId]: percent };
      }),
    [],
  );
  const live = useLiveEvents(onPull);

  const start = useCallback(
    async (podId: string, appId: string | null = null) => {
      // A double click is one start.
      if (running.current.has(podId)) return;
      running.current.add(podId);
      setAsking(new Set(running.current));
      try {
        await (appId ? api.post(`/admin/apps/${appId}/activate`, { podId }) : api.post(`/admin/pods/${podId}/start`));
        await refresh(client);
      } catch (e) {
        if (e instanceof ApiError && e.code === 'needs_confirmation') {
          const { requestId, proposal } = e.details as { requestId: string; proposal: string[] };
          setAsk({ requestId, podId, appId, manual: true, proposal });
        } else toast.error(e);
        await refresh(client);
      }
      running.current.delete(podId);
      setAsking(new Set(running.current));
    },
    [client, toast],
  );
  const stop = useCallback(
    async (podId: string) => {
      try {
        await api.post(`/admin/pods/${podId}/stop`);
      } catch (e) {
        toast.error(e);
      }
      await refresh(client);
    },
    [client, toast],
  );

  const value = useMemo(
    () => ({
      live,
      pulls,
      selected,
      select,
      ask,
      setAsk,
      leaving,
      setLeaving,
      palette,
      setPalette,
      asking,
      start,
      stop,
    }),
    [live, pulls, selected, ask, leaving, palette, asking, start, stop],
  );
  return <Context value={value}>{children}</Context>;
}
