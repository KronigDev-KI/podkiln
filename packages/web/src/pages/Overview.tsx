import { Plus } from 'lucide-react';
import { useI18n } from '../i18n/index.tsx';
import { gridFor, largest } from '../lib/cells.ts';
import { machineMB, type PodView, together, useApps, useAudit, useHost, usePodViews } from '../lib/data.ts';
import type { Host } from '../lib/types.ts';
import { AppHead, ModelPicker } from '../ui/AppCard.tsx';
import { Events } from '../ui/Events.tsx';
import { Button, ButtonLink, Empty, Loaded } from '../ui/kit.tsx';
import { MemoryChip } from '../ui/MemoryChip.tsx';
import { Metrics } from '../ui/Metrics.tsx';
import { PodTable } from '../ui/PodTable.tsx';
import { Page } from '../ui/Shell.tsx';
import { useAppState } from '../ui/state.tsx';

function Hero({ host, pods }: { host: Host; pods: PodView[] }) {
  const { t, f } = useI18n();
  const { totalMB, freeMB } = host.memory;
  const running = pods.filter((p) => p.live);
  const { cellGB } = gridFor(machineMB(host.sample));
  const used = running.reduce((sum, p) => sum + (p.live?.usedMB ?? 0), 0);
  const system = Math.max(0, machineMB(host.sample) - used - freeMB);
  const size = (p: PodView) => p.live?.usedMB ?? 0;
  const { shown, rest } = largest(running, size);
  return (
    <section className="hero" aria-label={t.pods.memory}>
      <MemoryChip host={host} pods={pods} />
      <div className="sum">
        <p className="big">
          {f.num(Math.floor(freeMB / 1024))}
          <small>GB</small>
        </p>
        <p>{t.memory.freeOf(f.num(Math.floor(totalMB / 1024)))}</p>
      </div>
      <ul className="legend">
        {shown.map((p) => (
          <li key={p.id}>
            <i style={{ background: p.color }} />
            <span>{p.name}</span>
            <b>{f.gb(p.live?.usedMB)}</b>
          </li>
        ))}
        {rest.length > 0 && (
          <li>
            <i />
            <span>{t.memory.others(rest.length)}</span>
            <b>{f.gb(rest.reduce((sum, p) => sum + size(p), 0))}</b>
          </li>
        )}
        <li className="sys">
          <i />
          <span>{t.memory.system}</span>
          <b>{f.gb(system)}</b>
        </li>
        {cellGB > 1 && <li>{t.memory.cell(f.num(cellGB))}</li>}
      </ul>
    </section>
  );
}

export function Overview() {
  const { t } = useI18n();
  const { setPalette } = useAppState();
  const pods = usePodViews();
  const hosts = useHost();
  const { data: apps } = useApps();
  const { data: audit } = useAudit();
  const { host, list } = pods;
  const active = list.filter((p) => p.status !== 'off');
  const entries = audit?.pages[0]?.slice(0, 5) ?? [];
  return (
    <Page
      title={t.nav.overview}
      className="p-overview"
      actions={
        <Button icon={Plus} kind="primary" onClick={() => setPalette(true)}>
          {t.pods.startPod}
        </Button>
      }
    >
      <Loaded query={{ ...together(hosts, pods), data: host }}>
        {host && (
          <>
            <Hero host={host} pods={list} />
            <Metrics host={host} />
            <div className="split">
              <section className="block">
                <header>
                  <h2>{t.nav.pods}</h2>
                </header>
                {list.length === 0 ? (
                  <Empty title={t.pods.empty} lead={t.pods.emptyLead}>
                    <ButtonLink href="/pods/new" kind="primary">
                      {t.pods.new}
                    </ButtonLink>
                  </Empty>
                ) : active.length === 0 ? (
                  <p className="empty">{t.pods.emptyRunning}</p>
                ) : (
                  <PodTable pods={active} totalMB={host.memory.totalMB} />
                )}
              </section>
              <section className="block">
                <header>
                  <h2>{t.nav.apps}</h2>
                </header>
                {apps?.length === 0 && (
                  <Empty title={t.apps.empty} lead={t.apps.emptyLead}>
                    <ButtonLink href="/apps/new">{t.apps.new}</ButtonLink>
                  </Empty>
                )}
                <div className="apps">
                  {apps?.map((a) => (
                    <article className="app" key={a.id}>
                      <AppHead app={a} pods={list} />
                      <ModelPicker app={a} pods={list} freeMB={host.memory.freeMB} />
                    </article>
                  ))}
                </div>
              </section>
            </div>
            {entries.length > 0 && (
              <section className="block last">
                <header>
                  <h2>{t.nav.activity}</h2>
                  <ButtonLink href="/activity" kind="ghost" small>
                    {t.activity.all}
                  </ButtonLink>
                </header>
                <Events entries={entries} />
              </section>
            )}
          </>
        )}
      </Loaded>
    </Page>
  );
}
