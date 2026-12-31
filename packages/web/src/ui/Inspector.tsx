import { Menu } from '@base-ui/react/menu';
import { Tabs } from '@base-ui/react/tabs';
import { MAIN } from '@podkiln/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Ellipsis, Pencil, RefreshCw, Trash2, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useI18n } from '../i18n/index.tsx';
import { api } from '../lib/api.ts';
import { type PodView, refresh, usePodViews, useTemplates } from '../lib/data.ts';
import { duration } from '../lib/format.ts';
import { Console } from './Console.tsx';
import { ButtonLink, Confirm, Glyph, IconButton, Select, State, useStateNote } from './kit.tsx';
import { LogView } from './LogView.tsx';
import { OpenPage, PodAction } from './PodTable.tsx';
import { useAppState } from './state.tsx';
import { useToast } from './toast.tsx';

export function Inspector({ podId }: { podId: string }) {
  const { t } = useI18n();
  const client = useQueryClient();
  const toast = useToast();
  const { select, pulls } = useAppState();
  const { list, isPending } = usePodViews();
  const [asking, setAsking] = useState(false);
  const [tab, setTab] = useState('details');
  const [container, setContainer] = useState(MAIN);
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
  const beside = pod.template.sidecars.map((c) => c.name);
  // Another template may have taken it away meanwhile.
  const chosen = beside.includes(container) ? container : MAIN;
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
      <Tabs.Root value={tab} onValueChange={setTab} className="tabbed">
        <Tabs.List className="tabs">
          <Tabs.Tab value="details">{t.pods.details}</Tabs.Tab>
          <Tabs.Tab value="logs">{t.pods.logs}</Tabs.Tab>
          <Tabs.Tab value="console">{t.pods.console}</Tabs.Tab>
          <Tabs.Tab value="env">{t.pods.env}</Tabs.Tab>
        </Tabs.List>
        {beside.length > 0 && (tab === 'logs' || tab === 'console') && (
          <div className="which">
            <Select
              aria-label={t.pods.container}
              options={{ [MAIN]: t.pods.program, ...Object.fromEntries(beside.map((name) => [name, name])) }}
              value={chosen}
              onChange={(e) => setContainer(e.target.value)}
            />
          </div>
        )}
        <Tabs.Panel value="details" className="ib">
          <Details pod={pod} />
        </Tabs.Panel>
        <Tabs.Panel value="logs" className="ib">
          <LogView
            key={chosen}
            path={`/admin/pods/${pod.id}/logs?container=${chosen}`}
            live={pod.state === 'starting' || pod.state === 'ready' || pod.state === 'stopping'}
            empty={t.pods.noLogs}
            ended={t.pods.logsEnded}
          />
        </Tabs.Panel>
        {/* What was written there stays while somebody looks at the log. */}
        <Tabs.Panel value="console" className="ib console" keepMounted>
          <Console pod={pod} container={chosen} />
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
        <OpenPage pod={pod} />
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
        {v.name}{' '}
        <code>
          {v.sidecar && `${v.sidecar}: `}
          {v.container}
        </code>
      </span>,
    ]),
    [t.pods.apps, pod.appNames.join(', ') || t.common.none],
    [t.pods.template, templates?.find((x) => x.id === pod.templateId)?.name ?? '–'],
    [t.pods.image, <code key="i">{pod.image}</code>],
    ...pod.template.sidecars.map((c): [string, React.ReactNode] => [
      `${t.pods.container} ${c.name}`,
      <code key={c.name}>{c.image}</code>,
    ]),
    ...(pod.port === null ? [] : ([[t.pods.port, <code key="p">{pod.port}</code>]] as [string, React.ReactNode][])),
    [t.pods.protected, pod.protected ? t.pods.yes : t.pods.no],
    ...(pod.port === null
      ? []
      : ([
          [t.podForm.wakeOnVisit, pod.wakeOnVisit ? t.pods.yes : t.pods.no],
          [t.podForm.openAccess, pod.openAccess ? t.pods.yes : t.pods.no],
        ] as [string, string][])),
    [t.podForm.autoStart, pod.autoStart ? t.pods.yes : t.pods.no],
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
