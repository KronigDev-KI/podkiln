import { request } from 'undici';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { WebSocket } from 'ws';
import { type TestServer, testServer } from './helpers/server.ts';

let s: TestServer;
async function boot(options: Parameters<typeof testServer>[0] = {}) {
  s = await testServer({ podPorts: { from: 28_150, to: 28_199 }, ...options });
}
beforeEach(() => boot());
afterEach(() => s.close());

const NAVIGATE = { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', accept: 'text/html' };
type Headers = Record<string, string>;

/** A pod and the ways to reach its port. */
async function page(over = {}, needMB = 1000) {
  const id = await s.k.pod('a', needMB, over);
  await s.ports.sync();
  const { port } = await s.k.pods.get(id);
  const url = `http://127.0.0.1:${port}/`;
  const ask = async (headers: Headers, method = 'GET') => {
    const { statusCode, body, headers: got } = await request(url, { method: method as 'GET', headers });
    return { status: statusCode, text: await body.text(), headers: got };
  };
  return {
    id,
    url,
    ask,
    state: async () => (await s.k.pods.get(id)).state,
    /** Opens the page like a person in a browser. */
    visit: (headers: Headers = {}) => ask({ ...NAVIGATE, ...headers }),
  };
}
const cookie = async () => ({ cookie: await s.login() });
const starts = () => s.k.seen.filter((e) => e.type === 'pod' && e.state === 'starting').length;

describe('opening the page of a pod', () => {
  test('starts it, waits on a page of its own and then shows the real one', async () => {
    const p = await page();
    const first = await p.visit(await cookie());
    expect(first.status).toBe(503);
    expect(first.text).toContain('http-equiv="refresh"');
    expect(first.headers['content-security-policy']).toContain("default-src 'none'");
    await expect.poll(async () => (await p.visit(await cookie())).text).toContain('simulated koboldcpp pod');
    expect(starts()).toBe(1);
    expect(await p.state()).toBe('ready');
  });

  test('does nothing if the pod shall not start this way, which can change at any time', async () => {
    const p = await page({ wakeOnVisit: false });
    const asleep = await p.visit(await cookie());
    expect([asleep.status, asleep.headers['x-podkiln-error']]).toEqual([503, 'pod_asleep']);
    expect(asleep.text).not.toContain('http-equiv="refresh"');
    expect(await p.state()).toBe('stopped');
    expect((await s.admin('PATCH', `/pods/${p.id}`, { wakeOnVisit: true })).body.wakeOnVisit).toBe(true);
    await p.visit(await cookie());
    await expect.poll(p.state).toBe('ready');
  });

  test('only counts for people: neither programs, parts of a page, previews nor open tabs start a pod', async () => {
    const p = await page();
    const signedIn = await cookie();
    const others: [Headers, string?][] = [
      [{ 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty', accept: '*/*' }],
      [{ 'sec-fetch-mode': 'no-cors', 'sec-fetch-dest': 'image' }],
      [{ 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'iframe', accept: 'text/html' }],
      [{ ...NAVIGATE, 'sec-purpose': 'prefetch;prerender' }],
      [NAVIGATE, 'POST'],
      [{ accept: 'application/json' }],
    ];
    for (const [headers, method] of others) {
      const res = await p.ask({ ...headers, ...signedIn }, method);
      expect([res.status, JSON.parse(res.text).error.code], JSON.stringify(headers)).toEqual([503, 'pod_asleep']);
    }
    const ws = new WebSocket(p.url.replace('http', 'ws'), { headers: signedIn });
    await new Promise((r) => ws.on('error', r));
    expect(await p.state()).toBe('stopped');
    expect(s.k.coordinator.listOpen()).toEqual([]);
    // A browser too old to say what it is doing.
    await p.ask({ accept: 'text/html,*/*', ...signedIn });
    await expect.poll(p.state).toBe('ready');
  });

  test('asks the owner once, however often the page looks, and says what it waits for', async () => {
    const busy = await s.k.pod('busy', 100_000);
    await s.k.ready(busy);
    await s.k.settings.set({ ...(await s.k.settings.get()), policy: 'ask' });
    const p = await page({}, 100_000);
    const german = { 'accept-language': 'de-DE,de;q=0.9,en;q=0.5', ...(await cookie()) };
    await expect.poll(async () => (await p.visit(german)).text).toContain('Wartet auf eine Antwort');
    await Promise.all([p.visit(german), p.visit(german), p.visit(german)]);
    const [question, ...more] = s.k.coordinator.listOpen();
    expect([question?.state, more]).toEqual(['needs_confirmation', []]);

    // The reason shows once. Whoever looks again gets a new start.
    await s.k.coordinator.cancel(question?.id ?? '');
    await expect.poll(async () => (await p.visit(german)).text).toContain('Nicht gestartet');
    await expect.poll(async () => (await p.visit(german)).text).toContain('Wartet auf eine Antwort');
    expect(s.k.coordinator.listOpen()).toHaveLength(1);
  });

  test('explains why a pod cannot start, without its inner details', async () => {
    const p = await page({}, 500_000);
    await p.visit(await cookie());
    await expect
      .poll(async () => (await p.visit(await cookie())).headers['x-podkiln-error'])
      .toBe('insufficient_total_memory');
  });
});

describe('who may open the page', () => {
  test('nobody without signing in, and a stranger does not start anything', async () => {
    const p = await page();
    const stranger = await p.visit();
    expect([stranger.status, stranger.headers['x-podkiln-error']]).toEqual([401, 'unauthorized']);
    expect((await p.ask({ accept: '*/*' })).status).toBe(401);
    expect(await p.state()).toBe('stopped');
    expect(s.k.coordinator.listOpen()).toEqual([]);
  });

  test('everybody if the owner opened it, until that is taken back', async () => {
    const p = await page({ openAccess: true });
    await p.visit();
    await expect.poll(async () => (await p.visit()).text).toContain('simulated koboldcpp pod');
    // Programs and parts of the page as well, and whatever website they belong to.
    expect((await p.ask({ accept: '*/*', origin: 'http://elsewhere.example' })).status).toBe(200);
    // It opens this one page and nothing of Podkiln.
    expect((await s.app.inject('/api/admin/pods')).statusCode).toBe(401);
    await s.admin('PATCH', `/pods/${p.id}`, { openAccess: false });
    expect((await p.visit()).status).toBe(401);
    expect((await p.ask({ accept: '*/*' })).status).toBe(401);
  });

  test('an open page starts its pod only if that is allowed as well', async () => {
    const p = await page({ openAccess: true, wakeOnVisit: false });
    expect((await p.visit()).headers['x-podkiln-error']).toBe('pod_asleep');
    expect(await p.state()).toBe('stopped');
  });
});

test('a pod that uses another one through its address counts as working', async () => {
  await s.close();
  await boot({ tokenMs: 30 });
  const start = s.k.sim.start.bind(s.k.sim);
  const [world, model] = [await s.k.pod('world', 1000), await s.k.pod('model', 1000)];
  // Here every request comes from this address, so only one pod may have it.
  s.k.sim.start = async (pod, before) => ({
    ...(await start(pod, before)),
    ...(pod.id === world && { ip: '127.0.0.1' }),
  });
  await s.k.ready(world);
  await s.k.ready(model);
  const app = await s.k.apps.create({ name: 'M', slug: 'm', podIds: [model], defaultPodId: model } as never);
  const base = await s.listen();
  const url = `${base}/e/${await s.k.apps.endpointSecret(app.id)}`;
  expect(await s.k.coordinator.isBusy(world)).toBe(false);
  const answer = fetch(`${url}/api/v1/generate`, { method: 'POST', body: '{}' });
  await expect.poll(() => s.k.activity.inFlight(world)).toBe(1);
  expect(await s.k.coordinator.isBusy(world)).toBe(true);
  await (await answer).text();
  await expect.poll(() => s.k.activity.inFlight(world)).toBe(0);
  // Asking for the state is not work.
  await fetch(`${url}/api/v1/model`);
  expect(s.k.activity.inFlight(world)).toBe(0);
});
