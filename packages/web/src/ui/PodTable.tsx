import { ArrowUpRight } from 'lucide-react';
import { useState } from 'react';
import { useI18n } from '../i18n/index.tsx';
import type { PodView } from '../lib/data.ts';
import { duration } from '../lib/format.ts';
import { Button, Confirm, Glyph, State, useStateNote } from './kit.tsx';
import { useAppState } from './state.tsx';

/** Pod ports speak what the dashboard speaks: compose.https.yml puts both behind HTTPS. */
const podUrl = (port: number) => `${location.protocol}//${location.hostname}:${port}/`;

/** Leads to the web page of the program: while it runs, and before that if a visit starts it. */
export function OpenPage({ pod, small = false }: { pod: PodView; small?: boolean }) {
  const { t } = useI18n();
  if (pod.port === null || (pod.state !== 'ready' && !pod.wakeOnVisit)) return null;
  const url = podUrl(pod.port);
  return (
    <a
      className={small ? 'b sm' : 'b'}
      href={url}
      title={url}
      target="_blank"
      rel="noreferrer"
      aria-label={`${t.common.open}: ${pod.name}`}
    >
      <ArrowUpRight className="ic" aria-hidden />
      <span>{t.common.open}</span>
    </a>
  );
}

/** The one thing to do with a pod in its current state. */
export function PodAction({ pod, small = false }: { pod: PodView; small?: boolean }) {
  const { t } = useI18n();
  const { start, stop, asking } = useAppState();
  const [sure, setSure] = useState(false);
  if (pod.status === 'off' || pod.status === 'error')
    return (
      <Button
        small={small}
        busy={asking.has(pod.id)}
        onClick={() => start(pod.id)}
        aria-label={`${t.pods.start}: ${pod.name}`}
      >
        {t.pods.start}
      </Button>
    );
  const text = pod.status === 'queued' ? t.pods.withdraw : t.pods.stop;
  return (
    <>
      <Button
        small={small}
        disabled={pod.status === 'stopping'}
        onClick={() => (pod.status === 'busy' ? setSure(true) : stop(pod.id))}
        aria-label={`${text}: ${pod.name}`}
      >
        {text}
      </Button>
      <Confirm
        open={sure}
        title={t.pods.stopTitle(pod.name)}
        text={t.pods.stopText}
        action={t.pods.stop}
        onClose={() => setSure(false)}
        onConfirm={() => stop(pod.id)}
      />
    </>
  );
}

export function PodTable({ pods, totalMB }: { pods: PodView[]; totalMB: number }) {
  const { t, f } = useI18n();
  const { selected, select, pulls } = useAppState();
  const note = useStateNote();
  return (
    <table className="table pods">
      <thead>
        <tr className="tr th">
          <th scope="col">{t.pods.pod}</th>
          <th scope="col">{t.pods.state}</th>
          <th scope="col">{t.pods.memory}</th>
          <th scope="col" className="r">
            {t.pods.uptime}
          </th>
          <th scope="col">
            <span className="vh">{t.common.actions}</span>
          </th>
        </tr>
      </thead>
      <tbody>
        {pods.map((p) => {
          const used = p.live?.usedMB;
          const words = note(p, pulls[p.id]);
          return (
            <tr key={p.id} className={`tr ${selected === p.id ? 'on' : ''} ${p.live ? '' : 'dim'}`}>
              <td>
                <button type="button" className="name" onClick={() => select(selected === p.id ? null : p.id)}>
                  <Glyph icon={p.icon} adapter={p.adapter} color={p.live ? p.color : undefined} />
                  <span>
                    <b>{p.name}</b>
                    {p.appNames.length > 0 && <small>{p.appNames.join(', ')}</small>}
                  </span>
                </button>
              </td>
              <td className="st">
                <State pod={p} />
                {words && (
                  <small className={p.status === 'error' ? 'bad' : ''} title={words}>
                    {words}
                  </small>
                )}
              </td>
              <td className="memc">
                <b>{f.gb(used ?? p.need.mb)}</b>
                <span className="track">
                  <i
                    style={{ transform: `scaleX(${Math.min(1, (used ?? 0) / (totalMB || 1))})`, background: p.color }}
                  />
                </span>
              </td>
              <td className="r up">
                {p.state === 'ready' && p.startedAt ? duration((Date.now() - Date.parse(p.startedAt)) / 1000, t) : ''}
              </td>
              <td className="act">
                <OpenPage pod={p} small />
                <PodAction pod={p} small />
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
