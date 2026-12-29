import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PodkilnEvent } from '@podkiln/shared';
import { adapters } from '../../src/adapters/index.ts';
import { createSimulatedProbe } from '../../src/host/simulated.ts';
import { createKiln, type Kiln } from '../../src/kiln.ts';
import { DemoStore } from '../../src/models/demo.ts';
import type { ModelStore } from '../../src/models/types.ts';
import { SimulatedRuntime } from '../../src/runtime/simulated.ts';
import { withTestDb } from './db.ts';

export type TestKiln = Kiln & {
  sim: SimulatedRuntime;
  busy: Set<string>;
  seen: PodkilnEvent[];
  /** Moves the fake clock and lets the coordinator look around once. */
  pass(seconds: number): Promise<void>;
  /** Creates a pod that needs the given memory. */
  pod(name: string, memoryMB: number, over?: Record<string, unknown>): Promise<string>;
  ready(podId: string): Promise<void>;
  restart(): Promise<TestKiln>;
  close(): Promise<void>;
};

/** Podkiln on a simulated 128 GB machine with a real database and a clock the test controls. */
export async function testKiln({
  podPorts = { from: 0, to: 0 },
  store = new DemoStore({ files: {}, bytesPerSec: Number.POSITIVE_INFINITY }),
  ...options
}: {
  loadMs?: number;
  tokenMs?: number;
  podPorts?: { from: number; to: number };
  store?: ModelStore;
} = {}): Promise<TestKiln> {
  const ctx = await withTestDb();
  const sim = new SimulatedRuntime({ totalMB: 128_000, loadMs: 0, ...options });
  const time = { now: Date.now() };
  const secretKey = randomBytes(32);
  const busy = new Set<string>();

  const boot = async (): Promise<TestKiln> => {
    const kiln = await createKiln({
      db: ctx.db,
      runtime: sim,
      store,
      probe: createSimulatedProbe(sim),
      secretKey,
      mountRoots: [join(tmpdir(), 'podkiln-test-data')],
      podPorts,
      now: () => time.now,
      readyPollMs: 5,
      adapterFor: (pod) => {
        const real = adapters[pod.adapter];
        return { ...real, busy: async (base) => busy.has(pod.id) || real.busy(base) };
      },
    });
    const closeKiln = kiln.close;
    const seen: PodkilnEvent[] = [];
    kiln.events.subscribe((e) => seen.push(e));
    return Object.assign(kiln, {
      sim,
      busy,
      seen,
      async pass(seconds: number) {
        time.now += seconds * 1000;
        await kiln.coordinator.tick();
      },
      async pod(name: string, memoryMB: number, over: Record<string, unknown> = {}) {
        const template = await kiln.templates.create({
          name,
          spec: {
            image: 'example/tool:1',
            adapter: 'koboldcpp',
            ports: [{ container: 5001, web: true }],
            memoryMB,
          } as never,
        });
        const pod = await kiln.pods.create({ name, templateId: template.id, ...over } as never);
        return pod.id;
      },
      async ready(podId: string) {
        const r = await kiln.coordinator.request({ podId, origin: 'manual', policy: 'rule' });
        await kiln.coordinator.waitReady(r.id, AbortSignal.timeout(5000));
      },
      restart: boot,
      async close() {
        await closeKiln();
        await sim.close();
        await ctx.close();
      },
    });
  };
  return boot();
}
