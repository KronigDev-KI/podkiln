import { afterEach, expect, test, vi } from 'vitest';
import { loadConfig } from '../src/config.ts';
import { models } from '../src/db/schema.ts';
import { openMachine } from '../src/machine.ts';
import { builtins } from '../src/templates/builtin.ts';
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

/** What the container would get when started from a built-in template. */
async function resolved(key: string, chosen: { role: 'text' | 'image'; path: string }[] = []) {
  k ??= await testKiln();
  const template = builtins.find((b) => b.key === key);
  if (!template) throw new Error(`no template ${key}`);
  const t = await k.templates.create({ name: `${key} ${Math.random()}`, spec: template.spec } as never);
  const modelIds = await Promise.all(chosen.map(async (m) => ({ role: m.role, modelId: await addModel(m.path) })));
  const pod = await k.pods.create({ name: key, templateId: t.id, models: modelIds } as never);
  return k.pods.resolve(pod.id);
}

test('KoboldCpp never opens a public tunnel and gets the chosen models', async () => {
  const pod = await resolved('koboldcpp-vulkan', [
    { role: 'text', path: 'text/big one.gguf' },
    { role: 'image', path: 'checkpoints/paint.safetensors' },
  ]);
  expect(pod.env.KCPP_DONT_TUNNEL).toBe('true');
  expect(pod.env.KCPP_ARGS).toBe(
    "--usevulkan --gpulayers 999 --contextsize 8192 --model '/models/text/big one.gguf' --sdmodel '/models/checkpoints/paint.safetensors'",
  );
  expect((await resolved('koboldcpp-vulkan')).env.KCPP_ARGS).toBe('--usevulkan --gpulayers 999 --contextsize 8192');
});

test('all built-in templates resolve and are marked untested', async () => {
  for (const b of builtins) {
    expect(b.tested).toBe(false);
    expect((await resolved(b.key)).image).toMatch(/:/);
  }
});
