import {
  BookOpen,
  Boxes,
  Braces,
  Container,
  Ellipsis,
  FileCog,
  HardDrive,
  History,
  House,
  Layers,
  type LucideIcon,
  Package,
  Search,
  Settings2,
  WifiOff,
} from 'lucide-react';
import { type ReactNode, useEffect } from 'react';
import { Link, useLocation } from 'wouter';
import { type Lang, useI18n } from '../i18n/index.tsx';
import { useApps, useHost, usePods, useRequests } from '../lib/data.ts';
import { AskDialog } from './AskDialog.tsx';
import { Inspector } from './Inspector.tsx';
import { Button } from './kit.tsx';
import { Palette } from './Palette.tsx';
import { useAppState } from './state.tsx';

export type PageKey =
  | 'overview'
  | 'apps'
  | 'pods'
  | 'activity'
  | 'templates'
  | 'models'
  | 'volumes'
  | 'images'
  | 'settings'
  | 'wiki'
  | 'reference';
export const PAGES: { key: PageKey; href: string; icon: LucideIcon }[] = [
  { key: 'overview', href: '/', icon: House },
  { key: 'apps', href: '/apps', icon: Layers },
  { key: 'pods', href: '/pods', icon: Container },
  { key: 'activity', href: '/activity', icon: History },
  { key: 'templates', href: '/templates', icon: FileCog },
  { key: 'models', href: '/models', icon: Boxes },
  { key: 'volumes', href: '/volumes', icon: HardDrive },
  { key: 'images', href: '/images', icon: Package },
  { key: 'settings', href: '/settings', icon: Settings2 },
  { key: 'wiki', href: '/wiki', icon: BookOpen },
  { key: 'reference', href: '/reference', icon: Braces },
];

export function Logo() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M3 3h8v8H3zM13 3h8v8h-8zM3 13h8v8H3z" fill="currentColor" />
      <path d="M13 13h8v8h-8z" fill="#ff6a2b" />
    </svg>
  );
}

export function LanguageSwitch() {
  const { lang, setLang, t } = useI18n();
  return (
    <fieldset className="seg" aria-label={t.common.language}>
      {(['de', 'en'] satisfies Lang[]).map((l) => (
        <button key={l} type="button" lang={l} aria-pressed={lang === l} onClick={() => setLang(l)}>
          {l.toUpperCase()}
        </button>
      ))}
    </fieldset>
  );
}

/** Below the sidebar, and on phones, which have none, at the end of the settings. */
export function Version() {
  const { t } = useI18n();
  const { data: host } = useHost();
  return host && <p className="version">{t.common.version(host.version)}</p>;
}

function Side() {
  const { t, f } = useI18n();
  const [at] = useLocation();
  const { setPalette, live } = useAppState();
  const { data: host } = useHost();
  const { data: pods } = usePods();
  const running = pods?.filter((p) => p.state !== 'stopped' && p.state !== 'error').length ?? 0;
  const item = ({ key, href, icon: Icon }: (typeof PAGES)[number]) => {
    const here = href === '/' ? at === '/' : at.startsWith(href);
    return (
      <Link key={key} href={href} className="ni" aria-current={here ? 'page' : undefined}>
        <Icon className="ic" aria-hidden />
        <span>{t.nav[key]}</span>
        {key === 'pods' && running > 0 && <em>{running}</em>}
      </Link>
    );
  };
  const gpu = host?.sample.gpu;
  // Folders often share a disk; the fullest one is the one that matters.
  const free = host?.sample.disks.length ? Math.min(...host.sample.disks.map((d) => d.freeMB)) : null;
  return (
    <aside className="side">
      <Link href="/" className="brand">
        <Logo />
        <b>Podkiln</b>
      </Link>
      <button type="button" className="find" onClick={() => setPalette(true)}>
        <Search className="ic" aria-hidden />
        <span>{t.common.search}</span>
        <kbd>{/Mac|iPhone|iPad/.test(navigator.userAgent) ? '⌘ K' : 'Ctrl K'}</kbd>
      </button>
      <nav aria-label={t.nav.main}>
        {PAGES.slice(0, 4).map(item)}
        <h6>{t.nav.library}</h6>
        {PAGES.slice(4, 9).map(item)}
        <h6>{t.nav.help}</h6>
        {PAGES.slice(9).map(item)}
        <button type="button" className="ni more" onClick={() => setPalette(true)}>
          <Ellipsis className="ic" aria-hidden />
          <span>{t.nav.more}</span>
        </button>
      </nav>
      <div className="host">
        <span className={`state ${live ? 'idle' : 'error'}`}>
          <i />
          {live ? t.common.online : t.common.offline}
        </span>
        <dl>
          <div>
            <dt>GPU</dt>
            <dd>{f.num(gpu?.utilPct)} %</dd>
          </div>
          <div>
            <dt>{t.metric.temp}</dt>
            <dd>{f.num(gpu?.tempC)} °C</dd>
          </div>
          <div>
            <dt>{t.metric.power}</dt>
            <dd>{f.num(gpu?.powerW)} W</dd>
          </div>
          <div>
            <dt>{t.metric.cpu}</dt>
            <dd>{f.num(host?.sample.cpuPct)} %</dd>
          </div>
          <div>
            <dt>{t.metric.disk}</dt>
            <dd>{f.bytes(free === null ? null : free * 1024 ** 2)}</dd>
          </div>
        </dl>
        <Version />
      </div>
    </aside>
  );
}

/** Questions that came from apps, on whatever page the user is. */
function Questions() {
  const { t } = useI18n();
  const { ask, setAsk, asking } = useAppState();
  const { data: requests } = useRequests();
  const { data: pods } = usePods();
  const { data: apps } = useApps();
  const open = requests?.filter(
    (r) =>
      r.state === 'needs_confirmation' &&
      r.id !== ask?.requestId &&
      // Its dialog is about to open.
      !(r.origin === 'manual' && asking.has(r.podId)),
  );
  return open?.map((r) => (
    <div className="notice" role="status" key={r.id}>
      <p>
        {r.origin === 'manual'
          ? t.ask.needsRoom(pods?.find((p) => p.id === r.podId)?.name ?? t.pods.pod)
          : t.ask.waiting(
              apps?.find((a) => a.id === r.appId)?.name ?? t.activity.app,
              pods?.find((p) => p.id === r.podId)?.name ?? t.pods.pod,
            )}
      </p>
      <Button
        small
        kind="primary"
        onClick={() =>
          setAsk({
            requestId: r.id,
            podId: r.podId,
            appId: r.appId,
            manual: r.origin === 'manual',
            proposal: r.proposal,
          })
        }
      >
        {t.ask.decide}
      </Button>
    </div>
  ));
}

export function Shell({ active, children }: { active: boolean; children: ReactNode }) {
  const { t } = useI18n();
  const { live, palette, setPalette, ask, selected, select } = useAppState();
  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        if (!ask) setPalette(!palette);
      } else if (e.key === 'Escape' && !e.defaultPrevented && !document.querySelector('[role=dialog],[role=menu]')) {
        select(null);
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [active, ask, palette, setPalette, select]);
  return (
    <>
      <div className="shell">
        <Side />
        <main>
          {!live && (
            <div className="notice bad" role="status">
              <WifiOff className="ic" aria-hidden />
              <p>{t.common.lost}</p>
            </div>
          )}
          <Questions />
          {children}
          {selected && <Inspector key={selected} podId={selected} />}
        </main>
      </div>
      {ask && <AskDialog key={ask.requestId} ask={ask} />}
      <Palette />
    </>
  );
}

export function Page({
  title,
  actions,
  className = '',
  children,
}: {
  title: string;
  actions?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  useEffect(() => {
    document.title = `${title} · Podkiln`;
  }, [title]);
  return (
    <>
      <header className="top">
        <h1>{title}</h1>
        <span className="g" />
        <LanguageSwitch />
        {actions}
      </header>
      <div className="scroll">
        <div className={`page ${className}`}>{children}</div>
      </div>
    </>
  );
}
