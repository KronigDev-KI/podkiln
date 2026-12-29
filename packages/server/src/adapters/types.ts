import type { ResolvedPod } from '../runtime/types.ts';

export interface Adapter {
  ready(base: string, pod: ResolvedPod): Promise<boolean>;
  /** Throws when the pod does not answer; callers then treat it as busy. */
  busy(base: string): Promise<boolean>;
  /** Passive requests ask for status. They never start a pod and never count as use. */
  isPassive(method: string, path: string): boolean;
  /** Lets clients that probe the connection first see a sleeping pod as reachable. */
  answerAsleep?(path: string, pod: ResolvedPod): { status: number; body: unknown } | null;
}

const TIMEOUT_MS = 4000;

export async function getJson(url: string): Promise<unknown> {
  const res = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok) throw new Error(`${url} answered ${res.status}`);
  return res.json();
}

export async function statusOf(url: string): Promise<number | null> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS), redirect: 'manual' });
    await res.body?.cancel();
    return res.status;
  } catch {
    return null;
  }
}
