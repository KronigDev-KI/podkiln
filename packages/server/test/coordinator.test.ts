import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { eq, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { audit, pods } from '../src/db/schema.ts';
import { type TestKiln, testKiln } from './helpers/kiln.ts';

let k: TestKiln;
beforeEach(async () => {
  k = await testKiln();
});
afterEach(() => k.close());

const state = async (id: string) => (await k.pods.get(id)).state;
const api = (podId: string, over = {}) => k.coordinator.request({ podId, origin: 'api', policy: 'rule', ...over });
const wait = (id: string) => k.coordinator.waitReady(id, AbortSignal.timeout(5000));
/** An app that may use the given pods and has the first one selected. */
const app = (slug: string, ...podIds: string[]) =>
  k.apps.create({ name: slug, slug, podIds, defaultPodId: podIds[0] } as never);

describe('starting', () => {
  test('starts a pod and reports each state', async () => {
    const a = await k.pod('a', 40_000);
    const r = await api(a);
    expect((await wait(r.id)).address).toMatch(/^http/);
    expect(k.seen.filter((e) => e.type === 'pod').map((e) => e.state)).toEqual(['starting', 'ready']);
    expect((await k.coordinator.get(r.id)).state).toBe('ready');
  });

  test('two requests at once never get the same memory', async () => {
    const [a, b] = [await k.pod('a', 70_000), await k.pod('b', 70_000)];
    const both = await Promise.all([api(a), api(b)]);
    // Either may come first.
    expect(both.map((r) => r.state).sort()).toEqual(['starting', 'waiting']);
    const [first, second] = both[0].state === 'starting' ? both : [both[1], both[0]];
    await wait(first.id);
    expect((await k.coordinator.get(second.id)).state).toBe('waiting');
    expect(await state(second.podId)).toBe('queued');
  });

  test('a loaded pod that uses little so far keeps its promised memory', async () => {
    const a = await k.pod('a', 70_000);
    await k.ready(a);
    k.sim.podsUsedMB = () => 1000;
    const r = await api(await k.pod('b', 70_000));
    expect(r.state).toBe('waiting');
  });

  test('two requests for one pod share one start', async () => {
    const a = await k.pod('a', 1000);
    const [r1, r2] = await Promise.all([api(a), api(a)]);
    await Promise.all([wait(r1.id), wait(r2.id)]);
    expect(k.seen.filter((e) => e.type === 'pod' && e.state === 'starting')).toHaveLength(1);
  });

  test('a blocked large request does not hold back a small one', async () => {
    const [a, big, small] = [await k.pod('a', 60_000), await k.pod('big', 100_000), await k.pod('small', 10_000)];
    await k.ready(a);
    expect((await api(big)).state).toBe('waiting');
    await wait((await api(small)).id);
  });

  test('fails at once when the machine is too small', async () => {
    const r = await api(await k.pod('huge', 500_000));
    expect(r).toMatchObject({ state: 'failed', error: 'insufficient_total_memory' });
    await expect(wait(r.id)).rejects.toMatchObject({ code: 'insufficient_total_memory' });
  });

  test('a pod that dies while loading fails its requests', async () => {
    await k.close();
    k = await testKiln({ loadMs: 60_000 });
    const a = await k.pod('a', 1000);
    const r = await api(a);
    const waiting = expect(wait(r.id)).rejects.toMatchObject({ code: 'pod_failed' });
    await expect.poll(async () => (await k.sim.list()).length).toBe(1);
    k.sim.crash(a, 137);
    await waiting;
    expect(await k.pods.get(a)).toMatchObject({ state: 'error', error: 'pod_failed' });
  });
});

test('stopping a crashed pod clears the error and its leftover container', async () => {
  const a = await k.pod('a', 1000);
  await k.ready(a);
  k.sim.crash(a, 1);
  await expect.poll(() => state(a)).toBe('error');
  expect(await k.sim.list()).toHaveLength(1);
  await k.coordinator.stopPod(a, 'test');
  expect(await k.pods.get(a)).toMatchObject({ state: 'stopped', error: null });
  expect(await k.sim.list()).toEqual([]);
});

describe('conflicts', () => {
  test('rule: waits, then goes ahead once the blocker passes its idle limit', async () => {
    const [a, b] = [await k.pod('a', 70_000), await k.pod('b', 70_000)];
    await k.ready(a);
    const r = await api(b);
    expect(r).toMatchObject({ state: 'waiting', blockers: [a] });
    await k.pass(599);
    expect((await k.coordinator.get(r.id)).state).toBe('waiting');
    await k.pass(2);
    await wait(r.id);
    expect(await state(a)).toBe('stopped');
  });

  test('rule: a busy pod stays, however long it takes', async () => {
    const [a, b] = [await k.pod('a', 70_000), await k.pod('b', 70_000)];
    await k.ready(a);
    k.busy.add(a);
    const r = await api(b);
    await k.pass(800);
    expect((await k.coordinator.get(r.id)).state).toBe('waiting');
    expect(await state(a)).toBe('ready');
  });

  test('an app swaps its own model at once, but not one another app has selected', async () => {
    const [a, b] = [await k.pod('a', 70_000), await k.pod('b', 70_000)];
    const one = await app('one', a, b);
    await k.ready(a);
    await wait((await api(b, { appId: one.id })).id);
    expect(await state(a)).toBe('stopped');

    await app('two', b);
    expect((await api(a, { appId: one.id })).state).toBe('waiting');
  });

  test('manual: proposes what to stop and only acts after confirmation', async () => {
    const [a, b] = [await k.pod('a', 70_000), await k.pod('b', 70_000)];
    await k.ready(a);
    const r = await k.coordinator.request({ podId: b, origin: 'manual', policy: 'rule' });
    expect(r).toMatchObject({ state: 'needs_confirmation', proposal: [a] });
    expect(await state(a)).toBe('ready');
    await k.coordinator.confirm(r.id);
    await wait(r.id);
    expect(await state(a)).toBe('stopped');
  });

  test('confirming asks again when other pods would have to go by now', async () => {
    const [a, d, b] = [await k.pod('a', 50_000), await k.pod('d', 50_000), await k.pod('b', 60_000)];
    await k.ready(a);
    await k.pass(10);
    await k.ready(d);
    const r = await k.coordinator.request({ podId: b, origin: 'manual', policy: 'rule' });
    expect(r.proposal).toEqual([a]);
    await k.pods.update(a, { protected: true });
    expect(await k.coordinator.confirm(r.id)).toMatchObject({ state: 'needs_confirmation', proposal: [d] });
    expect(await state(a)).toBe('ready');
    await k.coordinator.confirm(r.id);
    await wait(r.id);
    expect([await state(a), await state(d)]).toEqual(['ready', 'stopped']);
  });

  test('stopping leaves an audit entry that names the reason', async () => {
    const [a, b] = [await k.pod('a', 70_000), await k.pod('b', 70_000)];
    const one = await app('one', a, b);
    await k.ready(a);
    await wait((await api(b, { appId: one.id })).id);
    const entries = await k.db.select().from(audit).where(eq(audit.podId, a));
    expect(entries.find((e) => e.action === 'pod.stop')).toMatchObject({
      actor: 'app:one',
      podName: 'a',
      detail: { madeRoomFor: 'b' },
    });
  });
});

describe('request lifetime', () => {
  const blocked = async (over = {}) => {
    const [a, b] = [await k.pod('a', 70_000), await k.pod('b', 70_000)];
    await k.ready(a);
    k.busy.add(a);
    return { a, b, r: await api(b, over) };
  };

  test('an API request expires after 15 minutes', async () => {
    const { b, r } = await blocked();
    await k.pass(899);
    expect((await k.coordinator.get(r.id)).state).toBe('waiting');
    await k.pass(2);
    expect((await k.coordinator.get(r.id)).state).toBe('expired');
    expect(await state(b)).toBe('stopped');
  });

  test('a question nobody answers expires after 5 minutes', async () => {
    const { r } = await blocked({ policy: 'ask' });
    expect(r.state).toBe('needs_confirmation');
    await k.pass(301);
    expect((await k.coordinator.get(r.id)).state).toBe('expired');
  });

  test('a wake request ends with its last waiter', async () => {
    const { b, r } = await blocked({ origin: 'wake' });
    const second = await api(b, { origin: 'wake' });
    expect(second.id).toBe(r.id);
    const [x, y] = [new AbortController(), new AbortController()];
    const waits = [x, y].map((c) => k.coordinator.waitReady(r.id, c.signal).catch((e) => e.code));
    x.abort();
    await waits[0];
    expect((await k.coordinator.get(r.id)).state).toBe('waiting');
    y.abort();
    expect(await waits[1]).toBe('cancelled');
    await expect.poll(async () => (await k.coordinator.get(r.id)).state).toBe('cancelled');
  });

  test('stops an unused pod by itself only when asked to', async () => {
    const [a, b] = [await k.pod('a', 1000, { idleStopSec: 60 }), await k.pod('b', 1000)];
    await k.ready(a);
    await k.ready(b);
    await k.pass(61);
    await expect.poll(() => state(a)).toBe('stopped');
    expect(await state(b)).toBe('ready');
  });
});

describe('measuring', () => {
  test('stores the peak only after real work', async () => {
    const a = await k.pod('a', 40_000);
    await k.ready(a);
    k.sim.podsUsedMB = () => 52_000;
    await k.pass(5);
    expect((await k.pods.get(a)).need.source).toBe('estimate');
    k.busy.add(a);
    await k.pass(5);
    expect((await k.pods.get(a)).need).toEqual({ mb: 52_000, source: 'measured' });
  });

  test('does not count what a neighbour that just stopped still holds', async () => {
    const [small, big] = [await k.pod('small', 1000), await k.pod('big', 60_000)];
    await k.ready(small);
    await k.ready(big);
    k.busy.add(small);
    k.sim.podsUsedMB = () => 54_000;
    await k.pass(5);
    await k.coordinator.stopPod(big, 'user');
    // The driver gives back tens of gigabytes only bit by bit.
    k.sim.podsUsedMB = () => 40_000;
    await k.pass(5);
    expect((await k.pods.get(small)).need).toEqual({ mb: 1000, source: 'estimate' });
    expect((await k.coordinator.memory()).pods).toMatchObject([{ podId: small, usedMB: 1000 }]);
    k.sim.podsUsedMB = () => 1200;
    await k.pass(60);
    expect((await k.pods.get(small)).need).toEqual({ mb: 1200, source: 'measured' });
  });

  test('does not count a neighbour that leaves while the memory is being read', async () => {
    const [small, big] = [await k.pod('small', 1000), await k.pod('big', 60_000)];
    await k.ready(small);
    await k.ready(big);
    k.busy.add(small);
    await k.pass(60);
    const read = k.probe.read.bind(k.probe);
    vi.spyOn(k.probe, 'read').mockImplementationOnce(async () => {
      const sample = await read();
      await k.coordinator.stopPod(big, 'user');
      return { ...sample, memory: { ...sample.memory, gpuUsedMB: 54_000 } };
    });
    await k.pass(1);
    expect((await k.pods.get(small)).need).toEqual({ mb: 1000, source: 'estimate' });
  });

  test('the update forgets what was measured too high before, and keeps the rest', async () => {
    const [wrong, fine] = [await k.pod('wrong', 1000), await k.pod('fine', 60_000)];
    await k.pods.recordPeak(wrong, 40_583);
    await k.pods.recordPeak(fine, 52_000);
    const file = new URL('../src/db/migrations/0006_honest_peaks.sql', import.meta.url);
    await k.db.execute(sql.raw(await readFile(file, 'utf8')));
    expect((await k.pods.get(wrong)).need).toEqual({ mb: 1000, source: 'estimate' });
    expect((await k.pods.get(fine)).need).toEqual({ mb: 52_000, source: 'measured' });
  });
});

describe('after a restart', () => {
  test('adopts what runs, corrects what is gone and ignores strangers', async () => {
    const [a, b] = [await k.pod('a', 1000), await k.pod('b', 1000)];
    await k.ready(a);
    await k.ready(b);
    await k.coordinator.close();
    await k.sim.stop(b);
    const stranger = randomUUID();
    await k.sim.start({ ...(await k.pods.resolve(a)), id: stranger });
    const before = (await k.sim.list()).find((c) => c.podId === a)?.containerId;

    k = await k.restart();
    await expect.poll(() => state(a)).toBe('ready');
    expect(await state(b)).toBe('stopped');
    const running = await k.sim.list();
    expect(running.find((c) => c.podId === a)?.containerId).toBe(before);
    expect(running.some((c) => c.podId === stranger)).toBe(true);
    expect(await k.db.select().from(pods)).toHaveLength(2);
  });

  test('closes requests that were still open', async () => {
    const [a, b] = [await k.pod('a', 70_000), await k.pod('b', 70_000)];
    await k.ready(a);
    const r = await api(b);
    await k.coordinator.close();
    k = await k.restart();
    expect((await k.coordinator.get(r.id)).state).toBe('cancelled');
    expect(await state(b)).toBe('stopped');
  });
});
