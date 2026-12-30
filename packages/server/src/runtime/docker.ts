import { mkdir } from 'node:fs/promises';
import { hostname as ownName } from 'node:os';
import type { Readable } from 'node:stream';
import { PodkilnError } from '@podkiln/shared';
import Docker from 'dockerode';
import type { ResolvedPod, RunningContainer, Runtime } from './types.ts';

const LABEL = 'io.podkiln.pod';
/** Unpacking a large layer can be quiet for minutes. */
const PULL_SILENCE_MS = 15 * 60_000;
/** A volume with very many files takes a while. */
const HELP_MS = 5 * 60_000;
const PORT_LABEL = 'io.podkiln.port';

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

export class DockerRuntime implements Runtime {
  readonly #docker: Docker;
  readonly #network: string;
  readonly #gpuGroups: string[];
  readonly #limitMs: number;
  #helperImage: string | undefined;
  readonly #removing = new Set<string>();
  readonly #exitListeners: ((podId: string, exitCode: number) => void)[] = [];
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

  async pull(image: string, onProgress: (percent: number) => void): Promise<void> {
    if (await this.hasImage(image)) return;
    try {
      const stream = (await this.#within(this.#docker.pull(image), PULL_SILENCE_MS)) as Readable;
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
      throw new PodkilnError('image_pull_failed', `Could not pull ${image}: ${(e as Error).message}`, { image });
    }
  }

  hostConfig(pod: ResolvedPod): Docker.HostConfig {
    const devices = DEVICES[pod.gpu];
    return {
      NetworkMode: this.#network,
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

  async start(pod: ResolvedPod): Promise<{ containerId: string; address: string }> {
    await this.stop(pod.id, 0);
    await Promise.all(pod.volumes.map((v) => makeFolder(v.host)));
    const made = this.#docker.createContainer({
      name: hostname(pod.id),
      Hostname: hostname(pod.id),
      Image: pod.image,
      ...(pod.command && { Cmd: pod.command }),
      Env: Object.entries(pod.env).map(([k, v]) => `${k}=${v}`),
      Labels: { [LABEL]: pod.id, [PORT_LABEL]: String(pod.containerPort) },
      HostConfig: this.hostConfig(pod),
    });
    // If one of them succeeds after we gave up, nobody would know about the container and its memory.
    const container = await this.#within(made, 2 * this.#limitMs, (late) => this.#drop(late));
    await this.#within(container.start(), 4 * this.#limitMs, () => this.#drop(container));
    return { containerId: container.id, address: `http://${hostname(pod.id)}:${pod.containerPort}` };
  }

  async stop(podId: string, graceSec: number): Promise<void> {
    const found = await this.#find(podId);
    await Promise.all(
      found.map(async ({ Id }) => {
        this.#removing.add(Id);
        const container = this.#docker.getContainer(Id);
        try {
          if (graceSec > 0)
            await this.#within(container.stop({ t: graceSec }), graceSec * 1000 + this.#limitMs).catch(
              ignore(304, 404),
            );
          await this.#within(container.remove({ force: true, v: true }), 2 * this.#limitMs).catch(ignore(404, 409));
        } catch (e) {
          this.#removing.delete(Id);
          throw e;
        }
      }),
    );
  }

  async list(): Promise<RunningContainer[]> {
    const all = await this.#within(this.#docker.listContainers({ all: true, filters: { label: [LABEL] } }));
    return all.map((c) => {
      const podId = c.Labels[LABEL] ?? '';
      return {
        podId,
        containerId: c.Id,
        address: `http://${hostname(podId)}:${c.Labels[PORT_LABEL]}`,
        running: c.State === 'running',
      };
    });
  }

  async *logs(podId: string, opts: { tail: number; follow: boolean; signal?: AbortSignal }): AsyncGenerator<string> {
    const [found] = await this.#find(podId);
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

  async stats(podId: string): Promise<{ cpuPct: number; memMB: number }> {
    const [found] = await this.#find(podId);
    if (!found) return { cpuPct: 0, memMB: 0 };
    const s = await this.#within(this.#docker.getContainer(found.Id).stats({ stream: false }));
    const cpu = s.cpu_stats.cpu_usage.total_usage - s.precpu_stats.cpu_usage.total_usage;
    const system = s.cpu_stats.system_cpu_usage - s.precpu_stats.system_cpu_usage;
    const cache = s.memory_stats.stats?.inactive_file ?? 0;
    return {
      cpuPct: system > 0 ? Math.round((cpu / system) * 100) : 0,
      memMB: Math.round(Math.max(0, (s.memory_stats.usage ?? 0) - cache) / 1024 / 1024),
    };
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

  onExit(cb: (podId: string, exitCode: number) => void): void {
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
        for (const cb of this.#exitListeners)
          cb(Actor.Attributes[LABEL] ?? '', Number(Actor.Attributes.exitCode ?? -1));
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

/** Splits Docker's framed stdout/stderr stream into lines. */
async function* lines(chunks: Iterable<Buffer> | AsyncIterable<Buffer>): AsyncGenerator<string> {
  let buffer: Buffer = Buffer.alloc(0);
  const partial: Record<number, string> = {};
  for await (const chunk of chunks) {
    buffer = Buffer.concat([buffer, chunk]);
    while (buffer.length >= 8) {
      const size = buffer.readUInt32BE(4);
      if (buffer.length < 8 + size) break;
      const source = buffer[0] ?? 1;
      const parts = ((partial[source] ?? '') + buffer.toString('utf8', 8, 8 + size)).split('\n');
      let rest = parts.pop() ?? '';
      buffer = buffer.subarray(8 + size);
      yield* parts.map((l) => l.replace(/\r$/, ''));
      // A line that never ends must not fill our memory.
      for (; rest.length > MAX_LINE; rest = rest.slice(MAX_LINE)) yield rest.slice(0, MAX_LINE);
      partial[source] = rest;
    }
  }
  yield* Object.values(partial).filter(Boolean);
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
