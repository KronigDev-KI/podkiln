import type { Policy } from '@podkiln/shared';

export type Running = {
  podId: string;
  usedMB: number;
  busy: boolean;
  idleSec: number;
  idleLimitSec: number;
  protected: boolean;
  /** The requesting app had this pod selected before, and no other app does. */
  ownPrevious: boolean;
};

export type Plan =
  | { kind: 'start'; stop: string[] }
  | { kind: 'wait'; blockers: string[] }
  | { kind: 'ask'; proposal: string[]; blockers: string[] }
  | { kind: 'impossible' };

export type PlanInput = {
  needMB: number;
  freeMB: number;
  capacityMB: number;
  running: Running[];
  policy: Policy;
  /** Started by hand in the web interface: always ask before stopping anything. */
  manual: boolean;
};

export function planStart(input: PlanInput): Plan {
  if (input.needMB > input.capacityMB) return { kind: 'impossible' };
  const missing = input.needMB - input.freeMB;
  if (missing <= 0) return { kind: 'start', stop: [] };

  const blockers = input.running.map((p) => p.podId);
  const asks = input.manual || input.policy === 'ask';
  const mayStop = (p: Running): boolean => {
    if (p.protected) return input.manual;
    if (asks || input.policy === 'replace') return true;
    return !p.busy && (p.ownPrevious || p.idleSec >= p.idleLimitSec);
  };

  const stop = cheapestSet(input.running.filter(mayStop), missing);
  if (!stop) return { kind: 'wait', blockers };
  return asks ? { kind: 'ask', proposal: stop, blockers } : { kind: 'start', stop };
}

/** More candidates than this never matter in practice, and keep the search small. */
const MAX_CANDIDATES = 14;

/**
 * Smallest harm first: fewest protected pods, fewest busy ones, fewest pods in
 * total, then the set whose most recently used pod has been idle the longest.
 */
function cheapestSet(candidates: Running[], missingMB: number): string[] | null {
  const pods = candidates
    .filter((p) => p.usedMB > 0)
    .sort((a, b) => b.usedMB - a.usedMB)
    .slice(0, MAX_CANDIDATES);
  let best: { cost: number[]; ids: string[] } | null = null;
  for (let mask = 1; mask < 1 << pods.length; mask++) {
    const set = pods.filter((_, i) => mask & (1 << i));
    if (set.reduce((sum, p) => sum + p.usedMB, 0) < missingMB) continue;
    const cost = [
      set.filter((p) => p.protected).length,
      set.filter((p) => p.busy).length,
      set.length,
      -Math.min(...set.map((p) => p.idleSec)),
    ];
    if (!best || compare(cost, best.cost) < 0) best = { cost, ids: set.map((p) => p.podId) };
  }
  return best?.ids ?? null;
}

function compare(a: number[], b: number[]): number {
  for (let i = 0; i < a.length; i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}
