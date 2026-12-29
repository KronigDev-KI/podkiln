import { afterEach, beforeEach, expect, test } from 'vitest';
import { type TestServer, testServer } from './helpers/server.ts';

let s: TestServer;
beforeEach(async () => {
  s = await testServer();
});
afterEach(() => s.close());

test('reports ok while the database answers', async () => {
  const res = await s.app.inject('/healthz');
  expect(res.statusCode).toBe(200);
  expect(res.json()).toEqual({ status: 'ok', db: 'ok' });
});

test('reports 503 when the database is gone', async () => {
  await s.k.db.$client.end({ timeout: 1 });
  const res = await s.app.inject('/healthz');
  expect(res.statusCode).toBe(503);
  expect(res.json()).toEqual({ status: 'error', db: 'down' });
});
