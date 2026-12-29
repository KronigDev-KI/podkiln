export type Point = { t: number; v: number | null };
export type Frame = { from: number; to: number; max: number; gapMs: number };
export const W = 300;
export const H = 64;

export const x = (t: number, f: Frame) => ((t - f.from) / Math.max(1, f.to - f.from)) * W;
export const y = (v: number, f: Frame) => H - 2 - (Math.min(v, f.max) / Math.max(1, f.max)) * (H - 6);

/** Runs of known values without a hole between them. */
export function runs(points: Point[], f: Frame): { t: number; v: number }[][] {
  const out: { t: number; v: number }[][] = [];
  let last: Point | null = null;
  for (const p of points) {
    if (p.v === null) {
      last = null;
      continue;
    }
    if (!last || p.t - last.t > f.gapMs) out.push([]);
    out.at(-1)?.push({ t: p.t, v: p.v });
    last = p;
  }
  return out;
}

const draw = (run: { t: number; v: number }[], f: Frame) =>
  run.map((p, i) => `${i ? 'L' : 'M'}${x(p.t, f).toFixed(1)} ${y(p.v, f).toFixed(1)}`).join('');

export const linePath = (points: Point[], f: Frame) =>
  runs(points, f)
    .map((r) => draw(r, f))
    .join('');

export const areaPath = (points: Point[], f: Frame) =>
  runs(points, f)
    .map((r) => `${draw(r, f)}V${H}H${x(r[0]?.t ?? 0, f).toFixed(1)}Z`)
    .join('');
