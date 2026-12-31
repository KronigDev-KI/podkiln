import type { IncomingMessage } from 'node:http';
import { PodkilnError, type Policy } from '@podkiln/shared';
import type { LivePod } from '../coordinator/coordinator.ts';
import type { Kiln } from '../kiln.ts';

export const asleep = () => new PodkilnError('pod_asleep', 'The pod is not running');

/** If the request comes from inside a pod, that pod works until the returned function is called. */
export function beginCaller(kiln: Kiln, req: IncomingMessage): () => void {
  const caller = kiln.coordinator.podAt(req.socket.remoteAddress);
  return caller ? kiln.activity.begin(caller) : () => {};
}

/** Starts a pod and waits for it, up to the hold time. Then it says what is in the way. */
export async function wakeAndWait(
  { coordinator, pods, settings }: Kiln,
  input: { podId: string; appId?: string; policy: Policy; actor?: string },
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

/** What a visitor sees while the pod is not there. The page looks again under the id of its visit. */
export type Waiting = { step: 'starting' | 'waiting' | 'asking'; visit: string };
type Visit = { id: string; requestId: string | null };

/** How long a waiting page can still learn why the pod did not start. */
const REASON_MS = 600_000;

/**
 * Starts pods whose page is opened. Only a person who opens it starts
 * something. The waiting page looks again every few seconds, and a page nobody
 * looks at any more must not bring back a pod that was stopped.
 */
export class Visits {
  readonly #kiln: Kiln;
  /** Starts that are going on, by pod. All visitors of a pod share one. */
  readonly #running = new Map<string, Visit>();
  /** Why a start did not work out, by visit. Several pages may be waiting for it. */
  readonly #failed = new Map<string, PodkilnError>();
  constructor(kiln: Kiln) {
    this.#kiln = kiln;
  }

  /** Somebody opens the page. Strangers never stop a pod that is in use. */
  open(podId: string, { stranger }: { stranger: boolean }): Promise<Waiting> {
    return this.#show(this.#running.get(podId) ?? this.#begin(podId, stranger));
  }

  /** A waiting page looks again. Throws the reason if there is nothing left to wait for. */
  async look(podId: string, id: string): Promise<Waiting> {
    const running = this.#running.get(podId);
    if (running) return this.#show(running);
    const error = this.#failed.get(id);
    if (error) throw error;
    // Somebody else may have started it, or it got ready a moment ago.
    const { state } = await this.#kiln.pods.row(podId);
    if (state === 'starting' || state === 'ready') return { step: 'starting', visit: id };
    if (state === 'queued') return { step: 'waiting', visit: id };
    throw asleep();
  }

  async #show({ id, requestId }: Visit): Promise<Waiting> {
    const state = requestId && (await this.#kiln.coordinator.get(requestId)).state;
    const step = state === 'needs_confirmation' ? 'asking' : state === 'waiting' ? 'waiting' : 'starting';
    return { step, visit: id };
  }

  #begin(podId: string, stranger: boolean): Visit {
    const visit: Visit = { id: crypto.randomUUID(), requestId: null };
    this.#running.set(podId, visit);
    this.#start(podId, visit, stranger)
      .catch((e) => {
        if (!(e instanceof PodkilnError)) console.error('a visit could not start the pod:', e);
        this.#failed.set(
          visit.id,
          e instanceof PodkilnError ? e : new PodkilnError('internal', 'Something went wrong'),
        );
        setTimeout(() => this.#failed.delete(visit.id), REASON_MS).unref();
      })
      .finally(() => this.#running.delete(podId));
    return visit;
  }

  async #start(podId: string, visit: Visit, stranger: boolean): Promise<void> {
    const { coordinator, settings } = this.#kiln;
    const { policy } = await settings.get();
    const input = { podId, policy: stranger && policy === 'replace' ? 'rule' : policy, actor: 'visit' } as const;
    try {
      await wakeAndWait(this.#kiln, input, undefined, (id) => {
        visit.requestId = id;
      });
    } catch (e) {
      // A large pod may load for longer than a request is held. The page goes on waiting for the same start.
      if (!(e instanceof PodkilnError) || e.code !== 'pod_starting' || !visit.requestId) throw e;
      await coordinator.waitReady(visit.requestId, new AbortController().signal);
    }
  }
}
