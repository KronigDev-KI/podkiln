import { Writable } from 'node:stream';
import type { FastifyInstance, InjectOptions } from 'fastify';
import { buildApp } from '../../src/app.ts';
import { AuthService } from '../../src/auth/auth.ts';
import { KeyService } from '../../src/auth/keys.ts';
import { type TestKiln, testKiln } from './kiln.ts';

export const PASSWORD = 'correct horse battery';

export type TestServer = {
  k: TestKiln;
  app: FastifyInstance;
  auth: AuthService;
  keys: KeyService;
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
  const app = await buildApp({ kiln: k, auth, keys, logger: { level: 'info', stream } });
  let cookie: string | null = null;
  let key: string | null = null;
  const server: TestServer = {
    k,
    app,
    auth,
    keys,
    log: () => text,
    async listen() {
      return app.listen({ host: '127.0.0.1', port: 0 });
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
      await k.close();
    },
  };
  return server;
}
