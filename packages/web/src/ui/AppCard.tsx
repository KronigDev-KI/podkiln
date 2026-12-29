import { Menu } from '@base-ui/react/menu';
import { ChevronsUpDown } from 'lucide-react';
import { useI18n } from '../i18n/index.tsx';
import type { PodView } from '../lib/data.ts';
import type { App } from '../lib/types.ts';
import { Glyph, State } from './kit.tsx';
import { useAppState } from './state.tsx';

export const activePod = (app: App, pods: PodView[]) => pods.find((p) => p.id === app.activePodId);

/** Switches the model behind an app; choosing one starts it. */
export function ModelPicker({ app, pods, freeMB }: { app: App; pods: PodView[]; freeMB: number }) {
  const { t, f } = useI18n();
  const { start } = useAppState();
  const mine = pods.filter((p) => app.podIds.includes(p.id));
  const active = activePod(app, pods);
  if (mine.length === 0) return <p className="empty">{t.apps.noPods}</p>;
  return (
    <Menu.Root>
      <Menu.Trigger className="b wide" aria-label={`${t.apps.model}: ${active?.name ?? t.apps.noModel}`}>
        <span>{active?.name ?? t.apps.noModel}</span>
        {active && <small>{f.gb(active.live?.usedMB ?? active.need.mb)}</small>}
        <ChevronsUpDown className="ic" aria-hidden />
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner sideOffset={5} className="pos">
          <Menu.Popup className="menu models">
            {mine.map((p) => {
              const runs = p.live !== null;
              const gap = p.need.mb - freeMB;
              return (
                <Menu.Item key={p.id} onClick={() => start(p.id, app.id)}>
                  <Glyph icon={p.icon} adapter={p.adapter} color={p.color} />
                  <span>
                    <b>{p.name}</b>
                    <small>{f.gb(p.need.mb)}</small>
                  </span>
                  <em className={runs ? 'ok' : gap > 0 ? 'no' : ''}>
                    {runs ? t.running : gap > 0 ? t.missing(f.gb(gap)) : t.fits}
                  </em>
                </Menu.Item>
              );
            })}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}

export function AppHead({ app, pods }: { app: App; pods: PodView[] }) {
  const active = activePod(app, pods) ?? pods.find((p) => app.podIds.includes(p.id));
  return (
    <header>
      <Glyph icon={active?.icon ?? null} {...(active && { adapter: active.adapter })} />
      <h3>{app.name}</h3>
      <State pod={activePod(app, pods)} />
    </header>
  );
}
