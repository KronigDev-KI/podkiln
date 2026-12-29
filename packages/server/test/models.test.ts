import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { settings } from '../src/db/schema.ts';
import { DemoStore } from '../src/models/demo.ts';
import { type TestServer, testServer } from './helpers/server.ts';

const GB = 1024 ** 3;
const file = (name: string, gb = 1) => ({
  url: `https://models.example/${name}?token=private`,
  name,
  sizeBytes: gb * GB,
  sha256: null,
});
let s: TestServer;
let store: DemoStore;
const boot = async (options: ConstructorParameters<typeof DemoStore>[0] = {}) => {
  store = new DemoStore({ files: {}, bytesPerSec: Number.POSITIVE_INFINITY, ...options });
  s = await testServer({ store });
};
const order = (names: string[], over = {}) =>
  s.admin('POST', '/downloads', { folder: 'text', files: names.map((n) => file(n)), ...over });
const overview = async () => (await s.admin('GET', '/models')).body;

beforeEach(() => boot());
afterEach(() => s.close());

test('a download becomes a model, and the address never shows its query', async () => {
  const { status, body } = await order(['big-00001-of-00002.gguf', 'big-00002-of-00002.gguf']);
  expect(status).toBe(202);
  expect(body).toMatchObject({ name: 'big', parts: 2, totalBytes: 2 * GB });
  await s.k.models.idle();
  const seen = await overview();
  expect(seen.downloads).toEqual([]);
  expect(seen.models).toMatchObject([
    {
      name: 'big',
      path: 'text/big-00001-of-00002.gguf',
      sizeBytes: 2 * GB,
      source: 'https://models.example/big-00001-of-00002.gguf',
      pods: [],
    },
  ]);
  expect(JSON.stringify([body, seen])).not.toContain('private');
  expect(s.k.seen.some((e) => e.type === 'models')).toBe(true);
});

test('the same model twice, half a model or a full disk are refused', async () => {
  await order(['a.gguf']);
  await s.k.models.idle();
  expect((await order(['a.gguf'])).body.error.code).toBe('model_exists');
  expect((await order(['b-00001-of-00002.gguf'])).body.error.code).toBe('invalid_input');
  expect((await order(['b.gguf', 'c.gguf'])).body.error.code).toBe('invalid_input');
  const files = [file('huge.gguf', 5000)];
  expect((await order([], { files })).body.error.code).toBe('disk_full');
  expect((await order([], { files: [file('x.gguf')], folder: '../x' })).status).toBe(400);
});

describe('with a slow connection', () => {
  beforeEach(async () => {
    await s.close();
    await boot({ bytesPerSec: 0.01 * GB });
  });
  const running = () =>
    expect.poll(async () => (await overview()).downloads.map((d: { state: string }) => d.state)).toContain('running');

  test('one at a time; cancelling removes it and lets the next one go', async () => {
    const first = (await order(['a.gguf'])).body;
    await order(['b.gguf']);
    await running();
    expect((await overview()).downloads.map((d: { state: string }) => d.state)).toEqual(['running', 'queued']);
    expect((await order(['b.gguf'])).body.error.code).toBe('model_exists');
    expect((await s.admin('DELETE', `/downloads/${first.id}`)).status).toBe(204);
    await expect
      .poll(async () => (await overview()).downloads.map((d: { name: string; state: string }) => [d.name, d.state]))
      .toEqual([['b', 'running']]);
    expect(await store.exists('text/a.gguf')).toBe(false);
    expect((await s.admin('DELETE', `/downloads/${first.id}`)).body.error.code).toBe('download_not_found');
  });

  test('a download interrupted by a restart goes on by itself', async () => {
    await order(['a.gguf']);
    await running();
    await s.k.models.close();
    const again = await s.k.restart();
    await again.models.start();
    await expect.poll(async () => (await again.models.overview()).downloads[0]?.state).toBe('running');
    await again.models.close();
  });
});

test('a failed download says why and can be tried again', async () => {
  const good = store.fetch.bind(store);
  const { PodkilnError } = await import('@podkiln/shared');
  store.fetch = async () => {
    throw new PodkilnError('source_forbidden', 'no');
  };
  const { body } = await order(['a.gguf']);
  await s.k.models.idle();
  expect((await overview()).downloads).toMatchObject([{ state: 'failed', error: 'source_forbidden' }]);
  store.fetch = good;
  expect((await s.admin('POST', `/downloads/${body.id}/retry`)).status).toBe(200);
  await s.k.models.idle();
  expect((await overview()).models).toHaveLength(1);
});

test('files added by hand appear, deleted ones go unless a pod names them', async () => {
  await s.close();
  await boot({ files: { 'text/a.gguf': GB, 'text/b.gguf': 2 * GB } });
  const { body } = await s.admin('POST', '/models/scan');
  expect(body.models.map((m: { name: string }) => m.name)).toEqual(['a', 'b']);
  const [a] = body.models;
  const pod = await s.k.pod('writer', 0, { models: [{ modelId: a.id, role: 'text' }] });

  const used = await s.admin('DELETE', `/models/${a.id}`);
  expect(used.status).toBe(409);
  expect(used.body.error).toMatchObject({ code: 'model_in_use', details: { pods: [{ name: 'writer' }] } });

  await store.remove('text/a.gguf');
  await store.remove('text/b.gguf');
  const later = (await s.admin('POST', '/models/scan')).body.models;
  expect(later).toMatchObject([{ name: 'a', missing: true, pods: [{ id: pod, name: 'writer' }] }]);
  await expect(s.k.pods.resolve(pod)).rejects.toMatchObject({ code: 'model_not_found' });
});

test('deleting removes the file', async () => {
  await order(['a.gguf']);
  await s.k.models.idle();
  const [a] = (await overview()).models;
  expect((await s.admin('DELETE', `/models/${a.id}`)).status).toBe(204);
  expect(await store.exists('text/a.gguf')).toBe(false);
  expect((await overview()).models).toEqual([]);
});

test('the token is stored sealed, used and never shown', async () => {
  const tokens: unknown[] = [];
  const inspect = store.inspect.bind(store);
  store.inspect = (address: string, token?: string | null) => {
    tokens.push(token);
    return inspect(address);
  };
  expect((await s.admin('PUT', '/models/token', { token: 'hf_secret' })).status).toBe(204);
  const seen = await overview();
  expect(seen.hasToken).toBe(true);
  expect(JSON.stringify(seen)).not.toContain('hf_secret');
  const rows = await s.k.db.select().from(settings);
  expect(rows.map((r) => r.key)).toContain('huggingface');
  expect(JSON.stringify(rows)).not.toContain('hf_secret');
  await s.admin('POST', '/models/inspect', { address: 'someone/models' });
  await s.admin('PUT', '/models/token', { token: null });
  await s.admin('POST', '/models/inspect', { address: 'someone/models' });
  expect(tokens).toEqual(['hf_secret', null]);
  expect((await s.admin('POST', '/models/inspect', { address: 'nothing useful' })).body.error.code).toBe('not_a_model');
  expect(s.log()).not.toContain('hf_secret');
});
