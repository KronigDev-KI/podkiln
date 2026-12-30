import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { admin, apiKeys, sessions } from '../src/db/schema.ts';
import { PASSWORD, type TestServer, testServer } from './helpers/server.ts';

let s: TestServer;
beforeEach(async () => {
  s = await testServer();
});
afterEach(() => s.close());

const post = (url: string, payload: object, headers = {}) => s.app.inject({ method: 'POST', url, payload, headers });

describe('setup', () => {
  test('needs the code from the log and works once', async () => {
    expect((await s.app.inject('/api/auth/status')).json()).toEqual({ setUp: false, signedIn: false });
    const bad = await post('/api/auth/setup', { code: 'nope', password: PASSWORD });
    expect([bad.statusCode, bad.json().error.code]).toEqual([401, 'invalid_setup_code']);
    const code = await s.auth.setupCode();
    const ok = await post('/api/auth/setup', { code, password: PASSWORD });
    expect(ok.statusCode).toBe(200);
    expect(String(ok.headers['set-cookie'])).toMatch(/^podkiln_session=.+HttpOnly; SameSite=Strict/);
    const again = await post('/api/auth/setup', { code, password: PASSWORD });
    expect([again.statusCode, again.json().error.code]).toEqual([409, 'already_set_up']);
    expect(await s.auth.setupCode()).toBeNull();
  });

  test('refuses short passwords', async () => {
    const res = await post('/api/auth/setup', { code: await s.auth.setupCode(), password: 'short' });
    expect([res.statusCode, res.json().error.code]).toEqual([400, 'invalid_input']);
  });

  test('two setups at the same time leave one owner', async () => {
    const code = await s.auth.setupCode();
    const all = await Promise.all(
      [PASSWORD, `${PASSWORD}2`].map((password) => post('/api/auth/setup', { code, password })),
    );
    expect(all.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    expect(await s.k.db.select().from(admin)).toHaveLength(1);
  });
});

describe('sessions', () => {
  test('signs in, stays signed in and signs out', async () => {
    await s.login();
    const res = await post('/api/auth/login', { password: PASSWORD });
    const cookie = String(res.headers['set-cookie']).split(';')[0] ?? '';
    const status = async () => (await s.app.inject({ url: '/api/auth/status', headers: { cookie } })).json().signedIn;
    expect(await status()).toBe(true);
    await post('/api/auth/logout', {}, { cookie });
    expect(await status()).toBe(false);
  });

  test('the sixth wrong password within a minute is turned away', async () => {
    await s.login();
    const codes = [];
    for (let i = 0; i < 6; i++) codes.push((await post('/api/auth/login', { password: 'wrong password' })).statusCode);
    expect(codes).toEqual([401, 401, 401, 401, 401, 429]);
    expect((await post('/api/auth/login', { password: PASSWORD })).statusCode).toBe(429);
  });

  test('a new password ends all sessions and opens a new one', async () => {
    const cookie = await s.login();
    const other =
      String((await post('/api/auth/login', { password: PASSWORD })).headers['set-cookie']).split(';')[0] ?? '';
    const res = await post('/api/auth/password', { current: PASSWORD, next: 'another good one' }, { cookie });
    expect(res.statusCode).toBe(200);
    expect((await s.app.inject({ url: '/api/admin/pods', headers: { cookie: other } })).statusCode).toBe(401);
    expect((await s.app.inject({ url: '/api/admin/pods', headers: { cookie } })).statusCode).toBe(401);
    const fresh = String(res.headers['set-cookie']).split(';')[0] ?? '';
    expect((await s.app.inject({ url: '/api/admin/pods', headers: { cookie: fresh } })).statusCode).toBe(200);
  });

  test('stores neither passwords nor session tokens', async () => {
    const cookie = await s.login();
    const stored = JSON.stringify([await s.k.db.select().from(admin), await s.k.db.select().from(sessions)]);
    expect(stored).not.toContain(PASSWORD);
    expect(stored).not.toContain(cookie.split('=')[1]);
  });
});

describe('access', () => {
  test.each([
    ['GET', '/api/admin/pods'],
    ['GET', '/api/admin/templates'],
    ['GET', '/api/admin/apps'],
    ['GET', '/api/admin/settings'],
    ['GET', '/api/admin/events'],
    ['GET', '/api/admin/audit'],
    ['GET', '/api/admin/keys'],
    ['POST', '/api/admin/pods'],
  ] as const)('%s %s needs a session', async (method, url) => {
    const res = await s.app.inject({ method, url, ...(method === 'POST' && { payload: {} }) });
    expect([res.statusCode, res.json().error.code]).toEqual([401, 'unauthorized']);
  });

  test('a change sent from another origin is refused, also from another port', async () => {
    const cookie = await s.login();
    const send = (origin: string) => post('/api/admin/templates', {}, { cookie, origin, host: 'kiln.lan:7070' });
    for (const o of ['https://evil.example', 'http://kiln.lan:7100', 'null']) {
      expect((await send(o)).json().error.code).toBe('bad_origin');
    }
    expect((await send('http://kiln.lan:7070')).json().error.code).toBe('invalid_input');
  });

  test('an admin key works without a cookie, an app key does not', async () => {
    const app = await s.k.apps.create({ name: 'Studio', slug: 'studio' } as never);
    const adminKey = await s.keys.create({ name: 'cli', scope: 'admin', appId: null });
    const appKey = await s.keys.create({ name: 'studio', scope: 'app', appId: app.id });
    const get = async (key: string) =>
      (await s.app.inject({ url: '/api/admin/pods', headers: { authorization: `Bearer ${key}` } })).statusCode;
    expect(await get(adminKey.key)).toBe(200);
    expect(await get(appKey.key)).toBe(403);
    expect(await get('pk_wrong')).toBe(401);
    expect(JSON.stringify(await s.k.db.select().from(apiKeys))).not.toContain(adminKey.key);
  });
});

test('attempts sent at the same time are limited too', async () => {
  await s.login();
  const codes = await Promise.all(
    Array.from({ length: 20 }, (_, i) =>
      s.app.inject({ method: 'POST', url: '/api/auth/login', payload: { password: `wrong ${i}` } }),
    ),
  );
  expect(codes.filter((r) => r.statusCode === 401)).toHaveLength(5);
  expect(codes.filter((r) => r.statusCode === 429)).toHaveLength(15);
});
