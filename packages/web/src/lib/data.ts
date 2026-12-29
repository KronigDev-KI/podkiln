import type { PodkilnEvent, Settings } from '@podkiln/shared';
import { type QueryClient, useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { api } from './api.ts';
import { podColors } from './palette.ts';
import type {
  ApiKey,
  App,
  AuditEntry,
  Host,
  LivePod,
  MetricPoint,
  ModelOverview,
  Pod,
  Range,
  Sample,
  StartRequest,
  Template,
} from './types.ts';

export const usePods = () => useQuery({ queryKey: ['pods'], queryFn: () => api.get<Pod[]>('/admin/pods') });
export const useApps = () => useQuery({ queryKey: ['apps'], queryFn: () => api.get<App[]>('/admin/apps') });
export const useTemplates = () =>
  useQuery({ queryKey: ['templates'], queryFn: () => api.get<Template[]>('/admin/templates') });
export const useModels = () =>
  useQuery({ queryKey: ['models'], queryFn: () => api.get<ModelOverview>('/admin/models') });
export const useSettings = () =>
  useQuery({ queryKey: ['settings'], queryFn: () => api.get<Settings>('/admin/settings') });
export const useKeys = () => useQuery({ queryKey: ['keys'], queryFn: () => api.get<ApiKey[]>('/admin/keys') });
export const useRequests = () =>
  useQuery({ queryKey: ['requests'], queryFn: () => api.get<StartRequest[]>('/admin/requests') });
/** Whether a pod works or rests is not announced, so it is asked for. */
export const useHost = () =>
  useQuery({ queryKey: ['host'], queryFn: () => api.get<Host>('/admin/host'), refetchInterval: 5000 });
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
  const { data: pods, error, isPending } = usePods();
  const { data: apps } = useApps();
  const { data: host } = useHost();
  const list = useMemo(() => viewPods(pods ?? [], apps ?? [], host?.memory.pods ?? []), [pods, apps, host]);
  return { list, error, isPending, host };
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
    let first = true;

    const lost = () => {
      source?.close();
      clearTimeout(quiet);
      clearTimeout(retry);
      setLive(false);
      retry = setTimeout(connect, RETRY_MS);
      // Tells a missing session apart from a missing server.
      void client.invalidateQueries({ queryKey: ['host'] });
    };
    const alive = () => {
      clearTimeout(quiet);
      quiet = setTimeout(lost, SILENCE_MS);
    };
    function connect() {
      source = new EventSource('/api/admin/events');
      source.onerror = lost;
      alive();
      source.onopen = () => {
        setLive(true);
        alive();
        // Whatever happened while nobody was listening.
        if (!first) void client.invalidateQueries();
        first = false;
      };
      source.onmessage = ({ data }) => {
        alive();
        const event = JSON.parse(data) as PodkilnEvent;
        if (event.type === 'metrics') {
          const sample = event.sample as Sample;
          client.setQueryData<Host>(['host'], (old) => old && { ...old, sample });
        } else if (event.type === 'pull') {
          onPull(event.podId, event.percent);
        } else if (event.type === 'models') {
          void refresh(client, ['models', 'pods']);
        } else if (event.type === 'download') {
          const { downloadId, type: _, ...now } = event;
          client.setQueryData<ModelOverview>(
            ['models'],
            (old) =>
              old && { ...old, downloads: old.downloads.map((d) => (d.id === downloadId ? { ...d, ...now } : d)) },
          );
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
