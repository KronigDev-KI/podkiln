import { PodkilnError } from '@podkiln/shared';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { audit, registries } from '../src/db/schema.ts';
import { readUntil, type TestServer, testServer } from './helpers/server.ts';

let s: TestServer;
beforeEach(async () => {
  s = await testServer();
});
afterEach(() => s.close());

const spec = (over = {}) => ({ image: 'example/tool:1', ports: [{ container: 5001 }], ...over });
const names = async () => (await s.admin('GET', '/images')).body.images.map((i: { name: string }) => i.name);
/** Sends a file the way curl and the dashboard do. */
async function send(url: string, file: Buffer | null, headers: Record<string, string> = {}) {
  const { key } = await s.keys.create({ name: 'up', scope: 'admin', appId: null });
  const res = await s.app.inject({
    method: 'POST',
    url: `/api/admin${url}`,
    headers: { authorization: `Bearer ${key}`, ...headers },
    ...(file && { payload: file }),
  });
  return { status: res.statusCode, body: res.json() };
}
const until = (state: string) =>
  expect.poll(async () => (await s.admin('GET', '/images')).body.builds[0]?.state).toBe(state);

describe('images', () => {
  test('are listed with who uses them, and only unused ones can go', async () => {
    const { id } = (await s.admin('POST', '/templates', { name: 'Tool', spec: spec({ image: 'example/comfyui:1' }) }))
      .body;
    const sidecars = [{ name: 'side', image: 'example/storyteller:2' }];
    const other = (await s.admin('POST', '/templates', { name: 'Other', spec: spec({ sidecars }) })).body;
    const pod = (await s.admin('POST', '/pods', { name: 'p', templateId: other.id })).body;
    await s.admin('DELETE', `/templates/${other.id}`);
    const { images } = (await s.admin('GET', '/images')).body;
    expect(images).toMatchObject([
      { name: 'example/comfyui:1', templates: [{ id, name: 'Tool' }], pods: [] },
      { name: 'example/koboldcpp:1', templates: [], pods: [] },
      { name: 'example/storyteller:2', templates: [], pods: [{ id: pod.id, name: 'p' }] },
    ]);
    const remove = async (image: string) => {
      const { status, body } = await s.admin('DELETE', `/images?image=${encodeURIComponent(image)}`);
      return body?.error.code ?? status;
    };
    expect(await remove('example/comfyui:1')).toBe('image_in_use');
    expect(await remove('example/storyteller:2')).toBe('image_in_use');
    expect(await remove('example/koboldcpp:1')).toBe(204);
    expect(await remove('example/koboldcpp:1')).toBe('image_not_found');
    expect(await names()).toEqual(['example/comfyui:1', 'example/storyteller:2']);
  });

  test('count as used however their name is written, and only go by name', async () => {
    await send('/images/builds/files?image=redis:8', Buffer.alloc(1));
    await expect.poll(names).toContain('redis:8');
    await s.admin('POST', '/templates', { name: 'Cache', spec: spec({ image: 'docker.io/library/redis:8' }) });
    const { images } = (await s.admin('GET', '/images')).body;
    expect(images.find((i: { name: string }) => i.name === 'redis:8').templates).toMatchObject([{ name: 'Cache' }]);
    for (const [name, code] of [
      ['redis:8', 'image_in_use'],
      ['docker.io/redis:8', 'image_in_use'],
      ['sha256:redis:8', 'image_not_found'],
    ])
      expect((await s.admin('DELETE', `/images?image=${name}`)).body.error.code, name).toBe(code);
    expect(await names()).toContain('redis:8');
  });

  test('come from a file, whatever its type is called', async () => {
    for (const type of [null, 'application/x-tar', 'application/json']) {
      const res = await send('/images/import', Buffer.alloc(3000, 1), type ? { 'content-type': type } : {});
      expect(res).toMatchObject({ status: 201, body: { images: ['example/imported:1'] } });
    }
    expect(await names()).toContain('example/imported:1');
    expect(s.k.seen.some((e) => e.type === 'images')).toBe(true);
    expect((await send('/images/import', null)).body.error.code).toBe('not_an_image');
  });

  test('a large file is not kept in memory or refused', async () => {
    let size = 0;
    s.k.sim.importImages = async (archive) => {
      for await (const chunk of archive) size += (chunk as Buffer).length;
      return [];
    };
    expect((await send('/images/import', Buffer.alloc(5_000_000))).status).toBe(201);
    expect(size).toBe(5_000_000);
  });

  test('nobody else may send or see anything', async () => {
    for (const [method, url] of [
      ['GET', '/images'],
      ['POST', '/images/import'],
      ['POST', '/images/builds'],
      ['POST', '/images/builds/files?image=a:1'],
      ['GET', '/registries'],
    ] as const)
      expect((await s.app.inject({ method, url: `/api/admin${url}` })).statusCode, url).toBe(401);
  });
});

describe('building', () => {
  const GIT = { image: 'my-tool:1', git: 'https://git.example/tool.git' };
  test('from files, with a log to follow', async () => {
    const res = await send('/images/builds/files?image=my-tool:1', Buffer.alloc(100));
    expect(res).toMatchObject({ status: 202, body: { image: 'my-tool:1', source: null, error: null } });
    await until('done');
    expect(await names()).toContain('my-tool:1');
    const base = await s.listen();
    const log = await fetch(`${base}/api/admin/images/builds/${res.body.id}/log`, {
      headers: { cookie: await s.login() },
    });
    expect(await log.text()).toContain('naming to my-tool:1');
    expect((await s.admin('DELETE', `/images/builds/${res.body.id}`)).status).toBe(204);
    expect((await s.admin('GET', '/images')).body.builds).toEqual([]);
    expect((await s.admin('GET', `/images/builds/${res.body.id}/log`)).body.error.code).toBe('build_not_found');
  });

  test('from Git, without ever showing the sign-in in the address', async () => {
    const seen: unknown[] = [];
    s.k.sim.build = async (source, onLine) => {
      seen.push(source.from, source.dockerfile);
      onLine(`load ${source.from}`);
      throw new Error('there is no Dockerfile in https://me:hush@git.example/tool.git');
    };
    const git = 'https://me:hush@git.example/tool.git#main:app';
    const res = await s.admin('POST', '/images/builds', { image: 'my-tool:1', git, dockerfile: 'Dockerfile.gpu' });
    expect(res).toMatchObject({ status: 202, body: { source: 'https://git.example/tool.git#main:app' } });
    expect(seen).toEqual([git, 'Dockerfile.gpu']);
    await until('failed');
    const { builds } = (await s.admin('GET', '/images')).body;
    expect(builds[0].error).toBe('there is no Dockerfile in https://git.example/tool.git');
    const lines: string[] = [];
    for await (const l of s.k.images.log(res.body.id, new AbortController().signal)) lines.push(l);
    expect(lines).toEqual([
      'load https://git.example/tool.git#main:app',
      'there is no Dockerfile in https://git.example/tool.git',
    ]);
    expect(s.log()).not.toContain('hush');
  });

  test('refuses an address in which a password could not be told from the rest', async () => {
    const at = (git: string) => s.admin('POST', '/images/builds', { image: 'a:1', git });
    for (const git of [
      'https://me:hu@sh@git.example/tool.git',
      'https://me:hu/sh@git.example/tool.git',
      'https://me/hush@git.example/tool.git',
      'https://me:hu#sh@git.example/tool.git',
    ])
      expect((await at(git)).status, git).toBe(400);
    expect(s.log()).not.toContain('sh@');
    const { body } = await at('https://me:hu%40sh@git.example/tool.git#tool@1.0');
    expect(body.source).toBe('https://git.example/tool.git#tool@1.0');
  });

  test('keeps the whole log, also when much is there already or more comes while somebody reads', async () => {
    const line = 'x'.repeat(2000);
    let more = (_: string) => {};
    s.k.sim.build = async (_source, onLine, signal) => {
      more = onLine;
      for (let i = 0; i < 5000; i++) onLine(line);
      await new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
    };
    const { body } = await s.admin('POST', '/images/builds', GIT);
    const reader = s.k.images.log(body.id, new AbortController().signal);
    await reader.next();
    more('late');
    await s.admin('DELETE', `/images/builds/${body.id}`);
    let last = '';
    for await (const l of reader) last = l;
    expect(last).toBe('late');
    const base = await s.listen();
    const log = await fetch(`${base}/api/admin/images/builds/${body.id}/log`, {
      headers: { cookie: await s.login() },
    });
    // Far more than any buffer holds, for a reader that takes its time.
    await new Promise((r) => setTimeout(r, 100));
    const text = await log.text();
    expect(text.match(/^data: /gm)).toHaveLength(5000);
    expect(text).toContain('late');
  });

  test('needs something to build from, and a name with a tag', async () => {
    expect((await send('/images/builds/files?image=my-tool:1', null)).body.error.code).toBe('invalid_input');
    expect((await send('/images/builds/files?image=my-tool', Buffer.alloc(1))).status).toBe(400);
    expect((await s.admin('POST', '/images/builds', { image: 'a:1' })).status).toBe(400);
    expect((await s.admin('POST', '/images/builds', { image: 'a:1', git: 'file:///etc' })).status).toBe(400);
    expect((await s.admin('GET', '/images')).body.builds).toEqual([]);
  });

  test('can be cancelled, and the log ends with it', async () => {
    s.k.sim.build = async (_source, onLine, signal) => {
      onLine('working');
      await new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
    };
    const { body } = await s.admin('POST', '/images/builds', GIT);
    const base = await s.listen();
    const log = await fetch(`${base}/api/admin/images/builds/${body.id}/log`, {
      headers: { cookie: await s.login() },
    });
    await readUntil(log.clone(), 'working');
    expect((await s.admin('DELETE', `/images/builds/${body.id}`)).status).toBe(204);
    expect(await log.text()).toContain('working');
    await until('cancelled');
  });

  test('gets every sign-in, so private base images work', async () => {
    await s.admin('POST', '/registries', { host: 'ghcr.io', username: 'me', password: 'secret' });
    let hosts: string[] = [];
    s.k.sim.build = async ({ auths }) => {
      hosts = auths.map((a) => a.host);
    };
    await s.admin('POST', '/images/builds', GIT);
    await until('done');
    expect(hosts).toEqual(['ghcr.io']);
  });
});

describe('registries', () => {
  const login = { host: 'GHCR.io', username: 'me', password: 'hush-1' };

  test('sign in, change and sign out, and never give the password back', async () => {
    const made = await s.admin('POST', '/registries', login);
    expect(made).toMatchObject({ status: 201, body: { host: 'ghcr.io', username: 'me' } });
    expect(JSON.stringify([made.body, (await s.admin('GET', '/registries')).body])).not.toMatch(/hush|password/);
    expect(JSON.stringify(await s.k.db.select().from(registries))).not.toContain('hush');
    expect(await s.k.registries.authFor('ghcr.io/me/tool:1')).toEqual({ ...login, host: 'ghcr.io' });
    expect(await s.k.registries.authFor('me/tool:1')).toBeUndefined();

    const { id } = made.body;
    const put = (body: object) => s.admin('PUT', `/registries/${id}`, body);
    expect((await put({ host: 'ghcr.io', username: 'you' })).body.username).toBe('you');
    expect((await s.k.registries.auths())[0]).toEqual({ host: 'ghcr.io', username: 'you', password: 'hush-1' });
    // Or whoever sets the address could have the password sent to a server of their own.
    expect((await put({ host: 'evil.example', username: 'you' })).body.error.code).toBe('invalid_input');
    expect((await s.admin('POST', '/registries', login)).body.error.code).toBe('conflict');
    expect((await s.admin('DELETE', `/registries/${id}`)).status).toBe(204);
    expect((await s.admin('DELETE', `/registries/${id}`)).body.error.code).toBe('registry_not_found');
  });

  test('a sign-in that is refused is not stored', async () => {
    s.k.sim.checkLogin = async () => {
      throw new PodkilnError('registry_refused', 'no');
    };
    expect((await s.admin('POST', '/registries', login)).body.error.code).toBe('registry_refused');
    expect((await s.admin('GET', '/registries')).body).toEqual([]);
  });

  test('all names of Docker Hub mean the same place', async () => {
    const made = await s.admin('POST', '/registries', { ...login, host: 'index.docker.io' });
    expect(made.body.host).toBe('docker.io');
    for (const image of ['tool:1', 'me/tool:1', 'docker.io/me/tool:1'])
      expect((await s.k.registries.authFor(image))?.username, image).toBe('me');
    expect((await s.admin('POST', '/registries', { ...login, host: 'https://ghcr.io' })).status).toBe(400);
  });
});

describe('commands and logs', () => {
  const make = async () => {
    const sidecars = [{ name: 'db', image: 'example/db:1' }];
    const { id } = (await s.admin('POST', '/templates', { name: 'T', spec: spec({ sidecars }) })).body;
    return (await s.admin('POST', '/pods', { name: 'p', templateId: id })).body.id as string;
  };

  test('run in a running pod, in the container you name', async () => {
    const id = await make();
    const exec = (body: object) => s.admin('POST', `/pods/${id}/exec`, body);
    expect((await exec({ command: ['ls'] })).body.error.code).toBe('pod_asleep');
    await s.k.ready(id);
    const ls = await exec({ command: ['ls', '-la'] });
    expect(ls).toMatchObject({ status: 200, body: { exitCode: 0, truncated: false } });
    expect(ls.body.output).toContain('example/tool:1');
    expect((await exec({ command: ['ls'], container: 'db' })).body.output).toContain('example/db:1');
    expect((await exec({ command: ['ls'], container: 'nope' })).body.error.code).toBe('invalid_input');
    expect((await exec({ command: [] })).status).toBe(400);
  });

  test('leave a trace that does not repeat what was typed, and count as use', async () => {
    const id = await make();
    await s.k.ready(id);
    let working = false;
    s.k.sim.exec = async () => {
      working = await s.k.coordinator.isBusy(id);
      return { exitCode: null, output: '', truncated: false };
    };
    await s.admin('POST', `/pods/${id}/exec`, { command: ['login', '--password', 'hush'] });
    expect(working).toBe(true);
    expect(s.k.activity.inFlight(id)).toBe(0);
    const entries = await s.k.db.select().from(audit);
    expect(entries.at(-1)).toMatchObject({ action: 'pod.exec', podId: id, detail: { container: 'main' } });
    expect(JSON.stringify(entries)).not.toContain('hush');
    expect(s.log()).not.toContain('hush');
  });

  test('the log of every container can be read', async () => {
    const id = await make();
    await s.k.ready(id);
    const base = await s.listen();
    const headers = { cookie: await s.login() };
    const read = async (query: string) => fetch(`${base}/api/admin/pods/${id}/logs${query}`, { headers });
    await readUntil(await read(''), 'example/tool:1');
    await readUntil(await read('?container=db'), 'example/db:1');
    expect((await read('?container=nope')).status).toBe(400);
  });
});
