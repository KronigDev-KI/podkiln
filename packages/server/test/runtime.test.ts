import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Docker from 'dockerode';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import { DockerRuntime } from '../src/runtime/docker.ts';
import { checkBeside, checkMount, checkVolumes } from '../src/runtime/mounts.ts';
import type { ResolvedPod } from '../src/runtime/types.ts';

const docker = new Docker();
const IMAGE = 'node:26-alpine';
const SMALL = 'traefik/whoami:v1.11.0';
const network = `podkiln-test-${randomUUID().slice(0, 8)}`;
const runtime = new DockerRuntime({ docker, network, gpuGroups: ['44', '992'] });
const used: string[] = [];

const makePod = (over: Partial<ResolvedPod> = {}): ResolvedPod => {
  const id = randomUUID();
  used.push(id);
  return {
    id,
    name: 'Test',
    image: IMAGE,
    env: { GREETING: 'hello' },
    volumes: [],
    gpu: 'none',
    containerPort: 8080,
    adapter: 'generic',
    models: [],
    memoryMB: 0,
    graceSec: 1,
    sidecars: [],
    startTimeoutSec: 30,
    command: [
      'node',
      '-e',
      "console.log('line one');console.error('line two');require('http').createServer((q,r)=>r.end(process.env.GREETING)).listen(8080)",
    ],
    ...over,
  };
};

beforeAll(async () => {
  await runtime.init();
  // Starting does not load images, and a fresh machine has none.
  const there = await docker
    .getImage(IMAGE)
    .inspect()
    .catch(() => null);
  if (!there) await runtime.pull(IMAGE, () => {});
}, 180_000);
afterEach(async () => {
  await Promise.all(used.splice(0).map((id) => runtime.stop(id, 0)));
});
afterAll(async () => {
  await runtime.close();
  await docker.getNetwork(network).remove();
});

describe('DockerRuntime', () => {
  test('starts a labelled container on the pod network without host ports', async () => {
    const pod = makePod();
    const { containerId, address, ip } = await runtime.start(pod);
    expect(address).toBe(`http://podkiln-${pod.id}:8080`);
    const info = await docker.getContainer(containerId).inspect();
    expect(info.Config.Labels['io.podkiln.pod']).toBe(pod.id);
    expect(info.Config.Env).toContain('GREETING=hello');
    expect(Object.keys(info.NetworkSettings.Networks)).toEqual([network]);
    expect(info.HostConfig.PortBindings ?? {}).toEqual({});
    expect(info.HostConfig.Privileged).toBe(false);
    expect(info.HostConfig.SecurityOpt).toContain('no-new-privileges:true');
    const { IPAddress } = info.NetworkSettings.Networks[network] ?? {};
    expect(ip).toBe(IPAddress);
    expect(await runtime.list()).toContainEqual({ podId: pod.id, containerId, address, ip, running: true });
  });

  test('stop removes the pod and leaves foreign containers alone', async () => {
    const foreign = await docker.createContainer({ Image: IMAGE, Cmd: ['sleep', '60'] });
    await foreign.start();
    try {
      const pod = makePod();
      const { containerId } = await runtime.start(pod);
      await runtime.stop(pod.id, 0);
      await expect(docker.getContainer(containerId).inspect()).rejects.toMatchObject({ statusCode: 404 });
      expect((await foreign.inspect()).State.Running).toBe(true);
      expect((await runtime.list()).map((c) => c.containerId)).not.toContain(foreign.id);
    } finally {
      await foreign.remove({ force: true });
    }
  });

  test('stopping a pod that is not there is fine', async () => {
    await expect(runtime.stop(randomUUID(), 0)).resolves.toBeUndefined();
  });

  test('starting twice replaces the old container', async () => {
    const pod = makePod();
    const first = await runtime.start(pod);
    const second = await runtime.start(pod);
    expect(second.containerId).not.toBe(first.containerId);
    expect((await runtime.list()).filter((c) => c.podId === pod.id)).toHaveLength(1);
  });

  test('reports the exit code when a container dies, and keeps its logs', async () => {
    const pod = makePod({ command: ['node', '-e', "console.log('oh no');process.exit(3)"] });
    const exit = new Promise<[string, number]>((r) => runtime.onExit((id, code) => id === pod.id && r([id, code])));
    await runtime.start(pod);
    expect(await exit).toEqual([pod.id, 3]);
    const lines: string[] = [];
    for await (const l of runtime.logs(pod.id, { tail: 10, follow: false })) lines.push(l);
    expect(lines).toEqual(['oh no']);
  });

  test('streams log lines from stdout and stderr and stops when asked', async () => {
    const pod = makePod();
    await runtime.start(pod);
    const abort = new AbortController();
    const lines: string[] = [];
    for await (const l of runtime.logs(pod.id, { tail: 10, follow: true, signal: abort.signal })) {
      lines.push(l);
      if (lines.length === 2) abort.abort();
    }
    expect(lines.sort()).toEqual(['line one', 'line two']);
  });

  test('pulls a missing image with progress', async () => {
    const had = await docker
      .getImage(SMALL)
      .inspect()
      .then(
        () => true,
        () => false,
      );
    if (had) await docker.getImage(SMALL).remove();
    const seen: number[] = [];
    await runtime.pull(SMALL, (p) => seen.push(p));
    expect(seen.at(-1)).toBe(100);
    expect(seen).toEqual([...seen].sort((a, b) => a - b));
    await runtime.pull(SMALL, () => expect.unreachable('already present'));
    await docker.getImage(SMALL).remove();
  }, 60_000);

  test('names the image when a pull fails', async () => {
    await expect(runtime.pull('podkiln.invalid/nope:1', () => {})).rejects.toMatchObject({
      code: 'image_pull_failed',
      details: { image: 'podkiln.invalid/nope:1' },
    });
  });

  test('gives no right to raw packets and limits processes', () => {
    const config = runtime.hostConfig(makePod());
    expect(config.CapDrop).toEqual(['NET_RAW']);
    expect(config.Privileged).toBe(false);
    expect(config.PidsLimit).toBeGreaterThan(0);
  });

  test('hands over only the devices of the GPU profile', () => {
    const paths = (gpu: ResolvedPod['gpu']) =>
      runtime.hostConfig(makePod({ gpu })).Devices?.map((d: { PathOnHost: string }) => d.PathOnHost) ?? [];
    expect(paths('none')).toEqual([]);
    expect(paths('amd-vulkan')).toEqual(['/dev/dri']);
    expect(paths('amd-rocm')).toEqual(['/dev/dri', '/dev/kfd']);
    expect(runtime.hostConfig(makePod({ gpu: 'amd-rocm' })).GroupAdd).toEqual(['44', '992']);
    expect(runtime.hostConfig(makePod()).GroupAdd).toEqual([]);
  });
});

describe('files of volumes', () => {
  test('are measured and removed, whoever owns them, and nothing else is', async () => {
    const root = await mkdtemp(join(tmpdir(), 'podkiln-volumes-'));
    const own = new DockerRuntime({ docker, network, gpuGroups: [], helperImage: IMAGE });
    try {
      expect(await own.folderSizes(root)).toEqual({});
      await Promise.all(['one', 'two'].map((name) => mkdir(join(root, name))));
      const write =
        "const fs=require('fs');fs.mkdirSync('/v/in',{mode:0o700});fs.writeFileSync('/v/in/f',Buffer.alloc(3e6),{mode:0o600})";
      const pod = makePod({
        command: ['node', '-e', write],
        volumes: [{ host: join(root, 'one'), container: '/v', readOnly: false }],
      });
      const done = new Promise<number>((r) => runtime.onExit((id, code) => id === pod.id && r(code)));
      await runtime.start(pod);
      expect(await done).toBe(0);

      const sizes = await own.folderSizes(root);
      expect(Object.keys(sizes).sort()).toEqual(['one', 'two']);
      expect(sizes.one).toBeGreaterThan(2_900_000);
      expect(sizes.two).toBeLessThan(100_000);
      await own.removeFolder(root, 'one');
      await own.removeFolder(root, 'one');
      expect(Object.keys(await own.folderSizes(root))).toEqual(['two']);
      for (const name of ['..', '', 'two/..', '-rf', 'a b'])
        await expect(own.removeFolder(root, name)).rejects.toThrow();
      expect(Object.keys(await own.folderSizes(root))).toEqual(['two']);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('a helper that fails says why and leaves nothing behind', async () => {
    const own = new DockerRuntime({ docker, network, gpuGroups: [], helperImage: 'podkiln-no-such-image:1' });
    const root = await mkdtemp(join(tmpdir(), 'podkiln-volumes-'));
    await expect(own.folderSizes(root)).rejects.toThrow(/no such image/i);
    await rm(root, { recursive: true, force: true });
  });
});

describe('checkMount', () => {
  let dir: string;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'podkiln-mount-'));
    await mkdir(join(dir, 'root/models'), { recursive: true });
    await mkdir(join(dir, 'outside'));
    await symlink(join(dir, 'outside'), join(dir, 'root/escape'), 'junction');
  });
  afterAll(() => rm(dir, { recursive: true, force: true }));
  const check = (path: string) => checkMount(path, [join(dir, 'root')]);

  test('resolves relative paths below the first root and allows new folders', async () => {
    expect(await check('models')).toBe(join(dir, 'root', 'models'));
    expect(await check('new/deep')).toBe(join(dir, 'root', 'new', 'deep'));
    expect(await check(join(dir, 'root', 'models'))).toBe(join(dir, 'root', 'models'));
  });

  test.each([['..'], ['models/../../outside'], ['escape'], ['escape/deeper']])('refuses %s', async (path) => {
    await expect(check(path)).rejects.toMatchObject({ code: 'path_not_allowed' });
  });

  test('refuses a link into nowhere', async () => {
    await symlink(join(dir, 'gone'), join(dir, 'root/dangling'), 'junction');
    await expect(check('dangling')).rejects.toMatchObject({ code: 'path_not_allowed' });
    await expect(check('dangling/deeper')).rejects.toMatchObject({ code: 'path_not_allowed' });
  });

  test('refuses a folder inside another one the pod may change', async () => {
    const volumes = (readOnly: boolean) => [
      { host: 'data', container: '/data', readOnly },
      { host: 'data/x', container: '/x', readOnly: false },
    ];
    const roots = [join(dir, 'root')];
    await expect(checkVolumes(volumes(false), roots)).rejects.toMatchObject({ code: 'path_not_allowed' });
    expect((await checkVolumes(volumes(true), roots)).map((v) => v.host)).toEqual([
      join(dir, 'root', 'data'),
      join(dir, 'root', 'data', 'x'),
    ]);
    const twice = [volumes(false)[0], { ...volumes(false)[0], container: '/again' }] as ReturnType<typeof volumes>;
    expect(await checkVolumes(twice, roots)).toHaveLength(2);
  });

  test('refuses a folder inside one that another pod may change', async () => {
    const roots = [join(dir, 'root')];
    const at = (host: string, readOnly = false) => [{ host, readOnly }];
    await expect(checkBeside(at('data/x', true), at('data'), roots)).rejects.toMatchObject({
      code: 'path_not_allowed',
    });
    await checkBeside(at('data/x'), at('data', true), roots);
    // The other pod could change where these links lead, wherever they point today.
    await mkdir(join(dir, 'root/changing'), { recursive: true });
    await mkdir(join(dir, 'root/elsewhere'), { recursive: true });
    await symlink(join(dir, 'root/elsewhere'), join(dir, 'root/changing/link'), 'junction');
    await symlink(join(dir, 'root/changing/link'), join(dir, 'root/detour'), 'junction');
    for (const host of ['changing/link', 'changing/link/deeper', 'detour'])
      await expect(checkBeside(at(host), at('changing'), roots)).rejects.toMatchObject({ code: 'path_not_allowed' });
    await checkBeside(at('elsewhere'), at('changing'), roots);
    // "..", taken after the link, ends up next to the folder it leads to.
    const linked = await symlink('changing/link/../far', join(dir, 'root/dots'), 'dir').then(
      () => process.platform !== 'win32',
      () => false,
    );
    if (linked)
      await expect(checkBeside(at('dots'), at('changing'), roots)).rejects.toMatchObject({ code: 'path_not_allowed' });
    await symlink(join(dir, 'root/loop'), join(dir, 'root/loop'), 'junction');
    await expect(checkBeside(at('loop'), [], roots)).rejects.toMatchObject({ code: 'path_not_allowed' });
    await checkBeside(at('loop'), [], roots, false);
    await checkBeside(at('data'), at('data'), roots);
    await checkBeside(at('data'), at('data/x'), roots);
    await checkBeside(at('data2'), at('data'), roots);
  });

  test('refuses absolute paths elsewhere, also with the same prefix', async () => {
    await expect(check(join(dir, 'outside'))).rejects.toMatchObject({ code: 'path_not_allowed' });
    await expect(check(`${join(dir, 'root')}-evil`)).rejects.toMatchObject({ code: 'path_not_allowed' });
  });
});

describe('a Docker that does not answer', () => {
  const silent = new DockerRuntime({
    docker: {
      listContainers: () => new Promise(() => {}),
      getImage: () => ({ inspect: () => new Promise(() => {}) }),
    } as never,
    network,
    gpuGroups: [],
    limitMs: 20,
  });
  test('is an error after a while, not an endless wait', async () => {
    await expect(silent.list()).rejects.toThrow(/did not answer/);
    await expect(silent.stop(randomUUID(), 0)).rejects.toThrow(/did not answer/);
    await expect(silent.hasImage(IMAGE)).rejects.toThrow(/did not answer/);
  });
});
