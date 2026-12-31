import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { afterAll, beforeAll, expect, test } from 'vitest';

const run = promisify(execFile);
const PORT = 18_270;
const base = `http://127.0.0.1:${PORT}`;
const env = { ...process.env, PODKILN_PORT: String(PORT), PODKILN_POD_PORTS: '18300-18309', PODKILN_DEMO: 'empty' };
/** Has its own project name, so a demo you run yourself is left alone. */
const compose = async (...args: string[]) =>
  (
    await run('docker', ['compose', '-p', 'podkiln-e2e', '-f', 'compose.demo.yml', ...args], {
      env,
      maxBuffer: 1 << 26,
    })
  ).stdout;

let cookie = '';
// biome-ignore lint/suspicious/noExplicitAny: tests look at arbitrary JSON
async function api(method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> {
  const res = await fetch(`${base}/api${path}`, {
    method,
    headers: { cookie, ...(body !== undefined && { 'content-type': 'application/json' }) },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });
  const set = res.headers.getSetCookie()[0];
  if (set) cookie = set.split(';')[0] ?? '';
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

beforeAll(async () => {
  await compose('down', '-v');
  await compose('up', '-d', '--build', '--wait');
});
afterAll(() => compose('down', '-v'));

test('from first start to switching between two pods, and all of it survives a restart', async () => {
  const code = (await compose('logs', 'podkiln')).match(/Setup code: (\S+)/)?.[1];
  expect(await api('POST', '/auth/setup', { code, password: 'a long password' })).toMatchObject({ status: 200 });

  // Nothing is predefined.
  expect((await api('GET', '/admin/templates')).body).toEqual([]);
  const pod = async (name: string, adapter: string) => {
    const spec = { image: `example/${adapter}:1`, adapter, ports: [{ container: 5001, web: true }] };
    const templateId = (await api('POST', '/admin/templates', { name, spec })).body.id;
    const res = await api('POST', '/admin/pods', { name, templateId, manualMB: 70_000 });
    expect(res.status).toBe(201);
    return res.body.id as string;
  };
  const [writer, painter] = [await pod('Writer', 'koboldcpp'), await pod('Painter', 'comfyui')];
  const app = await api('POST', '/admin/apps', {
    name: 'Storyteller',
    slug: 'storyteller',
    podIds: [writer],
    defaultPodId: writer,
  });
  const { path } = (await api('GET', `/admin/apps/${app.body.id}/endpoint`)).body;

  const generate = () => fetch(`${base}${path}/api/v1/generate`, { method: 'POST', body: '{"prompt":"hi"}' });
  const answer = (await (await generate()).json()) as { results: { text: string }[] };
  expect(answer.results[0]?.text).toMatch(/kiln/);

  const start = await api('POST', `/admin/pods/${painter}/start`);
  expect([start.status, start.body.error.code]).toEqual([409, 'needs_confirmation']);
  expect(start.body.error.details).toMatchObject({ needMB: 70_000, proposal: [writer] });
  expect((await api('POST', `/admin/requests/${start.body.error.details.requestId}/confirm`)).status).toBe(202);
  const state = async (id: string) => (await api('GET', `/admin/pods/${id}`)).body.state;
  await expect.poll(() => state(painter), { timeout: 20_000 }).toBe('ready');
  expect(await state(writer)).toBe('stopped');

  const { port } = (await api('GET', `/admin/pods/${painter}`)).body;
  expect((await fetch(`http://127.0.0.1:${port}/`)).status).toBe(401);
  expect(await (await fetch(`http://127.0.0.1:${port}/`, { headers: { cookie } })).text()).toContain(
    'simulated comfyui pod',
  );

  const audit = async () =>
    (await api('GET', '/admin/audit')).body.map((a: { action: string; podId: string }) => `${a.action} ${a.podId}`);
  const before = await audit();
  expect(before).toContain(`pod.start ${writer}`);
  expect(before).toContain(`pod.stop ${writer}`);
  expect(before).toContain(`pod.start ${painter}`);

  await api('PATCH', `/admin/pods/${painter}`, { autoStart: true });
  await compose('restart', 'podkiln');
  await compose('up', '-d', '--wait');
  expect((await api('GET', '/auth/status')).body).toEqual({ setUp: true, signedIn: true });
  expect((await api('GET', '/admin/templates')).body).toHaveLength(2);
  expect((await api('GET', '/admin/pods')).body.map((p: { name: string }) => p.name).sort()).toEqual([
    'Painter',
    'Writer',
  ]);
  expect(await audit()).toEqual(expect.arrayContaining(before));
  // What ran before comes back by itself, if its owner wants that.
  await expect.poll(() => state(painter), { timeout: 20_000 }).toBe('ready');
  expect((await api('POST', `/admin/pods/${painter}/stop`)).status).toBeLessThan(300);
  await expect.poll(() => state(painter), { timeout: 20_000 }).toBe('stopped');
  expect((await generate()).status).toBe(200);
});
