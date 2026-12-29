import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, test } from 'vitest';
import { adapters } from '../src/adapters/index.ts';
import type { ResolvedPod } from '../src/runtime/types.ts';

let server: Server | undefined;
afterEach(() => server?.close());

/** Serves fixed JSON by path; anything else is 404. */
async function serve(routes: Record<string, unknown>): Promise<string> {
  server = createServer((req, res) => {
    const body = routes[req.url ?? ''];
    res.writeHead(body === undefined ? 404 : 200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body ?? {}));
  });
  await new Promise<void>((r) => server?.listen(0, '127.0.0.1', r));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}
const pod = (over: Partial<ResolvedPod> = {}) => ({ models: [], ...over }) as unknown as ResolvedPod;

describe('KoboldCpp', () => {
  const a = adapters.koboldcpp;
  test('is ready once a model is loaded', async () => {
    expect(await a.ready(await serve({ '/api/v1/model': { result: 'koboldcpp/tiny' } }), pod())).toBe(true);
    server?.close();
    expect(await a.ready(await serve({ '/api/v1/model': { result: 'inactive' } }), pod())).toBe(false);
  });
  test('is not ready while nothing answers', async () => {
    expect(await a.ready('http://127.0.0.1:1', pod())).toBe(false);
  });
  test.each([
    [{ idle: 1, queue: 0 }, false],
    [{ idle: 0, queue: 0 }, true],
    [{ idle: 1, queue: 2 }, true],
  ])('perf %j means busy: %s', async (perf, busy) => {
    expect(await a.busy(await serve({ '/api/extra/perf': perf }))).toBe(busy);
  });
  test('an unanswered busy check throws, so the caller can assume the worst', async () => {
    await expect(a.busy(await serve({}))).rejects.toThrow();
  });
  test.each(['/api/v1/model', '/api/v1/info/version', '/api/extra/version', '/api/extra/perf'])(
    '%s is passive',
    (path) => {
      expect(a.isPassive('GET', path, pod())).toBe(true);
    },
  );
  test('aborting is passive, generating is not', () => {
    expect(a.isPassive('POST', '/api/extra/abort', pod())).toBe(true);
    for (const p of ['/api/v1/generate', '/api/extra/generate/stream', '/sdapi/v1/txt2img', '/v1/chat/completions']) {
      expect(a.isPassive('POST', p, pod())).toBe(false);
    }
  });
  test('answers for a sleeping pod with the configured model', () => {
    const p = pod({
      models: [
        { role: 'image', name: 'pic' },
        { role: 'text', name: 'tiny-3b' },
      ],
    });
    expect(a.answerAsleep?.('/api/v1/model', p)).toEqual({ status: 200, body: { result: 'koboldcpp/tiny-3b' } });
    expect(a.answerAsleep?.('/api/extra/version', p)?.body).toMatchObject({ result: 'KoboldCpp' });
    expect(a.answerAsleep?.('/api/v1/generate', p)).toBeNull();
  });
});

describe('ComfyUI', () => {
  const a = adapters.comfyui;
  test.each([
    [{ queue_running: [], queue_pending: [] }, false],
    [{ queue_running: [[1]], queue_pending: [] }, true],
    [{ queue_running: [], queue_pending: [[1]] }, true],
  ])('queue %j means busy: %s', async (queue, busy) => {
    expect(await a.busy(await serve({ '/queue': queue }))).toBe(busy);
  });
  test('polling is passive; opening the page or queueing work is not', () => {
    for (const p of ['/queue', '/api/queue', '/system_stats', '/history/abc', '/ws'])
      expect(a.isPassive('GET', p, pod())).toBe(true);
    expect(a.isPassive('GET', '/', pod())).toBe(false);
    expect(a.isPassive('POST', '/prompt', pod())).toBe(false);
  });
});

describe('generic', () => {
  test('is ready when anything but a server error comes back', async () => {
    const base = await serve({ '/ok': {} });
    expect(await adapters.generic.ready(base, pod())).toBe(true); // 404 on /
    expect(await adapters.generic.ready(base, pod({ healthPath: '/ok' }))).toBe(true);
    expect(await adapters.generic.ready(base, pod({ healthPath: '/missing' }))).toBe(false);
  });
});

test('pods on ports that browsers refuse are reachable too', async () => {
  const server = createServer((req, res) => res.end(req.url === '/queue' ? '{"queue_running":[1]}' : 'ok'));
  // fetch() refuses these ports; take the first free one.
  let port = 0;
  for (const p of [6666, 6667, 6668, 6669, 10_080]) {
    const free = await new Promise<boolean>((r) => {
      server.once('error', () => r(false));
      server.listen(p, '127.0.0.1', () => r(true));
    });
    if (free) {
      port = p;
      break;
    }
  }
  const base = `http://127.0.0.1:${port}`;
  try {
    expect(await adapters.generic.ready(base, {} as never)).toBe(true);
    expect(await adapters.comfyui.busy(base)).toBe(true);
  } finally {
    server.close();
    server.closeAllConnections();
  }
});

test('KoboldCpp with only an image model is ready too', async () => {
  const caps = { result: 'KoboldCpp', version: '1', txt2img: true, tts: false };
  const base = await serve({ '/api/v1/model': { result: 'inactive' }, '/api/extra/version': caps });
  expect(await adapters.koboldcpp.ready(base, pod())).toBe(true);
});

test('looking for models or health is not use', () => {
  const { koboldcpp, generic } = adapters;
  expect(koboldcpp.isPassive('GET', '/v1/models', pod())).toBe(true);
  expect(koboldcpp.answerAsleep?.('/v1/models', pod({ name: 'tiny' }))?.body).toMatchObject({
    object: 'list',
    data: [{ id: 'koboldcpp/tiny', object: 'model' }],
  });
  expect(generic.isPassive('GET', '/health', pod({ healthPath: '/health' }))).toBe(true);
  expect(generic.isPassive('GET', '/work', pod({ healthPath: '/health' }))).toBe(false);
});
