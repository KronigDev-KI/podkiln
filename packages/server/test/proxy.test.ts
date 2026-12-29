import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import { type AddressInfo, connect } from 'node:net';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { WebSocket, WebSocketServer } from 'ws';
import { type TestServer, testServer } from './helpers/server.ts';

let s: TestServer;
let base: string;
let upstream: Server | undefined;

async function boot(options: Parameters<typeof testServer>[0] = {}) {
  s = await testServer({ podPorts: { from: 28_100, to: 28_149 }, ...options });
  base = await s.listen();
}
beforeEach(() => boot());
afterEach(async () => {
  await s.close();
  upstream?.closeAllConnections();
  upstream?.close();
  upstream = undefined;
});

/** Reads an answer as arbitrary JSON. */
// biome-ignore lint/suspicious/noExplicitAny: tests look at arbitrary JSON
const json = async (res: Response) => (await res.json()) as any;

/** An app with the given pods; returns its secret address. */
async function address(podIds: string[], over = {}) {
  const app = await s.k.apps.create({
    name: 'Studio',
    slug: 'studio',
    podIds,
    defaultPodId: podIds[0],
    ...over,
  } as never);
  return { url: `${base}/e/${await s.k.apps.endpointSecret(app.id)}`, app };
}

type Seen = { method?: string; url?: string; headers: IncomingHttpHeaders; body: string };
/** Runs pods against a server of our own that records what arrives. */
async function echoPod(): Promise<{ id: string; seen: Seen[]; server: Server }> {
  const seen: Seen[] = [];
  const server = createServer((req, res) => {
    if (req.url === '/api/v1/model') return void res.end('{"result":"koboldcpp/x"}');
    let body = '';
    req.on('data', (c) => {
      body += c;
    });
    req.on('end', () => {
      seen.push({ method: req.method, url: req.url, headers: req.headers, body });
      res
        .writeHead(418, { 'x-upstream': 'yes', 'set-cookie': ['a=1', 'b=2'], 'content-type': 'text/x-test' })
        .end('short and stout');
    });
  });
  upstream = server;
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  s.k.sim.start = async () => ({
    containerId: 'x',
    address: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
  });
  const id = await s.k.pod('echo', 1000);
  await s.k.ready(id);
  return { id, seen, server };
}

describe('secret address', () => {
  test('passes everything through unchanged', async () => {
    const { id, seen } = await echoPod();
    const { url } = await address([id]);
    const res = await fetch(`${url}/sdapi/v1/x%20y?a=1&a=2`, {
      method: 'PUT',
      body: '{"broken json',
      headers: { 'content-type': 'application/json', 'x-mine': '1' },
    });
    expect([res.status, res.headers.get('x-upstream'), res.headers.getSetCookie(), await res.text()]).toEqual([
      418,
      'yes',
      ['a=1', 'b=2'],
      'short and stout',
    ]);
    expect(seen).toMatchObject([
      { method: 'PUT', url: '/sdapi/v1/x%20y?a=1&a=2', body: '{"broken json', headers: { 'x-mine': '1' } },
    ]);
  });

  test('does not hand our own credentials to the pod', async () => {
    const { id, seen } = await echoPod();
    const { url } = await address([id]);
    await fetch(`${url}/x`, {
      headers: { cookie: 'podkiln_session=hush; theme=dark', authorization: 'Bearer pk_hush' },
    });
    await fetch(`${url}/x`, { headers: { authorization: 'Bearer theirs' } });
    expect(JSON.stringify(seen)).not.toContain('hush');
    expect(seen[0]?.headers.cookie).toBe('theme=dark');
    expect(seen[1]?.headers.authorization).toBe('Bearer theirs');
  });

  test('sends stream chunks on as they come', async () => {
    await s.close();
    await boot({ tokenMs: 60 });
    const id = await s.k.pod('a', 1000);
    await s.k.ready(id);
    const res = await fetch(`${(await address([id])).url}/api/extra/generate/stream`, { method: 'POST', body: '{}' });
    const times: number[] = [];
    for await (const _ of res.body ?? []) times.push(performance.now());
    expect(times.length).toBeGreaterThan(8);
    expect((times.at(-1) ?? 0) - (times[0] ?? 0)).toBeGreaterThan(300);
  });

  test('an unknown secret is 404, and secrets stay out of the log', async () => {
    const { id } = await echoPod();
    const { url } = await address([id]);
    await fetch(`${url}/x`);
    const res = await fetch(`${base}/e/wrong-secret/api/v1/model`);
    expect(res.status).toBe(404);
    expect(s.log()).toContain('/e/***/x');
    expect(s.log()).not.toContain(url.split('/e/')[1]);
    expect(s.log()).not.toContain('wrong-secret');
  });
});

describe('waking', () => {
  test('generating starts the pod and then answers', async () => {
    const id = await s.k.pod('a', 1000);
    const { url } = await address([id]);
    const res = await fetch(`${url}/api/v1/generate`, { method: 'POST', body: '{}' });
    expect(res.status).toBe(200);
    expect((await json(res)).results[0].text).toMatch(/kiln/);
    expect((await s.k.pods.get(id)).state).toBe('ready');
  });

  test('asking for the model does not start the pod, but is answered', async () => {
    const id = await s.k.pod('sleepy', 1000);
    const { url } = await address([id]);
    expect(await (await fetch(`${url}/api/v1/model`)).json()).toEqual({ result: 'koboldcpp/sleepy' });
    const perf = await fetch(`${url}/api/extra/perf`);
    expect([perf.status, (await json(perf)).error.code]).toEqual([503, 'pod_asleep']);
    expect((await s.k.pods.get(id)).state).toBe('stopped');
  });

  test('can be switched off per app', async () => {
    const id = await s.k.pod('a', 1000);
    const { url } = await address([id], { wakeOnRequest: false });
    const res = await fetch(`${url}/api/v1/generate`, { method: 'POST', body: '{}' });
    expect([res.status, (await json(res)).error.code]).toEqual([503, 'pod_asleep']);
  });

  test('gives up after the hold time and says why, without naming other pods', async () => {
    await s.k.settings.set({ ...(await s.k.settings.get()), holdSec: 1 });
    const [secret, id] = [await s.k.pod('private-project', 70_000), await s.k.pod('b', 70_000)];
    await s.k.ready(secret);
    s.k.busy.add(secret);
    const { url } = await address([id]);
    const res = await fetch(`${url}/api/v1/generate`, { method: 'POST', body: '{}' });
    expect([res.status, res.headers.get('retry-after')]).toEqual([503, '15']);
    const text = await res.text();
    expect(JSON.parse(text).error).toMatchObject({ code: 'memory_busy', details: { needMB: 70_000, freeMB: 45_808 } });
    expect(text).not.toContain('private-project');
    await expect.poll(() => s.k.coordinator.listOpen()).toEqual([]);
  });

  test('uses the policy of the app', async () => {
    await s.k.settings.set({ ...(await s.k.settings.get()), holdSec: 1 });
    const [a, b] = [await s.k.pod('a', 70_000), await s.k.pod('b', 70_000)];
    await s.k.ready(a);
    s.k.busy.add(a);
    const { url, app } = await address([b], { policy: 'ask' });
    const res = await fetch(`${url}/api/v1/generate`, { method: 'POST', body: '{}' });
    expect((await json(res)).error.code).toBe('awaiting_confirmation');
    await s.k.apps.update(app.id, {
      name: 'Studio',
      slug: 'studio',
      podIds: [b],
      defaultPodId: b,
      policy: 'replace',
    } as never);
    expect((await fetch(`${url}/api/v1/generate`, { method: 'POST', body: '{}' })).status).toBe(200);
  });

  test('a pod that dies while loading ends held requests quickly', async () => {
    await s.close();
    await boot({ loadMs: 60_000 });
    const id = await s.k.pod('a', 1000);
    const { url } = await address([id]);
    const res = fetch(`${url}/api/v1/generate`, { method: 'POST', body: '{}' });
    await expect.poll(async () => (await s.k.sim.list()).length).toBe(1);
    const t = performance.now();
    s.k.sim.crash(id, 137);
    expect([(await res).status, (await json(await res)).error.code]).toEqual([503, 'pod_failed']);
    expect(performance.now() - t).toBeLessThan(2000);
  });
});

describe('activity', () => {
  test('counts open work, not status questions, and ends when the client leaves', async () => {
    await s.close();
    await boot({ tokenMs: 200 });
    const id = await s.k.pod('a', 1000);
    await s.k.ready(id);
    const { url } = await address([id]);
    await s.k.pass(100);
    await (await fetch(`${url}/api/v1/model`)).text();
    expect(s.k.activity.idleSec(id)).toBe(100);

    const abort = new AbortController();
    const res = await fetch(`${url}/api/extra/generate/stream`, { method: 'POST', body: '{}', signal: abort.signal });
    await res.body?.getReader().read();
    expect(s.k.activity.inFlight(id)).toBe(1);
    abort.abort();
    await expect.poll(() => s.k.activity.inFlight(id)).toBe(0);
    await expect.poll(() => s.k.sim.load(), { timeout: 3000 }).toBeLessThan(0.1);
  });

  test('a pod that dies mid-answer frees its slot', async () => {
    await s.close();
    await boot({ tokenMs: 200 });
    const id = await s.k.pod('a', 1000);
    await s.k.ready(id);
    const res = await fetch(`${(await address([id])).url}/api/extra/generate/stream`, { method: 'POST', body: '{}' });
    const text = res.text().catch(() => 'broken off');
    s.k.sim.crash(id, 1);
    expect(await text).toBe('broken off');
    await expect.poll(() => s.k.activity.inFlight(id)).toBe(0);
  });
});

describe('pod ports', () => {
  test('pods created at the same time get different ports', async () => {
    const { templateId } = await s.k.pods.get(await s.k.pod('a', 1000));
    const all = await Promise.all(
      Array.from({ length: 6 }, (_, i) => s.admin('POST', '/pods', { name: `p${i}`, templateId })),
    );
    expect(all.map((r) => r.status)).toEqual(Array(6).fill(201));
  });

  test('need a session or a fitting key', async () => {
    const { id, seen } = await echoPod();
    await s.ports.sync();
    const { port } = await s.k.pods.get(id);
    const get = async (headers: Record<string, string>) =>
      (await fetch(`http://127.0.0.1:${port}/view`, { headers })).status;
    const { app } = await address([id]);
    const other = await s.k.apps.create({ name: 'Other', slug: 'other' } as never);
    const key = async (scope: 'admin' | 'app', appId: string | null) =>
      `Bearer ${(await s.keys.create({ name: 'k', scope, appId })).key}`;

    expect(await get({})).toBe(401);
    expect(await get({ authorization: await key('app', other.id) })).toBe(403);
    expect(seen).toHaveLength(0);
    expect(await get({ cookie: await s.login() })).toBe(418);
    expect(await get({ authorization: await key('app', app.id) })).toBe(418);
    expect(await get({ authorization: await key('admin', null) })).toBe(418);
    expect(await get({ cookie: await s.login(), origin: 'https://evil.example' })).toBe(403);
  });

  test('carry WebSockets, also through the secret address', async () => {
    const { id, server } = await echoPod();
    new WebSocketServer({ server }).on('connection', (ws) => ws.on('message', (m) => ws.send(`echo ${m}`)));
    await s.ports.sync();
    const { port } = await s.k.pods.get(id);
    const { url } = await address([id]);
    const talk = (target: string, headers = {}) =>
      new Promise<string>((resolve, reject) => {
        const ws = new WebSocket(target, { headers });
        ws.on('open', () => ws.send('hi'));
        ws.on('message', (m) => {
          resolve(String(m));
          ws.close();
        });
        ws.on('error', reject);
      });
    expect(await talk(`ws://127.0.0.1:${port}/ws?clientId=1`, { cookie: await s.login() })).toBe('echo hi');
    expect(await talk(`${url.replace('http', 'ws')}/ws`)).toBe('echo hi');
    await expect(talk(`ws://127.0.0.1:${port}/ws`)).rejects.toThrow(/401/);
    await expect(talk(`${base.replace('http', 'ws')}/e/wrong/ws`)).rejects.toThrow(/404/);
  });

  test('open and close with their pods; a stopped pod is not started by a visit', async () => {
    const id = await s.k.pod('a', 1000);
    await s.ports.sync();
    const { port } = await s.k.pods.get(id);
    const res = await fetch(`http://127.0.0.1:${port}/`, { headers: { cookie: await s.login() } });
    expect([res.status, (await json(res)).error.code]).toEqual([503, 'pod_asleep']);
    expect((await s.admin('DELETE', `/pods/${id}`)).status).toBe(204);
    await expect(fetch(`http://127.0.0.1:${port}/`)).rejects.toThrow();
  });
});

describe('safety', () => {
  test('pages behind the secret address cannot act as the dashboard', async () => {
    const { id } = await echoPod();
    const res = await fetch(`${(await address([id])).url}/`);
    expect(res.headers.get('content-security-policy')).toBe('sandbox allow-scripts allow-forms allow-downloads');
  });

  test('a pod cannot replace the session cookie', async () => {
    const { id, server } = await echoPod();
    server.removeAllListeners('request');
    server.on('request', (_req, res) => res.writeHead(200, { 'set-cookie': ['podkiln_session=evil', 'ok=1'] }).end());
    const res = await fetch(`${(await address([id])).url}/`);
    expect(res.headers.getSetCookie()).toEqual(['ok=1']);
  });

  test('a preflight is answered without starting the pod, so browser apps can wake it', async () => {
    const id = await s.k.pod('a', 1000);
    const { url } = await address([id]);
    const res = await fetch(`${url}/api/v1/generate`, {
      method: 'OPTIONS',
      headers: { origin: 'http://app.example', 'access-control-request-headers': 'content-type' },
    });
    expect([
      res.status,
      res.headers.get('access-control-allow-origin'),
      res.headers.get('access-control-allow-headers'),
    ]).toEqual([204, '*', 'content-type']);
    expect((await s.k.pods.get(id)).state).toBe('stopped');
  });

  test('a WebSocket client that leaves before the pod answers frees the pod', async () => {
    const { id, server } = await echoPod();
    const asked = Promise.withResolvers<void>();
    server.on('upgrade', (_req, socket) => {
      socket.on('error', () => {});
      asked.resolve();
    });
    const { url } = await address([id]);
    const { port, pathname } = new URL(url);
    const client = connect(Number(port), '127.0.0.1');
    client.write(`GET ${pathname}/work HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n`);
    await asked.promise;
    expect(s.k.activity.inFlight(id)).toBe(1);
    client.end();
    await expect.poll(() => s.k.activity.inFlight(id)).toBe(0);
  });

  test('a WebSocket client that leaves while the pod loads does not keep the request open', async () => {
    await s.close();
    await boot({ loadMs: 60_000 });
    const [a, b] = [await s.k.pod('a', 70_000), await s.k.pod('b', 70_000)];
    await s.k.coordinator.request({ podId: a, origin: 'manual', policy: 'rule' });
    const { url } = await address([b]);
    const { port, pathname } = new URL(url);
    const client = connect(Number(port), '127.0.0.1');
    client.write(`GET ${pathname}/work HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n`);
    await expect.poll(() => s.k.coordinator.listOpen().some((r) => r.podId === b)).toBe(true);
    client.end();
    await expect.poll(() => s.k.coordinator.listOpen().some((r) => r.podId === b)).toBe(false);
  });

  test('a request that offers HTTP/2 is answered normally, with its body', async () => {
    const { id, seen } = await echoPod();
    const { port, pathname } = new URL((await address([id])).url);
    const client = connect(Number(port), '127.0.0.1');
    client.write(
      `POST ${pathname}/x HTTP/1.1\r\nHost: x\r\nConnection: Upgrade, HTTP2-Settings, close\r\nUpgrade: h2c\r\nHTTP2-Settings: AAMAAABk\r\nContent-Length: 5\r\n\r\nhello`,
    );
    await expect.poll(() => seen.map((r) => r.body)).toEqual(['hello']);
  });
});
