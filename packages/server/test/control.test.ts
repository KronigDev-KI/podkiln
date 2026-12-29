import { afterEach, beforeEach, expect, test } from 'vitest';
import { readUntil, type TestServer, testServer } from './helpers/server.ts';

let s: TestServer;
let a: string;
let b: string;
let secret: string;
/** Calls the control API with the key of the app "studio". */
// biome-ignore lint/suspicious/noExplicitAny: tests look at arbitrary JSON
let call: (method: 'GET' | 'POST' | 'DELETE', url: string, payload?: object) => Promise<{ status: number; body: any }>;
let key: string;

beforeEach(async () => {
  s = await testServer();
  a = await s.k.pod('small', 1000);
  b = await s.k.pod('large', 70_000);
  secret = await s.k.pod('private-project', 70_000);
  const studio = await s.k.apps.create({ name: 'Studio', slug: 'studio', podIds: [a, b], defaultPodId: a } as never);
  await s.k.apps.create({ name: 'Other', slug: 'other', podIds: [secret], defaultPodId: secret } as never);
  key = (await s.keys.create({ name: 'k', scope: 'app', appId: studio.id })).key;
  call = async (method, url, payload) => {
    const res = await s.app.inject({
      method,
      url: `/api/v1${url}`,
      headers: { authorization: `Bearer ${key}` },
      ...(payload && { payload }),
    });
    return { status: res.statusCode, body: res.json() };
  };
});
afterEach(() => s.close());

test('needs a key', async () => {
  const res = await s.app.inject('/api/v1/apps/studio');
  expect([res.statusCode, res.json().error.code]).toEqual([401, 'unauthorized']);
});

test('shows the app with its selectable pods', async () => {
  const { body } = await call('GET', '/apps/studio');
  expect(body).toMatchObject({ slug: 'studio', name: 'Studio', active: a, policy: 'rule' });
  expect(body.pods).toEqual([
    { id: b, name: 'large', state: 'stopped', needMB: 70_000, models: [] },
    { id: a, name: 'small', state: 'stopped', needMB: 1000, models: [] },
  ]);
});

test('activating starts the pod; the request can be followed', async () => {
  const { status, body } = await call('POST', '/apps/studio/activate', { pod: b });
  expect(status).toBe(202);
  await expect.poll(async () => (await call('GET', `/requests/${body.id}`)).body.state).toBe('ready');
  expect((await call('GET', '/apps/studio')).body.active).toBe(b);
});

test('without a pod it starts the selected one, and pods can be named', async () => {
  expect((await call('POST', '/apps/studio/activate', {})).body.pod).toBe(a);
  expect((await call('POST', '/apps/studio/activate', { pod: 'large' })).body.pod).toBe(b);
});

test('activating needs no body', async () => {
  expect((await call('POST', '/apps/studio/activate')).status).toBe(202);
});

test('refuses pods and apps that are not its own', async () => {
  expect((await call('POST', '/apps/studio/activate', { pod: secret })).body.error.code).toBe('pod_not_allowed');
  for (const url of ['/apps/other', '/apps/nonexistent']) {
    const res = await call('GET', url);
    expect([res.status, res.body.error.code]).toEqual([403, 'forbidden']);
  }
});

test('a request that has to wait says so without naming strangers, and can be cancelled', async () => {
  await s.k.ready(secret);
  s.k.busy.add(secret);
  const { body } = await call('POST', '/apps/studio/activate', { pod: b });
  expect(body).toMatchObject({ state: 'waiting', blockedBy: [{ usedMB: 70_000 }] });
  expect(JSON.stringify(body)).not.toMatch(new RegExp(`private-project|${secret}`));
  expect((await call('DELETE', `/requests/${body.id}`)).body.state).toBe('cancelled');
});

test('cannot see or cancel requests of others', async () => {
  const r = await s.k.coordinator.request({ podId: a, origin: 'api', policy: 'rule' });
  expect((await call('GET', `/requests/${r.id}`)).body.error.code).toBe('request_not_found');
  expect((await call('DELETE', `/requests/${r.id}`)).body.error.code).toBe('request_not_found');
});

test('memory lists own pods by name and others by size only', async () => {
  await s.k.ready(a);
  await s.k.ready(secret);
  const { body } = await call('GET', '/memory');
  expect(body).toEqual({
    totalMB: 115_808,
    freeMB: 44_808,
    pods: [{ id: a, name: 'small', usedMB: 1000 }, { usedMB: 70_000 }],
  });
});

test('release frees the pod for others, unless another app has it selected', async () => {
  await s.k.ready(a);
  expect(s.k.activity.idleSec(a)).toBe(0);
  expect((await call('POST', '/apps/studio/release')).body).toEqual({ released: true });
  expect(s.k.activity.idleSec(a)).toBe(Number.POSITIVE_INFINITY);

  s.k.activity.touch(a);
  await s.k.apps.create({ name: 'Third', slug: 'third', podIds: [a], defaultPodId: a } as never);
  expect((await call('POST', '/apps/studio/release')).body).toEqual({ released: false });
  expect(s.k.activity.idleSec(a)).toBe(0);
});

test('events carry only what concerns the app', async () => {
  const base = await s.listen();
  const abort = new AbortController();
  const res = await fetch(`${base}/api/v1/events`, {
    headers: { authorization: `Bearer ${key}` },
    signal: abort.signal,
  });
  await s.k.ready(secret);
  await s.k.sample();
  await call('POST', '/apps/studio/activate', { pod: a });
  const text = await readUntil(res, '"state":"ready"');
  expect(text).toContain(a);
  expect(text).not.toContain(secret);
  expect(text).not.toContain('metrics');
  abort.abort();
});
