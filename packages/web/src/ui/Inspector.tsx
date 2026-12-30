import { Menu } from '@base-ui/react/menu';
import { Tabs } from '@base-ui/react/tabs';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowUpRight, Ellipsis, Pencil, RefreshCw, Trash2, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useI18n } from '../i18n/index.tsx';
import { api, request } from '../lib/api.ts';
import { type PodView, refresh, usePodViews, useTemplates } from '../lib/data.ts';
import { duration } from '../lib/format.ts';
import { sseLines } from '../lib/stream.ts';
import { ButtonLink, Confirm, Glyph, IconButton, State, useStateNote } from './kit.tsx';
import { PodAction } from './PodTable.tsx';
import { useAppState } from './state.tsx';
import { useToast } from './toast.tsx';

/** Pod ports speak what the dashboard speaks: compose.https.yml puts both behind HTTPS. */
export const podUrl = (port: number) => `${location.protocol}//${location.hostname}:${port}/`;

export function Inspector({ podId }: { podId: string }) {
  const { t } = useI18n();
  const client = useQueryClient();
  const toast = useToast();
  const { select, pulls } = useAppState();
  const { list, isPending } = usePodViews();
  const [asking, setAsking] = useState(false);
  const note = useStateNote();
  const pod = list.find((p) => p.id === podId);
  useEffect(() => {
    if (!pod && !isPending) select(null);
  }, [pod, isPending, select]);
  const panel = useRef<HTMLElement>(null);
  const there = pod !== undefined;
  // Tells screen readers what opened, and gives the focus back afterwards.
  useEffect(() => {
    if (!there) return;
    const before = document.activeElement;
    panel.current?.focus({ preventScroll: true });
    return () => {
      if (before instanceof HTMLElement && (!document.activeElement || document.activeElement === document.body))
        before.focus({ preventScroll: true });
    };
  }, [there]);
  if (!pod) return null;

  const stopped = pod.status === 'off' || pod.status === 'error';
  const words = note(pod, pulls[pod.id]);
  const refreshTemplate = async () => {
    try {
      await api.post(`/admin/pods/${pod.id}/update-from-template`);
      toast.info(t.pods.refreshed);
    } catch (e) {
      toast.error(e);
    }
    await refresh(client);
  };
  const remove = async () => {
    try {
      await api.remove(`/admin/pods/${pod.id}`);
      select(null);
    } catch (e) {
      toast.error(e);
    }
    await refresh(client);
  };

  return (
    <aside className="insp" aria-label={pod.name} ref={panel} tabIndex={-1}>
      <header>
        <Glyph icon={pod.icon} adapter={pod.adapter} color={pod.color} />
        <div>
          <h2>{pod.name}</h2>
          <State pod={pod} />
        </div>
        <Menu.Root>
          <Menu.Trigger render={<IconButton icon={Ellipsis} label={t.common.actions} />} />
          <Menu.Portal>
            <Menu.Positioner align="end" sideOffset={6} className="pos">
              <Menu.Popup className="menu">
                <Menu.Item disabled={!stopped || !pod.templateId} onClick={refreshTemplate}>
                  <RefreshCw className="ic" aria-hidden />
                  {t.pods.refresh}
                </Menu.Item>
                <Menu.Item disabled={!stopped} onClick={() => setAsking(true)} className="bad">
                  <Trash2 className="ic" aria-hidden />
                  {t.common.delete}
                </Menu.Item>
              </Menu.Popup>
            </Menu.Positioner>
          </Menu.Portal>
        </Menu.Root>
        <IconButton icon={X} label={t.common.close} onClick={() => select(null)} />
      </header>
      {words && <p className={`words ${pod.status === 'error' ? 'bad' : ''}`}>{words}</p>}
      <Tabs.Root defaultValue="details" className="tabbed">
        <Tabs.List className="tabs">
          <Tabs.Tab value="details">{t.pods.details}</Tabs.Tab>
          <Tabs.Tab value="logs">{t.pods.logs}</Tabs.Tab>
          <Tabs.Tab value="env">{t.pods.env}</Tabs.Tab>
        </Tabs.List>
        <Tabs.Panel value="details" className="ib">
          <Details pod={pod} />
        </Tabs.Panel>
        <Tabs.Panel value="logs" className="ib">
          <Logs pod={pod} />
        </Tabs.Panel>
        <Tabs.Panel value="env" className="ib">
          <Env pod={pod} />
        </Tabs.Panel>
      </Tabs.Root>
      <footer>
        <PodAction pod={pod} />
        <ButtonLink href={`/pods/${pod.id}`} icon={Pencil}>
          {t.common.edit}
        </ButtonLink>
        {pod.port !== null && pod.state === 'ready' && (
          <a className="b" href={podUrl(pod.port)} target="_blank" rel="noreferrer">
            <ArrowUpRight className="ic" aria-hidden />
            <span>{t.common.open}</span>
          </a>
        )}
      </footer>
      <Confirm
        open={asking}
        title={t.pods.deleteTitle(pod.name)}
        text={t.pods.deleteText}
        action={t.common.delete}
        onClose={() => setAsking(false)}
        onConfirm={remove}
      />
    </aside>
  );
}

function Details({ pod }: { pod: PodView }) {
  const { t, f } = useI18n();
  const { data: templates } = useTemplates();
  const { data: stats } = useQuery({
    queryKey: ['stats', pod.id],
    queryFn: () => api.get<{ cpuPct: number; memMB: number }>(`/admin/pods/${pod.id}/stats`),
    enabled: pod.state === 'ready',
    refetchInterval: 4000,
  });
  const up = pod.live && pod.startedAt && pod.state === 'ready';
  const rows: [string, React.ReactNode][] = [
    [t.pods.need, `${f.gb(pod.need.mb)}, ${t.pods.source[pod.need.source]}`],
    ...(up && pod.startedAt
      ? ([
          [t.pods.uptime, duration((Date.now() - Date.parse(pod.startedAt)) / 1000, t)],
          [t.pods.cpu, stats ? `${f.num(stats.cpuPct)} %` : '–'],
        ] as [string, string][])
      : []),
    ...pod.models.map((m): [string, string] => [t.templateForm.role[m.role], m.name]),
    ...pod.volumes.map((v): [string, React.ReactNode] => [
      t.podForm.volume,
      <span key="v">
        {v.name} <code>{v.container}</code>
      </span>,
    ]),
    [t.pods.apps, pod.appNames.join(', ') || t.common.none],
    [t.pods.template, templates?.find((x) => x.id === pod.templateId)?.name ?? '–'],
    [t.pods.image, <code key="i">{pod.image}</code>],
    ...(pod.port === null ? [] : ([[t.pods.port, <code key="p">{pod.port}</code>]] as [string, React.ReactNode][])),
    [t.pods.protected, pod.protected ? t.pods.yes : t.pods.no],
  ];
  return (
    <dl className="dl">
      {rows.map(([k, v], i) => (
        <div key={`${k} ${i}`}>
          <dt>{k}</dt>
          <dd>{v}</dd>
        </div>
      ))}
    </dl>
  );
}

function Env({ pod }: { pod: PodView }) {
  const { t } = useI18n();
  if (pod.env.length === 0) return <p className="empty">{t.pods.noEnv}</p>;
  return (
    <dl className="dl">
      {pod.env.map((e) => (
        <div key={e.name}>
          <dt>
            <code>{e.name}</code>
          </dt>
          <dd>{e.kind === 'secret' ? e.set ? t.pods.secretSet : t.pods.secretEmpty : <code>{e.value || '–'}</code>}</dd>
        </div>
      ))}
    </dl>
  );
}

const MAX_LINES = 2000;
let lineId = 0;

function Logs({ pod }: { pod: PodView }) {
  const { t } = useI18n();
  const [lines, setLines] = useState<{ id: number; text: string }[]>([]);
  const [state, setState] = useState<'open' | 'ended' | 'failed'>('open');
  const box = useRef<HTMLPreElement>(null);
  const follow = useRef(true);

  // Something runs or is about to, so a log that ends is followed by another one.
  const live = pod.state === 'starting' || pod.state === 'ready' || pod.state === 'stopping';

  useEffect(() => {
    const abort = new AbortController();
    const { signal } = abort;
    let waiting: { id: number; text: string }[] = [];
    let fresh = false;
    // Programs may write thousands of lines at once.
    const flush = setInterval(() => {
      if (waiting.length === 0) return;
      const add = waiting;
      waiting = [];
      // A new connection tells everything again.
      const replace = fresh;
      fresh = false;
      setLines((old) => (replace ? add : [...old, ...add]).slice(-MAX_LINES));
    }, 100);
    (async () => {
      while (!signal.aborted) {
        let result: 'ended' | 'failed' = 'ended';
        let first = true;
        try {
          const res = await request(`/admin/pods/${pod.id}/logs`, { signal });
          setState('open');
          if (res.body)
            for await (const line of sseLines(res.body)) {
              if (first) {
                fresh = true;
                waiting = [];
              }
              first = false;
              waiting.push({ id: lineId++, text: String(line) });
            }
        } catch {
          result = 'failed';
        }
        if (signal.aborted) return;
        if (!live) return setState(result);
        await new Promise((resolve) => setTimeout(resolve, 2000));
      }
    })();
    return () => {
      clearInterval(flush);
      abort.abort();
    };
  }, [pod.id, live]);

  useEffect(() => {
    const scroller = box.current?.parentElement;
    if (scroller && follow.current) scroller.scrollTop = scroller.scrollHeight;
  }, [lines]);
  useEffect(() => {
    const scroller = box.current?.parentElement;
    const onScroll = () => {
      if (scroller) follow.current = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 40;
    };
    scroller?.addEventListener('scroll', onScroll);
    return () => scroller?.removeEventListener('scroll', onScroll);
  }, []);

  return (
    <pre ref={box}>
      {lines.map((l) => (
        <span key={l.id}>{l.text}</span>
      ))}
      {state === 'failed' && <small className="bad">{t.common.failed}</small>}
      {state !== 'failed' && lines.length === 0 && <small>{t.pods.noLogs}</small>}
      {state === 'ended' && lines.length > 0 && <small>{t.pods.logsEnded}</small>}
    </pre>
  );
}
