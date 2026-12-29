import { type PointerEvent, useMemo, useState } from 'react';
import { useI18n } from '../i18n/index.tsx';
import { areaPath, type Frame, H, linePath, type Point, W, x, y } from '../lib/chart.ts';
import { machineMB, usedMB, useMetrics } from '../lib/data.ts';
import type { Host, MetricKey, Range } from '../lib/types.ts';

const RANGES: Record<Range, { ms: number; gapMs: number }> = {
  '1h': { ms: 3_600_000, gapMs: 90_000 },
  '24h': { ms: 86_400_000, gapMs: 900_000 },
  '30d': { ms: 30 * 86_400_000, gapMs: 6 * 3_600_000 },
};
type Series = { key: 'gpu' | 'mem' | 'temp' | 'power'; unit: string; now: number | null; max: number; points: Point[] };

export function Metrics({ host }: { host: Host }) {
  const { t, f } = useI18n();
  const [range, setRange] = useState<Range>('1h');
  const [cursor, setCursor] = useState<number | null>(null);
  const { data } = useMetrics(range);
  const { sample } = host;
  const { ms, gapMs } = RANGES[range];

  const { series, frame } = useMemo(() => {
    const to = Date.now();
    const from = to - ms;
    const mem: MetricKey = sample.memory.unified ? 'memUsedMB' : 'gpuUsedMB';
    const make = (
      key: Series['key'],
      field: MetricKey,
      unit: string,
      now: number | null,
      max: number,
      by = 1,
    ): Series => {
      const points = (data ?? [])
        .map((p) => ({ t: Date.parse(p.at), v: p[field] === null ? null : p[field] / by }))
        .filter((p) => p.t >= from);
      points.push({ t: to, v: now });
      return { key, unit, now, max: Math.max(max, ...points.map((p) => p.v ?? 0)), points };
    };
    const { gpu } = sample;
    return {
      frame: { from, to, gapMs },
      series: [
        make('gpu', 'gpuPct', '%', gpu.utilPct, 100),
        make('mem', mem, 'GB', usedMB(sample) / 1024, machineMB(sample) / 1024, 1024),
        make('temp', 'tempC', '°C', gpu.tempC, 100),
        make('power', 'powerW', 'W', gpu.powerW, 140),
      ],
    };
  }, [data, sample, ms, gapMs]);

  const move = (e: PointerEvent) => {
    const box = e.currentTarget.querySelector('.plot')?.getBoundingClientRect();
    if (box) setCursor(Math.max(0, Math.min(1, (e.clientX - box.left) / box.width)));
  };
  const when = (at: number) => (range === '1h' ? f.time(at) : f.dateTime(at));

  return (
    <section className="metrics-box" aria-label={t.metric.title}>
      <fieldset className="seg ranges" aria-label={t.metric.range}>
        {(Object.keys(RANGES) as Range[]).map((r) => (
          <button key={r} type="button" aria-pressed={range === r} onClick={() => setRange(r)}>
            {t.range[r]}
          </button>
        ))}
      </fieldset>
      <div className="metrics">
        {series.map((s) => (
          <Metric
            key={s.key}
            series={s}
            frame={{ ...frame, max: s.max }}
            cursor={cursor}
            when={when}
            onMove={move}
            onLeave={() => setCursor(null)}
          />
        ))}
      </div>
    </section>
  );
}

function Metric({
  series: s,
  frame,
  cursor,
  when,
  onMove,
  onLeave,
}: {
  series: Series;
  frame: Frame;
  cursor: number | null;
  when(at: number): string;
  onMove(e: PointerEvent): void;
  onLeave(): void;
}) {
  const { t, f } = useI18n();
  const paths = useMemo(() => ({ line: linePath(s.points, frame), area: areaPath(s.points, frame) }), [s, frame]);
  const wanted = cursor === null ? frame.to : frame.from + cursor * (frame.to - frame.from);
  const near = s.points.reduce<Point | null>(
    (best, p) => (!best || Math.abs(p.t - wanted) < Math.abs(best.t - wanted) ? p : best),
    null,
  );
  // A moment nobody recorded has no value.
  const point = near && Math.abs(near.t - wanted) <= frame.gapMs ? near : null;
  const left = `${cursor === null || !point ? (cursor ?? 1) * 100 : (x(point.t, frame) / W) * 100}%`;
  return (
    <div className={`metric m-${s.key}`} onPointerMove={onMove} onPointerLeave={onLeave} onPointerCancel={onLeave}>
      <p>
        <span>{t.metric[s.key]}</span>
        {cursor !== null && <small>{when(point?.t ?? wanted)}</small>}
      </p>
      <strong>
        {f.num(cursor === null ? s.now : (point?.v ?? null))}
        <small>{s.unit}</small>
      </strong>
      <div className="plot">
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true">
          <path className="fill" d={paths.area} />
          <path className="ln" d={paths.line} />
        </svg>
        {cursor !== null && <i className="cur" style={{ left }} />}
        {point?.v != null && <i className="pt" style={{ left, top: `${(y(point.v, frame) / H) * 100}%` }} />}
      </div>
    </div>
  );
}
