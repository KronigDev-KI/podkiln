import { mkdir } from 'node:fs/promises';
import { hostname as ownName } from 'node:os';
import type { Duplex, Readable } from 'node:stream';
import { DOCKER_HUB, MAIN, PodkilnError } from '@podkiln/shared';
import Docker from 'dockerode';
import { buildLog, SESSION_METHODS, serveSession } from './buildkit.ts';
import type {
  BuildSource,
  ExecOptions,
  ExecResult,
  ImageInfo,
  RegistryAuth,
  ResolvedContainer,
  ResolvedPod,
  RunningContainer,
  Runtime,
  StartedPod,
} from './types.ts';

const LABEL = 'io.podkiln.pod';
/** Which container of the pod it is. Pods from before there were sidecars have no such label. */
const NAME_LABEL = 'io.podkiln.container';
/** How many containers the pod has. */
const COUNT_LABEL = 'io.podkiln.containers';
/** Unpacking a large layer can be quiet for minutes. */
const PULL_SILENCE_MS = 15 * 60_000;
/** A volume with very many files takes a while. */
const HELP_MS = 5 * 60_000;
const PORT_LABEL = 'io.podkiln.port';

/** Enough for a person to read; the rest of an endless output must not fill our memory. */
const MAX_OUTPUT = 1024 ** 2;

const DEVICES: Record<ResolvedPod['gpu'], string[]> = {
  none: [],
  'amd-vulkan': ['/dev/dri'],
  'amd-rocm': ['/dev/dri', '/dev/kfd'],
  nvidia: [],
};

export type DockerRuntimeOptions = {
  docker?: Docker;
  network: string;
  /** Image with a shell for work on files that belong to pods. Podkiln uses its own. */
  helperImage?: string;
  /** Host ids of the groups that own the GPU devices (video, render). */
  gpuGroups: string[];
  /** How long Docker may take to answer a simple question. */
  limitMs?: number;
};

const hasStatus = (e: unknown, ...codes: number[]) => codes.includes((e as { statusCode?: number }).statusCode ?? 0);
const hostname = (podId: string) => `podkiln-${podId}`;
const nameOf = (labels: Record<string, string>) => labels[NAME_LABEL] ?? MAIN;
const isRunning = (c: { State: string }) => c.State === 'running';
/** What Docker knows as the address of Docker Hub is older than the hub itself. */
const authConfig = ({ host, username, password }: RegistryAuth) => ({
  username,
  password,
  serveraddress: host === DOCKER_HUB ? 'https://index.docker.io/v1/' : host,
});
/** Docker packs the reason into its own words and a status. */
const reason = (e: unknown) => (e as Error).message.replace(/^\(HTTP code \d+\) [^-]*- /, '').trim();

export class DockerRuntime implements Runtime {
  readonly #docker: Docker;
  readonly #network: string;
  readonly #gpuGroups: string[];
  readonly #limitMs: number;
  #helperImage: string | undefined;
  readonly #removing = new Set<string>();
  readonly #exitListeners: ((podId: string, exitCode: number, container?: string) => void)[] = [];
  #events: Readable | null = null;
  #closed = false;

  constructor({ docker = new Docker(), network, gpuGroups, helperImage, limitMs = 30_000 }: DockerRuntimeOptions) {
    this.#docker = docker;
    this.#network = network;
    this.#gpuGroups = gpuGroups;
    this.#helperImage = helperImage;
    this.#limitMs = limitMs;
  }

  /** Creates the pod network if needed and starts listening for container exits. */
  async init(): Promise<void> {
    try {
      await this.#within(this.#docker.getNetwork(this.#network).inspect());
    } catch (e) {
      if (!hasStatus(e, 404)) throw e;
      await this.#within(this.#docker.createNetwork({ Name: this.#network, Driver: 'bridge' }));
    }
    await this.#listen();
  }

  async hasImage(image: string): Promise<boolean> {
    try {
      await this.#within(this.#docker.getImage(image).inspect());
      return true;
    } catch (e) {
      if (hasStatus(e, 404)) return false;
      throw e;
    }
  }

  async pull(image: string, onProgress: (percent: number) => void, auth?: RegistryAuth): Promise<void> {
    if (await this.hasImage(image)) return;
    try {
      const pulling = this.#docker.pull(image, auth ? { authconfig: authConfig(auth) } : {});
      const stream = (await this.#within(pulling, PULL_SILENCE_MS)) as Readable;
      const layers = new Map<string, { current: number; total: number }>();
      let shown = 0;
      await new Promise<void>((resolve, reject) => {
        const silent = () => stream.destroy(new Error('the download stopped'));
        let timer = setTimeout(silent, PULL_SILENCE_MS);
        stream.on('data', () => {
          clearTimeout(timer);
          timer = setTimeout(silent, PULL_SILENCE_MS);
        });
        stream.once('close', () => clearTimeout(timer));
        stream.once('error', reject);
        this.#docker.modem.followProgress(
          stream,
          (err: Error | null) => {
            clearTimeout(timer);
            if (err) reject(err);
            else resolve();
          },
          (e: { id?: string; status?: string; progressDetail?: { current?: number; total?: number } }) => {
            if (!e.id || e.status !== 'Downloading' || !e.progressDetail?.total) return;
            layers.set(e.id, { current: e.progressDetail.current ?? 0, total: e.progressDetail.total });
            const all = [...layers.values()];
            const percent = Math.floor(
              (all.reduce((s, l) => s + l.current, 0) / all.reduce((s, l) => s + l.total, 0)) * 99,
            );
            // New layers raise the total; never let the bar jump back.
            if (percent <= shown) return;
            shown = percent;
            onProgress(percent);
          },
        );
      });
      onProgress(100);
    } catch (e) {
      throw new PodkilnError('image_pull_failed', `Could not pull ${image}: ${reason(e)}`, { image });
    }
  }

  hostConfig(pod: ResolvedContainer, network = this.#network): Docker.HostConfig {
    const devices = DEVICES[pod.gpu];
    return {
      NetworkMode: network,
      Privileged: false,
      SecurityOpt: ['no-new-privileges:true'],
      // With raw packets a pod could pose as another one in the shared network and read what is meant for it.
      CapDrop: ['NET_RAW'],
      PidsLimit: 8192,
      Init: true,
      RestartPolicy: { Name: 'no' },
      ShmSize: 1024 ** 3,
      LogConfig: { Type: 'json-file', Config: { 'max-size': '10m', 'max-file': '2' } },
      Mounts: pod.volumes.map((v) => ({ Type: 'bind', Source: v.host, Target: v.container, ReadOnly: v.readOnly })),
      Devices: devices.map((d) => ({ PathOnHost: d, PathInContainer: d, CgroupPermissions: 'rwm' })),
      GroupAdd: devices.length > 0 ? this.#gpuGroups : [],
      ...(pod.gpu === 'nvidia' && { DeviceRequests: [{ Driver: 'nvidia', Count: -1, Capabilities: [['gpu']] }] }),
    };
  }

  async start(pod: ResolvedPod, beforeMain?: () => Promise<void>): Promise<StartedPod> {
    await this.stop(pod.id, 0);
    await Promise.all([pod, ...pod.sidecars].flatMap((c) => c.volumes).map((v) => makeFolder(v.host)));
    // The first container brings the network, and the others join it. The program comes last, so what it needs is there.
    let first: Docker.Container | null = null;
    for (const sidecar of pod.sidecars) {
      const made: Docker.Container = await this.#run(pod, sidecar, sidecar.name, first);
      first ??= made;
    }
    if (first) await beforeMain?.();
    const main = await this.#run(pod, pod, MAIN, first);
    const info = await this.#within((first ?? main).inspect()).catch(() => null);
    return {
      containerId: main.id,
      address: this.addressOf(pod.id, pod.containerPort),
      ip: info?.NetworkSettings.Networks[this.#network]?.IPAddress || null,
    };
  }

  async #run(pod: ResolvedPod, c: ResolvedContainer, name: string, first: Docker.Container | null) {
    const own = hostname(pod.id);
    const made = this.#docker.createContainer({
      name: name === MAIN ? own : `${own}-${name}`,
      Image: c.image,
      ...(c.command && { Cmd: c.command }),
      Env: Object.entries(c.env).map(([k, v]) => `${k}=${v}`),
      Labels: {
        [LABEL]: pod.id,
        [NAME_LABEL]: name,
        [COUNT_LABEL]: String(pod.sidecars.length + 1),
        [PORT_LABEL]: String(pod.containerPort),
      },
      HostConfig: this.hostConfig(c, first ? `container:${first.id}` : this.#network),
      ...(!first && {
        Hostname: own,
        NetworkingConfig: { EndpointsConfig: { [this.#network]: { Aliases: [own] } } },
      }),
    });
    // If one of them succeeds after we gave up, nobody would know about the container and its memory.
    const container = await this.#within(made, 2 * this.#limitMs, (late) => this.#drop(late));
    await this.#within(container.start(), 4 * this.#limitMs, () => this.#drop(container));
    return container;
  }

  addressOf(podId: string, port: number): string {
    return `http://${hostname(podId)}:${port}`;
  }

  async stop(podId: string, graceSec: number): Promise<void> {
    await this.#end(await this.#find(podId), graceSec, true);
  }

  async halt(podId: string, graceSec: number): Promise<void> {
    await this.#end((await this.#find(podId)).filter(isRunning), graceSec, false);
  }

  /** The program goes first, so it can still finish its work with what the sidecars give it. */
  async #end(found: Docker.ContainerInfo[], graceSec: number, remove: boolean): Promise<void> {
    for (const { Id } of found) this.#removing.add(Id);
    const end = async ({ Id }: Docker.ContainerInfo) => {
      const container = this.#docker.getContainer(Id);
      if (graceSec > 0 || !remove)
        await this.#within(container.stop({ t: graceSec }), graceSec * 1000 + this.#limitMs).catch(ignore(304, 404));
      if (remove)
        await this.#within(container.remove({ force: true, v: true }), 2 * this.#limitMs).catch(ignore(404, 409));
    };
    const isMain = (c: Docker.ContainerInfo) => nameOf(c.Labels) === MAIN;
    try {
      await Promise.all(found.filter(isMain).map(end));
      await Promise.all(found.filter((c) => !isMain(c)).map(end));
    } catch (e) {
      // They go on running, so their end is news again.
      for (const { Id } of found) this.#removing.delete(Id);
      throw e;
    }
  }

  async list(): Promise<RunningContainer[]> {
    const all = await this.#within(this.#docker.listContainers({ all: true, filters: { label: [LABEL] } }));
    return [...Map.groupBy(all, (c) => c.Labels[LABEL] ?? '')].map(([podId, group]) => {
      const main = group.find((c) => nameOf(c.Labels) === MAIN);
      const { Labels } = main ?? group[0] ?? { Labels: {} as Record<string, string> };
      const ips = group.map((c) => c.NetworkSettings?.Networks[this.#network]?.IPAddress);
      return {
        podId,
        containerId: main?.Id ?? '',
        address: this.addressOf(podId, Number(Labels[PORT_LABEL])),
        ip: ips.find(Boolean) ?? null,
        running: group.every(isRunning) && group.length >= Number(Labels[COUNT_LABEL] ?? 1),
      };
    });
  }

  async *logs(
    podId: string,
    opts: { tail: number; follow: boolean; signal?: AbortSignal; container?: string },
  ): AsyncGenerator<string> {
    const found = await this.#part(podId, opts.container);
    if (!found) return;
    const container = this.#docker.getContainer(found.Id);
    const base = { stdout: true, stderr: true, tail: opts.tail };
    if (!opts.follow) {
      yield* lines([await this.#within(container.logs({ ...base, follow: false }))]);
      return;
    }
    const stream = (await this.#within(container.logs({ ...base, follow: true }))) as Readable;
    const stop = () => stream.destroy();
    opts.signal?.addEventListener('abort', stop, { once: true });
    try {
      if (!opts.signal?.aborted) yield* lines(stream);
    } catch (e) {
      if (!opts.signal?.aborted) throw e;
    } finally {
      opts.signal?.removeEventListener('abort', stop);
      stream.destroy();
    }
  }

  async exec(podId: string, { container: name, command, timeoutMs }: ExecOptions): Promise<ExecResult> {
    const found = await this.#part(podId, name);
    if (!found || !isRunning(found)) throw new PodkilnError('pod_asleep', 'The container is not running');
    const container = this.#docker.getContainer(found.Id);
    const exec = await this.#within(container.exec({ Cmd: command, AttachStdout: true, AttachStderr: true }));
    const stream = (await this.#within(exec.start({ Detach: false, Tty: false }))) as Readable;
    const chunks: Buffer[] = [];
    let size = 0;
    let late = false;
    const timer = setTimeout(() => {
      late = true;
      stream.destroy();
    }, timeoutMs);
    try {
      for await (const { data } of frames(stream)) {
        if (size < MAX_OUTPUT) chunks.push(data.subarray(0, MAX_OUTPUT - size));
        size += data.length;
      }
    } catch (e) {
      if (!late) throw e;
    } finally {
      clearTimeout(timer);
    }
    return {
      exitCode: late ? null : ((await this.#within(exec.inspect())).ExitCode ?? null),
      output: Buffer.concat(chunks).toString('utf8'),
      truncated: size > MAX_OUTPUT,
    };
  }

  async stats(podId: string): Promise<{ cpuPct: number; memMB: number }> {
    const running = (await this.#find(podId)).filter(isRunning);
    const all = await Promise.all(running.map((c) => this.#stats(c.Id)));
    const sum = (key: 'cpuPct' | 'memMB') => all.reduce((total, s) => total + s[key], 0);
    return { cpuPct: Math.round(sum('cpuPct') * 10) / 10, memMB: Math.round(sum('memMB')) };
  }

  async #stats(id: string): Promise<{ cpuPct: number; memMB: number }> {
    const s = await this.#within(this.#docker.getContainer(id).stats({ stream: false }));
    const cpu = s.cpu_stats.cpu_usage.total_usage - s.precpu_stats.cpu_usage.total_usage;
    const system = s.cpu_stats.system_cpu_usage - s.precpu_stats.system_cpu_usage;
    const cache = s.memory_stats.stats?.inactive_file ?? 0;
    return {
      cpuPct: system > 0 ? (cpu / system) * 100 : 0,
      memMB: Math.max(0, (s.memory_stats.usage ?? 0) - cache) / 1024 / 1024,
    };
  }

  async checkLogin(auth: RegistryAuth): Promise<void> {
    try {
      await this.#within(this.#docker.checkAuth(authConfig(auth)));
    } catch (e) {
      const why = reason(e);
      // Docker does not always say with a status that the password was the problem.
      if (hasStatus(e, 401, 403) || /unauthorized|denied|incorrect|forbidden/i.test(why))
        throw new PodkilnError('registry_refused', `${auth.host} refused the sign-in: ${why}`, { host: auth.host });
      throw new PodkilnError('source_unreachable', `${auth.host} cannot be asked: ${why}`, { host: auth.host });
    }
  }

  async images(): Promise<ImageInfo[]> {
    const all = await this.#within(this.#docker.listImages());
    return all.flatMap(({ Id, RepoTags, Size, Created }) => {
      const tags = (RepoTags ?? []).filter((tag) => !tag.includes('<none>'));
      return tags.length ? [{ id: Id, tags, sizeBytes: Size, createdAt: new Date(Created * 1000) }] : [];
    });
  }

  async importImages(archive: Readable): Promise<string[]> {
    const names: string[] = [];
    try {
      const stream = (await this.#docker.loadImage(archive as never)) as Readable;
      await eachMessage(stream, (m) => {
        const name = /^Loaded image: (.+)$/m.exec(m.stream ?? '')?.[1];
        if (name) names.push(name.trim());
      });
    } catch (e) {
      throw new PodkilnError('not_an_image', `Docker cannot read this file: ${reason(e)}`);
    } finally {
      // Whatever Docker did not want to read must not keep the sender waiting.
      archive.resume();
    }
    return names;
  }

  async build(
    { image, dockerfile, from, auths }: BuildSource,
    onLine: (line: string) => void,
    signal: AbortSignal,
  ): Promise<void> {
    const id = crypto.randomUUID();
    const socket = await this.#dial<Duplex>({
      path: '/session',
      method: 'POST',
      hijack: true,
      // Without a body of known size, the end of the request would become the first bytes BuildKit reads from us.
      file: Buffer.alloc(0),
      headers: {
        Upgrade: 'h2c',
        'X-Docker-Expose-Session-Uuid': id,
        'X-Docker-Expose-Session-Name': 'podkiln',
        'X-Docker-Expose-Session-Grpc-Method': SESSION_METHODS,
      },
      statusCodes: { 200: true, 500: 'server error' },
    });
    const session = serveSession(socket, auths);
    const log = buildLog(onLine);
    try {
      const git = typeof from === 'string' ? from : null;
      const options = { version: '2', session: id, t: image, dockerfile, rm: true, ...(git && { remote: git }) };
      const stream = await this.#dial<Readable>({
        path: '/build?',
        method: 'POST',
        options,
        ...(!git && { file: from }),
        isStream: true,
        abortSignal: signal,
        statusCodes: { 200: true, 500: 'server error' },
      });
      await eachMessage(stream, (m) => {
        if (m.id === 'moby.buildkit.trace' && typeof m.aux === 'string') log.trace(m.aux);
        else if (m.stream) for (const line of m.stream.split('\n').filter(Boolean)) onLine(line);
      });
      log.end();
    } catch (e) {
      throw new Error(reason(e));
    } finally {
      session.destroy();
      socket.destroy();
    }
  }

  async removeImage(image: string): Promise<void> {
    try {
      await this.#within(this.#docker.getImage(image).remove(), HELP_MS);
    } catch (e) {
      if (hasStatus(e, 404)) throw new PodkilnError('image_not_found', 'No such image', { image });
      if (hasStatus(e, 409)) throw new PodkilnError('image_in_use', `Docker keeps ${image}: ${reason(e)}`, { image });
      throw e;
    }
  }

  async folderSizes(root: string): Promise<Record<string, number>> {
    await makeFolder(root);
    // `*` leaves out hidden names, and volumes never have one.
    const out = await this.#help(root, true, 'cd /work && for d in *; do [ -d "$d" ] && du -sk "./$d"; done; true');
    return Object.fromEntries(
      out.flatMap((line) => {
        const [, kb, name] = /^(\d+)\s+\.\/(.+)$/.exec(line) ?? [];
        return kb && name ? [[name, Number(kb) * 1024]] : [];
      }),
    );
  }

  async removeFolder(root: string, name: string): Promise<void> {
    if (!/^[a-z0-9][a-z0-9-]*$/.test(name)) throw new Error(`"${name}" is not the folder of a volume`);
    await makeFolder(root);
    await this.#help(root, false, 'rm -rf -- "/work/$1"', name);
  }

  onExit(cb: (podId: string, exitCode: number, container?: string) => void): void {
    this.#exitListeners.push(cb);
  }

  async close(): Promise<void> {
    this.#closed = true;
    this.#events?.destroy();
  }

  /**
   * Runs a few lines of shell as root on one folder. Pods write their files as
   * the user they like, so Podkiln, which is not root, often cannot read or
   * remove them. The helper sees that folder and nothing else, not even a network.
   */
  async #help(root: string, readOnly: boolean, script: string, ...args: string[]): Promise<string[]> {
    const container = await this.#within(
      this.#docker.createContainer({
        Image: await this.#ownImage(),
        Entrypoint: ['/bin/sh', '-c', script, 'sh', ...args],
        Cmd: [],
        User: '0:0',
        WorkingDir: '/',
        Healthcheck: { Test: ['NONE'] },
        HostConfig: {
          NetworkMode: 'none',
          ReadonlyRootfs: true,
          CapDrop: ['ALL'],
          CapAdd: ['DAC_OVERRIDE', 'FOWNER'],
          SecurityOpt: ['no-new-privileges:true'],
          Mounts: [{ Type: 'bind', Source: root, Target: '/work', ReadOnly: readOnly }],
        },
      }),
      2 * this.#limitMs,
      (late) => late.remove({ force: true }),
    );
    try {
      await this.#within(container.start());
      const { StatusCode } = (await this.#within(container.wait(), HELP_MS)) as { StatusCode: number };
      const out: string[] = [];
      const logs = await this.#within(container.logs({ stdout: true, stderr: StatusCode !== 0, follow: false }));
      for await (const line of lines([logs])) out.push(line);
      if (StatusCode !== 0) throw new Error(`working on "${root}" failed: ${out.slice(-3).join(' ')}`);
      return out;
    } finally {
      await container.remove({ force: true }).catch(() => {});
    }
  }

  /** The image this very container runs from is there for certain. */
  async #ownImage(): Promise<string> {
    this.#helperImage ??= (await this.#within(this.#docker.getContainer(ownName()).inspect())).Image;
    return this.#helperImage;
  }

  async #drop(container: Docker.Container): Promise<void> {
    this.#removing.add(container.id);
    await container.remove({ force: true, v: true });
  }

  /** For what the library does not offer, or not the way it is needed here. */
  #dial<T>(options: Record<string, unknown>): Promise<T> {
    return new Promise((resolve, reject) => {
      this.#docker.modem.dial(options as never, (e: Error | null, value: unknown) =>
        e ? reject(e) : resolve(value as T),
      );
    });
  }

  async #part(podId: string, name = MAIN) {
    return (await this.#find(podId)).find((c) => nameOf(c.Labels) === name);
  }

  #find(podId: string) {
    return this.#within(this.#docker.listContainers({ all: true, filters: { label: [`${LABEL}=${podId}`] } }));
  }

  /** A Docker that hangs must not hang Podkiln with it. */
  async #within<T>(work: Promise<T>, ms = this.#limitMs, late?: (value: T) => unknown): Promise<T> {
    const { promise, reject } = Promise.withResolvers<never>();
    const timer = setTimeout(() => {
      reject(new Error(`Docker did not answer within ${Math.round(ms / 1000)} s`));
      if (late) work.then(late).catch(() => {});
    }, ms);
    try {
      return await Promise.race([work, promise]);
    } finally {
      clearTimeout(timer);
    }
  }

  async #listen(): Promise<void> {
    const stream = (await this.#within(
      this.#docker.getEvents({ filters: { type: ['container'], event: ['die'], label: [LABEL] } }),
      this.#limitMs,
      (late) => (late as Readable).destroy(),
    )) as Readable;
    this.#events = stream;
    let rest = '';
    stream.setEncoding('utf8');
    stream.on('data', (chunk: string) => {
      const parts = (rest + chunk).split('\n');
      rest = parts.pop() ?? '';
      for (const line of parts.filter(Boolean)) {
        const { Actor } = JSON.parse(line) as { Actor: { ID: string; Attributes: Record<string, string> } };
        if (this.#removing.delete(Actor.ID)) continue;
        const name = nameOf(Actor.Attributes);
        for (const cb of this.#exitListeners)
          cb(Actor.Attributes[LABEL] ?? '', Number(Actor.Attributes.exitCode ?? -1), name === MAIN ? undefined : name);
      }
    });
    stream.on('error', () => {});
    // Docker was restarted: keep trying until it is back.
    stream.once('close', () => this.#relisten());
  }

  #relisten(): void {
    if (this.#closed) return;
    setTimeout(() => {
      if (!this.#closed) this.#listen().catch(() => this.#relisten());
    }, 2000).unref();
  }
}

function ignore(...codes: number[]) {
  return (e: unknown) => {
    if (!hasStatus(e, ...codes)) throw e;
  };
}

const MAX_LINE = 65_536;

/** Docker frames what a container writes, so stdout and stderr can share one stream. */
async function* frames(
  chunks: Iterable<Buffer> | AsyncIterable<Buffer>,
): AsyncGenerator<{ source: number; data: Buffer }> {
  let buffer: Buffer = Buffer.alloc(0);
  for await (const chunk of chunks) {
    buffer = Buffer.concat([buffer, chunk]);
    while (buffer.length >= 8) {
      const size = buffer.readUInt32BE(4);
      if (buffer.length < 8 + size) break;
      const frame = { source: buffer[0] ?? 1, data: buffer.subarray(8, 8 + size) };
      buffer = buffer.subarray(8 + size);
      yield frame;
    }
  }
}

async function* lines(chunks: Iterable<Buffer> | AsyncIterable<Buffer>): AsyncGenerator<string> {
  const partial: Record<number, string> = {};
  for await (const { source, data } of frames(chunks)) {
    const parts = ((partial[source] ?? '') + data.toString('utf8')).split('\n');
    let rest = parts.pop() ?? '';
    yield* parts.map((l) => l.replace(/\r$/, ''));
    // A line that never ends must not fill our memory.
    for (; rest.length > MAX_LINE; rest = rest.slice(MAX_LINE)) yield rest.slice(0, MAX_LINE);
    partial[source] = rest;
  }
  yield* Object.values(partial).filter(Boolean);
}

type Message = { id?: string; aux?: unknown; stream?: string; error?: string; errorDetail?: { message?: string } };
/** Reads the messages of a longer job. Docker reports its failure as one of them, after the answer has begun. */
async function eachMessage(stream: Readable, on: (message: Message) => void): Promise<void> {
  let rest = '';
  const read = (line: string) => {
    if (!line.trim()) return;
    const m = JSON.parse(line) as Message;
    const error = m.errorDetail?.message ?? m.error;
    if (error) throw new Error(error);
    on(m);
  };
  stream.setEncoding('utf8');
  for await (const chunk of stream) {
    const parts = (rest + chunk).split('\n');
    rest = parts.pop() ?? '';
    parts.forEach(read);
  }
  read(rest);
}

async function makeFolder(path: string): Promise<void> {
  try {
    await mkdir(path, { recursive: true });
  } catch (e) {
    const { code } = e as NodeJS.ErrnoException;
    throw new PodkilnError(
      'folder_not_available',
      `Podkiln cannot open or create "${path}" (${code}); is the folder mounted into Podkiln and owned by user 1000?`,
      { path },
    );
  }
}
