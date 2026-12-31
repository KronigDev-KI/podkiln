import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { pods, templates } from '../src/db/schema.ts';
import type { ResolvedPod } from '../src/runtime/types.ts';
import { type TestKiln, testKiln } from './helpers/kiln.ts';

let k: TestKiln;
beforeEach(async () => {
  k = await testKiln();
});
afterEach(() => k.close());

const state = async (id: string) => (await k.pods.get(id)).state;
const db = {
  name: 'db',
  image: 'example/db:1',
  env: [
    { name: 'PASSWORD', value: 'hush', kind: 'secret' },
    { name: 'FOR', value: '{{pod.name}}', kind: 'placeholder' },
  ],
  volumes: [
    { host: 'db', container: '/var/db' },
    { host: 'models', container: '/weights', readOnly: true },
  ],
  port: 5432,
};
const cache = { name: 'cache', image: 'example/cache:1' };

async function template(over = {}) {
  return k.templates.create({
    name: 'Shop',
    spec: { image: 'example/tool:1', ports: [{ container: 80 }], memoryMB: 1000, sidecars: [db, cache], ...over },
  } as never);
}
const make = async (over = {}, spec = {}) =>
  k.pods.create({ name: 'shop', templateId: (await template(spec)).id, ...over } as never);

describe('more containers in one pod', () => {
  test('get their own image, variables and folders', async () => {
    const pod = await make();
    const r = await k.pods.resolve(pod.id);
    expect(r.sidecars).toMatchObject([
      { name: 'db', image: 'example/db:1', env: { PASSWORD: 'hush', FOR: 'shop' }, port: 5432, gpu: 'none' },
      { name: 'cache', image: 'example/cache:1', env: {}, volumes: [] },
    ]);
    expect(r.sidecars[0]?.volumes.map((v) => [v.host.split(/[\\/]/).at(-1), v.container])).toEqual([
      ['db', '/var/db'],
      ['models', '/weights'],
    ]);
    expect(r.env).toEqual({});
  });

  test('keep their secrets to themselves', async () => {
    const pod = await make();
    const shown = JSON.stringify([await k.templates.list(), await k.pods.list()]);
    expect(shown).not.toContain('hush');
    expect(pod.template.sidecars[0]?.env[0]).toEqual({ name: 'PASSWORD', kind: 'secret', set: true });
    const stored = [await k.db.select().from(templates), await k.db.select().from(pods)];
    expect(JSON.stringify(stored)).not.toContain('hush');
    expect(JSON.stringify(await k.templates.export(pod.templateId ?? ''))).not.toMatch(/hush|"set"/);

    // Saved again without the value, as the form does it. The same name in another container has none.
    const [password] = [{ name: 'PASSWORD', kind: 'secret' }];
    const spec = { image: 'example/tool:1', ports: [{ container: 80 }] };
    const sidecars = [
      { ...db, env: [password] },
      { ...cache, env: [password] },
    ];
    await k.templates.update(pod.templateId ?? '', { name: 'Shop', spec: { ...spec, sidecars } } as never);
    await k.pods.updateFromTemplate(pod.id);
    const r = await k.pods.resolve(pod.id);
    expect(r.sidecars.map((c) => c.env.PASSWORD || null)).toEqual(['hush', null]);
  });

  test('take volumes, which leave with their container', async () => {
    const [data, more] = [await k.volumes.create({ name: 'Data' }), await k.volumes.create({ name: 'More' })];
    const at = (volumeId: string, container: string, sidecar: string | null = null) => ({
      volumeId,
      container,
      readOnly: false,
      sidecar,
    });
    const pod = await make({ volumes: [at(data.id, '/var/db', 'db'), at(more.id, '/var/db')] });
    expect(pod.volumes.map((v) => [v.name, v.sidecar])).toEqual([
      ['More', null],
      ['Data', 'db'],
    ]);
    const r = await k.pods.resolve(pod.id);
    const last = (c: { volumes: { host: string }[] } | undefined) =>
      c?.volumes.map((v) =>
        v.host
          .split(/[\\/]/)
          .at(-1)
          ?.replace(/-[0-9a-f]{8}$/, ''),
      );
    expect([last(r), last(r.sidecars[0])]).toEqual([['more'], ['models', 'data']]);

    await expect(k.pods.setVolumes(pod.id, [at(data.id, '/x', 'nope')])).rejects.toMatchObject({
      code: 'invalid_input',
    });
    await expect(k.pods.setVolumes(pod.id, [at(data.id, '/weights', 'db')])).rejects.toMatchObject({
      code: 'path_taken',
    });
    const spec = { image: 'example/tool:1', ports: [{ container: 80 }], sidecars: [cache] };
    await k.templates.update(pod.templateId ?? '', { name: 'Shop', spec } as never);
    expect((await k.pods.updateFromTemplate(pod.id)).volumes.map((v) => v.name)).toEqual(['More']);
    expect(await k.volumes.get(data.id)).toMatchObject({ pods: [] });
  });

  test('may not reach outside the allowed folders', async () => {
    const outside = { ...cache, volumes: [{ host: '../..', container: '/x' }] };
    await expect(template({ sidecars: [outside] })).rejects.toMatchObject({ code: 'path_not_allowed' });
  });

  test('load all their images first, each with the sign-in for its registry', async () => {
    await k.registries.create({ host: 'registry.example', username: 'me', password: 'secret' });
    const pulled: [string, string | undefined][] = [];
    k.sim.pull = async (image, onProgress, auth) => {
      pulled.push([image, auth?.username]);
      onProgress(50);
    };
    const sidecars = [db, { ...cache, image: 'registry.example/team/cache:1' }];
    const pod = await make({}, { sidecars });
    await k.ready(pod.id);
    expect(pulled).toEqual([
      ['example/tool:1', undefined],
      ['example/db:1', undefined],
      ['registry.example/team/cache:1', 'me'],
    ]);
    const seen = k.seen.flatMap((e) => (e.type === 'pull' ? [e.percent] : []));
    expect(seen).toEqual([16, 50, 83]);
  });

  test('start before the program, which waits until they listen', async () => {
    const start = k.sim.start.bind(k.sim);
    const order: string[] = [];
    const address = k.sim.addressOf.bind(k.sim);
    let open = false;
    k.sim.addressOf = (id, port) => (open ? address(id, port) : 'http://127.0.0.1:1');
    k.sim.start = (pod: ResolvedPod, before) =>
      start(pod, async () => {
        order.push('sidecars');
        await before?.();
        order.push('program');
      });
    const pod = await make();
    const ready = k.ready(pod.id);
    await expect.poll(() => order).toEqual(['sidecars']);
    await new Promise((r) => setTimeout(r, 60));
    expect(order).toEqual(['sidecars']);
    open = true;
    await ready;
    expect(order).toEqual(['sidecars', 'program']);
  });

  test('go down together when one of them breaks', async () => {
    const pod = await make();
    await k.ready(pod.id);
    const halted: string[] = [];
    const halt = k.sim.halt.bind(k.sim);
    k.sim.halt = async (id) => {
      halted.push(id);
      // The memory is not free before everything is down.
      expect((await k.coordinator.memory()).pods).toMatchObject([{ podId: pod.id, state: 'stopping' }]);
      await halt(id);
    };
    k.sim.crash(pod.id, 1, 'db');
    await expect.poll(() => state(pod.id)).toBe('error');
    expect(halted).toEqual([pod.id]);
    expect((await k.coordinator.memory()).pods).toEqual([]);
    const [entry] = await k.audit.list(1);
    expect(entry).toMatchObject({ action: 'pod.failed', detail: { message: expect.stringContaining('"db"') } });
    // It can start again afterwards.
    await k.ready(pod.id);
  });
});

describe('while the rest of a broken pod goes down', () => {
  /** A pod whose container broke while the others need a moment to stop. */
  async function broken() {
    const pod = await make({ autoStart: true });
    await k.ready(pod.id);
    const down = Promise.withResolvers<void>();
    const halt = k.sim.halt.bind(k.sim);
    k.sim.halt = async (id) => {
      await down.promise;
      await halt(id);
    };
    k.sim.crash(pod.id, 1, 'db');
    await expect.poll(() => state(pod.id)).toBe('stopping');
    return { id: pod.id, down: () => down.resolve() };
  }

  test('it can be stopped, and then it is off for good', async () => {
    const { id, down } = await broken();
    const stop = k.coordinator.stopPod(id, 'user');
    down();
    await stop;
    expect(await state(id)).toBe('stopped');
    expect((await k.pods.row(id)).wanted).toBe(false);
    expect(await k.sim.list()).toEqual([]);
  });

  test('a new request does not fail with it but starts it anew', async () => {
    const { id, down } = await broken();
    const r = await k.coordinator.request({ podId: id, origin: 'manual', policy: 'rule' });
    expect(r.state).toBe('waiting');
    down();
    await k.coordinator.waitReady(r.id, AbortSignal.timeout(5000));
    expect(await state(id)).toBe('ready');
  });
});

describe('downloads', () => {
  /** Holds back the first image until the test lets it go. */
  function slowly() {
    const pulled: string[] = [];
    const first = Promise.withResolvers<void>();
    k.sim.pull = async (image) => {
      pulled.push(image);
      await first.promise;
    };
    return { pulled, go: () => first.resolve() };
  }
  const settled = () => new Promise((r) => setTimeout(r, 50));

  test('end with the image that is on its way when the pod is stopped', async () => {
    const { pulled, go } = slowly();
    const pod = await make();
    await k.coordinator.request({ podId: pod.id, origin: 'manual', policy: 'rule' });
    await expect.poll(() => pulled).toHaveLength(1);
    await k.coordinator.stopPod(pod.id, 'user');
    go();
    await settled();
    expect(pulled).toHaveLength(1);
  });

  test('end the same way when a start that still waits is withdrawn', async () => {
    const other = await k.pod('other', 110_000);
    await k.ready(other);
    await k.pass(3600);
    const { pulled, go } = slowly();
    k.sim.hasImage = async () => false;
    const pod = await make({}, { memoryMB: 100_000 });
    const r = await k.coordinator.request({ podId: pod.id, origin: 'api', policy: 'rule' });
    await expect.poll(() => pulled).toHaveLength(1);
    await k.coordinator.cancel(r.id);
    go();
    await settled();
    expect(pulled).toHaveLength(1);
    expect(await state(other)).toBe('ready');
  });
});

describe('after the machine was off', () => {
  const powerCut = async () => {
    await k.coordinator.close();
    await k.sim.close();
    k = await k.restart();
    await k.coordinator.resume();
  };

  test('only pods come back that shall and that ran before', async () => {
    const auto = { autoStart: true };
    const [ran, off, plain] = [await k.pod('ran', 1000, auto), await k.pod('off', 1000, auto), await k.pod('p', 1000)];
    for (const id of [ran, off, plain]) await k.ready(id);
    await k.coordinator.stopPod(off, 'user');
    await powerCut();
    await expect.poll(() => state(ran)).toBe('ready');
    expect([await state(off), await state(plain)]).toEqual(['stopped', 'stopped']);
    expect((await k.audit.list(1))[0]).toMatchObject({ actor: 'system', action: 'pod.start', podName: 'ran' });
    await powerCut();
    await expect.poll(() => state(ran)).toBe('ready');
  });

  test('a pod that stopped for another one or by itself stays off', async () => {
    const auto = { autoStart: true };
    const [idle, first, second] = [
      await k.pod('idle', 1000, { ...auto, idleStopSec: 60 }),
      await k.pod('first', 70_000, auto),
      await k.pod('second', 70_000, auto),
    ];
    await k.ready(idle);
    await k.pass(61);
    await expect.poll(() => state(idle)).toBe('stopped');
    await k.ready(first);
    const r = await k.coordinator.request({ podId: second, origin: 'manual', policy: 'rule' });
    await k.coordinator.confirm(r.id);
    await k.coordinator.waitReady(r.id, AbortSignal.timeout(5000));
    await powerCut();
    await expect.poll(() => state(second)).toBe('ready');
    expect([await state(idle), await state(first)]).toEqual(['stopped', 'stopped']);
  });

  test('one that broke with the machine comes back, one that broke long before does not', async () => {
    const auto = { autoStart: true };
    const [before, now] = [await k.pod('before', 1000, auto), await k.pod('now', 1000, auto)];
    await k.ready(before);
    await k.ready(now);
    k.sim.crash(before, 1);
    await expect.poll(() => state(before)).toBe('error');
    await k.pass(61);
    k.sim.crash(now, 137);
    await expect.poll(() => state(now)).toBe('error');
    await powerCut();
    await expect.poll(() => state(now)).toBe('ready');
    expect(await state(before)).toBe('error');
  });

  test('the rule in the settings decides if they do not fit', async () => {
    const [ran, other] = [await k.pod('ran', 100_000, { autoStart: true }), await k.pod('other', 100_000)];
    await k.ready(ran);
    await k.settings.set({ ...(await k.settings.get()), policy: 'ask' });
    await k.coordinator.close();
    await k.sim.close();
    k = await k.restart();
    await k.ready(other);
    await k.pass(3600);
    await k.coordinator.resume();
    expect(k.coordinator.listOpen()).toMatchObject([{ podId: ran, state: 'needs_confirmation' }]);
    expect(await state(other)).toBe('ready');
  });

  test('one that cannot start does not keep the others off', async () => {
    const auto = { autoStart: true };
    const [a, b] = [await k.pod('a', 1000, auto), await k.pod('b', 1000, auto)];
    await k.ready(a);
    await k.ready(b);
    const row = await k.pods.row(a);
    const spec = row.spec as { template: object };
    const broken = { ...spec, template: { ...spec.template, volumes: [{ host: '../..', container: '/x' }] } };
    await k.db.update(pods).set({ spec: broken }).where(eq(pods.id, a));
    await powerCut();
    await expect.poll(() => state(b)).toBe('ready');
    expect(await state(a)).not.toBe('ready');
  });
});

describe('work without an open request', () => {
  const cpu = (value: number | null) => {
    k.sim.stats = async () => {
      if (value === null) throw new Error('no answer');
      return { cpuPct: value, memMB: 1 };
    };
  };
  const pod = async (busyCpuPct?: number) => {
    const { id } = await make({ idleStopSec: 60 }, { sidecars: [], ...(busyCpuPct && { busyCpuPct }) });
    await k.ready(id);
    return id;
  };

  test('shows in the load, and keeps the pod from being stopped', async () => {
    const id = await pod(2);
    cpu(2.4);
    await k.pass(61);
    expect(await k.coordinator.isBusy(id)).toBe(true);
    await k.pass(600);
    expect(await state(id)).toBe('ready');
    cpu(0.3);
    await k.pass(30);
    expect(await k.coordinator.isBusy(id)).toBe(false);
    expect(await state(id)).toBe('ready');
    await k.pass(61);
    await expect.poll(() => state(id)).toBe('stopped');
  });

  test('is assumed when the load cannot be read', async () => {
    const id = await pod(2);
    cpu(null);
    await k.pass(61);
    expect(await k.coordinator.isBusy(id)).toBe(true);
  });

  test('does not count for pods that did not ask for it', async () => {
    const id = await pod();
    k.sim.stats = () => expect.unreachable('nobody needs this');
    await k.pass(1);
    expect(await k.coordinator.isBusy(id)).toBe(false);
  });
});
