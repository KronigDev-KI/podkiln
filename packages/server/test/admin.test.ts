import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { PodkilnError } from '@podkiln/shared';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { apiDe } from '../../web/src/i18n/api.de.ts';
import { readUntil, type TestServer, testServer } from './helpers/server.ts';

let s: TestServer;
beforeEach(async () => {
  s = await testServer();
});
afterEach(() => s.close());

const spec = (over = {}) => ({
  image: 'example/tool:1',
  adapter: 'koboldcpp',
  ports: [{ container: 5001 }],
  memoryMB: 1000,
  ...over,
});

describe('templates', () => {
  test('create, read, change, export, import and delete', async () => {
    const env = [{ name: 'TOKEN', value: 'hush', kind: 'secret' }];
    const made = await s.admin('POST', '/templates', { name: 'Tool', spec: spec({ env }) });
    expect(made.status).toBe(201);
    expect(made.body.spec.env).toEqual([{ name: 'TOKEN', kind: 'secret', set: true }]);
    const { id } = made.body;
    expect((await s.admin('PUT', `/templates/${id}`, { name: 'Tool 2', spec: spec() })).body.name).toBe('Tool 2');
    const exported = await s.admin('GET', `/templates/${id}/export`);
    expect(exported.body).toMatchObject({ podkiln: 1, name: 'Tool 2' });
    expect((await s.admin('POST', '/templates/import', exported.body)).status).toBe(201);
    expect((await s.admin('GET', '/templates')).body).toHaveLength(2);
    expect((await s.admin('DELETE', `/templates/${id}`)).status).toBe(204);
    expect((await s.admin('GET', `/templates/${id}`)).body.error.code).toBe('template_not_found');
  });

  test('says which field is wrong', async () => {
    const res = await s.admin('POST', '/templates', { name: 'Tool', spec: spec({ image: 'no-tag' }) });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatchObject({ code: 'invalid_input', details: { issues: [{ path: ['spec', 'image'] }] } });
  });

  test('a malformed id is a client error', async () => {
    expect((await s.admin('GET', '/templates/not-a-uuid')).status).toBe(400);
  });
});

describe('volumes', () => {
  test('create, use, rename and delete', async () => {
    const made = await s.admin('POST', '/volumes', { name: 'Chat' });
    expect(made).toMatchObject({ status: 201, body: { name: 'Chat', sizeBytes: 0, pods: [] } });
    const { id } = made.body;
    expect((await s.admin('GET', `/volumes/${id}`)).body.path).toBe(made.body.path);
    expect((await s.admin('PUT', `/volumes/${id}`, { name: 'Talk' })).body.name).toBe('Talk');

    const template = (await s.admin('POST', '/templates', { name: 'Tool', spec: spec() })).body;
    const use = (container: string) => [{ volumeId: id, container }];
    const pod = await s.admin('POST', '/pods', { name: 'a', templateId: template.id, volumes: use('/data') });
    expect(pod.body.volumes).toEqual([
      { volumeId: id, name: 'Talk', container: '/data', readOnly: false, sidecar: null },
    ]);
    const at = `/pods/${pod.body.id}/volumes`;
    expect((await s.admin('PUT', at, { volumes: use('/srv/files') })).body.volumes[0].container).toBe('/srv/files');
    for (const bad of ['', 'data', '/', '//', '/a/../b', '/a/..', '/proc', '/proc/1', '/dev/', '/a:b'])
      expect((await s.admin('PUT', at, { volumes: use(bad) })).status, bad).toBe(400);
    for (const fine of ['/device', '/a/..b', '/.config'])
      expect((await s.admin('PUT', at, { volumes: use(fine) })).status, fine).toBe(200);
    expect((await s.admin('PUT', at, { volumes: [...use('/a'), ...use('/a/')] })).status).toBe(400);
    expect((await s.admin('GET', '/volumes')).body).toMatchObject([{ id, pods: [{ name: 'a' }] }]);

    const refused = await s.admin('DELETE', `/volumes/${id}`);
    expect([refused.status, refused.body.error.code]).toEqual([409, 'volume_in_use']);
    expect((await s.admin('PUT', at, { volumes: [] })).status).toBe(200);
    expect((await s.admin('DELETE', `/volumes/${id}`)).status).toBe(204);
    expect((await s.admin('GET', `/volumes/${id}`)).body.error.code).toBe('volume_not_found');
  });
});

describe('pods', () => {
  const settled = async (id: string, state: string) =>
    expect.poll(async () => (await s.k.pods.get(id)).state).toBe(state);

  test('starts and stops', async () => {
    const id = await s.k.pod('a', 1000);
    expect((await s.admin('POST', `/pods/${id}/start`)).status).toBe(202);
    await settled(id, 'ready');
    expect((await s.admin('POST', `/pods/${id}/stop`)).status).toBe(200);
    expect((await s.admin('GET', `/pods/${id}`)).body.state).toBe('stopped');
  });

  test('changes a pod, and says what happened to it', async () => {
    const template = (await s.admin('POST', '/templates', { name: 'Tool', spec: spec() })).body;
    expect((await s.admin('GET', `/templates/${template.id}`)).body.name).toBe('Tool');
    const { id } = (await s.admin('POST', '/pods', { name: 'a', templateId: template.id })).body;
    expect((await s.admin('PATCH', `/pods/${id}`, { name: 'b', protected: true })).body).toMatchObject({
      name: 'b',
      protected: true,
    });
    const env = [{ name: 'MODE', value: 'fast', kind: 'plain' }];
    expect((await s.admin('PUT', `/pods/${id}/config`, { env, models: [] })).status).toBe(200);
    expect((await s.admin('POST', `/pods/${id}/update-from-template`)).status).toBe(200);
    await s.admin('POST', `/pods/${id}/start`);
    await settled(id, 'ready');
    expect((await s.admin('GET', `/pods/${id}/stats`)).status).toBe(200);
    expect((await s.admin('GET', '/audit')).body[0]).toMatchObject({ action: 'pod.start', podName: 'b' });
  });

  test('explains a conflict and starts after confirmation', async () => {
    const [a, b] = [await s.k.pod('a', 70_000), await s.k.pod('b', 70_000)];
    await s.k.ready(a);
    s.k.busy.add(a);
    const res = await s.admin('POST', `/pods/${b}/start`);
    expect(res.status).toBe(409);
    expect(res.body.error).toMatchObject({
      code: 'needs_confirmation',
      details: {
        needMB: 70_000,
        freeMB: 45_808,
        proposal: [a],
        pods: [{ id: a, name: 'a', usedMB: 70_000, busy: true, protected: false }],
      },
    });
    const { requestId } = res.body.error.details;
    expect((await s.admin('GET', '/requests')).body).toHaveLength(1);
    expect((await s.admin('GET', `/requests/${requestId}`)).body).toMatchObject({
      podId: b,
      state: 'needs_confirmation',
    });
    expect((await s.admin('POST', `/requests/${requestId}/confirm`)).status).toBe(202);
    await settled(b, 'ready');
    expect((await s.k.pods.get(a)).state).toBe('stopped');
  });

  test('deleting a pod with an open question withdraws the question', async () => {
    const [a, b] = [await s.k.pod('a', 60_000), await s.k.pod('b', 100_000)];
    await s.k.ready(a);
    const { body } = await s.admin('POST', `/pods/${b}/start`);
    expect((await s.admin('DELETE', `/pods/${b}`)).status).toBe(204);
    expect((await s.admin('GET', '/requests')).body).toEqual([]);
    const late = await s.admin('POST', `/requests/${body.error.details.requestId}/confirm`);
    expect(late.status).toBe(404);
  });

  test('confirming a cancelled request says that it is over', async () => {
    const [a, b] = [await s.k.pod('a', 60_000), await s.k.pod('b', 100_000)];
    await s.k.ready(a);
    const { requestId } = (await s.admin('POST', `/pods/${b}/start`)).body.error.details;
    await s.admin('POST', `/requests/${requestId}/cancel`);
    const res = await s.admin('POST', `/requests/${requestId}/confirm`);
    expect([res.status, res.body.error.code]).toEqual([409, 'conflict']);
  });

  test('a machine that cannot be read is reported, and nothing starts later by surprise', async () => {
    const id = await s.k.pod('a', 1000);
    const read = s.k.probe.read;
    s.k.probe.read = async () => {
      throw new PodkilnError('gpu_not_found', 'No AMD GPU found');
    };
    const res = await s.admin('POST', `/pods/${id}/start`);
    expect([res.status, res.body.error.code]).toEqual([503, 'gpu_not_found']);
    s.k.probe.read = read;
    await s.k.pass(10);
    expect(s.k.coordinator.listOpen()).toEqual([]);
    expect((await s.k.pods.get(id)).state).toBe('stopped');
  });

  test('says at once when a pod can never fit', async () => {
    const res = await s.admin('POST', `/pods/${await s.k.pod('huge', 900_000)}/start`);
    expect([res.status, res.body.error.code]).toEqual([409, 'insufficient_total_memory']);
  });

  test('deleting a stopped pod works, a running one is refused', async () => {
    const id = await s.k.pod('a', 1000);
    await s.k.ready(id);
    expect((await s.admin('DELETE', `/pods/${id}`)).body.error.code).toBe('pod_running');
    await s.admin('POST', `/pods/${id}/stop`);
    expect((await s.admin('DELETE', `/pods/${id}`)).status).toBe(204);
  });

  test('streams logs', async () => {
    const id = await s.k.pod('a', 1000);
    await s.k.ready(id);
    const base = await s.listen();
    const res = await fetch(`${base}/api/admin/pods/${id}/logs`, { headers: { cookie: await s.login() } });
    expect(res.headers.get('content-type')).toBe('text/event-stream');
    await readUntil(res, 'data: "Simulated start of example/tool:1"');
  });
});

describe('apps and keys', () => {
  test('hands out the address and switches the pod', async () => {
    const [a, b] = [await s.k.pod('a', 1000), await s.k.pod('b', 1000)];
    const app = (await s.admin('POST', '/apps', { name: 'Studio', slug: 'studio', podIds: [a, b], defaultPodId: a }))
      .body;
    expect(JSON.stringify(app)).not.toMatch(/endpointSecret|endpointHash/);
    const { path } = (await s.admin('GET', `/apps/${app.id}/endpoint`)).body;
    expect(path).toMatch(/^\/e\/[\w-]{43}$/);
    expect((await s.admin('POST', `/apps/${app.id}/endpoint`)).body.path).not.toBe(path);
    expect((await s.admin('POST', `/apps/${app.id}/activate`, { podId: b })).status).toBe(202);
    expect((await s.admin('GET', `/apps/${app.id}`)).body.activePodId).toBe(b);
    const changed = { name: 'Studio 2', slug: 'studio', podIds: [b], defaultPodId: b };
    expect((await s.admin('PUT', `/apps/${app.id}`, changed)).body).toMatchObject({ name: 'Studio 2', podIds: [b] });
    expect((await s.admin('GET', '/apps')).body).toHaveLength(1);
  });

  test('shows a key once', async () => {
    const made = await s.admin('POST', '/keys', { name: 'cli', scope: 'admin' });
    expect(made.body.key).toMatch(/^pk_/);
    const list = (await s.admin('GET', '/keys')).body;
    expect(list.map((k: { name: string }) => k.name)).toEqual(['cli', 'test']);
    expect(JSON.stringify(list)).not.toContain(made.body.key);
    expect((await s.admin('POST', '/keys', { name: 'x', scope: 'app' })).status).toBe(400);
  });
});

describe('settings, events and docs', () => {
  test('settings start with the defaults and can be changed', async () => {
    const { body } = await s.admin('GET', '/settings');
    expect(body).toEqual({
      policy: 'rule',
      reserveMB: 8192,
      holdSec: 240,
      askExpirySec: 300,
      apiExpirySec: 900,
      webhookUrl: null,
    });
    expect((await s.admin('PUT', '/settings', { ...body, reserveMB: 4096 })).body.reserveMB).toBe(4096);
    expect((await s.admin('PUT', '/settings', { ...body, webhookUrl: 'file:///etc/passwd' })).status).toBe(400);
  });

  test('sends events as they happen', async () => {
    const id = await s.k.pod('a', 1000);
    const base = await s.listen();
    const abort = new AbortController();
    const res = await fetch(`${base}/api/admin/events`, { headers: { cookie: await s.login() }, signal: abort.signal });
    void s.k.ready(id);
    const text = await readUntil(res, '"state":"ready"');
    expect(text).toContain(`data: {"type":"pod","podId":"${id}","state":"starting"}`);
    abort.abort();
  });

  test('calls the webhook when an app needs an answer', async () => {
    const got: unknown[] = [];
    const hook = createServer((req, res) => {
      let body = '';
      req
        .on('data', (c) => (body += c))
        .on('end', () => {
          got.push(JSON.parse(body));
          res.end();
        });
    });
    await new Promise<void>((r) => hook.listen(0, '127.0.0.1', r));
    const settings = await s.k.settings.get();
    await s.k.settings.set({ ...settings, webhookUrl: `http://127.0.0.1:${(hook.address() as AddressInfo).port}` });
    const [a, b] = [await s.k.pod('a', 70_000), await s.k.pod('b', 70_000)];
    await s.k.ready(a);
    const r = await s.k.coordinator.request({ podId: b, origin: 'api', policy: 'ask' });
    await expect
      .poll(() => got)
      .toEqual([
        {
          event: 'confirmation_needed',
          requestId: r.id,
          pod: 'b',
          app: null,
          wouldStop: ['a'],
          expiresAt: expect.any(String),
        },
      ]);
    hook.close();
  });

  test('describes itself completely, in both languages', async () => {
    const doc = (await s.app.inject('/api/openapi.json')).json();
    expect(doc.openapi).toMatch(/^3\./);
    const texts = new Set<string>();
    const collect = (value: unknown, where: string): void => {
      if (Array.isArray(value)) for (const v of value) collect(v, where);
      else if (value && typeof value === 'object') {
        const { description, properties } = value as { description?: unknown; properties?: Record<string, object> };
        if (typeof description === 'string') texts.add(description);
        // The kind of an event explains itself.
        for (const [name, field] of Object.entries(properties ?? {}))
          if (name !== 'type') expect(field, `${where}: ${name}`).toHaveProperty('description');
        for (const v of Object.values(value)) collect(v, where);
      }
    };
    const ids: string[] = [];
    for (const [path, methods] of Object.entries<Record<string, Record<string, unknown>>>(doc.paths))
      for (const [method, o] of Object.entries(methods)) {
        const where = `${method} ${path}`;
        ids.push(String(o.operationId));
        expect(o.summary, where).toBeTruthy();
        texts.add(String(o.summary));
        const good = Object.entries(o.responses as Record<string, { content?: object }>).filter(([c]) => c[0] === '2');
        expect(good, where).toHaveLength(1);
        collect([o.parameters, o.requestBody, good[0]?.[1].content], where);
      }
    expect(ids.length).toBeGreaterThan(50);
    expect(new Set(ids).size).toBe(ids.length);
    expect([...texts].filter((text) => !(text in apiDe))).toEqual([]);
    expect(Object.keys(apiDe).filter((text) => !texts.has(text))).toEqual([]);
  });

  test('current state of the machine and its history', async () => {
    await s.k.sample();
    const host = (await s.admin('GET', '/host')).body;
    expect(host.sample.gpu.name).toBe('Simulated GPU');
    expect(host.memory).toMatchObject({ freeMB: 115_808, pods: [] });
    expect((await s.admin('GET', '/metrics?range=24h')).body).toHaveLength(1);
    expect((await s.admin('GET', '/metrics?range=1y')).status).toBe(400);
  });
});
