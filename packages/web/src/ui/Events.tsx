import { MAIN } from '@podkiln/shared';
import { useI18n } from '../i18n/index.tsx';
import { useApps, usePodViews } from '../lib/data.ts';
import type { AuditEntry } from '../lib/types.ts';

export function Events({ entries }: { entries: AuditEntry[] }) {
  const { t, f } = useI18n();
  const { list } = usePodViews();
  const { data: apps } = useApps();
  const what: Record<string, string> = {
    'pod.start': t.activity.started,
    'pod.stop': t.activity.stopped,
    'pod.failed': t.activity.failed,
    'pod.exec': t.activity.command,
  };
  const who = (actor: string) => {
    if (actor === 'user') return t.activity.you;
    if (actor === 'visit') return t.activity.visit;
    const slug = actor.startsWith('app:') ? actor.slice(4) : null;
    return slug ? (apps?.find((a) => a.slug === slug)?.name ?? slug) : t.activity.rule;
  };
  const why = ({ detail }: AuditEntry) => {
    if (detail.madeRoomFor) return t.activity.for(detail.madeRoomFor);
    if (detail.idle) return t.activity.idle;
    if (detail.container && detail.container !== MAIN) return t.activity.inside(detail.container);
    return detail.code ? ((t.errors as Record<string, string>)[detail.code] ?? null) : null;
  };
  return (
    <ol className="events">
      {entries.map((e) => (
        <li key={e.id}>
          <time dateTime={e.at}>{f.time(e.at)}</time>
          <i style={{ background: list.find((p) => p.id === e.podId)?.color ?? '#565c66' }} />
          <span>
            <b>{e.podName ?? '–'}</b> {what[e.action] ?? e.action}
            {why(e) && <small className={e.action === 'pod.failed' ? 'bad' : ''}>{why(e)}</small>}
          </span>
          <small>{who(e.actor)}</small>
        </li>
      ))}
    </ol>
  );
}
