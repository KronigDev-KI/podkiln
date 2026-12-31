import { afterEach, expect, test, vi } from 'vitest';
import { loadConfig } from '../src/config.ts';
import { models } from '../src/db/schema.ts';
import { openMachine } from '../src/machine.ts';
import { type TestKiln, testKiln } from './helpers/kiln.ts';

const touched = vi.hoisted(() => [] as string[]);
vi.mock('dockerode', () => ({
  default: class {
    constructor() {
      touched.push('docker');
    }
  },
}));
vi.mock('node:child_process', async (original) => {
  const real = await original<typeof import('node:child_process')>();
  const trap = (name: string) => () => {
    touched.push(name);
    throw new Error(`${name} was called`);
  };
  return { ...real, spawn: trap('spawn'), exec: trap('exec'), execFile: trap('execFile') };
});

let k: TestKiln | undefined;
afterEach(async () => {
  await k?.close();
  k = undefined;
});

const env = { DATABASE_URL: 'postgres://x', PODKILN_SECRET_KEY: Buffer.alloc(32).toString('base64') };

test('demo mode has 128 GB of unified memory and touches neither Docker nor other programs', async () => {
  const { runtime, probe } = await openMachine(loadConfig({ ...env, PODKILN_DEMO: '1' }));
  const { address } = await runtime.start({
    id: 'a',
    name: 'a',
    image: 'x:1',
    env: {},
    volumes: [],
    gpu: 'none',
    containerPort: 1,
    adapter: 'generic',
    models: [],
    memoryMB: 1000,
    startTimeoutSec: 5,
    graceSec: 1,
    sidecars: [],
  });
  expect((await fetch(address)).status).toBe(503);
  expect((await probe.read()).memory).toMatchObject({ unified: true, memTotalMB: 131_072 });
  await runtime.stop('a', 0);
  await runtime.close();
  expect(touched).toEqual([]);
});

test('without demo mode Docker is used', async () => {
  await openMachine(loadConfig({ ...env })).catch(() => {});
  expect(touched).toEqual(['docker']);
});

async function addModel(path: string): Promise<string> {
  const [row] = (await k?.db.insert(models).values({ name: path, path, sizeBytes: 1_000_000_000 }).returning()) ?? [];
  return row?.id ?? '';
}

/** What the container of a language model would get. */
async function resolved(chosen: { role: 'text' | 'image'; path: string }[] = []) {
  k ??= await testKiln();
  const value =
    "--ctx 8192{{#model.text}} --model '{{model.text.path}}'{{/model.text}}{{#model.image}} --paint '{{model.image.path}}'{{/model.image}}";
  const spec = {
    image: 'example/llm:1',
    modelRoles: ['text', 'image'],
    ports: [{ container: 5001 }],
    env: [{ name: 'ARGS', kind: 'placeholder', value }],
    volumes: [{ host: 'models', container: '/models', readOnly: true }],
  };
  const t = await k.templates.create({ name: 'llm', spec } as never);
  const models = await Promise.all(chosen.map(async (m) => ({ role: m.role, modelId: await addModel(m.path) })));
  const pod = await k.pods.create({ name: 'llm', templateId: t.id, models } as never);
  return (await k.pods.resolve(pod.id)).env.ARGS;
}

test('the chosen models reach the program, and parts without a model are left out', async () => {
  const both = [
    { role: 'text', path: 'text/big one.gguf' },
    { role: 'image', path: 'checkpoints/paint.safetensors' },
  ] as const;
  expect(await resolved([...both])).toBe(
    "--ctx 8192 --model '/models/text/big one.gguf' --paint '/models/checkpoints/paint.safetensors'",
  );
  expect(await resolved()).toBe('--ctx 8192');
});
