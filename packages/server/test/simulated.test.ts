import { randomUUID } from 'node:crypto';
import { afterEach, expect, test } from 'vitest';
import { adapters } from '../src/adapters/index.ts';
import { createSimulatedProbe } from '../src/host/simulated.ts';
import { SimulatedRuntime } from '../src/runtime/simulated.ts';
import type { ResolvedPod } from '../src/runtime/types.ts';

let rt: SimulatedRuntime;
afterEach(() => rt.close());

const pod = (over: Partial<ResolvedPod> = {}): ResolvedPod => ({
  id: 'p1',
  name: 'Pod',
  image: 'x:1',
  env: {},
  volumes: [],
  gpu: 'none',
  containerPort: 1,
  adapter: 'koboldcpp',
  models: [{ role: 'text', name: 'tiny' }],
  memoryMB: 40_000,
  graceSec: 0,
  startTimeoutSec: 5,
  ...over,
});

test('loads a model, uses memory for it and gives it back', async () => {
  rt = new SimulatedRuntime({ totalMB: 128_000, loadMs: 120 });
  const probe = createSimulatedProbe(rt);
  const { address } = await rt.start(pod());
  expect(await adapters.koboldcpp.ready(address, pod())).toBe(false);
  await expect.poll(() => adapters.koboldcpp.ready(address, pod())).toBe(true);
  expect((await probe.read()).memory.gpuUsedMB).toBe(40_000);
  await rt.stop('p1', 0);
  expect((await probe.read()).memory.gpuUsedMB).toBe(0);
  expect(await rt.list()).toEqual([]);
});

test('is busy while it generates', async () => {
  rt = new SimulatedRuntime({ totalMB: 128_000, loadMs: 0, tokenMs: 15 });
  const { address } = await rt.start(pod());
  const res = await fetch(`${address}/api/extra/generate/stream`, { method: 'POST', body: '{}' });
  expect(res.headers.get('content-type')).toContain('text/event-stream');
  expect(await adapters.koboldcpp.busy(address)).toBe(true);
  expect(await res.text()).toMatch(/event: message\ndata: \{"token":/);
  expect(await adapters.koboldcpp.busy(address)).toBe(false);
});

test('works through a ComfyUI queue', async () => {
  rt = new SimulatedRuntime({ totalMB: 128_000, loadMs: 0, renderMs: 80 });
  const comfy = pod({ adapter: 'comfyui' });
  const { address } = await rt.start(comfy);
  expect(await adapters.comfyui.ready(address, comfy)).toBe(true);
  await fetch(`${address}/prompt`, { method: 'POST', body: '{}' });
  expect(await adapters.comfyui.busy(address)).toBe(true);
  await expect.poll(() => adapters.comfyui.busy(address)).toBe(false);
});

test('can crash a pod', async () => {
  rt = new SimulatedRuntime({ totalMB: 128_000, loadMs: 0 });
  const exits: unknown[] = [];
  rt.onExit((...a) => exits.push(a));
  await rt.start(pod());
  rt.crash('p1', 137);
  expect(exits).toEqual([['p1', 137]]);
  expect((await rt.list())[0]).toMatchObject({ podId: 'p1', running: false });
});

test('a followed log stays open until the pod stops', async () => {
  const sim = new SimulatedRuntime({ totalMB: 1000, loadMs: 0 });
  const id = randomUUID();
  await sim.start({ id, name: 'a', image: 'example/tool:1', models: [], adapter: 'generic', memoryMB: 1 } as never);
  const lines: string[] = [];
  let over = false;
  const reading = (async () => {
    for await (const l of sim.logs(id, { tail: 10, follow: true })) lines.push(l);
    over = true;
  })();
  await expect.poll(() => lines.length).toBeGreaterThan(0);
  expect(over).toBe(false);
  await sim.stop(id);
  await reading;
  expect(over).toBe(true);
});
