import { useEffect, useRef, useState } from 'react';
import { useI18n } from '../i18n/index.tsx';
import { allocate, gridFor, largest, type Owner, wanted } from '../lib/cells.ts';
import { machineMB, type PodView } from '../lib/data.ts';
import type { Host } from '../lib/types.ts';
import type { Chip } from '../scene/chip.ts';
import { useAppState } from './state.tsx';

/**
 * How much of a starting pod is loaded. Programs do not say so, but the GPU
 * does: whatever its use has grown by since the pod began to start.
 */
function useLoaded(host: Host): (podId: string, needMB: number) => number {
  const lowest = useRef(new Map<string, number>());
  const used = host.sample.memory.gpuUsedMB;
  const starting = host.memory.pods.filter((p) => p.state === 'starting');
  const all = starting.reduce((sum, p) => sum + p.usedMB, 0);
  for (const id of lowest.current.keys()) if (!starting.some((p) => p.podId === id)) lowest.current.delete(id);
  for (const { podId } of starting) lowest.current.set(podId, Math.min(used, lowest.current.get(podId) ?? used));
  return (podId) => {
    const low = lowest.current.get(podId);
    return low === undefined || all === 0 ? 1 : Math.max(0, Math.min(1, (used - low) / all));
  };
}

export function MemoryChip({ host, pods }: { host: Host; pods: PodView[] }) {
  const { t, f } = useI18n();
  const { select, selected, ask, leaving } = useAppState();
  const box = useRef<HTMLDivElement>(null);
  const chip = useRef<Chip | null>(null);
  const owner = useRef<Owner[]>([]);
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading');
  const loaded = useLoaded(host);
  const { cols, rows, cellGB, count, cells: total } = gridFor(machineMB(host.sample));

  useEffect(() => {
    let gone = false;
    const el = box.current;
    owner.current = [];
    import('../scene/chip.ts')
      .then(({ Chip }) => {
        if (gone || !el) return;
        chip.current = new Chip(el, { cols, rows, cellGB, count, cells: total }, select);
        setState('ready');
      })
      .catch((e) => {
        console.warn('The 3D view is not available:', e);
        if (!gone) setState('failed');
      });
    return () => {
      gone = true;
      chip.current?.destroy();
      chip.current = null;
    };
  }, [cols, rows, cellGB, count, total, select]);

  useEffect(() => {
    if (state !== 'ready') return;
    const cellMB = cellGB * 1024;
    const running = pods.flatMap((p) =>
      p.live ? [{ pod: p, live: p.live, cells: Math.max(1, Math.round(p.live.usedMB / cellMB)) }] : [],
    );
    const inUse = running.reduce((sum, r) => sum + r.cells, 0);
    const reserved = Math.max(0, total - inUse - Math.floor(host.memory.freeMB / cellMB));
    owner.current = allocate(
      owner.current,
      running.map((r) => ({ id: r.pod.id, cells: r.cells })),
      total - reserved,
    );
    const named = new Set(largest(running, (r) => r.live.usedMB).shown.map((r) => r.pod.id));
    const next = ask && pods.find((p) => p.id === ask.podId);
    const stopping = new Set([...leaving, ...running.filter((r) => r.live.state === 'stopping').map((r) => r.pod.id)]);
    chip.current?.update({
      owner: owner.current,
      reserved,
      leaving: stopping,
      want: next ? wanted(owner.current, stopping, Math.ceil(next.need.mb / cellMB)) : new Set(),
      selected,
      pods: Object.fromEntries(
        running.map(({ pod, live, cells }) => [
          pod.id,
          {
            cells,
            color: pod.color,
            name: pod.name,
            named: named.has(pod.id),
            text: live.state === 'ready' ? f.gb(live.usedMB) : t.state[live.state],
            busy: live.busy ? 1 : live.state === 'starting' ? 0.45 : 0,
            progress: live.state === 'starting' ? loaded(pod.id, live.usedMB) : 1,
          },
        ]),
      ),
    });
  });

  return <div className={`chip ${state}`} ref={box} role="img" aria-label={t.memory.chip} />;
}
