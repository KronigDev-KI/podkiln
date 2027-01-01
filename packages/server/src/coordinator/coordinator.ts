import { setTimeout as sleep } from 'node:timers/promises';
import { type ErrorCode, PodkilnError, type PodState, type Policy, type RequestState } from '@podkiln/shared';
import { eq, inArray } from 'drizzle-orm';
import { type Adapter, answers } from '../adapters/index.ts';
import type { Db } from '../db/client.ts';
import { requests } from '../db/schema.ts';
import type { EventBus } from '../events.ts';
import type { HostProbe } from '../host/types.ts';
import { reporter } from '../log.ts';
import { planStart, type Running } from '../planner/evict.ts';
import { type Baseline, capacityMB, freeForPodsMB, type HostMemory } from '../planner/memory.ts';
import type { RegistryAuth, ResolvedPod, Runtime } from '../runtime/types.ts';
import type { AppService } from '../services/apps.ts';
import type { AuditLog } from '../services/audit.ts';
import type { PodService } from '../services/pods.ts';
import type { SettingsService } from '../services/settings.ts';
import type { Activity } from './activity.ts';

export type LivePod = ResolvedPod & { address: string };
export type StartInput = {
  podId: string;
  appId?: string | null;
  origin: 'manual' | 'api' | 'wake';
  policy: Policy;
  /** For the audit log, if it is neither the owner nor the app. */
  actor?: string;
};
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

type OpenRequest = StartRequest & {
  /** Rises with every choice of a pod for an app; null when nothing was chosen. */
  choice: number | null;
  actor: string;
  waiters: number;
  /** Callers that got this wake request and are about to wait for it. */
  joining: number;
  /** Pods the owner agreed to stop. */
  agreed: string[] | null;
  /** They picked these pods themselves, so exactly these stop. */
  picked: boolean;
  pulling: boolean;
  /** Since when it waits although no pod is in the way. */
  unblockedSince: number | null;
  settled: PromiseWithResolvers<void>;
};
type Live = {
  state: 'starting' | 'ready' | 'stopping';
  pod: ResolvedPod;
  address: string | null;
  /** Where its own requests come from. */
  ip: string | null;
  /** Share of all processors at the last look; null if it could not be measured. Only for pods that ask for it. */
  cpuPct: number | null;
  /** Memory set aside for the pod, whether it uses it yet or not. */
  claimMB: number;
  abort: AbortController;
  starting: Promise<void> | null;
  stopping: Promise<void> | null;
  /** It broke, and its other containers are still going down. */
  broken: boolean;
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
  /** The sign-in for the registry of an image, if there is one. */
  authFor: (image: string) => Promise<RegistryAuth | undefined>;
  now: () => number;
  readyPollMs: number;
  /** Called once per request that needs an answer from the owner. */
  onAsk?: (request: StartRequest) => void;
};

/** How long a request may wait with nothing in its way before it is called hopeless. */
const HOPELESS_MS = 15_000;
const RUNTIME_TIMEOUT_MS = 15_000;
/** The server goes down soon after its pods. One that broke longer ago did so by itself and does not come back. */
const BROKEN_MS = 60_000;
/** A driver gives back the memory of a stopped pod bit by bit. Until then it is nobody's, least of all the pod's that is left. */
const RELEASE_MS = 30_000;

const isOpen = (state: RequestState) => state === 'waiting' || state === 'needs_confirmation' || state === 'starting';
const imagesOf = (pod: ResolvedPod) => [...new Set([pod.image, ...pod.sidecars.map((c) => c.image)])];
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
  /** The newest choice per app, so an older one that had to wait does not undo it. */
  readonly #chosen = new Map<string, number>();
  #choices = 0;
  /** Decided, but not in the database yet. */
  readonly #settling = new Map<string, StartRequest>();
  #queue: Promise<unknown> = Promise.resolve();
  /** Null until the machine was seen without pods. */
  #baseline: Baseline | null = null;
  /** Writes that failed. The memory of this class is the truth; the database catches up. */
  readonly #unsaved = new Map<string, () => Promise<unknown>>();
  readonly #reportSave = reporter('saving states');
  #timer: NodeJS.Timeout | null = null;
  #ticking: Promise<void> | null = null;
  #closed = false;
  /** Pods that went down with the server and shall come back. */
  #resume: string[] = [];
  /** When a pod broke, until it starts again or is given up. */
  readonly #broken = new Map<string, number>();
  /** When the last pod let go of the machine. */
  #leftAt = Number.NEGATIVE_INFINITY;

  constructor(deps: CoordinatorDeps) {
    this.#d = deps;
    deps.runtime.onExit((podId, exitCode, container) => this.#onExit(podId, exitCode, container));
  }

  /** Brings the database in line with what is really running. */
  async init(): Promise<void> {
    const { db, runtime, pods } = this.#d;
    await db
      .update(requests)
      .set({ state: 'cancelled', updatedAt: new Date() })
      .where(inArray(requests.state, ['waiting', 'needs_confirmation', 'starting']));
    const containers = new Map((await runtime.list()).map((c) => [c.podId, c]));
    const comeBack = new Set(await pods.toResume());
    for (const row of await pods.list()) {
      const found = containers.get(row.id);
      if (!found?.running) {
        if (comeBack.has(row.id)) this.#resume.push(row.id);
        // Part of it may still run and hold memory nobody knows about.
        if (found) await runtime.halt(row.id, 15).catch(() => {});
        if (row.state !== 'stopped' && row.state !== 'error') await this.#setState(row.id, 'stopped');
        continue;
      }
      let pod: ResolvedPod;
      try {
        pod = await pods.resolve(row.id, { running: true });
      } catch (e) {
        // One broken pod must not keep the others from running. It is stopped, or it would hold memory unseen.
        console.error(`"${row.name}" cannot be taken over:`, asPodkilnError(e).message);
        await runtime.stop(row.id, 15).catch(() => {});
        this.#broken.set(row.id, this.#d.now());
        await this.#setState(row.id, 'error', { error: asPodkilnError(e).code });
        continue;
      }
      const live = this.#addLive(pod, row.need.mb);
      live.address = found.address;
      live.ip = found.ip ?? null;
      await this.#setState(row.id, 'starting', { address: found.address, containerId: found.containerId });
      live.starting = this.#finishStart(live).catch((e) => this.#startFailed(live, e));
    }
  }

  /** Starts what ran before the server went down. One pod that cannot start does not keep the others from it. */
  async resume(): Promise<void> {
    for (const podId of this.#resume.splice(0)) {
      try {
        const { policy } = await this.#d.settings.get();
        await this.request({ podId, origin: 'api', policy, actor: 'system' });
      } catch (e) {
        console.error(`the pod ${podId} does not come back:`, asPodkilnError(e).message);
      }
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
    await this.#saveAgain();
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
    if (app && !app.podIds.includes(row.id))
      throw new PodkilnError('pod_not_allowed', 'This app may not use that pod', { podId: row.id });
    const { apiExpirySec } = await this.#d.settings.get();
    return this.#decide(async () => {
      if (input.origin === 'wake') {
        const same = [...this.#open.values()].find(
          (r) => r.origin === 'wake' && r.podId === row.id && r.appId === (app?.id ?? null),
        );
        if (same) {
          same.joining++;
          return view(same);
        }
      }
      if (input.origin !== 'wake') {
        // A second click, or a program that asks again, continues with the same question.
        const same = [...this.#open.values()].find(
          (r) => r.origin === input.origin && r.podId === row.id && r.appId === (app?.id ?? null),
        );
        if (same) {
          if (app) {
            same.choice = ++this.#choices;
            this.#chosen.set(app.id, same.choice);
          }
          await this.#evaluate(same);
          return this.#open.has(same.id) ? view(same) : this.get(same.id);
        }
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
        actor: input.actor ?? (app && input.origin !== 'manual' ? `app:${app.slug}` : 'user'),
        // A wake asks for the pod that is selected already; selecting it again could undo a switch.
        choice: app && input.origin !== 'wake' ? ++this.#choices : null,
        waiters: 0,
        joining: input.origin === 'wake' ? 1 : 0,
        agreed: null,
        picked: false,
        pulling: false,
        unblockedSince: null,
        settled,
      };
      this.#open.set(r.id, r);
      if (r.appId && r.choice !== null) this.#chosen.set(r.appId, r.choice);
      try {
        await this.#evaluate(r);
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
    const settling = this.#settling.get(requestId);
    if (settling) return settling;
    const [row] = await this.#d.db.select().from(requests).where(eq(requests.id, requestId));
    if (!row) throw new PodkilnError('request_not_found', 'No such request', { id: requestId });
    const { createdAt: _c, updatedAt: _u, error, ...rest } = row;
    return { ...rest, error: error as ErrorCode | null };
  }

  listOpen(): StartRequest[] {
    return [...this.#open.values()].map(view);
  }

  /**
   * Agrees to the pods shown, or to the ones in `stop`. If others would have to
   * go by now, or the choice frees too little, it asks again.
   */
  async confirm(requestId: string, stop?: string[]): Promise<StartRequest> {
    return this.#decide(async () => {
      const r = this.#open.get(requestId);
      if (r?.state === 'needs_confirmation') {
        const absent = stop?.filter((id) => this.#live.get(id)?.state !== 'ready') ?? [];
        if (absent.length > 0) throw new PodkilnError('invalid_input', 'Only running pods can stop', { pods: absent });
        r.agreed = stop ?? r.proposal;
        r.picked = stop !== undefined;
        await this.#evaluate(r);
      }
      return r ? view(r) : this.get(requestId);
    });
  }

  async cancel(requestId: string): Promise<void> {
    await this.#decide(async () => {
      const r = this.#open.get(requestId);
      if (r) await this.#settle(r, 'cancelled', 'cancelled');
    });
  }

  /** Withdraws everything still undecided about a pod, so it can be deleted. */
  async withdraw(podId: string): Promise<void> {
    await this.#decide(async () => {
      for (const r of [...this.#open.values()])
        if (r.podId === podId && r.state !== 'starting') await this.#settle(r, 'cancelled', 'cancelled');
    });
  }

  async stopPod(podId: string, actor: string): Promise<void> {
    await this.#d.pods.row(podId);
    await this.#decide(async () => {
      for (const r of [...this.#open.values()]) if (r.podId === podId) await this.#settle(r, 'cancelled', 'cancelled');
    });
    const live = this.#live.get(podId);
    if (live && !live.broken) {
      await this.#stop(podId, actor);
    } else {
      await live?.stopping;
      await this.#decide(async () => {
        // Somebody may have started it anew meanwhile.
        if (this.#live.has(podId)) return;
        await this.#want(podId, false);
        // Nothing runs, but a crashed container may still be around for its log.
        await this.#d.runtime.stop(podId, 0);
        if ((await this.#d.pods.row(podId)).state === 'error') await this.#setState(podId, 'stopped');
      });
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
    if (r.joining > 0) r.joining--;
    try {
      await Promise.race([r.settled.promise, aborted.promise]);
    } finally {
      signal.removeEventListener('abort', onAbort);
      r.waiters--;
      if (r.waiters + r.joining === 0 && r.origin === 'wake' && signal.aborted) {
        void this.#decide(async () => {
          if (r.waiters + r.joining === 0 && r.state !== 'starting') await this.#settle(r, 'cancelled', 'cancelled');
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

  /** The pod a request comes from, if it comes from one. */
  podAt(address: string | undefined): string | null {
    const ip = address?.replace(/^::ffff:/, '');
    if (!ip) return null;
    for (const [podId, l] of this.#live) if (l.ip === ip) return podId;
    return null;
  }

  async isBusy(podId: string): Promise<boolean> {
    if (this.#d.activity.inFlight(podId) > 0) return true;
    const live = this.livePod(podId);
    if (!live) return false;
    // What cannot be measured counts as working, like a pod that does not answer.
    if (live.busyCpuPct && (this.#live.get(podId)?.cpuPct ?? 100) >= live.busyCpuPct) return true;
    return this.#d
      .adapterFor(live)
      .busy(live.address)
      .catch(() => true);
  }

  /** What pods hold and what is left, as the planner sees it. */
  async memory() {
    const { reserveMB } = await this.#d.settings.get();
    const { memory } = await this.#d.probe.read();
    this.#noteBaseline(memory);
    return {
      totalMB: capacityMB(memory, reserveMB, this.#baseline ?? undefined),
      freeMB: this.#freeMB(memory, reserveMB),
      pods: [...this.#live].map(([podId, l]) => ({ podId, usedMB: l.claimMB, state: l.state })),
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
    await this.#saveAgain();
    // Taken before asking, so a container that starts meanwhile is not missed by the older list.
    const expected = [...this.#live].filter(([, l]) => l.state !== 'stopping' && l.address);
    const containers = await orAbort(runtime.list(), AbortSignal.timeout(RUNTIME_TIMEOUT_MS));
    const present = new Set(containers.filter((c) => c.running).map((c) => c.podId));
    for (const [podId, l] of expected) if (this.#live.get(podId) === l && !present.has(podId)) this.#onExit(podId, -1);

    await this.#measureCpu();
    const busy = await this.#busyPods();
    for (const podId of busy) {
      activity.touch(podId);
      const l = this.#live.get(podId);
      if (l) l.worked = true;
    }

    const readAt = this.#d.now();
    const { memory } = await probe.read();
    const [only] = this.#live;
    this.#noteBaseline(memory);
    if (only && this.#live.size === 1 && only[1].state === 'ready' && readAt - this.#leftAt >= RELEASE_MS) {
      // Alone on the GPU, and not just since a moment ago, so everything above the baseline belongs to this pod.
      const [podId, l] = only;
      l.peakMB = Math.max(l.peakMB, memory.gpuUsedMB - (this.#baseline?.gpuMB ?? 0));
      l.claimMB = Math.max(l.claimMB, l.peakMB);
      const { measuredPeakMB } = await pods.row(podId);
      if (l.worked && l.peakMB > (measuredPeakMB ?? 0)) await pods.recordPeak(podId, l.peakMB);
    }

    for (const [podId, l] of this.#live) {
      if (l.state !== 'ready' || busy.has(podId)) continue;
      const { idleStopSec } = await pods.row(podId);
      if (idleStopSec !== null && activity.idleSec(podId) >= idleStopSec)
        void this.#stop(podId, 'system', { idle: true }).catch(() => {});
    }

    for (const [podId, at] of this.#broken) {
      if (this.#d.now() - at < BROKEN_MS) continue;
      this.#broken.delete(podId);
      if (!this.#live.has(podId)) await this.#want(podId, false);
    }

    await this.#decide(() => this.#evaluateAll());
  }

  /** Only for pods that count as working by their load. Docker needs a second for each look. */
  async #measureCpu(): Promise<void> {
    const wanted = [...this.#live.values()].filter((l) => l.state === 'ready' && l.pod.busyCpuPct);
    await Promise.all(
      wanted.map(async (l) => {
        const stats = orAbort(this.#d.runtime.stats(l.pod.id), AbortSignal.timeout(RUNTIME_TIMEOUT_MS));
        l.cpuPct = await stats.then(
          (s) => s.cpuPct,
          () => null,
        );
      }),
    );
  }

  async #evaluateAll(): Promise<void> {
    const undecided = [...this.#open.values()].filter((r) => r.state !== 'starting');
    if (undecided.length === 0) return;
    const busy = await this.#busyPods();
    let problem: unknown = null;
    for (const r of undecided) {
      // One of the others may have replaced it a moment ago.
      if (!this.#open.has(r.id)) continue;
      // One request that cannot be looked at must not hold up the others.
      try {
        const expired = r.expiresAt !== null && r.expiresAt.getTime() <= this.#d.now();
        if (expired && !r.pulling) await this.#settle(r, 'expired', 'cancelled');
        else await this.#evaluate(r, busy);
      } catch (e) {
        if (asPodkilnError(e).code === 'pod_not_found') await this.#settle(r, 'failed', 'pod_not_found');
        else problem ??= e;
      }
    }
    if (problem) throw problem;
  }

  /** Decides what happens with one request now. Runs inside the decision queue. */
  async #evaluate(r: OpenRequest, knownBusy?: Set<string>): Promise<void> {
    const { pods, apps, settings, probe, activity } = this.#d;
    const current = this.#live.get(r.podId);
    if (current?.state === 'ready' || current?.state === 'starting') {
      await this.#select(r);
      await this.#replaceOlder(r);
    }
    if (current?.state === 'ready') return this.#settle(r, 'ready', null);
    if (current?.state === 'starting') return this.#update(r, { state: 'starting', proposal: [], blockers: [] });
    if (current) return; // still stopping; the next look decides

    const row = await pods.row(r.podId);
    const { need: wanted } = await pods.get(r.podId);
    const { reserveMB, askExpirySec } = await settings.get();
    const { memory } = await probe.read();
    this.#noteBaseline(memory);
    const busy = knownBusy ?? (await this.#busyPods());
    const freeNow = this.#freeMB(memory, reserveMB);
    const capacity = capacityMB(memory, reserveMB, this.#baseline ?? undefined);
    let need = wanted.mb;
    if (wanted.source === 'measured') {
      // It ran here before, so a peak that went into the reserve must not lock it out.
      need = Math.min(need, capacity);
      const allFree = freeNow + [...this.#live.values()].reduce((sum, l) => sum + l.claimMB, 0);
      if (allFree >= need * 0.95) need = Math.min(need, allFree);
    }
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
      freeMB: freeNow,
      capacityMB: capacity,
      running,
      policy: r.policy,
      manual: r.origin === 'manual',
    });

    const hopeless = plan.kind === 'wait' && this.#live.size === 0;
    r.unblockedSince = hopeless ? (r.unblockedSince ?? this.#d.now()) : null;

    switch (plan.kind) {
      case 'impossible':
        return this.#settle(r, 'failed', 'insufficient_total_memory');
      case 'start':
        return this.#launch(r, row.name, need, plan.stop);
      case 'wait':
        if (r.unblockedSince !== null && this.#d.now() - r.unblockedSince >= HOPELESS_MS)
          return this.#settle(r, 'failed', 'insufficient_total_memory');
        if (row.state !== 'queued') await this.#setState(r.podId, 'queued');
        return this.#update(r, { state: 'waiting', proposal: [], blockers: [...plan.blockers, ...loading] });
      case 'ask': {
        if (r.agreed && r.picked) {
          const stop = running.filter((p) => r.agreed?.includes(p.podId));
          if (freeNow + stop.reduce((sum, p) => sum + p.usedMB, 0) >= need)
            return this.#launch(
              r,
              row.name,
              need,
              stop.map((p) => p.podId),
            );
        } else if (r.agreed && plan.proposal.every((id) => r.agreed?.includes(id)))
          return this.#launch(r, row.name, need, plan.proposal);
        r.agreed = null;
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
    const there = stop.length > 0 ? await Promise.all(imagesOf(pod).map((i) => this.#d.runtime.hasImage(i))) : [];
    if (there.includes(false)) return this.#pullFirst(r, pod, stop);
    // Somebody may have started to use one of them while we were asking around.
    const spares = r.policy === 'rule' && !r.agreed;
    const undo = await this.#select(r);
    // From here to the stops nothing may wait, or a request that arrives meanwhile is cut off.
    if (spares && stop.some((id) => this.#d.activity.inFlight(id) > 0)) {
      await undo();
      return this.#evaluate(r);
    }
    const live = this.#addLive(pod, claimMB);
    const stops = stop.map((id) => this.#stop(id, r.actor, { madeRoomFor: podName }));
    for (const s of stops) s.catch(() => {}); // awaited in #bringUp
    await this.#setState(pod.id, 'starting');
    this.#broken.delete(pod.id);
    await this.#want(pod.id, true);
    await this.#replaceOlder(r);
    await this.#update(r, { state: 'starting', proposal: [], blockers: [] });
    await this.#note({ actor: r.actor, action: 'pod.start', podId: pod.id, podName, appId: r.appId });
    live.starting = this.#bringUp(live, stops).catch((e) => this.#startFailed(live, e));
  }

  /** Points the app at its new pod. Not before that pod really starts, or a cancelled switch would cut the app off. */
  async #select(r: OpenRequest): Promise<() => Promise<void>> {
    const { apps } = this.#d;
    const { appId } = r;
    if (!appId || r.choice === null || this.#chosen.get(appId) !== r.choice) return async () => {};
    // The app may be gone or may have lost the pod while the request waited.
    const choose = (podId: string) => apps.select(appId, podId).catch(() => {});
    const before = (await apps.get(appId).catch(() => null))?.activePodId;
    await choose(r.podId);
    return async () => {
      if (before) await choose(before);
    };
  }

  /** The app has its new pod. An older choice that still waits would only take it away again. */
  async #replaceOlder(r: OpenRequest): Promise<void> {
    const { appId, choice } = r;
    r.choice = null;
    if (!appId || choice === null || this.#chosen.get(appId) !== choice) return;
    for (const o of [...this.#open.values()])
      if (o.appId === appId && o.choice !== null && o.choice < choice && o.state !== 'starting')
        await this.#settle(o, 'cancelled', 'cancelled');
  }

  /** A wrong name or a long download should not cost anybody their running pod. */
  async #pullFirst(r: OpenRequest, pod: ResolvedPod, inTheWay: string[]): Promise<void> {
    if (!r.pulling) {
      r.pulling = true;
      const over = new AbortController();
      r.settled.promise.catch(() => {}).finally(() => over.abort());
      this.#pull(pod, over.signal)
        .then(
          () => {
            r.pulling = false;
            this.#lookAgain();
          },
          (e) => {
            r.pulling = false;
            return this.#decide(() => this.#settle(r, 'failed', asPodkilnError(e).code));
          },
        )
        .catch(() => {});
    }
    await this.#setState(r.podId, 'queued');
    await this.#update(r, { state: 'waiting', proposal: [], blockers: inTheWay });
  }

  /**
   * One image after the other. The progress counts them all, so it never jumps
   * back. Once nobody wants the pod any more, no further image is loaded.
   */
  async #pull(pod: ResolvedPod, signal: AbortSignal): Promise<void> {
    const { runtime, events, authFor } = this.#d;
    const images = imagesOf(pod);
    for (const [i, image] of images.entries()) {
      const show = (percent: number) =>
        events.emit({ type: 'pull', podId: pod.id, percent: Math.floor((i * 100 + percent) / images.length) });
      const auth = await authFor(image);
      signal.throwIfAborted();
      await runtime.pull(image, show, auth);
    }
  }

  async #bringUp(live: Live, stops: Promise<void>[]): Promise<void> {
    const { runtime, pods } = this.#d;
    const { pod, abort } = live;
    await Promise.all(stops);
    abort.signal.throwIfAborted();
    // The time limit starts after this, however large the image is.
    await orAbort(this.#pull(pod, abort.signal), abort.signal);
    abort.signal.throwIfAborted();
    // Read again: folders may have changed during a long download.
    const { address, containerId, ip } = await runtime.start(await pods.resolve(pod.id), () =>
      this.#until(live, () => this.#sidecarsReady(pod)),
    );
    live.address = address;
    live.ip = ip ?? null;
    await this.#save(`pod:${pod.id}`, () => pods.setState(pod.id, 'starting', { address, containerId }));
    await this.#finishStart(live);
  }

  async #finishStart(live: Live): Promise<void> {
    const { pod, address } = live;
    const adapter = this.#d.adapterFor(pod);
    await this.#until(live, () => adapter.ready(address ?? '', pod));
    live.state = 'ready';
    this.#d.activity.touch(pod.id);
    await this.#setState(pod.id, 'ready', { address });
    for (const r of [...this.#open.values()]) if (r.podId === pod.id) await this.#settle(r, 'ready', null);
    this.#lookAgain();
  }

  /** Asks until the answer is yes, the time is up or the pod shall stop. */
  async #until({ pod, abort }: Live, ready: () => Promise<boolean>): Promise<void> {
    const deadline = Date.now() + pod.startTimeoutSec * 1000;
    while (!(await ready())) {
      abort.signal.throwIfAborted();
      if (Date.now() > deadline) throw new PodkilnError('start_timeout', `${pod.name} was not ready in time`);
      await orAbort(sleep(this.#d.readyPollMs), abort.signal);
    }
    abort.signal.throwIfAborted();
  }

  async #sidecarsReady(pod: ResolvedPod): Promise<boolean> {
    const checks = pod.sidecars.map(
      ({ port, healthPath }) => !port || answers(this.#d.runtime.addressOf(pod.id, port), healthPath),
    );
    return (await Promise.all(checks)).every(Boolean);
  }

  async #startFailed(live: Live, reason: unknown): Promise<void> {
    if (this.#closed || live.state === 'stopping') return;
    const error = asPodkilnError(reason);
    if (error.code !== 'pod_failed') {
      await this.#d.runtime.stop(live.pod.id, 0).catch(() => {});
      return this.#giveUp(live, error);
    }
    // A crashed container stays, so its log can be read.
    if (live.pod.sidecars.length === 0) return this.#giveUp(live, error);
    // The others still run and hold memory, so the pod stays on the books until they are down as well.
    live.state = 'stopping';
    live.broken = true;
    live.stopping = (async () => {
      await this.#setState(live.pod.id, 'stopping');
      await this.#d.runtime.halt(live.pod.id, live.pod.graceSec).catch(() => {});
      await this.#giveUp(live, error);
    })();
    await live.stopping;
  }

  async #giveUp(live: Live, error: PodkilnError): Promise<void> {
    const podId = live.pod.id;
    this.#leave(podId);
    this.#broken.set(podId, this.#d.now());
    // Only what waited for this start. A request that came while the rest went down starts the pod anew.
    const affected = [...this.#open.values()].filter((r) => r.podId === podId && r.state === 'starting');
    await this.#setState(podId, 'error', { error: error.code });
    await this.#note({
      actor: 'system',
      action: 'pod.failed',
      podId,
      podName: live.pod.name,
      detail: { code: error.code, message: error.message },
    });
    for (const r of affected) await this.#settle(r, 'failed', error.code);
    this.#lookAgain();
  }

  #onExit(podId: string, exitCode: number, container?: string): void {
    const live = this.#live.get(podId);
    if (!live || live.state === 'stopping') return;
    const what = container ? `The container "${container}"` : 'The container';
    const error = new PodkilnError('pod_failed', `${what} exited with code ${exitCode}`, { exitCode });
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
    await this.#want(id, false);
    await this.#note({ actor, action: 'pod.stop', podId: id, podName: name, detail });
    await live.starting;
    try {
      await this.#d.runtime.stop(id, graceSec);
      this.#leave(id);
      await this.#setState(id, 'stopped', { address: null, containerId: null });
    } catch (e) {
      // It still holds its memory, so it stays on the books and can be stopped again.
      live.state = 'ready';
      live.stopping = null;
      live.abort = new AbortController();
      await this.#setState(id, 'ready');
      await this.#want(id, true);
      throw e;
    }
    this.#lookAgain();
  }

  #leave(podId: string): void {
    this.#live.delete(podId);
    this.#leftAt = this.#d.now();
  }

  #addLive(pod: ResolvedPod, claimMB: number): Live {
    const live: Live = {
      state: 'starting',
      pod,
      address: null,
      ip: null,
      cpuPct: null,
      claimMB,
      abort: new AbortController(),
      starting: null,
      stopping: null,
      broken: false,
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
    const inUse = this.#live.size > 0 ? Math.max(0, memory.gpuUsedMB - (this.#baseline?.gpuMB ?? 0)) : 0;
    return freeForPodsMB(memory, reserveMB, Math.max(0, claims - inUse));
  }

  /** The lowest reading counts: right after a stop, memory may not be free yet. */
  #noteBaseline(m: HostMemory): void {
    if (this.#live.size > 0) return;
    const systemMB = m.memTotalMB - m.memAvailableMB;
    this.#baseline = {
      gpuMB: Math.min(this.#baseline?.gpuMB ?? m.gpuUsedMB, m.gpuUsedMB),
      systemMB: Math.min(this.#baseline?.systemMB ?? systemMB, systemMB),
    };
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
    void this.#decide(() => this.#evaluateAll()).catch(() => {});
  }

  /** Never throws: a database that is away for a moment must not leave a pod half started or half stopped. */
  async #save(key: string, write: () => Promise<unknown>): Promise<void> {
    this.#unsaved.set(key, write);
    try {
      await write();
      if (this.#unsaved.get(key) === write) this.#unsaved.delete(key);
      if (this.#unsaved.size === 0) this.#reportSave(null);
    } catch (e) {
      this.#reportSave(e as Error);
    }
  }

  async #saveAgain(): Promise<void> {
    for (const [key, write] of [...this.#unsaved]) await this.#save(key, write);
  }

  async #note(entry: Parameters<AuditLog['write']>[0]): Promise<void> {
    await this.#d.audit.write(entry).catch((e) => console.error('the audit log misses an entry:', e.message));
  }

  async #setState(podId: string, state: PodState, over: Parameters<PodService['setState']>[2] = {}): Promise<void> {
    await this.#save(`pod:${podId}`, () => this.#d.pods.setState(podId, state, over));
    this.#d.events.emit({ type: 'pod', podId, state, ...(over.error !== undefined && { error: over.error }) });
  }

  async #want(podId: string, wanted: boolean): Promise<void> {
    await this.#save(`wanted:${podId}`, () => this.#d.pods.setWanted(podId, wanted));
  }

  async #update(
    r: OpenRequest,
    change: Partial<Pick<StartRequest, 'state' | 'proposal' | 'blockers' | 'expiresAt'>>,
  ): Promise<void> {
    const before = r.state;
    Object.assign(r, change);
    const { state, proposal, blockers, expiresAt } = r;
    await this.#save(`request:${r.id}`, () =>
      this.#d.db
        .update(requests)
        .set({ state, proposal, blockers, expiresAt, updatedAt: new Date() })
        .where(eq(requests.id, r.id)),
    );
    if (r.state !== before || change.state === 'waiting') this.#emitRequest(r);
  }

  async #settle(r: OpenRequest, state: RequestState, error: ErrorCode | null): Promise<void> {
    if (!isOpen(r.state)) return;
    r.state = state;
    r.error = error;
    this.#open.delete(r.id);
    if (r.appId && r.choice !== null && this.#chosen.get(r.appId) === r.choice) {
      // Taken back, so the choice before it counts again.
      const left = [...this.#open.values()].flatMap((o) =>
        o.appId === r.appId && o.choice !== null ? [o.choice] : [],
      );
      if (left.length > 0) this.#chosen.set(r.appId, Math.max(...left));
      else this.#chosen.delete(r.appId);
    }
    this.#settling.set(r.id, view(r));
    await this.#save(`request:${r.id}`, async () => {
      await this.#d.db.update(requests).set({ state, error, updatedAt: new Date() }).where(eq(requests.id, r.id));
      this.#settling.delete(r.id);
    });
    if (!this.#live.has(r.podId) && ![...this.#open.values()].some((o) => o.podId === r.podId)) {
      const row = await this.#d.pods.row(r.podId).catch(() => null);
      if (row?.state === 'queued') await this.#setState(r.podId, 'stopped');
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
  const { id, podId, appId, origin, policy, state, proposal, blockers, error, expiresAt } = r;
  return { id, podId, appId, origin, policy, state, proposal, blockers, error, expiresAt };
}

function orAbort<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  const { promise, reject } = Promise.withResolvers<never>();
  const onAbort = () => reject(signal.reason);
  if (signal.aborted) onAbort();
  signal.addEventListener('abort', onAbort, { once: true });
  return Promise.race([work, promise]).finally(() => signal.removeEventListener('abort', onAbort));
}
