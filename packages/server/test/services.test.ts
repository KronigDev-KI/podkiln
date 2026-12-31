import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { apiKeys, apps, models, pods, templates } from '../src/db/schema.ts';
import { decryptSecret, encryptSecret } from '../src/services/secrets.ts';
import { type TestKiln, testKiln } from './helpers/kiln.ts';

describe('secrets', () => {
  const key = randomBytes(32);
  test('round trip, with a different box every time', () => {
    const box = encryptSecret('hush', key);
    expect(decryptSecret(box, key)).toBe('hush');
    expect(encryptSecret('hush', key)).not.toBe(box);
  });
  test('a tampered box or another key fails', () => {
    const box = Buffer.from(encryptSecret('hush', key), 'base64');
    box[box.length - 1] = (box[box.length - 1] ?? 0) ^ 1;
    expect(() => decryptSecret(box.toString('base64'), key)).toThrow();
    expect(() => decryptSecret(encryptSecret('hush', key), randomBytes(32))).toThrow();
  });
});

describe('templates, pods and apps', () => {
  let k: TestKiln;
  beforeAll(async () => {
    k = await testKiln();
  });
  afterAll(() => k.close());

  const spec = (over = {}) =>
    ({
      image: 'example/tool:1',
      adapter: 'koboldcpp',
      ports: [{ container: 5001 }],
      memoryMB: 1000,
      volumes: [{ host: 'models', container: '/m', readOnly: true }],
      env: [
        { name: 'TOKEN', value: 'hush', kind: 'secret' },
        {
          name: 'ARGS',
          value: '--model {{model.text.path}}{{#model.image}} --sdmodel {{model.image.path}}{{/model.image}}',
          kind: 'placeholder',
        },
      ],
      ...over,
    }) as never;
  const model = async (name: string, gb: number) => {
    const [m] = await k.db
      .insert(models)
      .values({ name, path: `text/${name}.gguf`, sizeBytes: gb * 1024 ** 3 })
      .returning();
    return m?.id ?? '';
  };

  test('secret values are encrypted at rest, hidden from reads and kept on update', async () => {
    const t = await k.templates.create({ name: 'S', spec: spec() });
    expect(JSON.stringify(await k.db.select().from(templates))).not.toContain('hush');
    expect(JSON.stringify(t)).not.toContain('hush');
    expect(t.spec.env[0]).toEqual({ name: 'TOKEN', kind: 'secret', set: true });

    await k.templates.update(t.id, { name: 'S2', spec: spec({ env: [{ name: 'TOKEN', kind: 'secret' }] }) });
    const pod = await k.pods.create({ name: 'P', templateId: t.id } as never);
    expect((await k.pods.resolve(pod.id)).env).toEqual({ TOKEN: 'hush' });
    expect(JSON.stringify(await k.db.select().from(pods))).not.toContain('hush');
  });

  test('resolves models, own env values and memory', async () => {
    const t = await k.templates.create({ name: 'M', spec: spec() });
    const modelId = await model('tiny', 10);
    const pod = await k.pods.create({
      name: 'P',
      templateId: t.id,
      models: [{ modelId, role: 'text' }],
      env: [{ name: 'EXTRA', value: '1', kind: 'plain' }],
    } as never);
    const r = await k.pods.resolve(pod.id);
    expect(r.env).toEqual({ TOKEN: 'hush', ARGS: '--model /m/text/tiny.gguf', EXTRA: '1' });
    expect(r.models).toEqual([{ role: 'text', name: 'tiny' }]);
    expect(r.volumes[0]?.host).toMatch(/podkiln-test-data[\\/]models$/);
    expect(pod.need).toEqual({ mb: 1000 + Math.ceil(10 * 1024 * 1.08), source: 'estimate' });
  });

  test('a template edit reaches a pod only on request', async () => {
    const t = await k.templates.create({ name: 'T', spec: spec({ env: [] }) });
    const pod = await k.pods.create({ name: 'P', templateId: t.id } as never);
    await k.templates.update(t.id, { name: 'T', spec: spec({ env: [], image: 'example/tool:2' }) });
    expect((await k.pods.resolve(pod.id)).image).toBe('example/tool:1');
    await k.pods.updateFromTemplate(pod.id);
    expect((await k.pods.resolve(pod.id)).image).toBe('example/tool:2');
  });

  test('refuses host folders outside the allowed roots when saving', async () => {
    const bad = spec({ volumes: [{ host: '../../etc', container: '/x', readOnly: false }] });
    await expect(k.templates.create({ name: 'X', spec: bad })).rejects.toMatchObject({ code: 'path_not_allowed' });
  });

  test('a pod gets no folder inside one that another pod may change, and the other way round', async () => {
    const make = async (name: string, host: string, readOnly: boolean) => {
      const at = await k.templates.create({
        name,
        spec: spec({ env: [], volumes: [{ host, container: '/v', readOnly }] }),
      });
      return { at, pod: () => k.pods.create({ name, templateId: at.id } as never) };
    };
    const refused = { code: 'path_not_allowed' };
    const outer = await (await make('Outer', 'shared', false)).pod();
    await expect((await make('Inner', 'shared/in', true)).pod()).rejects.toMatchObject(refused);
    const other = await make('Other', 'free/in', true);
    const inner = await other.pod();
    await expect((await make('Around', 'free', false)).pod()).rejects.toMatchObject(refused);

    await k.templates.update(other.at.id, {
      name: 'Other',
      spec: spec({ env: [], volumes: [{ host: 'shared/in', container: '/v', readOnly: true }] }),
    });
    await expect(k.pods.updateFromTemplate(inner.id)).rejects.toMatchObject(refused);
    expect((await k.pods.resolve(inner.id)).volumes[0]?.host).toMatch(/in$/);
    await k.pods.remove(outer.id);
    await k.pods.updateFromTemplate(inner.id);
    await k.pods.remove(inner.id);
  });

  test('volumes belong to pods, stay when they go and take the place of template folders', async () => {
    const t = await k.templates.create({
      name: 'V',
      spec: spec({
        env: [],
        volumes: [
          { host: 'models', container: '/m', readOnly: true },
          { host: 'tool', container: '/data/', readOnly: false },
        ],
      }),
    });
    const [chat, extra] = [await k.volumes.create({ name: 'Chat Ü 1' }), await k.volumes.create({ name: '../..' })];
    expect(chat.path).toMatch(/^volumes\/chat-u-1-[0-9a-f]{8}$/);
    expect(extra.path).toMatch(/^volumes\/volume-[0-9a-f]{8}$/);
    const pod = await k.pods.create({
      name: 'P',
      templateId: t.id,
      volumes: [{ volumeId: chat.id, container: '/data' }],
    } as never);
    expect(pod.volumes).toEqual([
      { volumeId: chat.id, name: 'Chat Ü 1', container: '/data', readOnly: false, sidecar: null },
    ]);
    const hosts = async (id: string) =>
      (await k.pods.resolve(id)).volumes.map((v) => [v.host.split(/[\\/]/).at(-1), v.container]);
    const folder = (v: { path: string }) => v.path.split('/').at(-1);
    expect(await hosts(pod.id)).toEqual([
      ['models', '/m'],
      [folder(chat), '/data'],
    ]);

    // Two pods may share one; another setting and a new name leave it alone.
    const second = await k.pods.create({
      name: 'Q',
      templateId: t.id,
      volumes: [{ volumeId: chat.id, container: '/chat', readOnly: true }],
    } as never);
    await k.pods.configure(pod.id, { env: [], models: [] } as never);
    await k.pods.updateFromTemplate(pod.id);
    await k.volumes.rename(chat.id, { name: 'Talk' });
    expect(await hosts(pod.id)).toContainEqual([folder(chat), '/data']);
    expect(await k.volumes.get(chat.id)).toMatchObject({
      name: 'Talk',
      path: chat.path,
      sizeBytes: 0,
      pods: [
        { id: pod.id, name: 'P' },
        { id: second.id, name: 'Q' },
      ],
    });
    await expect(k.volumes.remove(chat.id)).rejects.toMatchObject({ code: 'volume_in_use' });

    const set = (volumeId: string, container: string) =>
      k.pods.setVolumes(pod.id, [{ volumeId, container, readOnly: false, sidecar: null }]);
    await expect(set(extra.id, '/m/')).rejects.toMatchObject({ code: 'path_taken' });
    await expect(set(crypto.randomUUID(), '/x')).rejects.toMatchObject({ code: 'volume_not_found' });
    expect((await set(extra.id, '/x/')).volumes).toMatchObject([{ name: '../..', container: '/x' }]);
    expect(await hosts(pod.id)).toEqual([
      ['models', '/m'],
      ['tool', '/data/'],
      [folder(extra), '/x'],
    ]);

    await k.pods.remove(second.id);
    await k.volumes.remove(chat.id);
    await k.pods.remove(pod.id);
    expect((await k.volumes.list()).map((v) => v.id)).toEqual([extra.id]);
    await k.volumes.remove(extra.id);
    await expect(k.volumes.remove(extra.id)).rejects.toMatchObject({ code: 'volume_not_found' });
  });

  test('a volume that cannot be removed stays in the list, and one that cannot be measured has no size', async () => {
    const v = await k.volumes.create({ name: 'Stuck' });
    const real = [k.sim.removeFolder, k.sim.folderSizes] as const;
    k.sim.removeFolder = () => Promise.reject(new Error('disk is gone'));
    k.sim.folderSizes = () => Promise.reject(new Error('disk is gone'));
    try {
      await expect(k.volumes.remove(v.id)).rejects.toThrow('disk is gone');
      await k.pass(31);
      expect(await k.volumes.list()).toMatchObject([{ id: v.id, sizeBytes: null }]);
    } finally {
      [k.sim.removeFolder, k.sim.folderSizes] = real;
    }
    await k.volumes.remove(v.id);
    expect(await k.volumes.list()).toEqual([]);
  });

  test('a running pod can be neither changed nor deleted', async () => {
    const id = await k.pod('run', 1000);
    await k.ready(id);
    await expect(k.pods.remove(id)).rejects.toMatchObject({ code: 'pod_running' });
    await expect(k.pods.updateFromTemplate(id)).rejects.toMatchObject({ code: 'pod_running' });
    await expect(k.pods.setVolumes(id, [])).rejects.toMatchObject({ code: 'pod_running' });
    await k.coordinator.stopPod(id, 'test');
    await k.pods.remove(id);
  });

  test('app addresses are found by secret, stored unreadable and replaceable', async () => {
    const podId = await k.pod('a', 1000);
    const app = await k.apps.create({
      name: 'Storyteller',
      slug: 'storyteller',
      podIds: [podId],
      defaultPodId: podId,
    } as never);
    const secret = await k.apps.endpointSecret(app.id);
    expect(secret.length).toBeGreaterThanOrEqual(32);
    expect((await k.apps.findByEndpoint(secret))?.id).toBe(app.id);
    expect(app.activePodId).toBe(podId);
    expect(JSON.stringify(await k.db.select().from(apps))).not.toContain(secret);
    await k.apps.rotateEndpoint(app.id);
    expect(await k.apps.findByEndpoint(secret)).toBeNull();
  });

  test('a default pod must be on the list, and slugs are unique', async () => {
    const podId = await k.pod('b', 1000);
    await expect(
      k.apps.create({ name: 'X', slug: 'x', podIds: [], defaultPodId: podId } as never),
    ).rejects.toMatchObject({ code: 'pod_not_allowed' });
    await k.apps.create({ name: 'Studio', slug: 'studio', podIds: [] } as never);
    await expect(k.apps.create({ name: 'Studio', slug: 'studio', podIds: [] } as never)).rejects.toMatchObject({
      code: 'conflict',
    });
  });

  test('the database never holds a readable API key', async () => {
    expect(await k.db.select().from(apiKeys)).toEqual([]);
  });
});
