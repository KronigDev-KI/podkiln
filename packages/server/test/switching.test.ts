import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { audit } from '../src/db/schema.ts';
import { type TestKiln, testKiln } from './helpers/kiln.ts';

let k: TestKiln;
beforeEach(async () => {
  k = await testKiln();
});
afterEach(() => k.close());

const state = async (id: string) => (await k.pods.get(id)).state;
const start = (podId: string, appId: string | null = null) =>
  k.coordinator.request({ podId, appId, origin: 'manual', policy: 'rule' });

describe('switching the model of an app', () => {
  const studio = async () => {
    const [a, b] = [await k.pod('a', 70_000), await k.pod('b', 70_000)];
    const app = await k.apps.create({
      name: 'Studio',
      slug: 'studio',
      podIds: [a, b],
      defaultPodId: a,
      policy: null,
      wakeOnRequest: true,
    });
    await k.ready(a);
    // Selected elsewhere too, so the switch has to ask.
    await k.apps.create({
      name: 'Other',
      slug: 'other',
      podIds: [a],
      defaultPodId: a,
      policy: null,
      wakeOnRequest: true,
    });
    const active = async () => (await k.apps.get(app.id)).activePodId;
    return { a, b, app, active };
  };

  test('a cancelled switch leaves the app with the pod that still runs', async () => {
    const { a, b, app, active } = await studio();
    const r = await start(b, app.id);
    expect(r.state).toBe('needs_confirmation');
    expect(await active()).toBe(a);
    await k.coordinator.cancel(r.id);
    expect(await active()).toBe(a);
  });

  test('a confirmed switch points the app at the new pod', async () => {
    const { b, app, active } = await studio();
    const r = await start(b, app.id);
    await k.coordinator.confirm(r.id);
    expect(await active()).toBe(b);
  });

  test('a pod that runs already is selected at once', async () => {
    const [a, b] = [await k.pod('a', 1000), await k.pod('b', 1000)];
    const spec = { name: 'S', slug: 's', podIds: [a, b], defaultPodId: a, policy: null, wakeOnRequest: true };
    const app = await k.apps.create(spec);
    await k.ready(b);
    await start(b, app.id);
    expect((await k.apps.get(app.id)).activePodId).toBe(b);
    const foreign = await k.pod('c', 1000);
    await expect(start(foreign, app.id)).rejects.toMatchObject({ code: 'pod_not_allowed' });
  });

  test('the last choice wins, however long an earlier one had to wait', async () => {
    const { a, b, app, active } = await studio();
    const waiting = await start(b, app.id);
    await start(a, app.id);
    await k.coordinator.confirm(waiting.id);
    expect(await active()).toBe(a);
  });

  test('the log says that the owner did it', async () => {
    const { b, app } = await studio();
    await k.coordinator.confirm((await start(b, app.id)).id);
    const [entry] = (await k.db.select().from(audit)).filter((e) => e.podId === b && e.action === 'pod.start');
    expect(entry?.actor).toBe('user');
  });
});

test('pressing start twice asks once', async () => {
  const [a, b] = [await k.pod('a', 70_000), await k.pod('b', 70_000)];
  await k.ready(a);
  const [one, two] = await Promise.all([start(b), start(b)]);
  expect(two).toMatchObject({ id: one.id, state: 'needs_confirmation' });
  expect(k.coordinator.listOpen()).toHaveLength(1);
  await k.coordinator.cancel(one.id);
  await k.coordinator.stopPod(a, 'user');
  await k.coordinator.tick();
  expect(await state(b)).toBe('stopped');
});

describe('what a pod says about itself', () => {
  test('its own copy of the template, not the template as it is now', async () => {
    const env = [
      { name: 'MODE', kind: 'plain' as const, value: 'old' },
      { name: 'KEY', kind: 'secret' as const, value: 'hidden' },
    ];
    const id = await k.pod('a', 1000);
    const { templateId } = await k.pods.get(id);
    const spec = { image: 'example/tool:1', ports: [{ container: 1 }], env, modelRoles: ['text'] };
    await k.templates.update(templateId ?? '', { name: 'a', spec } as never);
    expect((await k.pods.get(id)).template).toEqual({
      env: [],
      modelRoles: [],
      memoryMB: 1000,
      volumes: [],
      sidecars: [],
    });
    await k.pods.updateFromTemplate(id);
    const { template } = await k.pods.get(id);
    expect(template.modelRoles).toEqual(['text']);
    expect(template.env).toEqual([env[0], { name: 'KEY', kind: 'secret', set: true }]);
  });

  test('an emptied secret does not count as set', async () => {
    const id = await k.pod('a', 1000, { env: [{ name: 'KEY', kind: 'secret', value: '' }] });
    expect((await k.pods.get(id)).env).toEqual([{ name: 'KEY', kind: 'secret', set: false }]);
  });
});

test('old log entries are dropped after a year', async () => {
  const day = 86_400_000;
  await k.audit.write({ actor: 'user', action: 'old' });
  await k.db.update(audit).set({ at: new Date(Date.now() - 366 * day) });
  await k.audit.write({ actor: 'user', action: 'new' });
  await k.audit.prune();
  expect((await k.audit.list()).map((e) => e.action)).toEqual(['new']);
});
