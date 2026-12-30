import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { PodkilnError } from '@podkiln/shared';
import type { AuthService } from '../auth/auth.ts';
import { sessionTokens } from '../auth/guard.ts';
import type { KeyService } from '../auth/keys.ts';
import { recheck } from '../auth/recheck.ts';
import type { LivePod } from '../coordinator/coordinator.ts';
import type { Kiln } from '../kiln.ts';
import { clientGone, forward, isWebSocket, refuse, sendError, tunnel, watchClient, whileAllowed } from './forward.ts';

/**
 * Web pages like ComfyUI expect to live at "/", so each pod with one gets its
 * own port. Unlike a published container port, it asks who you are.
 */
export class PortManager {
  readonly #kiln: Kiln;
  readonly #auth: AuthService;
  readonly #keys: KeyService;
  readonly #servers = new Map<string, { port: number; server: Server; sockets: Set<Duplex> }>();
  #syncing: Promise<void> = Promise.resolve();

  constructor(kiln: Kiln, auth: AuthService, keys: KeyService) {
    this.#kiln = kiln;
    this.#auth = auth;
    this.#keys = keys;
  }

  /** Opens and closes ports so they match the pods. */
  sync(): Promise<void> {
    this.#syncing = this.#syncing.catch(() => {}).then(() => this.#sync());
    return this.#syncing;
  }

  async close(): Promise<void> {
    await this.#syncing.catch(() => {});
    await Promise.all([...this.#servers.keys()].map((id) => this.#shut(id)));
  }

  async #sync(): Promise<void> {
    const wanted = new Map((await this.#kiln.pods.list()).flatMap((p) => (p.port ? [[p.id, p.port] as const] : [])));
    for (const [podId, { port }] of this.#servers) if (wanted.get(podId) !== port) await this.#shut(podId);
    for (const [podId, port] of wanted) {
      if (this.#servers.has(podId)) continue;
      // One blocked port must not keep the other pods from working.
      await this.#listen(podId, port).catch((e) => console.error(`pod port ${port} cannot be opened:`, e.message));
    }
  }

  async #listen(podId: string, port: number): Promise<void> {
    const sockets = new Set<Duplex>();
    const server = createServer({ shouldUpgradeCallback: isWebSocket }, (req, res) => {
      const gone = clientGone(res);
      this.#enter(podId, req)
        .then(async (live) => {
          const end = this.#track(live, req);
          await whileAllowed(
            () => this.#authorize(podId, req),
            gone,
            (gone) => forward(req, res, live.address + (req.url ?? '/'), gone),
          ).finally(end);
        })
        .catch((e) => sendError(res, e));
    });
    server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
      sockets.add(socket);
      socket.on('close', () => sockets.delete(socket));
      const watched = watchClient(socket, head);
      this.#enter(podId, req)
        .then(async (live) => {
          const end = this.#track(live, req);
          const stopAsking = recheck(
            () => this.#authorize(podId, req),
            () => socket.destroy(),
          );
          await tunnel(req, socket, watched, live.address + (req.url ?? '/')).finally(() => {
            stopAsking();
            end();
          });
        })
        .catch((e) => refuse(socket, e));
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, '0.0.0.0', () => {
        server.off('error', reject);
        resolve();
      });
    });
    this.#servers.set(podId, { port, server, sockets });
  }

  async #shut(podId: string): Promise<void> {
    const entry = this.#servers.get(podId);
    if (!entry) return;
    this.#servers.delete(podId);
    await new Promise<void>((resolve) => {
      entry.server.close(() => resolve());
      entry.server.closeAllConnections();
      for (const s of entry.sockets) s.destroy();
    });
  }

  #track(live: LivePod, req: IncomingMessage): () => void {
    const path = (req.url ?? '/').split('?')[0] ?? '/';
    const passive = this.#kiln.adapterFor(live).isPassive(req.method ?? 'GET', path, live);
    return passive ? () => {} : this.#kiln.activity.begin(live.id);
  }

  async #enter(podId: string, req: IncomingMessage): Promise<LivePod> {
    await this.#authorize(podId, req);
    const live = this.#kiln.coordinator.livePod(podId);
    if (!live) throw new PodkilnError('pod_asleep', 'The pod is not running');
    return live;
  }

  async #authorize(podId: string, req: IncomingMessage): Promise<void> {
    const bearer = req.headers.authorization?.match(/^Bearer (pk_.+)$/i)?.[1];
    if (bearer) {
      const key = await this.#keys.find(bearer);
      if (!key) throw new PodkilnError('unauthorized', 'A valid API key is required');
      if (key.scope === 'admin') return;
      const app = key.appId ? await this.#kiln.apps.get(key.appId) : null;
      if (!app?.podIds.includes(podId)) throw new PodkilnError('pod_not_allowed', 'This key may not use that pod');
      return;
    }
    if (!(await this.#auth.check(sessionTokens(req.headers.cookie))))
      throw new PodkilnError('unauthorized', 'Sign in to Podkiln first');
    // The cookie travels on its own, so another website must not be able to use it.
    const { origin, host } = req.headers;
    if (origin !== undefined && (!URL.canParse(origin) || new URL(origin).host !== host)) {
      throw new PodkilnError('bad_origin', 'This request came from another website');
    }
  }
}
