import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Readable } from 'node:stream';
import { setTimeout as sleep } from 'node:timers/promises';
import { PodkilnError } from '@podkiln/shared';
import type { SimulatedMachine } from '../host/simulated.ts';
import type {
  BuildSource,
  ExecOptions,
  ExecResult,
  ImageInfo,
  RegistryAuth,
  ResolvedPod,
  RunningContainer,
  Runtime,
  StartedPod,
} from './types.ts';

export type SimulatedOptions = { totalMB: number; loadMs?: number; tokenMs?: number; renderMs?: number };

type SimPod = {
  pod: ResolvedPod;
  containerId: string;
  address: string;
  server: Server;
  startedAt: number;
  running: boolean;
  active: number;
  logs: string[];
  /** Sidecars that listen, by their port. */
  sidecars: Map<number, { server: Server; address: string }>;
};

/** What the made-up machine has already, by name. */
const IMAGES: [name: string, sizeMB: number][] = [
  ['example/koboldcpp:1', 2350],
  ['example/comfyui:1', 6120],
  ['example/storyteller:2', 184],
];

async function listen(server: Server): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

const TEXT = 'The kiln glows softly while the evening settles over the workshop, and nothing here is real.'.split(' ');
/** A single grey pixel. */
const PIXEL = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

/**
 * Runs pods as small HTTP servers inside this process, on a made-up machine.
 * Never starts a program and never talks to Docker.
 */
export class SimulatedRuntime implements Runtime, SimulatedMachine {
  readonly totalMB: number;
  readonly #opts: Required<SimulatedOptions>;
  readonly #pods = new Map<string, SimPod>();
  readonly #exitListeners: ((podId: string, exitCode: number, container?: string) => void)[] = [];
  readonly #images = new Map<string, ImageInfo>();

  constructor(options: SimulatedOptions) {
    this.#opts = { loadMs: 4000, tokenMs: 60, renderMs: 6000, ...options };
    this.totalMB = options.totalMB;
    for (const [name, sizeMB] of IMAGES) this.#addImage(name, sizeMB);
  }

  async hasImage(): Promise<boolean> {
    return true;
  }

  async pull(_image: string, _onProgress: (percent: number) => void, _auth?: RegistryAuth): Promise<void> {}

  async start(pod: ResolvedPod, beforeMain?: () => Promise<void>): Promise<StartedPod> {
    await this.stop(pod.id);
    const server = createServer((req, res) => {
      this.#handle(sim, req, res).catch(() => res.destroy());
    });
    const sim: SimPod = {
      pod,
      server,
      containerId: randomUUID(),
      address: '',
      startedAt: Date.now(),
      running: true,
      active: 0,
      logs: [`Simulated start of ${pod.image}`, ...pod.models.map((m) => `Loading ${m.role} model ${m.name}`)],
      sidecars: new Map(),
    };
    this.#pods.set(pod.id, sim);
    for (const { port } of pod.sidecars) {
      if (!port) continue;
      const beside = createServer((_req, res) => res.end('ok'));
      sim.sidecars.set(port, { server: beside, address: await listen(beside) });
    }
    if (pod.sidecars.length) await beforeMain?.();
    if (!sim.running) throw new Error('a sidecar went down');
    sim.address = await listen(server);
    return { containerId: sim.containerId, address: sim.address };
  }

  addressOf(podId: string, port: number): string {
    const sim = this.#pods.get(podId);
    return sim?.sidecars.get(port)?.address ?? sim?.address ?? 'http://127.0.0.1:1';
  }

  async stop(podId: string, _graceSec = 0): Promise<void> {
    const sim = this.#pods.get(podId);
    this.#pods.delete(podId);
    if (sim) shut(sim);
  }

  async halt(podId: string): Promise<void> {
    const sim = this.#pods.get(podId);
    if (sim) shut(sim);
  }

  crash(podId: string, exitCode: number, container?: string): void {
    const sim = this.#pods.get(podId);
    if (!sim?.running) return;
    shut(sim);
    for (const cb of this.#exitListeners) cb(podId, exitCode, container);
  }

  async list(): Promise<RunningContainer[]> {
    return [...this.#pods.values()].map(({ pod, containerId, address, running }) => ({
      podId: pod.id,
      containerId,
      address,
      running: running && address !== '',
    }));
  }

  async *logs(
    podId: string,
    opts: { tail: number; follow?: boolean; signal?: AbortSignal; container?: string },
  ): AsyncGenerator<string> {
    const sim = this.#pods.get(podId);
    if (!sim) return;
    const beside = sim.pod.sidecars.find((c) => c.name === opts.container);
    yield* beside ? [`Simulated start of ${beside.image}`] : sim.logs.slice(-opts.tail);
    while (opts.follow && sim.running && !opts.signal?.aborted) await sleep(100);
  }

  async exec(podId: string, { container, command }: ExecOptions): Promise<ExecResult> {
    const sim = this.#pods.get(podId);
    if (!sim?.running) throw new PodkilnError('pod_asleep', 'The container is not running');
    const image = sim.pod.sidecars.find((c) => c.name === container)?.image ?? sim.pod.image;
    const shown = command[0] === '/bin/sh' && command[1] === '-c' ? command[2] : command.join(' ');
    return { exitCode: 0, output: `This is a simulated ${image}. Nothing ran: ${shown}\n`, truncated: false };
  }

  async checkLogin(): Promise<void> {}

  async images(): Promise<ImageInfo[]> {
    return [...this.#images.values()];
  }

  async importImages(archive: Readable): Promise<string[]> {
    let size = 0;
    for await (const chunk of archive) size += (chunk as Buffer).length;
    if (size === 0) throw new PodkilnError('not_an_image', 'The file is empty');
    return [this.#addImage('example/imported:1', size / 1024 / 1024)];
  }

  async build({ image, dockerfile, from }: BuildSource, onLine: (line: string) => void, signal: AbortSignal) {
    if (typeof from !== 'string') for await (const _ of from);
    const steps = [`load ${dockerfile}`, 'FROM example/base:1', 'COPY . .', 'RUN install', `naming to ${image}`];
    for (const [i, step] of steps.entries()) {
      onLine(`[${i + 1}/${steps.length}] ${step}`);
      await sleep(this.#opts.loadMs / 4, null, { signal });
    }
    this.#addImage(image, 240);
  }

  async removeImage(image: string): Promise<void> {
    if (!this.#images.delete(image)) throw new PodkilnError('image_not_found', 'No such image', { image });
  }

  async stats(podId: string) {
    const sim = this.#pods.get(podId);
    return { cpuPct: sim?.active ? 35 : 1, memMB: sim ? Math.round(this.#usedMB(sim) / 20) : 0 };
  }

  async folderSizes(): Promise<Record<string, number>> {
    return {};
  }

  async removeFolder(): Promise<void> {}

  onExit(cb: (podId: string, exitCode: number, container?: string) => void): void {
    this.#exitListeners.push(cb);
  }

  async close(): Promise<void> {
    for (const sim of this.#pods.values()) shut(sim);
    this.#pods.clear();
  }

  podsUsedMB(): number {
    return Math.round([...this.#pods.values()].reduce((sum, p) => sum + this.#usedMB(p), 0));
  }

  load(): number {
    return [...this.#pods.values()].some((p) => p.active > 0) ? 0.9 : 0.03;
  }

  #addImage(name: string, sizeMB: number): string {
    const sizeBytes = Math.round(sizeMB * 1024 * 1024);
    this.#images.set(name, { id: `sha256:${name}`, tags: [name], sizeBytes, createdAt: new Date() });
    return name;
  }

  #progress(sim: SimPod): number {
    return this.#opts.loadMs === 0 ? 1 : Math.min(1, (Date.now() - sim.startedAt) / this.#opts.loadMs);
  }

  #usedMB(sim: SimPod): number {
    return sim.running ? sim.pod.memoryMB * this.#progress(sim) : 0;
  }

  async #handle(sim: SimPod, req: IncomingMessage, res: ServerResponse): Promise<void> {
    const path = (req.url ?? '/').split('?')[0] ?? '/';
    const json = (body: unknown, status = 200) =>
      res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    const loaded = this.#progress(sim) >= 1;
    const work = async (run: () => Promise<void>) => {
      sim.active++;
      try {
        await run();
      } finally {
        sim.active--;
      }
    };
    req.resume();

    if (sim.pod.adapter === 'koboldcpp') {
      const model = sim.pod.models.find((m) => m.role === 'text')?.name ?? sim.pod.name;
      if (path === '/api/v1/model') return void json({ result: loaded ? `koboldcpp/${model}` : 'inactive' });
      if (path === '/api/v1/info/version') return void json({ result: '1.2.5' });
      if (path === '/api/extra/version') return void json({ result: 'KoboldCpp', version: 'simulated' });
      if (path === '/api/extra/perf') return void json({ idle: sim.active ? 0 : 1, queue: 0 });
      if (path === '/api/v1/generate') {
        return work(async () => {
          await sleep(this.#opts.tokenMs * TEXT.length);
          json({ results: [{ text: TEXT.join(' ') }] });
        });
      }
      if (path === '/api/extra/generate/stream') {
        return work(async () => {
          res.writeHead(200, { 'content-type': 'text/event-stream' });
          for (const word of TEXT) {
            if (res.destroyed) return;
            res.write(`event: message\ndata: ${JSON.stringify({ token: `${word} ` })}\n\n`);
            await sleep(this.#opts.tokenMs);
          }
          res.end();
        });
      }
      if (path === '/sdapi/v1/txt2img') {
        return work(async () => {
          await sleep(this.#opts.renderMs);
          json({ images: [PIXEL] });
        });
      }
    }

    if (sim.pod.adapter === 'comfyui') {
      if (path === '/system_stats') return void json({ system: { comfyui_version: 'simulated' } }, loaded ? 200 : 503);
      if (path === '/queue') return void json({ queue_running: sim.active ? [[1]] : [], queue_pending: [] });
      if (path === '/prompt') {
        void work(() => sleep(this.#opts.renderMs));
        return void json({ prompt_id: randomUUID(), number: 1, node_errors: {} });
      }
    }

    if (path !== '/') return void json({ error: 'not found' }, 404);
    res.writeHead(loaded ? 200 : 503, { 'content-type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html><title>Simulated pod</title><p>This is a simulated ${sim.pod.adapter} pod.</p>`);
  }
}

function shut(sim: SimPod): void {
  sim.running = false;
  for (const server of [sim.server, ...[...sim.sidecars.values()].map((c) => c.server)]) {
    server.close();
    server.closeAllConnections();
  }
}
