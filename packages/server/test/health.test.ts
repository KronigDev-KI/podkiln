import { afterAll, beforeAll, expect, test } from 'vitest';
import { buildApp } from '../src/app.ts';
import { withTestDb } from './helpers/db.ts';

let ctx: Awaited<ReturnType<typeof withTestDb>>;
beforeAll(async () => {
  ctx = await withTestDb();
});
afterAll(() => ctx.close());

test('reports ok while the database answers', async () => {
  const app = await buildApp({ db: ctx.db });
  const res = await app.inject('/healthz');
  expect(res.statusCode).toBe(200);
  expect(res.json()).toEqual({ status: 'ok', db: 'ok' });
});

test('reports 503 when the database is gone', async () => {
  const other = await withTestDb();
  const app = await buildApp({ db: other.db });
  await other.close();
  const res = await app.inject('/healthz');
  expect(res.statusCode).toBe(503);
  expect(res.json()).toEqual({ status: 'error', db: 'down' });
});
