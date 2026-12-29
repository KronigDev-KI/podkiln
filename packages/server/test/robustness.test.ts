import { setTimeout as sleep } from 'node:timers/promises';
import { PodkilnError } from '@podkiln/shared';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { createKiln } from '../src/kiln.ts';
import { DemoStore } from '../src/models/demo.ts';
import { type TestKiln, testKiln } from './helpers/kiln.ts';

let k: TestKiln;
beforeEach(async () => {
  k = await testKiln();
});
afterEach(async () => {
  await k.close();
  vi.restoreAllMocks();
});
const state = async (id: string) => (await k.pods.get(id)).state;
const api = (podId: string, over = {}) => k.coordinator.request({ podId, origin: 'api', policy: 'rule', ...over });
/** Makes the given write fail once per call that matches. */
function breakSetState(match: (id: string, state: string) => boolean) {
  const real = k.pods.setState.bind(k.pods);
  k.pods.setState = async (...args) => {
    if (match(args[0], args[1])) throw new Error('database gone');
    return real(...args);
  };
  return () => {
    k.pods.setState = real;
  };
}
/** Lets a pod use more memory than planned. */
function uses(podId: string, extraMB: number) {
  const real = k.sim.podsUsedMB.bind(k.sim);
  k.sim.podsUsedMB = () => real() + (k.coordinator.livePod(podId) ? extraMB : 0);
}

describe('memory', () => {
  test('what the system itself uses can never be promised to a pod', async () => {
    const read = k.probe.read;
    k.probe.read = async () => {
      const s = await read();
      return { ...s, memory: { ...s.memory, memAvailableMB: s.memory.memAvailableMB - 8000 } };
    };
    const r = await api(await k.pod('a', 112_000));
    expect([r.state, r.error]).toEqual(['failed', 'insufficient_total_memory']);
    expect((await k.coordinator.memory()).totalMB).toBe(107_808);
  });

  test('a request nobody blocks gives up instead of waiting', async () => {
    await k.pass(1);
    const read = k.probe.read;
    k.probe.read = async () => {
      const s = await read();
      return { ...s, memory: { ...s.memory, memAvailableMB: 50_000 } };
    };
    const r = await api(await k.pod('a', 100_000));
    expect(r.state).toBe('waiting');
    await k.pass(60);
    expect((await k.coordinator.get(r.id)).error).toBe('insufficient_total_memory');
  });

  test('a pod that uses more than planned is counted with what it uses', async () => {
    const [a, b] = [await k.pod('a', 4000), await k.pod('b', 60_000)];
    await k.pass(1);
    await k.ready(a);
    uses(a, 90_000);
    await k.pass(4000);
    expect((await k.coordinator.memory()).pods).toMatchObject([{ podId: a, usedMB: 94_000 }]);
    expect((await api(b)).state).toBe('starting');
  });

  test('a measured peak above the capacity does not lock the pod out', async () => {
    const a = await k.pod('a', 4000);
    await k.pass(1);
    await k.ready(a);
    uses(a, 114_000);
    k.busy.add(a);
    await k.pass(5);
    k.busy.delete(a);
    expect((await k.pods.get(a)).need).toEqual({ mb: 118_000, source: 'measured' });
    await k.coordinator.stopPod(a, 'user');
    await k.ready(a);
  });
});

describe('a database that fails for a moment', () => {
  beforeEach(() => void vi.spyOn(console, 'error').mockImplementation(() => {}));

  test('while starting: the pod still starts and the state is saved later', async () => {
    const a = await k.pod('a', 1000);
    const repair = breakSetState(() => true);
    await k.ready(a);
    repair();
    await k.pass(5);
    expect(await state(a)).toBe('ready');
  });

  test('while stopping: the pod is stopped and can start again', async () => {
    const a = await k.pod('a', 1000);
    await k.ready(a);
    const repair = breakSetState(() => true);
    await k.coordinator.stopPod(a, 'user');
    expect(await k.sim.list()).toEqual([]);
    repair();
    await k.pass(5);
    expect(await state(a)).toBe('stopped');
    await k.ready(a);
  });

  test('while failing: nothing is left unhandled', async () => {
    const unhandled: unknown[] = [];
    const note = (e: unknown) => unhandled.push(e);
    process.on('unhandledRejection', note);
    const a = await k.pod('a', 1000);
    k.sim.start = async () => {
      throw new Error('broken');
    };
    const repair = breakSetState((_id, s) => s === 'error');
    const write = k.audit.write.bind(k.audit);
    k.audit.write = async () => {
      throw new Error('database gone');
    };
    await expect(k.ready(a)).rejects.toMatchObject({ code: 'pod_failed' });
    await sleep(50);
    process.off('unhandledRejection', note);
    expect(unhandled).toEqual([]);
    repair();
    k.audit.write = write;
    await k.pass(5);
    expect(await state(a)).toBe('error');
  });
});

test('a pod that gets work while others are being asked is not stopped', async () => {
  const [a, b, slow] = [await k.pod('a', 60_000), await k.pod('b', 90_000), await k.pod('slow', 1000)];
  const app = await k.apps.create({ name: 'S', slug: 's', podIds: [a, b], defaultPodId: a } as never);
  await k.ready(a);
  await k.ready(slow);
  const real = k.coordinator.isBusy.bind(k.coordinator);
  k.coordinator.isBusy = async (id) => {
    const busy = await real(id);
    if (id === slow) await sleep(300);
    return busy;
  };
  const asked = api(b, { appId: app.id });
  await sleep(150);
  const end = k.activity.begin(a);
  expect((await asked).state).toBe('waiting');
  expect(await state(a)).toBe('ready');
  end();
});

test('a pod that cannot be read does not keep Podkiln from starting', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const bad = await k.pod('bad', 1000, { env: [{ name: 'T', kind: 'secret', value: 'x' }] });
  const good = await k.pod('good', 1000);
  await k.ready(bad);
  await k.ready(good);
  const next = await createKiln({
    db: k.db,
    runtime: k.sim,
    probe: k.probe,
    store: new DemoStore({ files: {} }),
    secretKey: Buffer.alloc(32),
    mountRoots: ['/x'],
    podPorts: { from: 0, to: 0 },
    readyPollMs: 5,
  });
  expect(await state(bad)).toBe('error');
  await expect.poll(() => next.coordinator.livePod(good)?.id).toBe(good);
  // It must not hold memory nobody knows about.
  expect((await k.sim.list()).map((c) => c.podId)).toEqual([good]);
  await next.close();
});

test('one request that cannot be looked at does not stop the others', async () => {
  const [a, b, c] = [await k.pod('a', 60_000), await k.pod('b', 100_000), await k.pod('c', 90_000)];
  await k.ready(a);
  await k.coordinator.request({ podId: b, origin: 'manual', policy: 'rule' });
  const r = await api(c);
  await k.pods.remove(b);
  await k.coordinator.stopPod(a, 'user');
  await expect.poll(async () => (await k.coordinator.get(r.id)).state).toBe('ready');
});

describe('images that are not there yet', () => {
  test('are pulled before another pod has to go', async () => {
    const [a, b] = [await k.pod('a', 60_000), await k.pod('b', 90_000)];
    await k.ready(a);
    const pull = Promise.withResolvers<void>();
    k.sim.hasImage = async () => false;
    k.sim.pull = () => pull.promise;
    const r = await api(b, { policy: 'replace' });
    await sleep(50);
    expect([r.state, await state(a)]).toEqual(['waiting', 'ready']);
    k.sim.hasImage = async () => true;
    pull.resolve();
    await expect.poll(() => state(b)).toBe('ready');
    expect(await state(a)).toBe('stopped');
  });

  test('a wrong image name leaves the running pod alone', async () => {
    const [a, b] = [await k.pod('a', 60_000), await k.pod('b', 90_000)];
    await k.ready(a);
    k.sim.hasImage = async () => false;
    k.sim.pull = async () => {
      throw new PodkilnError('image_pull_failed', 'no such tag');
    };
    const r = await k.coordinator.request({ podId: b, origin: 'manual', policy: 'rule' });
    await k.coordinator.confirm(r.id);
    await expect.poll(async () => (await k.coordinator.get(r.id)).error).toBe('image_pull_failed');
    expect(await state(a)).toBe('ready');
  });

  test('an agreement given before the download still counts after it', async () => {
    const [a, b] = [await k.pod('a', 60_000), await k.pod('b', 90_000)];
    await k.ready(a);
    const r = await k.coordinator.request({ podId: b, origin: 'manual', policy: 'rule' });
    k.sim.hasImage = async () => false;
    const pull = Promise.withResolvers<void>();
    k.sim.pull = () => pull.promise;
    expect((await k.coordinator.confirm(r.id)).state).toBe('waiting');
    k.sim.hasImage = async () => true;
    pull.resolve();
    await expect.poll(() => state(b)).toBe('ready');
  });
});

test('a pod that vanishes while loading is noticed', async () => {
  await k.close();
  k = await testKiln({ loadMs: 60_000 });
  const a = await k.pod('a', 1000);
  const r = await api(a);
  await expect.poll(async () => (await k.sim.list()).length).toBe(1);
  await sleep(50);
  k.sim.list = async () => [];
  await k.pass(5);
  await expect.poll(async () => (await k.coordinator.get(r.id)).error).toBe('pod_failed');
});

test('a request that is ready says so before the database knows', async () => {
  await k.close();
  k = await testKiln({ loadMs: 300 });
  const id = await k.pod('a', 1000);
  const r = await api(id);
  // Blocks writes to the table but not reads.
  const locked = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const lock = k.db.transaction(async (tx) => {
    await tx.execute('lock table requests in exclusive mode');
    locked.resolve();
    await release.promise;
  });
  await locked.promise;
  await expect.poll(() => k.coordinator.livePod(id)?.id).toBe(id);
  await sleep(50);
  try {
    expect((await k.coordinator.get(r.id)).state).toBe('ready');
    expect((await k.coordinator.waitReady(r.id, AbortSignal.timeout(1000))).id).toBe(id);
  } finally {
    release.resolve();
    await lock;
  }
});
