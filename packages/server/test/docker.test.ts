import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import Docker from 'dockerode';
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest';
import { answers } from '../src/adapters/index.ts';
import { DockerRuntime } from '../src/runtime/docker.ts';
import type { RegistryAuth, ResolvedPod } from '../src/runtime/types.ts';
import { fetchablePort } from './helpers/server.ts';

/** What needs a real Docker, besides the basics in runtime.test.ts. */
const docker = new Docker();
const IMAGE = 'node:26-alpine';
const network = `podkiln-test-${randomUUID().slice(0, 8)}`;
const runtime = new DockerRuntime({ docker, network, gpuGroups: [] });
const used: string[] = [];
const built: string[] = [];

const serve = (port: number, text: string) =>
  `require('http').createServer((q,r)=>r.end('${text}')).listen(${port},'127.0.0.1',()=>console.log('${text} is up'))`;
const makePod = (over: Partial<ResolvedPod> = {}): ResolvedPod => {
  const id = randomUUID();
  used.push(id);
  return {
    id,
    name: 'Test',
    image: IMAGE,
    env: {},
    volumes: [],
    gpu: 'none',
    sidecars: [],
    containerPort: 8080,
    adapter: 'generic',
    models: [],
    memoryMB: 0,
    graceSec: 1,
    startTimeoutSec: 30,
    command: ['node', '-e', serve(8080, 'main')],
    ...over,
  };
};
const beside = (name: string, port: number) => ({
  name,
  image: IMAGE,
  command: ['node', '-e', serve(port, name)],
  env: {},
  volumes: [],
  gpu: 'none' as const,
  port,
});
const node = (script: string) => ({ container: 'main', command: ['node', '-e', script], timeoutMs: 20_000 });
const name = (what: string) => {
  const image = `podkiln-test-${what}-${randomUUID().slice(0, 8)}:1`;
  built.push(image);
  return image;
};

/** A tar archive with the given text files. */
function tar(files: Record<string, string>): Readable {
  const blocks = Object.entries(files).flatMap(([path, text]) => {
    const data = Buffer.from(text);
    const head = Buffer.alloc(512);
    head.write(path, 0);
    head.write('0000644\0', 100);
    head.write('0000000\0', 108);
    head.write('0000000\0', 116);
    head.write(`${data.length.toString(8).padStart(11, '0')}\0`, 124);
    head.write('00000000000\0', 136);
    head.write('        0', 148);
    head.write('ustar\x0000', 257);
    const sum = head.reduce((a, b) => a + b, 0);
    head.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148);
    return [head, data, Buffer.alloc((512 - (data.length % 512)) % 512)];
  });
  return Readable.from([Buffer.concat([...blocks, Buffer.alloc(1024)])]);
}
const build = async (
  image: string,
  files: Record<string, string>,
  auths: RegistryAuth[] = [],
  dockerfile = 'Dockerfile',
) => {
  const lines: string[] = [];
  const work = runtime.build(
    { image, dockerfile, from: tar(files), auths },
    (l) => lines.push(l),
    AbortSignal.timeout(60_000),
  );
  return work.then(
    () => ({ lines, error: null }),
    (e: Error) => ({ lines, error: e.message }),
  );
};

beforeAll(async () => {
  await runtime.init();
  await runtime.pull(IMAGE, () => {});
}, 180_000);
afterEach(async () => {
  await Promise.all(used.splice(0).map((id) => runtime.stop(id, 0)));
});
afterAll(async () => {
  for (const image of built) await runtime.removeImage(image).catch(() => {});
  await runtime.close();
  await docker.getNetwork(network).remove();
});

describe('a pod with more containers', () => {
  test('starts them first; all share one network and 127.0.0.1', async () => {
    const pod = makePod({ sidecars: [beside('one', 9001), beside('two', 9002)] });
    let before: string[] = [];
    const all = () => docker.listContainers({ filters: { label: [`io.podkiln.pod=${pod.id}`] } });
    const { containerId, address, ip } = await runtime.start(pod, async () => {
      before = (await all()).flatMap((c) => c.Names).sort();
    });
    expect(before).toEqual([`/podkiln-${pod.id}-one`, `/podkiln-${pod.id}-two`]);
    expect(ip).toMatch(/^\d+\.\d+\.\d+\.\d+$/);
    expect(await runtime.list()).toContainEqual({ podId: pod.id, containerId, address, ip, running: true });
    expect(runtime.addressOf(pod.id, 9001)).toBe(`http://podkiln-${pod.id}:9001`);

    const ask =
      "Promise.all([9001,9002,8080].map(p=>fetch('http://127.0.0.1:'+p).then(r=>r.text()))).then(console.log)";
    await expect
      .poll(async () => (await runtime.exec(pod.id, node(ask))).output, { timeout: 10_000 })
      .toContain("[ 'one', 'two', 'main' ]");
    // Another pod finds it under its name, whichever of its containers listens.
    const other = makePod();
    await runtime.start(other);
    const find = `require('dns').promises.lookup('podkiln-${pod.id}').then(r=>console.log(r.address))`;
    expect((await runtime.exec(other.id, node(find))).output.trim()).toBe(ip);
  });

  test('has a log and a console for each, and goes away as a whole', async () => {
    const pod = makePod({ sidecars: [beside('one', 9001)] });
    await runtime.start(pod);
    const log = async (container?: string) => {
      const lines: string[] = [];
      for await (const l of runtime.logs(pod.id, { tail: 5, follow: false, ...(container && { container }) }))
        lines.push(l);
      return lines.join();
    };
    await expect.poll(() => log(), { timeout: 10_000 }).toBe('main is up');
    await expect.poll(() => log('one'), { timeout: 10_000 }).toBe('one is up');
    const hostname = async (container: string) =>
      (await runtime.exec(pod.id, { container, command: ['cat', '/proc/1/cmdline'], timeoutMs: 5000 })).output;
    expect([(await hostname('main')).includes('8080'), (await hostname('one')).includes('9001')]).toEqual([true, true]);
    expect((await runtime.stats(pod.id)).memMB).toBeGreaterThan(10);
    await runtime.stop(pod.id, 0);
    expect((await runtime.list()).filter((c) => c.podId === pod.id)).toEqual([]);
  });

  test('says which one broke, and halting keeps the logs', async () => {
    const broken = { ...beside('one', 9001), command: ['node', '-e', "console.log('oh no');process.exit(3)"] };
    const pod = makePod({ sidecars: [beside('two', 9002), broken] });
    const exits: unknown[] = [];
    runtime.onExit((id, ...rest) => id === pod.id && exits.push(rest));
    await runtime.start(pod);
    await expect.poll(() => exits, { timeout: 10_000 }).toEqual([[3, 'one']]);
    expect((await runtime.list()).find((c) => c.podId === pod.id)?.running).toBe(false);
    await runtime.halt(pod.id, 1);
    const left = await docker.listContainers({ all: true, filters: { label: [`io.podkiln.pod=${pod.id}`] } });
    expect(left.map((c) => c.State)).toEqual(['exited', 'exited', 'exited']);
    // What we end ourselves is no news.
    expect(exits).toHaveLength(1);
    const lines: string[] = [];
    for await (const l of runtime.logs(pod.id, { tail: 5, follow: false, container: 'one' })) lines.push(l);
    expect(lines).toEqual(['oh no']);
  });

  test('a container from before there were sidecars is still one whole pod', async () => {
    const id = randomUUID();
    used.push(id);
    const old = await docker.createContainer({
      Image: IMAGE,
      Cmd: ['node', '-e', serve(8080, 'old')],
      Labels: { 'io.podkiln.pod': id, 'io.podkiln.port': '8080' },
      HostConfig: { NetworkMode: network },
    });
    await old.start();
    expect((await runtime.list()).find((c) => c.podId === id)).toMatchObject({ containerId: old.id, running: true });
    expect((await runtime.exec(id, node('console.log(1)'))).output).toBe('1\n');
  });

  test('sees whether something listens', async () => {
    const port = await fetchablePort();
    expect(await answers(`http://127.0.0.1:${port}`)).toBe(false);
  });
});

describe('commands', () => {
  test('give back what they wrote and how they ended', async () => {
    const pod = makePod();
    await runtime.start(pod);
    const run = (command: string[], timeoutMs = 20_000) =>
      runtime.exec(pod.id, { container: 'main', command, timeoutMs });
    expect(await run(['/bin/sh', '-c', 'echo out; echo err >&2; exit 4'])).toEqual({
      exitCode: 4,
      output: expect.stringMatching(/^(out\nerr|err\nout)\n$/),
      truncated: false,
    });
    expect((await run(['no-such-program'])).exitCode).toBeGreaterThan(0);
    const much = await run(['node', '-e', "process.stdout.write('é'.repeat(700000))"]);
    expect([much.exitCode, much.output.length, much.truncated]).toEqual([0, expect.any(Number), true]);
    expect(await run(['/bin/sh', '-c', 'echo first; sleep 30'], 1500)).toEqual({
      exitCode: null,
      output: 'first\n',
      truncated: false,
    });
    await runtime.stop(pod.id, 0);
    await expect(run(['ls'])).rejects.toMatchObject({ code: 'pod_asleep' });
  });
});

describe('images on the machine', () => {
  test('are built from files, with a readable log', async () => {
    const image = name('built');
    const files = {
      'Dockerfile.x': `FROM ${IMAGE}\nCOPY hello.txt /hello.txt\nRUN cat /hello.txt\n`,
      'hello.txt': `good day ${image}`,
    };
    const { lines, error } = await build(image, files, [], 'Dockerfile.x');
    expect(error).toBeNull();
    expect(lines.some((l) => /COPY hello\.txt/.test(l))).toBe(true);
    expect(lines).toContain(`good day ${image}`);
    const found = (await runtime.images()).find((i) => i.tags.includes(image));
    expect(found?.sizeBytes).toBeGreaterThan(1_000_000);
    await runtime.removeImage(image);
    await expect(runtime.removeImage(image)).rejects.toMatchObject({ code: 'image_not_found' });
  });

  test('say why a build failed', async () => {
    const failed = await build(name('bad'), { Dockerfile: `FROM ${IMAGE}\nRUN echo almost && exit 7\n` });
    expect(failed.lines).toContain('almost');
    expect(failed.error).toMatch(/exit code: 7/);
    expect((await build(name('none'), { 'readme.txt': 'x' })).error).toMatch(/Dockerfile/);
  });

  test('stop being built when nobody wants them any more', async () => {
    const abort = new AbortController();
    const from = tar({ Dockerfile: `FROM ${IMAGE}\nRUN echo begun-${randomUUID()} && sleep 60\n` });
    const since = Date.now();
    const work = runtime.build(
      { image: name('slow'), dockerfile: 'Dockerfile', from, auths: [] },
      (l) => l.startsWith('begun') && abort.abort(),
      abort.signal,
    );
    await expect(work).rejects.toThrow();
    expect(Date.now() - since).toBeLessThan(30_000);
  });

  test('come from a file made by docker save, and anything else is refused', async () => {
    const image = name('saved');
    await build(image, { Dockerfile: 'FROM scratch\nCOPY a /a\n', a: 'a' });
    const chunks: Buffer[] = [];
    for await (const chunk of await docker.getImage(image).get()) chunks.push(chunk as Buffer);
    await runtime.removeImage(image);
    expect(await runtime.importImages(Readable.from(chunks))).toEqual([image]);
    expect(await runtime.hasImage(image)).toBe(true);
    for (const junk of ['this is no image'.repeat(100), ''])
      await expect(runtime.importImages(Readable.from([Buffer.from(junk)]))).rejects.toMatchObject({
        code: 'not_an_image',
      });
  });

  test('in use by a container cannot be removed', async () => {
    const image = name('used');
    await build(image, { Dockerfile: `FROM ${IMAGE}\nLABEL a=b\n` });
    await runtime.start(makePod({ image }));
    await expect(runtime.removeImage(image)).rejects.toMatchObject({ code: 'image_in_use' });
  });
});

describe('a registry that wants to know who asks', () => {
  // "me" with the password "private-password".
  const HTPASSWD = 'me:$2y$05$joJ9o3J1k/by7nWpkAGPmO.uYDdKVdvcYi1h5kNEfs34r0Wp0jyMO';
  let registry: Docker.Container;
  let auth: RegistryAuth;
  let image: string;
  beforeAll(async () => {
    const port = await fetchablePort();
    await runtime.pull('registry:3', () => {});
    registry = await docker.createContainer({
      Image: 'registry:3',
      Entrypoint: ['/bin/sh', '-c', 'echo "$USERS" > /users && exec registry serve /etc/distribution/config.yml'],
      Cmd: [],
      Env: [
        `USERS=${HTPASSWD}`,
        'REGISTRY_AUTH=htpasswd',
        'REGISTRY_AUTH_HTPASSWD_REALM=test',
        'REGISTRY_AUTH_HTPASSWD_PATH=/users',
        'OTEL_TRACES_EXPORTER=none',
      ],
      ExposedPorts: { '5000/tcp': {} },
      HostConfig: { PortBindings: { '5000/tcp': [{ HostIp: '127.0.0.1', HostPort: String(port) }] } },
    });
    await registry.start();
    const host = `127.0.0.1:${port}`;
    auth = { host, username: 'me', password: 'private-password' };
    image = `${host}/team/secret:1`;
    built.push(image);
    await vi.waitFor(async () => expect((await fetch(`http://${host}/v2/`)).status).toBe(401), 20_000);
    expect((await build(image, { Dockerfile: 'FROM scratch\nCOPY a /a\n', a: 'secret' })).error).toBeNull();
    const pushed = await docker.getImage(image).push({ authconfig: { ...auth, serveraddress: host } });
    const failed = Promise.withResolvers<void>();
    docker.modem.followProgress(pushed, (e) => (e ? failed.reject(e) : failed.resolve()));
    await failed.promise;
    await runtime.removeImage(image);
  }, 180_000);
  afterAll(() => registry?.remove({ force: true, v: true }));

  test('accepts the right sign-in and refuses a wrong one', async () => {
    await runtime.checkLogin(auth);
    await expect(runtime.checkLogin({ ...auth, password: 'wrong' })).rejects.toMatchObject({
      code: 'registry_refused',
    });
    await expect(runtime.checkLogin({ ...auth, host: 'podkiln.invalid' })).rejects.toMatchObject({
      code: 'source_unreachable',
    });
  });

  test('hands out private images with it, for pods and for builds', async () => {
    await expect(runtime.pull(image, () => {})).rejects.toMatchObject({ code: 'image_pull_failed' });
    await runtime.pull(image, () => {}, auth);
    expect(await runtime.hasImage(image)).toBe(true);
    await runtime.removeImage(image);

    const files = { Dockerfile: `FROM ${image}\nLABEL a=${randomUUID()}\n` };
    const elsewhere = { ...auth, host: 'ghcr.io' };
    expect((await build(name('refused'), files, [elsewhere])).error).toMatch(/authori[sz]|401/i);
    expect((await build(name('private'), files, [elsewhere, auth])).error).toBeNull();
  });
});
