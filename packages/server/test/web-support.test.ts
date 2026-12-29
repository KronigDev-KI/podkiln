import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { buildApp } from '../src/app.ts';
import { metrics } from '../src/db/schema.ts';
import { seedDemo } from '../src/demo.ts';
import { type TestServer, testServer } from './helpers/server.ts';

let s: TestServer;
beforeEach(async () => {
  s = await testServer();
});
afterEach(() => s.close());

const state = async (id: string) => (await s.k.pods.get(id)).state;

describe('choosing what stops', () => {
  const conflict = async () => {
    const [a, b, c] = [await s.k.pod('a', 40_000), await s.k.pod('b', 40_000), await s.k.pod('c', 50_000)];
    await s.k.ready(a);
    await s.k.pass(20);
    await s.k.ready(b);
    const res = await s.admin('POST', `/pods/${c}/start`);
    expect(res.body.error.details.proposal).toEqual([a]);
    return { a, b, c, confirm: `/requests/${res.body.error.details.requestId}/confirm` };
  };

  test('stops the chosen pod instead of the proposed one', async () => {
    const { a, b, c, confirm } = await conflict();
    expect((await s.admin('POST', confirm, { stop: [b] })).status).toBe(202);
    await expect.poll(() => state(c)).toBe('ready');
    expect([await state(a), await state(b)]).toEqual(['ready', 'stopped']);
  });

  test('stops everything that was chosen, even more than needed', async () => {
    const { a, b, c, confirm } = await conflict();
    await s.admin('POST', confirm, { stop: [a, b] });
    await expect.poll(() => state(c)).toBe('ready');
    expect([await state(a), await state(b)]).toEqual(['stopped', 'stopped']);
  });

  test('asks again when the choice frees too little', async () => {
    const { a, b, confirm } = await conflict();
    const res = await s.admin('POST', confirm, { stop: [] });
    expect([res.status, res.body.error.code]).toEqual([409, 'needs_confirmation']);
    expect([await state(a), await state(b)]).toEqual(['ready', 'ready']);
  });

  test('refuses pods that do not run', async () => {
    const { c, confirm } = await conflict();
    const res = await s.admin('POST', confirm, { stop: [c] });
    expect([res.status, res.body.error.code]).toEqual([400, 'invalid_input']);
  });
});

test('the machine view says what each running pod does', async () => {
  const [a, b] = [await s.k.pod('a', 1000), await s.k.pod('b', 1000)];
  await s.k.ready(a);
  await s.k.ready(b);
  s.k.busy.add(b);
  await s.k.pass(90);
  const { pods } = (await s.admin('GET', '/host')).body.memory;
  expect(pods).toEqual([
    { podId: a, usedMB: 1000, state: 'ready', busy: false, idleSec: 90 },
    { podId: b, usedMB: 1000, state: 'ready', busy: true, idleSec: 0 },
  ]);
});

test('charts get averages instead of thousands of samples', async () => {
  await s.k.db
    .insert(metrics)
    .select(
      sql`select now() - n * interval '10 seconds', 10, jsonb_build_object('gpuPct', 50) from generate_series(1, 8000) n`,
    );
  const points = async (range: string) => (await s.admin('GET', `/metrics?range=${range}`)).body;
  const hour = await points('1h');
  expect(hour.length).toBeGreaterThan(350);
  expect(hour.length).toBeLessThan(365);
  const day = await points('24h');
  expect(day.length).toBeGreaterThan(260);
  expect(day.length).toBeLessThan(292);
  expect(day[5]).toMatchObject({ gpuPct: 50, tempC: null });
});

describe('demo content', () => {
  test('appears once and stays away after it was deleted', async () => {
    await seedDemo(s.k);
    const pods = await s.k.pods.list();
    expect(pods).toHaveLength(6);
    expect(pods.find((p) => p.name === 'Video Studio')).toMatchObject({ icon: 'image' });
    expect((await s.k.apps.list()).map((a) => a.slug)).toEqual(['atelier', 'copilot', 'storyteller']);
    await expect.poll(async () => (await s.k.pods.list()).filter((p) => p.state === 'ready').length).toBe(3);
    for (const p of pods) {
      await s.k.coordinator.stopPod(p.id, 'user');
      await s.k.pods.remove(p.id);
    }
    await seedDemo(s.k);
    expect(await s.k.pods.list()).toHaveLength(0);
  });

  test('never joins pods that are already there', async () => {
    await s.k.pod('mine', 1000);
    await seedDemo(s.k);
    expect(await s.k.pods.list()).toHaveLength(1);
  });
});

describe('serving the interface', () => {
  const site = async () => {
    const webDir = await mkdtemp(join(tmpdir(), 'podkiln-web-'));
    await writeFile(join(webDir, 'index.html'), '<title>Podkiln</title>');
    await writeFile(join(webDir, 'app.js'), 'let x');
    return buildApp({ kiln: s.k, auth: s.auth, keys: s.keys, ports: s.ports, webDir });
  };
  const html = { accept: 'text/html' };

  test('pages load at any address and may not be framed', async () => {
    const app = await site();
    for (const url of ['/', '/pods', '/apps/some-id']) {
      const res = await app.inject({ url, headers: html });
      expect([res.statusCode, res.body]).toEqual([200, '<title>Podkiln</title>']);
      expect(res.headers['content-security-policy']).toMatch(/default-src 'self'.*frame-ancestors 'none'/);
      expect(res.headers['cache-control']).toBe('no-cache');
    }
    expect((await app.inject('/app.js')).body).toBe('let x');
    await app.close();
  });

  test('missing files, API paths and endpoints still answer with an error', async () => {
    const app = await site();
    for (const url of ['/assets/gone.js', '/api/nothing', '/e/wrong-secret/x']) {
      const res = await app.inject({ url, headers: url.endsWith('.js') ? {} : html });
      expect(res.statusCode, url).toBeGreaterThanOrEqual(400);
      expect(res.body, url).not.toContain('<title>');
    }
    await app.close();
  });
});
