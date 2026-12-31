import type { IncomingMessage } from 'node:http';
import { PodkilnError, type Policy } from '@podkiln/shared';
import type { LivePod } from '../coordinator/coordinator.ts';
import type { Kiln } from '../kiln.ts';

/** If the request comes from inside a pod, that pod works until the returned function is called. */
export function beginCaller(kiln: Kiln, req: IncomingMessage): () => void {
  const caller = kiln.coordinator.podAt(req.socket.remoteAddress);
  return caller ? kiln.activity.begin(caller) : () => {};
}

/** Starts a pod and waits for it, up to the hold time. Then it says what is in the way. */
export async function wakeAndWait(
  { coordinator, pods, settings }: Kiln,
  input: { podId: string; appId?: string; policy: Policy },
  gone?: AbortSignal,
  onRequest?: (requestId: string) => void,
): Promise<LivePod> {
  const { holdSec } = await settings.get();
  const r = await coordinator.request({ ...input, origin: 'wake' });
  onRequest?.(r.id);
  const timeout = AbortSignal.timeout(holdSec * 1000);
  try {
    return await coordinator.waitReady(r.id, gone ? AbortSignal.any([gone, timeout]) : timeout);
  } catch (e) {
    if (!timeout.aborted) throw e;
    const { state } = await coordinator.get(r.id);
    const { freeMB } = await coordinator.memory();
    const details = { needMB: (await pods.get(input.podId)).need.mb, freeMB };
    if (state === 'starting')
      throw new PodkilnError('pod_starting', 'The pod is still loading; try again shortly', details);
    if (r.state === 'needs_confirmation')
      throw new PodkilnError('awaiting_confirmation', 'The owner has to agree to stop other pods first', details);
    throw new PodkilnError('memory_busy', 'Other pods are using the memory right now', details);
  }
}

/** What a visitor sees while the pod is not there: how far it is, or why it does not start. */
export type Waiting = 'starting' | 'waiting' | 'asking';
type Visit = { requestId: string | null; error: PodkilnError | null };

/**
 * Starts pods whose page is opened. The page asks again every few seconds, and
 * all of that is one start: neither a new question to the owner each time nor
 * one per visitor.
 */
export class Visits {
  readonly #kiln: Kiln;
  readonly #open = new Map<string, Visit>();
  constructor(kiln: Kiln) {
    this.#kiln = kiln;
  }

  /** Throws the reason once if the start did not work out. The visit after that tries again. */
  async next(podId: string): Promise<Waiting> {
    const visit = this.#open.get(podId) ?? this.#begin(podId);
    if (visit.error) {
      this.#open.delete(podId);
      throw visit.error;
    }
    const state = visit.requestId && (await this.#kiln.coordinator.get(visit.requestId)).state;
    if (state === 'needs_confirmation') return 'asking';
    return state === 'waiting' ? 'waiting' : 'starting';
  }

  #begin(podId: string): Visit {
    const visit: Visit = { requestId: null, error: null };
    this.#open.set(podId, visit);
    void (async () => {
      const { policy } = await this.#kiln.settings.get();
      await wakeAndWait(this.#kiln, { podId, policy }, undefined, (id) => {
        visit.requestId = id;
      });
      this.#open.delete(podId);
    })().catch((e) => {
      // A large pod may load for longer than anybody is held. It goes on, and so does the page.
      if (e instanceof PodkilnError && e.code === 'pod_starting') return this.#open.delete(podId);
      if (!(e instanceof PodkilnError)) console.error('a visit could not start the pod:', e);
      visit.error = e instanceof PodkilnError ? e : new PodkilnError('internal', 'Something went wrong');
      // Nobody may be looking any more. Whoever comes later wants a new try, not an old error.
      setTimeout(() => {
        if (this.#open.get(podId) === visit) this.#open.delete(podId);
      }, 30_000).unref();
    });
    return visit;
  }
}
