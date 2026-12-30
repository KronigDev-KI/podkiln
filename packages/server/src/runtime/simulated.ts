import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import type { SimulatedMachine } from '../host/simulated.ts';
import type { ResolvedPod, RunningContainer, Runtime } from './types.ts';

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
};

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
  readonly #exitListeners: ((podId: string, exitCode: number) => void)[] = [];

  constructor(options: SimulatedOptions) {
    this.#opts = { loadMs: 4000, tokenMs: 60, renderMs: 6000, ...options };
    this.totalMB = options.totalMB;
  }

  async hasImage(): Promise<boolean> {
    return true;
  }

  async pull(): Promise<void> {}

  async start(pod: ResolvedPod): Promise<{ containerId: string; address: string }> {
    await this.stop(pod.id);
    const server = createServer((req, res) => {
      this.#handle(sim, req, res).catch(() => res.destroy());
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const sim: SimPod = {
      pod,
      server,
      containerId: randomUUID(),
      address: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
      startedAt: Date.now(),
      running: true,
      active: 0,
      logs: [`Simulated start of ${pod.image}`, ...pod.models.map((m) => `Loading ${m.role} model ${m.name}`)],
    };
    this.#pods.set(pod.id, sim);
    return { containerId: sim.containerId, address: sim.address };
  }

  async stop(podId: string, _graceSec = 0): Promise<void> {
    const sim = this.#pods.get(podId);
    this.#pods.delete(podId);
    if (sim) shut(sim);
  }

  crash(podId: string, exitCode: number): void {
    const sim = this.#pods.get(podId);
    if (!sim?.running) return;
    shut(sim);
    for (const cb of this.#exitListeners) cb(podId, exitCode);
  }

  async list(): Promise<RunningContainer[]> {
    return [...this.#pods.values()].map(({ pod, containerId, address, running }) => ({
      podId: pod.id,
      containerId,
      address,
      running,
    }));
  }

  async *logs(podId: string, opts: { tail: number; follow?: boolean; signal?: AbortSignal }): AsyncGenerator<string> {
    const sim = this.#pods.get(podId);
    if (!sim) return;
    yield* sim.logs.slice(-opts.tail);
    while (opts.follow && sim.running && !opts.signal?.aborted) await sleep(100);
  }

  async stats(podId: string) {
    const sim = this.#pods.get(podId);
    return { cpuPct: sim?.active ? 35 : 1, memMB: sim ? Math.round(this.#usedMB(sim) / 20) : 0 };
  }

  async folderSizes(): Promise<Record<string, number>> {
    return {};
  }

  async removeFolder(): Promise<void> {}

  onExit(cb: (podId: string, exitCode: number) => void): void {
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
  sim.server.close();
  sim.server.closeAllConnections();
}
