import type { PodkilnEvent, Settings } from '@podkiln/shared';
import { type QueryClient, useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { api } from './api.ts';
import { podColors } from './palette.ts';
import { type Progress, withProgress } from './progress.ts';
import type {
  ApiKey,
  App,
  AuditEntry,
  Host,
  ImageOverview,
  LivePod,
  MetricPoint,
  ModelOverview,
  Pod,
  Range,
  Registry,
  Sample,
  StartRequest,
  Template,
  Volume,
} from './types.ts';

export const usePods = () => useQuery({ queryKey: ['pods'], queryFn: () => api.get<Pod[]>('/admin/pods') });
export const useApps = () => useQuery({ queryKey: ['apps'], queryFn: () => api.get<App[]>('/admin/apps') });
export const useTemplates = () =>
  useQuery({ queryKey: ['templates'], queryFn: () => api.get<Template[]>('/admin/templates') });
export const useVolumes = () => useQuery({ queryKey: ['volumes'], queryFn: () => api.get<Volume[]>('/admin/volumes') });
export const useImages = () =>
  useQuery({ queryKey: ['images'], queryFn: () => api.get<ImageOverview>('/admin/images') });
export const useRegistries = () =>
  useQuery({ queryKey: ['registries'], queryFn: () => api.get<Registry[]>('/admin/registries') });
/** Kept only by events, never asked for. */
const TOLD = { enabled: false, staleTime: Number.POSITIVE_INFINITY };

export function useModels() {
  const query = useQuery({ queryKey: ['models'], queryFn: () => api.get<ModelOverview>('/admin/models') });
  const { data, dataUpdatedAt } = query;
  // On its own: writing it into the list would make an outdated list look fresh.
  const { data: progress } = useQuery<Progress>({ queryKey: ['progress'], queryFn: () => ({}), ...TOLD });
  const merged = useMemo(
    () => (data && progress ? withProgress(data, dataUpdatedAt, progress) : data),
    [data, dataUpdatedAt, progress],
  );
  return { data: merged, error: query.error, isPending: query.isPending, refetch: query.refetch };
}
export const useSettings = () =>
  useQuery({ queryKey: ['settings'], queryFn: () => api.get<Settings>('/admin/settings') });
export const useKeys = () => useQuery({ queryKey: ['keys'], queryFn: () => api.get<ApiKey[]>('/admin/keys') });
export const useRequests = () =>
  useQuery({ queryKey: ['requests'], queryFn: () => api.get<StartRequest[]>('/admin/requests') });
type Fresh = { sample: Sample; at: number };
/**
 * Whether a pod works or rests is not announced, so it is asked for. Samples
 * arrive as events and are kept apart: writing them into this query would
 * restart its interval each time, and it would never ask again.
 */
export function useHost() {
  const client = useQueryClient();
  const { data, dataUpdatedAt, error, isPending, refetch } = useQuery({
    queryKey: ['host'],
    queryFn: () => api.get<Host>('/admin/host'),
    // After signing in everything is loaded anew, which also starts this again.
    refetchInterval: () => client.getQueryData<{ signedIn: boolean }>(['status'])?.signedIn !== false && 3000,
  });
  const { data: fresh } = useQuery<Fresh | null>({
    queryKey: ['sample'],
    queryFn: () => null,
    ...TOLD,
  });
  const merged = useMemo(
    () => (data && fresh && fresh.at > dataUpdatedAt ? { ...data, sample: fresh.sample } : data),
    [data, dataUpdatedAt, fresh],
  );
  return { data: merged, error, isPending, refetch };
}

type Query = { data: unknown; isPending: boolean; error: unknown; refetch: () => unknown };
/** Several queries as one. What was loaded before stays valid when a later refresh fails. */
export function together(...queries: Query[]) {
  const failed = queries.filter((q) => q.error && q.data === undefined);
  return {
    isPending: queries.some((q) => q.isPending),
    error: failed[0]?.error ?? null,
    refetch: () => Promise.all(failed.map((q) => q.refetch())),
  };
}
export const useMetrics = (range: Range) =>
  useQuery({
    queryKey: ['metrics', range],
    queryFn: () => api.get<MetricPoint[]>(`/admin/metrics?range=${range}`),
    refetchInterval: range === '1h' ? 60_000 : 300_000,
  });
const AUDIT_PAGE = 50;
export const useAudit = () =>
  useInfiniteQuery({
    queryKey: ['audit'],
    queryFn: ({ pageParam }) =>
      api.get<AuditEntry[]>(`/admin/audit?limit=${AUDIT_PAGE}${pageParam ? `&before=${pageParam}` : ''}`),
    initialPageParam: 0,
    getNextPageParam: (last) => (last.length < AUDIT_PAGE ? undefined : last.at(-1)?.id),
  });

export type Status = 'busy' | 'idle' | 'queued' | 'starting' | 'stopping' | 'off' | 'error';
export type PodView = Pod & { color: string; status: Status; live: LivePod | null; appNames: string[] };

export function viewPods(pods: Pod[], apps: App[], live: LivePod[]): PodView[] {
  const colors = podColors(pods);
  return pods.map((p) => {
    const own = live.find((l) => l.podId === p.id) ?? null;
    const status: Status =
      p.state === 'stopped' ? 'off' : p.state === 'ready' ? (own?.busy ? 'busy' : 'idle') : p.state;
    return {
      ...p,
      status,
      live: own,
      color: colors[p.id] ?? '#7f9bb8',
      appNames: apps.filter((a) => a.podIds.includes(p.id)).map((a) => a.name),
    };
  });
}

/** Pods with everything known about them right now. */
export function usePodViews() {
  const query = usePods();
  const { data: pods } = query;
  const { data: apps } = useApps();
  const { data: host } = useHost();
  const list = useMemo(() => viewPods(pods ?? [], apps ?? [], host?.memory.pods ?? []), [pods, apps, host]);
  return { list, host, data: pods, error: query.error, isPending: query.isPending, refetch: query.refetch };
}

export const usedMB = ({ memory: m }: Sample) => (m.unified ? m.memTotalMB - m.memAvailableMB : m.gpuUsedMB);
export const machineMB = ({ memory: m }: Sample) => (m.unified ? m.memTotalMB : m.gpuTotalMB);

const LIVE = ['pods', 'host', 'requests', 'audit', 'apps'];
export const refresh = (client: QueryClient, keys = LIVE) =>
  Promise.all(keys.map((key) => client.invalidateQueries({ queryKey: [key] })));

const RETRY_MS = 3000;
/** Without a sign of life for this long, the connection is considered dead. */
const SILENCE_MS = 15_000;

/** Follows the server's events. Returns whether the numbers on screen are current. */
export function useLiveEvents(onPull: (podId: string, percent: number | null) => void): boolean {
  const client = useQueryClient();
  const [live, setLive] = useState(true);

  useEffect(() => {
    let source: EventSource | null = null;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let quiet: ReturnType<typeof setTimeout> | undefined;
    let missed = false;

    const lost = () => {
      source?.close();
      clearTimeout(quiet);
      clearTimeout(retry);
      setLive(false);
      missed = true;
      retry = setTimeout(connect, RETRY_MS);
      // Tells a missing session apart from a missing server.
      void client.invalidateQueries({ queryKey: ['host'] });
    };
    const alive = () => {
      clearTimeout(quiet);
      quiet = setTimeout(lost, SILENCE_MS);
    };
    function connect() {
      const mine = new EventSource('/api/admin/events');
      source = mine;
      source.onerror = lost;
      alive();
      source.onopen = async () => {
        alive();
        // Whatever happened while nobody was listening. Until that is here, the numbers are old.
        if (missed) await client.invalidateQueries();
        if (source !== mine || mine.readyState === EventSource.CLOSED) return;
        missed = false;
        setLive(true);
      };
      source.onmessage = ({ data }) => {
        alive();
        const event = JSON.parse(data) as PodkilnEvent;
        if (event.type === 'metrics') {
          client.setQueryData<Fresh>(['sample'], { sample: event.sample as Sample, at: Date.now() });
        } else if (event.type === 'pull') {
          onPull(event.podId, event.percent);
        } else if (event.type === 'models') {
          void refresh(client, ['models', 'pods']);
        } else if (event.type === 'images') {
          void refresh(client, ['images']);
        } else if (event.type === 'download') {
          const { downloadId, type: _, ...now } = event;
          client.setQueryData<Progress>(['progress'], (old) => ({ ...old, [downloadId]: { ...now, at: Date.now() } }));
        } else {
          if (event.type === 'pod' && event.state !== 'queued') onPull(event.podId, null);
          void refresh(client);
        }
      };
    }
    connect();
    return () => {
      clearTimeout(quiet);
      clearTimeout(retry);
      source?.close();
    };
  }, [client, onPull]);
  return live;
}
