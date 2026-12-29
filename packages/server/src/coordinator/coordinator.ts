import { setTimeout as sleep } from 'node:timers/promises';
import { type ErrorCode, PodkilnError, type PodState, type Policy, type RequestState } from '@podkiln/shared';
import { eq, inArray } from 'drizzle-orm';
import type { Adapter } from '../adapters/index.ts';
import type { Db } from '../db/client.ts';
import { requests } from '../db/schema.ts';
import type { EventBus } from '../events.ts';
import type { HostProbe } from '../host/types.ts';
import { reporter } from '../log.ts';
import { planStart, type Running } from '../planner/evict.ts';
import { capacityMB, freeForPodsMB, type HostMemory } from '../planner/memory.ts';
import type { ResolvedPod, Runtime } from '../runtime/types.ts';
import type { AppService } from '../services/apps.ts';
import type { AuditLog } from '../services/audit.ts';
import type { PodService } from '../services/pods.ts';
import type { SettingsService } from '../services/settings.ts';
import type { Activity } from './activity.ts';

export type LivePod = ResolvedPod & { address: string };
export type StartInput = { podId: string; appId?: string | null; origin: 'manual' | 'api' | 'wake'; policy: Policy };
export type StartRequest = {
  id: string;
  podId: string;
  appId: string | null;
  origin: StartInput['origin'];
  policy: Policy;
  state: RequestState;
  /** Pods that would be stopped to make room. */
  proposal: string[];
  /** Pods that hold memory right now. */
  blockers: string[];
  error: ErrorCode | null;
  expiresAt: Date | null;
};

type OpenRequest = StartRequest & { actor: string; waiters: number; settled: PromiseWithResolvers<void> };
type Live = {
  state: 'starting' | 'ready' | 'stopping';
  pod: ResolvedPod;
  address: string | null;
  /** Memory set aside for the pod, whether it uses it yet or not. */
  claimMB: number;
  abort: AbortController;
  starting: Promise<void> | null;
  stopping: Promise<void> | null;
  worked: boolean;
  peakMB: number;
};

export type CoordinatorDeps = {
  db: Db;
  runtime: Runtime;
  probe: HostProbe;
  pods: PodService;
  apps: AppService;
  settings: SettingsService;
  audit: AuditLog;
  activity: Activity;
  events: EventBus;
  adapterFor: (pod: ResolvedPod) => Adapter;
  now: () => number;
  readyPollMs: number;
  /** Called once per request that needs an answer from the owner. */
  onAsk?: (request: StartRequest) => void;
};

const isOpen = (state: RequestState) => state === 'waiting' || state === 'needs_confirmation' || state === 'starting';
const asPodkilnError = (e: unknown): PodkilnError =>
  e instanceof PodkilnError ? e : new PodkilnError('pod_failed', e instanceof Error ? e.message : String(e));

/**
 * The only place that starts and stops pods. Decisions run one after another,
 * so two requests can never be promised the same memory. The slow parts
 * (pulling, loading, stopping) run outside that queue.
 */
export class Coordinator {
  readonly #d: CoordinatorDeps;
  readonly #live = new Map<string, Live>();
  readonly #open = new Map<string, OpenRequest>();
  #queue: Promise<unknown> = Promise.resolve();
  /** GPU memory in use while no pod was running. */
  #baselineMB: number | null = null;
  #timer: NodeJS.Timeout | null = null;
  #ticking: Promise<void> | null = null;
  #closed = false;

  constructor(deps: CoordinatorDeps) {
    this.#d = deps;
    deps.runtime.onExit((podId, exitCode) => this.#onExit(podId, exitCode));
  }

  /** Brings the database in line with what is really running. */
  async init(): Promise<void> {
    const { db, runtime, pods } = this.#d;
    await db
      .update(requests)
      .set({ state: 'cancelled', updatedAt: new Date() })
      .where(inArray(requests.state, ['waiting', 'needs_confirmation', 'starting']));
    const containers = new Map((await runtime.list()).map((c) => [c.podId, c]));
    for (const row of await pods.list()) {
      const found = containers.get(row.id);
      if (!found?.running) {
        if (row.state !== 'stopped' && row.state !== 'error') await this.#setState(row.id, 'stopped');
        continue;
      }
      const pod = await pods.resolve(row.id);
      const live = this.#addLive(pod, row.need.mb);
      live.address = found.address;
      await this.#setState(row.id, 'starting', { address: found.address, containerId: found.containerId });
      live.starting = this.#finishStart(live).catch((e) => this.#startFailed(live, e));
    }
  }

  start(intervalMs = 5000): void {
    const report = reporter('looking after the pods');
    this.#timer = setInterval(
      () =>
        this.tick().then(
          () => report(null),
          (e) => report(e),
        ),
      intervalMs,
    );
  }

  /** Stops deciding. Pods keep running and are adopted after a restart. */
  async close(): Promise<void> {
    this.#closed = true;
    if (this.#timer) clearInterval(this.#timer);
    await this.#ticking?.catch(() => {});
    await this.#queue.catch(() => {});
    const gone = new PodkilnError('cancelled', 'Podkiln is shutting down');
    const starting = [...this.#live.values()].map((l) => {
      l.abort.abort(gone);
      return l.starting;
    });
    await Promise.allSettled(starting);
    for (const r of this.#open.values()) r.settled.reject(gone);
    this.#open.clear();
  }

  async request(input: StartInput): Promise<StartRequest> {
    const row = await this.#d.pods.row(input.podId);
    const app = input.appId ? await this.#d.apps.get(input.appId) : null;
    if (app) await this.#d.apps.select(app.id, row.id);
    const { apiExpirySec } = await this.#d.settings.get();
    return this.#decide(async () => {
      if (input.origin === 'wake') {
        const same = [...this.#open.values()].find(
          (r) => r.origin === 'wake' && r.podId === row.id && r.appId === (app?.id ?? null),
        );
        if (same) return view(same);
      }
      const expiresAt = input.origin === 'wake' ? null : new Date(this.#d.now() + apiExpirySec * 1000);
      const [saved] = await this.#d.db
        .insert(requests)
        .values({
          podId: row.id,
          appId: app?.id ?? null,
          origin: input.origin,
          policy: input.policy,
          state: 'waiting',
          expiresAt,
        })
        .returning({ id: requests.id });
      const settled = Promise.withResolvers<void>();
      settled.promise.catch(() => {}); // nobody has to be waiting
      const r: OpenRequest = {
        id: saved?.id ?? '',
        podId: row.id,
        appId: app?.id ?? null,
        origin: input.origin,
        policy: input.policy,
        state: 'waiting',
        proposal: [],
        blockers: [],
        error: null,
        expiresAt,
        actor: app ? `app:${app.slug}` : 'user',
        waiters: 0,
        settled,
      };
      this.#open.set(r.id, r);
      try {
        await this.#evaluate(r, null);
      } catch (e) {
        // Told to the caller now, so it must not start by itself later.
        await this.#settle(r, 'failed', asPodkilnError(e).code);
        throw e;
      }
      return view(r);
    });
  }

  async get(requestId: string): Promise<StartRequest> {
    const open = this.#open.get(requestId);
    if (open) return view(open);
    const [row] = await this.#d.db.select().from(requests).where(eq(requests.id, requestId));
    if (!row) throw new PodkilnError('request_not_found', 'No such request', { id: requestId });
    const { createdAt: _c, updatedAt: _u, error, ...rest } = row;
    return { ...rest, error: error as ErrorCode | null };
  }

  listOpen(): StartRequest[] {
    return [...this.#open.values()].map(view);
  }

  /** Agrees to the pods shown. If others would have to go by now, it asks again. */
  async confirm(requestId: string): Promise<StartRequest> {
    return this.#decide(async () => {
      const r = this.#open.get(requestId);
      if (r?.state === 'needs_confirmation') await this.#evaluate(r, r.proposal);
      return r ? view(r) : this.get(requestId);
    });
  }

  async cancel(requestId: string): Promise<void> {
    await this.#decide(async () => {
      const r = this.#open.get(requestId);
      if (r) await this.#settle(r, 'cancelled', 'cancelled');
    });
  }

  async stopPod(podId: string, actor: string): Promise<void> {
    await this.#d.pods.row(podId);
    await this.#decide(async () => {
      for (const r of [...this.#open.values()]) if (r.podId === podId) await this.#settle(r, 'cancelled', 'cancelled');
    });
    if (this.#live.has(podId)) {
      await this.#stop(podId, actor);
    } else {
      // Nothing runs, but a crashed container may still be around for its log.
      await this.#d.runtime.stop(podId, 0);
      if ((await this.#d.pods.row(podId)).state === 'error') await this.#setState(podId, 'stopped');
    }
    this.#lookAgain();
  }

  /** Resolves when the pod is ready. Aborting leaves the queue; a wake request ends with its last waiter. */
  async waitReady(requestId: string, signal: AbortSignal): Promise<LivePod> {
    const r = this.#open.get(requestId);
    if (!r) {
      const done = await this.get(requestId);
      const live = this.livePod(done.podId);
      if (done.state === 'ready' && live) return live;
      throw new PodkilnError(done.error ?? 'cancelled', 'The request is over', { requestId, state: done.state });
    }
    const aborted = Promise.withResolvers<never>();
    const onAbort = () => aborted.reject(new PodkilnError('cancelled', 'Stopped waiting'));
    if (signal.aborted) onAbort();
    signal.addEventListener('abort', onAbort, { once: true });
    r.waiters++;
    try {
      await Promise.race([r.settled.promise, aborted.promise]);
    } finally {
      signal.removeEventListener('abort', onAbort);
      r.waiters--;
      if (r.waiters === 0 && r.origin === 'wake' && signal.aborted) {
        void this.#decide(async () => {
          if (r.waiters === 0 && r.state !== 'starting') await this.#settle(r, 'cancelled', 'cancelled');
        }).catch(() => {});
      }
    }
    const live = this.livePod(r.podId);
    if (!live) throw new PodkilnError('pod_failed', 'The pod stopped right after it started');
    return live;
  }

  livePod(podId: string): LivePod | null {
    const live = this.#live.get(podId);
    return live?.state === 'ready' && live.address ? { ...live.pod, address: live.address } : null;
  }

  async isBusy(podId: string): Promise<boolean> {
    if (this.#d.activity.inFlight(podId) > 0) return true;
    const live = this.livePod(podId);
    if (!live) return false;
    return this.#d
      .adapterFor(live)
      .busy(live.address)
      .catch(() => true);
  }

  /** What pods hold and what is left, as the planner sees it. */
  async memory() {
    const { reserveMB } = await this.#d.settings.get();
    const { memory } = await this.#d.probe.read();
    return {
      totalMB: capacityMB(memory, reserveMB),
      freeMB: this.#freeMB(memory, reserveMB),
      pods: [...this.#live].map(([podId, l]) => ({ podId, usedMB: l.claimMB })),
    };
  }

  /** Looks at everything that changes on its own: load, idle time, expiry, vanished containers. */
  tick(): Promise<void> {
    this.#ticking ??= this.#tick().finally(() => {
      this.#ticking = null;
    });
    return this.#ticking;
  }

  async #tick(): Promise<void> {
    const { runtime, pods, activity, probe } = this.#d;
    const present = new Set((await runtime.list()).filter((c) => c.running).map((c) => c.podId));
    for (const [podId, l] of this.#live) if (l.state === 'ready' && !present.has(podId)) this.#onExit(podId, -1);

    const busy = await this.#busyPods();
    for (const podId of busy) {
      activity.touch(podId);
      const l = this.#live.get(podId);
      if (l) l.worked = true;
    }

    const { memory } = await probe.read();
    const [only] = this.#live;
    if (this.#live.size === 0) {
      this.#baselineMB = Math.min(this.#baselineMB ?? memory.gpuUsedMB, memory.gpuUsedMB);
    } else if (only && this.#live.size === 1 && only[1].state === 'ready') {
      // Alone on the GPU, so everything above the baseline belongs to this pod.
      const [podId, l] = only;
      l.peakMB = Math.max(l.peakMB, memory.gpuUsedMB - (this.#baselineMB ?? 0));
      const { measuredPeakMB } = await pods.row(podId);
      if (l.worked && l.peakMB > (measuredPeakMB ?? 0)) await pods.recordPeak(podId, l.peakMB);
    }

    for (const [podId, l] of this.#live) {
      if (l.state !== 'ready' || busy.has(podId)) continue;
      const { idleStopSec } = await pods.row(podId);
      if (idleStopSec !== null && activity.idleSec(podId) >= idleStopSec)
        void this.#stop(podId, 'system', { idle: true }).catch(() => {});
    }

    await this.#decide(async () => {
      for (const r of [...this.#open.values()]) {
        if (r.state === 'starting') continue;
        if (r.expiresAt && r.expiresAt.getTime() <= this.#d.now()) await this.#settle(r, 'expired', 'cancelled');
        else await this.#evaluate(r, null);
      }
    });
  }

  /** Decides what happens with one request now. Runs inside the decision queue. */
  async #evaluate(r: OpenRequest, confirmed: string[] | null): Promise<void> {
    const { pods, apps, settings, probe, activity } = this.#d;
    const current = this.#live.get(r.podId);
    if (current?.state === 'ready') return this.#settle(r, 'ready', null);
    if (current?.state === 'starting') return this.#update(r, { state: 'starting', proposal: [], blockers: [] });
    if (current) return; // still stopping; the next look decides

    const row = await pods.row(r.podId);
    const need = (await pods.get(r.podId)).need.mb;
    const { reserveMB, askExpirySec } = await settings.get();
    const { memory } = await probe.read();
    const busy = await this.#busyPods();
    const app = r.appId ? await apps.get(r.appId).catch(() => null) : null;

    const running: Running[] = [];
    const loading: string[] = [];
    for (const [podId, l] of this.#live) {
      if (l.state !== 'ready') {
        loading.push(podId);
        continue;
      }
      const p = await pods.row(podId);
      running.push({
        podId,
        usedMB: l.claimMB,
        busy: busy.has(podId),
        idleSec: activity.idleSec(podId),
        idleLimitSec: p.idleLimitSec,
        protected: p.protected,
        ownPrevious: Boolean(app?.podIds.includes(podId)) && !(await apps.selectedByOthers(podId, app?.id ?? '')),
      });
    }
    const plan = planStart({
      needMB: need,
      freeMB: this.#freeMB(memory, reserveMB),
      capacityMB: capacityMB(memory, reserveMB),
      running,
      policy: r.policy,
      manual: r.origin === 'manual',
    });

    switch (plan.kind) {
      case 'impossible':
        return this.#settle(r, 'failed', 'insufficient_total_memory');
      case 'start':
        return this.#launch(r, row.name, need, plan.stop);
      case 'wait':
        if (row.state !== 'queued') await this.#setState(r.podId, 'queued');
        return this.#update(r, { state: 'waiting', proposal: [], blockers: [...plan.blockers, ...loading] });
      case 'ask': {
        if (confirmed && plan.proposal.every((id) => confirmed.includes(id)))
          return this.#launch(r, row.name, need, plan.proposal);
        const first = r.state !== 'needs_confirmation';
        await this.#update(r, {
          state: 'needs_confirmation',
          proposal: plan.proposal,
          blockers: [...plan.blockers, ...loading],
          ...(first && { expiresAt: new Date(this.#d.now() + askExpirySec * 1000) }),
        });
        if (first && r.origin !== 'manual') this.#d.onAsk?.(view(r));
      }
    }
  }

  async #launch(r: OpenRequest, podName: string, claimMB: number, stop: string[]): Promise<void> {
    let pod: ResolvedPod;
    try {
      pod = await this.#d.pods.resolve(r.podId);
    } catch (e) {
      return this.#settle(r, 'failed', asPodkilnError(e).code);
    }
    const live = this.#addLive(pod, claimMB);
    const stops = stop.map((id) => this.#stop(id, r.actor, { madeRoomFor: podName }));
    await this.#setState(pod.id, 'starting');
    await this.#update(r, { state: 'starting', proposal: [], blockers: [] });
    await this.#d.audit.write({ actor: r.actor, action: 'pod.start', podId: pod.id, podName, appId: r.appId });
    live.starting = this.#bringUp(live, stops).catch((e) => this.#startFailed(live, e));
  }

  async #bringUp(live: Live, stops: Promise<void>[]): Promise<void> {
    const { runtime, events, pods } = this.#d;
    const { pod, abort } = live;
    await Promise.all(stops);
    abort.signal.throwIfAborted();
    // The time limit starts after this, however large the image is.
    await orAbort(
      runtime.pull(pod.image, (percent) => events.emit({ type: 'pull', podId: pod.id, percent })),
      abort.signal,
    );
    abort.signal.throwIfAborted();
    const { address, containerId } = await runtime.start(pod);
    live.address = address;
    await pods.setState(pod.id, 'starting', { address, containerId });
    await this.#finishStart(live);
  }

  async #finishStart(live: Live): Promise<void> {
    const { pod, abort, address } = live;
    const adapter = this.#d.adapterFor(pod);
    const deadline = Date.now() + pod.startTimeoutSec * 1000;
    while (!(await adapter.ready(address ?? '', pod))) {
      abort.signal.throwIfAborted();
      if (Date.now() > deadline) throw new PodkilnError('start_timeout', `${pod.name} was not ready in time`);
      await orAbort(sleep(this.#d.readyPollMs), abort.signal);
    }
    abort.signal.throwIfAborted();
    live.state = 'ready';
    this.#d.activity.touch(pod.id);
    await this.#setState(pod.id, 'ready', { address });
    for (const r of [...this.#open.values()]) if (r.podId === pod.id) await this.#settle(r, 'ready', null);
    this.#lookAgain();
  }

  async #startFailed(live: Live, reason: unknown): Promise<void> {
    if (this.#closed || live.state === 'stopping') return;
    const error = asPodkilnError(reason);
    const podId = live.pod.id;
    // A crashed container stays, so its log can be read.
    if (error.code !== 'pod_failed') await this.#d.runtime.stop(podId, 0).catch(() => {});
    this.#live.delete(podId);
    await this.#setState(podId, 'error', { error: error.code });
    await this.#d.audit.write({
      actor: 'system',
      action: 'pod.failed',
      podId,
      podName: live.pod.name,
      detail: { code: error.code, message: error.message },
    });
    for (const r of [...this.#open.values()]) if (r.podId === podId) await this.#settle(r, 'failed', error.code);
    this.#lookAgain();
  }

  #onExit(podId: string, exitCode: number): void {
    const live = this.#live.get(podId);
    if (!live || live.state === 'stopping') return;
    const error = new PodkilnError('pod_failed', `The container exited with code ${exitCode}`, { exitCode });
    if (live.state === 'starting') live.abort.abort(error);
    else void this.#startFailed(live, error).catch(() => {});
  }

  #stop(podId: string, actor: string, detail: Record<string, unknown> = {}): Promise<void> {
    const live = this.#live.get(podId);
    if (!live) return Promise.resolve();
    live.stopping ??= this.#shutDown(live, actor, detail);
    return live.stopping;
  }

  async #shutDown(live: Live, actor: string, detail: Record<string, unknown>): Promise<void> {
    const { id, name, graceSec } = live.pod;
    live.state = 'stopping';
    live.abort.abort(new PodkilnError('cancelled', 'The pod was stopped'));
    await this.#setState(id, 'stopping');
    await this.#d.audit.write({ actor, action: 'pod.stop', podId: id, podName: name, detail });
    await live.starting;
    try {
      await this.#d.runtime.stop(id, graceSec);
      this.#live.delete(id);
      await this.#setState(id, 'stopped', { address: null, containerId: null });
    } catch (e) {
      // It still holds its memory, so it stays on the books and can be stopped again.
      live.state = 'ready';
      live.stopping = null;
      live.abort = new AbortController();
      await this.#setState(id, 'ready');
      throw e;
    }
    this.#lookAgain();
  }

  #addLive(pod: ResolvedPod, claimMB: number): Live {
    const live: Live = {
      state: 'starting',
      pod,
      address: null,
      claimMB,
      abort: new AbortController(),
      starting: null,
      stopping: null,
      worked: false,
      peakMB: 0,
    };
    this.#live.set(pod.id, live);
    return live;
  }

  /**
   * Pods are promised their full need even if they use less so far: ComfyUI,
   * for one, loads its models only when the first job arrives.
   */
  #freeMB(memory: HostMemory, reserveMB: number): number {
    const claims = [...this.#live.values()].reduce((sum, l) => sum + l.claimMB, 0);
    const inUse = this.#live.size > 0 ? Math.max(0, memory.gpuUsedMB - (this.#baselineMB ?? 0)) : 0;
    return freeForPodsMB(memory, reserveMB, Math.max(0, claims - inUse));
  }

  async #busyPods(): Promise<Set<string>> {
    const ready = [...this.#live].filter(([, l]) => l.state === 'ready').map(([id]) => id);
    const flags = await Promise.all(ready.map((id) => this.isBusy(id)));
    return new Set(ready.filter((_, i) => flags[i]));
  }

  #decide<T>(run: () => Promise<T>): Promise<T> {
    const result = this.#queue.then(() => {
      if (this.#closed) throw new PodkilnError('cancelled', 'Podkiln is shutting down');
      return run();
    });
    this.#queue = result.catch(() => {});
    return result;
  }

  /** Something changed; waiting requests may fit now. */
  #lookAgain(): void {
    if (this.#closed) return;
    void this.#decide(async () => {
      for (const r of [...this.#open.values()]) if (r.state !== 'starting') await this.#evaluate(r, null);
    }).catch(() => {});
  }

  async #setState(podId: string, state: PodState, over: Parameters<PodService['setState']>[2] = {}): Promise<void> {
    await this.#d.pods.setState(podId, state, over);
    this.#d.events.emit({ type: 'pod', podId, state, ...(over.error !== undefined && { error: over.error }) });
  }

  async #update(
    r: OpenRequest,
    change: Partial<Pick<StartRequest, 'state' | 'proposal' | 'blockers' | 'expiresAt'>>,
  ): Promise<void> {
    const before = r.state;
    Object.assign(r, change);
    await this.#d.db
      .update(requests)
      .set({ ...change, updatedAt: new Date() })
      .where(eq(requests.id, r.id));
    if (r.state !== before || change.state === 'waiting') this.#emitRequest(r);
  }

  async #settle(r: OpenRequest, state: RequestState, error: ErrorCode | null): Promise<void> {
    if (!isOpen(r.state)) return;
    r.state = state;
    r.error = error;
    this.#open.delete(r.id);
    await this.#d.db.update(requests).set({ state, error, updatedAt: new Date() }).where(eq(requests.id, r.id));
    if (!this.#live.has(r.podId) && ![...this.#open.values()].some((o) => o.podId === r.podId)) {
      if ((await this.#d.pods.row(r.podId)).state === 'queued') await this.#setState(r.podId, 'stopped');
    }
    this.#emitRequest(r);
    if (state === 'ready') r.settled.resolve();
    else r.settled.reject(new PodkilnError(error ?? 'cancelled', 'The pod did not start', { requestId: r.id, state }));
  }

  #emitRequest(r: OpenRequest): void {
    this.#d.events.emit({
      type: 'request',
      requestId: r.id,
      podId: r.podId,
      appId: r.appId,
      state: r.state,
      error: r.error,
    });
  }
}

function view(r: OpenRequest): StartRequest {
  const { actor: _a, waiters: _w, settled: _s, ...rest } = r;
  return { ...rest };
}

function orAbort<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  const { promise, reject } = Promise.withResolvers<never>();
  const onAbort = () => reject(signal.reason);
  if (signal.aborted) onAbort();
  signal.addEventListener('abort', onAbort, { once: true });
  return Promise.race([work, promise]).finally(() => signal.removeEventListener('abort', onAbort));
}
