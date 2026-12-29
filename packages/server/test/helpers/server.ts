import { type AddressInfo, createServer } from 'node:net';
import { Writable } from 'node:stream';
import type { FastifyInstance, InjectOptions } from 'fastify';
import { buildApp } from '../../src/app.ts';
import { AuthService } from '../../src/auth/auth.ts';
import { KeyService } from '../../src/auth/keys.ts';
import { PortManager } from '../../src/proxy/ports.ts';
import { type TestKiln, testKiln } from './kiln.ts';

export const PASSWORD = 'correct horse battery';

export type TestServer = {
  k: TestKiln;
  app: FastifyInstance;
  auth: AuthService;
  keys: KeyService;
  ports: PortManager;
  /** Everything the server logged. */
  log(): string;
  /** Starts listening and returns the base address. */
  listen(): Promise<string>;
  /** Sets up the owner once and returns a session cookie. */
  login(): Promise<string>;
  /** Calls the admin API with a key, which is much faster than a login. */
  // biome-ignore lint/suspicious/noExplicitAny: tests look at arbitrary JSON
  admin(method: InjectOptions['method'], url: string, payload?: unknown): Promise<{ status: number; body: any }>;
  close(): Promise<void>;
};

export async function testServer(options: Parameters<typeof testKiln>[0] = {}): Promise<TestServer> {
  const k = await testKiln(options);
  const auth = new AuthService(k.db);
  const keys = new KeyService(k.db);
  let text = '';
  const stream = new Writable({
    write(chunk, _enc, done) {
      text += chunk;
      done();
    },
  });
  const ports = new PortManager(k, auth, keys);
  const app = await buildApp({ kiln: k, auth, keys, ports, logger: { level: 'info', stream }, checkAnswers: true });
  let cookie: string | null = null;
  let key: string | null = null;
  const server: TestServer = {
    k,
    app,
    auth,
    keys,
    ports,
    log: () => text,
    async listen() {
      return app.listen({ host: '127.0.0.1', port: await fetchablePort() });
    },
    async login() {
      if (cookie) return cookie;
      const code = await auth.setupCode();
      const res = await app.inject({ method: 'POST', url: '/api/auth/setup', payload: { code, password: PASSWORD } });
      const raw = String(res.headers['set-cookie']);
      cookie = raw.split(';')[0] ?? '';
      return cookie;
    },
    async admin(method, url, payload) {
      key ??= (await keys.create({ name: 'test', scope: 'admin', appId: null })).key;
      const res = await app.inject({
        method: method ?? 'GET',
        url: `/api/admin${url}`,
        headers: { authorization: `Bearer ${key}` },
        ...(payload !== undefined && { payload: payload as object }),
      });
      return { status: res.statusCode, body: res.body ? res.json() : null };
    },
    async close() {
      await app.close();
      await ports.close();
      await k.close();
    },
  };
  return server;
}

/** Reads a stream until the text appears; fails when the stream ends without it. */
export async function readUntil(res: Response, text: string): Promise<string> {
  const reader = res.body?.pipeThrough(new TextDecoderStream()).getReader();
  let seen = '';
  while (!seen.includes(text)) {
    const next = await reader?.read();
    if (!next || next.done) throw new Error(`The stream ended without ${text}: ${seen}`);
    seen += next.value;
  }
  return seen;
}

/** A free port that fetch() accepts; it refuses some low ones like 6667. */
export async function fetchablePort(): Promise<number> {
  for (;;) {
    const probe = createServer();
    await new Promise<void>((r) => probe.listen(0, '127.0.0.1', r));
    const { port } = probe.address() as AddressInfo;
    await new Promise((r) => probe.close(r));
    if (port > 10_080) return port;
  }
}
