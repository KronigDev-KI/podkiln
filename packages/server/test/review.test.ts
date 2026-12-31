import type { RemoteFile } from '@podkiln/shared';
import { PodkilnError } from '@podkiln/shared';
import type Docker from 'dockerode';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { DemoStore } from '../src/models/demo.ts';
import { DockerRuntime } from '../src/runtime/docker.ts';
import type { ResolvedPod } from '../src/runtime/types.ts';
import { type TestKiln, testKiln } from './helpers/kiln.ts';

let k: TestKiln;
let store: DemoStore;
beforeEach(async () => {
  store = new DemoStore({ files: {}, bytesPerSec: Number.POSITIVE_INFINITY });
  k = await testKiln({ store });
});
afterEach(async () => {
  vi.restoreAllMocks();
  await k.close();
});

const makeApp = (podIds: string[], defaultPodId: string) =>
  k.apps.create({ name: 'S', slug: 's', podIds, defaultPodId, policy: null, wakeOnRequest: true });
const ask = (podId: string, appId: string | null, origin: 'manual' | 'api' = 'manual') =>
  k.coordinator.request({ podId, appId, origin, policy: 'rule' });
const active = async (id: string) => (await k.apps.get(id)).activePodId;
const state = async (id: string) => (await k.pods.get(id)).state;

describe('several choices for one app', () => {
  test('choosing a pod again counts as the newest choice, also when its question was still open', async () => {
    const [a, b, c] = [await k.pod('a', 70_000), await k.pod('b', 70_000), await k.pod('c', 70_000)];
    const app = await makeApp([a, b, c], a);
    await k.ready(a);
    const first = await ask(b, app.id);
    await ask(c, app.id);
    const again = await ask(b, app.id);
    expect(again.id).toBe(first.id);
    await k.coordinator.confirm(again.id);
    expect(await active(app.id)).toBe(b);
  });

  test('taking the newest choice back makes the one before it count again', async () => {
    const [a, b, c] = [await k.pod('a', 70_000), await k.pod('b', 70_000), await k.pod('c', 70_000)];
    const app = await makeApp([a, b, c], a);
    await k.ready(a);
    const older = await ask(b, app.id);
    await k.coordinator.cancel((await ask(c, app.id)).id);
    await k.coordinator.confirm(older.id);
    expect(await active(app.id)).toBe(b);
  });

  test('a choice that was replaced does not come back later and stop the new pod', async () => {
    const [p, a, b] = [await k.pod('p', 60_000), await k.pod('a', 100_000), await k.pod('b', 30_000)];
    const app = await makeApp([p, a, b], p);
    await k.ready(p);
    k.busy.add(p);
    const old = await ask(a, app.id, 'api');
    expect(old.state).toBe('waiting');
    await k.coordinator.waitReady((await ask(b, app.id, 'api')).id, AbortSignal.timeout(3000));
    expect((await k.coordinator.get(old.id)).state).toBe('cancelled');
    k.busy.delete(p);
    await k.pass(5);
    expect([await state(b), await state(a), await active(app.id)]).toEqual(['ready', 'stopped', b]);
  });

  test('work that begins during the switch is not cut off', async () => {
    const [a, b] = [await k.pod('a', 70_000), await k.pod('b', 70_000)];
    const app = await makeApp([a, b], a);
    await k.ready(a);
    const select = k.apps.select.bind(k.apps);
    vi.spyOn(k.apps, 'select').mockImplementationOnce(async (...args) => {
      k.activity.begin(a);
      return select(...args);
    });
    const r = await ask(b, app.id, 'api');
    expect(r.state).toBe('waiting');
    expect(await state(a)).toBe('ready');
    expect(await active(app.id)).toBe(a);
  });
});

const GB = 1024 ** 3;
const file = (name: string): RemoteFile => ({ url: `https://m.example/${name}`, name, sizeBytes: GB, sha256: null });
const load = () => k.models.download({ folder: 'text', files: [file('a.gguf')] });

describe('models', () => {
  test('a running pod survives a restart although its model file is gone; a new start is refused', async () => {
    await load();
    await k.models.idle();
    const model = (await k.models.overview()).models[0];
    const pod = await k.pod('p', 1000, { models: [{ modelId: model?.id, role: 'text' }] });
    await k.ready(pod);
    await store.remove('text/a.gguf');
    await k.models.scan();
    await k.coordinator.close();
    const again = await k.restart();
    await expect.poll(async () => (await again.pods.get(pod)).state).toBe('ready');
    await again.coordinator.stopPod(pod, 'user');
    await expect(again.pods.resolve(pod)).rejects.toMatchObject({ code: 'model_not_found' });
    await again.coordinator.close();
  });

  test('dismissing a failed download leaves a file alone that somebody put there', async () => {
    const fetching = vi.spyOn(store, 'fetch').mockRejectedValue(new PodkilnError('source_forbidden', 'no'));
    const { id } = await load();
    await k.models.idle();
    fetching.mockRestore();
    await store.fetch('text/a.gguf', file('a.gguf'), { signal: AbortSignal.timeout(1000) });
    await k.models.cancel(id);
    expect(await store.exists('text/a.gguf')).toBe(true);
  });

  test('cancelling removes the parts this download had finished', async () => {
    const real = store.fetch.bind(store);
    vi.spyOn(store, 'fetch').mockImplementation((path, f, o) =>
      f.name.includes('-00002-') ? Promise.reject(new PodkilnError('source_not_found', 'no')) : real(path, f, o),
    );
    const names = ['b-00001-of-00002.gguf', 'b-00002-of-00002.gguf'];
    const { id } = await k.models.download({ folder: 'text', files: names.map(file) });
    await k.models.idle();
    expect(await store.exists('text/b-00001-of-00002.gguf')).toBe(true);
    await k.models.cancel(id);
    expect(await store.exists('text/b-00001-of-00002.gguf')).toBe(false);
  });

  test('a scan that overlaps the end of a download keeps the new model', async () => {
    const real = store.scan.bind(store);
    const gate = Promise.withResolvers<void>();
    const looked = Promise.withResolvers<void>();
    vi.spyOn(store, 'scan').mockImplementationOnce(async () => {
      const found = await real();
      looked.resolve();
      await gate.promise;
      return found;
    });
    const scan = k.models.scan();
    await looked.promise;
    await load();
    await k.models.idle();
    gate.resolve();
    await scan;
    expect((await k.models.overview()).models).toHaveLength(1);
  });

  test('a scan does not bring back a model that was deleted meanwhile', async () => {
    await store.fetch('text/a.gguf', file('a.gguf'), { signal: AbortSignal.timeout(1000) });
    const real = store.scan.bind(store);
    vi.spyOn(store, 'scan').mockImplementationOnce(async () => {
      const found = await real();
      await store.remove('text/a.gguf');
      return found;
    });
    await k.models.scan();
    expect((await k.models.overview()).models).toEqual([]);
  });

  test('a download goes on after the database was away at its end', async () => {
    const real = store.fetch.bind(store);
    vi.spyOn(store, 'fetch').mockImplementationOnce(async (...args) => {
      await real(...args);
      const away = () => {
        throw new Error('database away');
      };
      const spies = [
        vi.spyOn(k.db, 'transaction').mockImplementation(away),
        vi.spyOn(k.db, 'update').mockImplementation(away),
      ];
      setTimeout(() => {
        for (const s of spies) s.mockRestore();
      }, 100);
    });
    await load();
    await expect.poll(async () => (await k.models.overview()).models.length, { timeout: 5000 }).toBe(1);
    expect((await k.models.overview()).downloads).toEqual([]);
  });

  test('a download cancelled before its turn loads nothing', async () => {
    const fetching = vi.spyOn(store, 'fetch');
    const { id } = await load();
    // The queue has not picked it yet, or has just done so.
    await k.models.cancel(id);
    await k.models.idle();
    if (fetching.mock.calls.length > 0) expect(await store.exists('text/a.gguf')).toBe(false);
    expect((await k.models.overview()).models).toEqual([]);
  });
});

test('a secret of the template is not hidden by an empty one of the pod', async () => {
  const env = [{ name: 'KEY', kind: 'secret', value: 'hidden' }];
  const spec = { image: 'example/tool:1', ports: [{ container: 1 }], env };
  const { id } = await k.templates.create({ name: 'x', spec } as never);
  const pod = await k.pods.create({ name: 'p', templateId: id, env: [{ name: 'KEY', kind: 'secret' }] } as never);
  expect((await k.pods.resolve(pod.id)).env.KEY).toBe('hidden');
});

test('a pod can be made for an app in one step', async () => {
  const a = await k.pod('a', 1000);
  const app = await makeApp([a], a);
  const b = await k.pod('b', 1000, { appId: app.id });
  expect(await k.apps.get(app.id)).toMatchObject({ podIds: [a, b], defaultPodId: a, activePodId: a });
  const empty = await k.apps.create({
    name: 'E',
    slug: 'e',
    podIds: [],
    defaultPodId: null,
    policy: null,
    wakeOnRequest: true,
  });
  const c = await k.pod('c', 1000, { appId: empty.id });
  expect(await k.apps.get(empty.id)).toMatchObject({ podIds: [c], defaultPodId: c, activePodId: c });
  const before = (await k.pods.list()).length;
  await expect(k.pod('d', 1000, { appId: '00000000-0000-4000-8000-000000000000' })).rejects.toMatchObject({
    code: 'app_not_found',
  });
  expect(await k.pods.list()).toHaveLength(before);
});

describe('a Docker that answers too late', () => {
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const slow = (over: { create?: number; start?: number }) => {
    const running = new Set<string>();
    const remove = async () => void running.clear();
    const docker = {
      listContainers: async () => [],
      getContainer: () => ({ remove }),
      createContainer: async () => {
        await wait(over.create ?? 0);
        running.add('made');
        return {
          id: '1',
          remove,
          start: async () => {
            await wait(over.start ?? 0);
            running.add('started');
          },
        };
      },
    } as unknown as Docker;
    return { running, runtime: new DockerRuntime({ docker, network: 'n', gpuGroups: [], limitMs: 20 }) };
  };
  const pod = { id: 'p', name: 'p', image: 'i', env: {}, volumes: [], gpu: 'none', containerPort: 1, sidecars: [] };

  test.each([{ create: 150 }, { start: 200 }])('leaves no container behind (%o)', async (over) => {
    const { running, runtime } = slow(over);
    await expect(runtime.start(pod as unknown as ResolvedPod)).rejects.toThrow(/did not answer/);
    await wait(300);
    expect([...running]).toEqual([]);
  });
});
