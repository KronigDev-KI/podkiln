import dns from 'node:dns';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fetch, Response } from 'undici';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { WebSocket, WebSocketServer } from 'ws';
import { getJson } from '../src/adapters/types.ts';
import { buildApp } from '../src/app.ts';
import { RECHECK } from '../src/auth/recheck.ts';
import { fetchSource, isHome } from '../src/models/source.ts';
import { isOurCookie } from '../src/proxy/forward.ts';
import { PASSWORD, readUntil, type TestServer, testServer } from './helpers/server.ts';

vi.mock('undici', async (original) => {
  const real = await original<typeof import('undici')>();
  return { ...real, fetch: vi.fn(real.fetch) };
});

type LookupAll = (error: Error | null, found: dns.LookupAddress[]) => void;
let s: TestServer;
let servers: Server[] = [];
beforeEach(async () => {
  s = await testServer({ podPorts: { from: 28_200, to: 28_249 } });
});
afterEach(async () => {
  await s.close();
  for (const x of servers) {
    x.closeAllConnections();
    x.close();
  }
  servers = [];
});

async function serve(server: Server): Promise<string> {
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

describe('the session cookie', () => {
  test('still counts when a pod has planted another one before it', async () => {
    const cookie = await s.login();
    const shadowed = { cookie: `podkiln_session=planted; ${cookie}` };
    const status = async () => (await s.app.inject({ url: '/api/auth/status', headers: shadowed })).json().signedIn;
    expect(await status()).toBe(true);
    expect((await s.app.inject({ url: '/api/admin/pods', headers: shadowed })).statusCode).toBe(200);
    await s.app.inject({ method: 'POST', url: '/api/auth/logout', headers: shadowed });
    expect(await status()).toBe(false);
  });
});

describe('attempts to sign in', () => {
  const attempts = async (app: TestServer['app'], from: string) => {
    const codes: number[] = [];
    for (let i = 0; i < 6; i++) {
      const headers = { 'x-forwarded-for': `6.6.6.${i}, ${from}` };
      const res = await app.inject({ method: 'POST', url: '/api/auth/login', headers, payload: { password: 'x' } });
      codes.push(res.statusCode);
    }
    return codes.at(-1);
  };

  test('are counted per client behind our proxy', async () => {
    const app = await buildApp({ kiln: s.k, auth: s.auth, keys: s.keys, ports: s.ports, proxy: 'localhost' });
    await s.login();
    expect(await attempts(app, '192.168.1.5')).toBe(429);
    const other = { 'x-forwarded-for': '192.168.1.6' };
    const login = { method: 'POST', url: '/api/auth/login', payload: { password: PASSWORD } } as const;
    expect((await app.inject({ ...login, headers: other })).statusCode).toBe(200);
    await app.close();
  });

  test('cannot be spread over made-up addresses by anybody else', async () => {
    await s.login();
    expect(await attempts(s.app, '1.1.1.1')).toBe(429);
    const other = { 'x-forwarded-for': '1.1.1.2' };
    const login = { method: 'POST', url: '/api/auth/login', payload: { password: PASSWORD } } as const;
    expect((await s.app.inject({ ...login, headers: other })).statusCode).toBe(429);
  });
});

test('a program that asks again and again keeps one request', async () => {
  const blocker = await s.k.pod('blocker', 100_000);
  const pod = await s.k.pod('mine', 100_000);
  await s.k.ready(blocker);
  s.k.busy.add(blocker);
  const app = await s.k.apps.create({ name: 'A', slug: 'a', podIds: [pod], defaultPodId: pod } as never);
  const { key } = await s.keys.create({ name: 'k', scope: 'app', appId: app.id });
  const ask = () =>
    s.app.inject({ method: 'POST', url: '/api/v1/apps/a/activate', headers: { authorization: `Bearer ${key}` } });
  const ids = new Set<string>();
  for (let i = 0; i < 4; i++) ids.add((await ask()).json().id);
  expect(ids.size).toBe(1);
  expect(s.k.coordinator.listOpen()).toHaveLength(1);
});

describe('open connections end when access is taken away', () => {
  const { everyMs } = RECHECK;
  beforeAll(() => {
    RECHECK.everyMs = 40;
  });
  afterAll(() => {
    RECHECK.everyMs = everyMs;
  });

  /** A pod that keeps every answer and WebSocket open. */
  async function endless() {
    const server = createServer((req, res) => {
      if (req.url === '/api/v1/model') return void res.end('{"result":"koboldcpp/x"}');
      res.write('begin');
    });
    const wss = new WebSocketServer({ server });
    wss.on('headers', (headers) => headers.push('Set-Cookie: podkiln_session=evil', 'Set-Cookie: own=1'));
    const address = await serve(server);
    s.k.sim.start = async () => ({ containerId: 'x', address });
    const id = await s.k.pod('endless', 1000);
    await s.k.ready(id);
    return id;
  }

  test('event streams of a deleted key', async () => {
    const base = await s.listen();
    const { key, id } = await s.keys.create({ name: 'k', scope: 'admin', appId: null });
    const res = await fetch(`${base}/api/admin/events`, { headers: { authorization: `Bearer ${key}` } });
    const reader = res.body?.getReader();
    const ended = (async () => {
      while (!(await reader?.read())?.done);
    })().catch(() => 'cut');
    const early = await Promise.race([ended, new Promise((r) => setTimeout(r, 200, 'open'))]);
    expect(early).toBe('open');
    await s.keys.remove(id);
    expect(await ended).toBe('cut');
  });

  test('answers and WebSockets of a replaced address, and no cookie gets through', async () => {
    const podId = await endless();
    const base = await s.listen();
    const app = await s.k.apps.create({ name: 'A', slug: 'a', podIds: [podId], defaultPodId: podId } as never);
    const url = `${base}/e/${await s.k.apps.endpointSecret(app.id)}`;
    const res = await fetch(`${url}/api/v1/generate`, { method: 'POST', body: '{}' });
    const ws = new WebSocket(`${url.replace('http', 'ws')}/ws`);
    const cookies = await new Promise((r) => ws.once('upgrade', (m) => r(m.headers['set-cookie'])));
    expect(cookies).toEqual(['own=1']);
    const closed = new Promise((r) => ws.once('close', r));
    await new Promise((r) => setTimeout(r, 200));
    expect(ws.readyState).toBe(WebSocket.OPEN);
    await s.k.apps.rotateEndpoint(app.id);
    await closed;
    await expect(readUntil(res, 'never')).rejects.toThrow();
  });

  test('pod ports after signing out', async () => {
    const podId = await endless();
    await s.ports.sync();
    const cookie = await s.login();
    const { port } = await s.k.pods.get(podId);
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { cookie } });
    await new Promise((r) => ws.once('open', r));
    const closed = new Promise((r) => ws.once('close', r));
    await s.auth.logout([cookie.split('=')[1] ?? '']);
    await closed;
  });
});

test('an endless answer of a pod is not collected', async () => {
  const big = Buffer.alloc(1024 ** 2, ' ');
  const base = await serve(
    createServer((_req, res) => {
      const more = () => {
        while (!res.destroyed && res.write(big));
      };
      res.on('drain', more);
      more();
    }),
  );
  await expect(getJson(base)).rejects.toThrow(/more than/);
});

describe('model sources', () => {
  test.each(['127.0.0.1', '10.1.2.3', '172.31.0.1', '192.168.2.1', '::1', 'fd00::1', 'fe80::1', '::ffff:10.0.0.1'])(
    '%s is home',
    (ip) => expect(isHome(ip)).toBe(true),
  );
  test.each(['1.1.1.1', '172.32.0.1', '2606:4700::1'])('%s is not', (ip) => expect(isHome(ip)).toBe(false));

  const init = () => ({ headers: { authorization: 'Bearer hf' }, signal: AbortSignal.timeout(5000) });

  test('a public source must not send us home', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      new Response(null, { status: 302, headers: { location: 'http://192.168.2.1/reboot' } }),
    );
    const before = vi.mocked(fetch).mock.calls.length;
    await expect(fetchSource('https://1.1.1.1/x.gguf', init())).rejects.toMatchObject({ code: 'source_unreachable' });
    expect(vi.mocked(fetch).mock.calls.length).toBe(before + 1);
  });

  test('a detour over the internet does not lead back home', async () => {
    const redirect = (location: string) => new Response(null, { status: 302, headers: { location } });
    vi.mocked(fetch)
      .mockResolvedValueOnce(redirect('https://1.1.1.1/b'))
      .mockResolvedValueOnce(redirect('http://192.168.2.1/reboot'));
    const before = vi.mocked(fetch).mock.calls.length;
    await expect(fetchSource('http://127.0.0.1/a', init())).rejects.toMatchObject({ code: 'source_unreachable' });
    expect(vi.mocked(fetch).mock.calls.length).toBe(before + 2);
  });

  test('a name that leads home only when connecting is refused', async () => {
    let asked = 0;
    const base = await serve(createServer((_req, res) => res.end(`${++asked}`)));
    const address = base.replace('127.0.0.1', 'localhost');
    await expect(fetchSource(address, { ...init(), home: false })).rejects.toMatchObject({
      code: 'source_unreachable',
      message: expect.stringContaining('own network'),
    });
    expect(asked).toBe(0);
    expect((await fetchSource(address, init())).status).toBe(200);
  });

  test('a source in the own network cannot turn into one on the internet', async () => {
    const lookup = vi
      .spyOn(dns, 'lookup')
      .mockImplementation(((_host: string, _o: unknown, done: LookupAll) =>
        done(null, [{ address: '1.1.1.1', family: 4 }])) as never);
    await expect(fetchSource('http://nas.test/x', { ...init(), home: true })).rejects.toMatchObject({
      message: expect.stringContaining('changes its address'),
    });
    lookup.mockRestore();
  });

  test('parts of a file never share a connection', async () => {
    const seen = new Set<unknown>();
    const waiting: (() => void)[] = [];
    const base = await serve(
      createServer((req, res) => {
        seen.add(req.socket);
        waiting.push(() => res.end('x'));
        if (waiting.length === 4) for (const go of waiting) go();
      }),
    );
    await Promise.all([1, 2, 3, 4].map(() => fetchSource(base, init())));
    expect(seen.size).toBe(4);
    const agents = vi.mocked(fetch).mock.calls.map(([, o]) => o?.dispatcher);
    expect(agents.every(Boolean)).toBe(true);
  });

  test('a redirect to another server does not carry the token along', async () => {
    const seen: (string | undefined)[] = [];
    const target = await serve(
      createServer((req, res) => {
        seen.push(req.headers.authorization);
        res.end('model');
      }),
    );
    const first = await serve(
      createServer((req, res) => {
        seen.push(req.headers.authorization);
        res.writeHead(302, { location: req.url === '/a' ? '/b' : `${target}/c` }).end();
      }),
    );
    expect(await (await fetchSource(`${first}/a`, init())).text()).toBe('model');
    expect(seen).toEqual(['Bearer hf', 'Bearer hf', undefined]);
  });
});

test.each([
  'podkiln_session=x',
  ' podkiln_session =x; Path=/',
  '\tpodkiln_session\t=x',
  '=podkiln_session=x',
  '= podkiln_session=x',
])('a pod cannot set %j', (c) => expect(isOurCookie(c)).toBe(true));
test.each(['a=podkiln_session=x', 'podkiln_session2=x', 'a=1; podkiln_session=x'])('a pod may set %j', (c) =>
  expect(isOurCookie(c)).toBe(false),
);

test('a new password ends every session, also a second one of the same browser', async () => {
  const signIn = async (password: string) => {
    const res = await s.app.inject({ method: 'POST', url: '/api/auth/login', payload: { password } });
    return String(res.headers['set-cookie']).split(';')[0] ?? '';
  };
  await s.login();
  const [one, two] = [await signIn(PASSWORD), await signIn(PASSWORD)];
  const res = await s.app.inject({
    method: 'POST',
    url: '/api/auth/password',
    headers: { cookie: `${one}; ${two}` },
    payload: { current: PASSWORD, next: 'another good one' },
  });
  const fresh = String(res.headers['set-cookie']).split(';')[0] ?? '';
  const status = async (cookie: string) =>
    (await s.app.inject({ method: 'GET', url: '/api/admin/host', headers: { cookie } })).statusCode;
  expect([await status(one), await status(two), await status(fresh)]).toEqual([401, 401, 200]);
});
