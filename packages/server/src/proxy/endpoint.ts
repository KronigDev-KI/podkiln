import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';
import { PodkilnError } from '@podkiln/shared';
import type { FastifyInstance } from 'fastify';
import { recheck } from '../auth/recheck.ts';
import type { LivePod } from '../coordinator/coordinator.ts';
import type { Kiln } from '../kiln.ts';
import type { AppView } from '../services/apps.ts';
import { clientGone, forward, refuse, sendError, tunnel, watchClient, whileAllowed } from './forward.ts';
import { beginCaller, wakeAndWait } from './wake.ts';

const PREFIX = /^\/e\/([^/?]+)(.*)$/;

/** For logs: the secret in an app address is as good as a password. */
export const redactUrl = (url: string) => url.replace(PREFIX, '/e/***$2');

/**
 * This address shares its origin with the dashboard. Without the sandbox, a
 * page from a pod opened here could act with the rights of its visitor.
 */
const SANDBOX = { 'content-security-policy': 'sandbox allow-scripts allow-forms allow-downloads' };
/** KoboldCpp and others allow calls from any website; our own answers must too, or apps in a browser break. */
const ANY_ORIGIN = { 'access-control-allow-origin': '*' };

const pathOf = (rest: string) => rest.split('?')[0] || '/';

export function registerEndpoint(app: FastifyInstance, kiln: Kiln): void {
  const { apps, coordinator, activity, adapterFor, pods, settings } = kiln;

  /** Runs `work` once the pod is ready. Both the pod and whoever asks from inside another one count as working. */
  async function use(
    req: IncomingMessage,
    podId: string,
    passive: boolean,
    ready: () => Promise<LivePod>,
    work: (live: LivePod) => Promise<void>,
  ): Promise<void> {
    if (passive) return work(await ready());
    // Marked before the wait, or the pod that asks could be stopped to make room for the one it asks.
    const endCaller = beginCaller(kiln, req);
    try {
      const live = await ready();
      await work(live).finally(activity.begin(podId));
    } finally {
      endCaller();
    }
  }

  async function open(url: string): Promise<{ app: AppView; podId: string; rest: string }> {
    const [, secret = '', rest = ''] = url.match(PREFIX) ?? [];
    const found = await apps.findByEndpoint(secret);
    if (!found) throw new PodkilnError('not_found', 'Unknown address');
    if (!found.activePodId) throw new PodkilnError('pod_asleep', 'No pod is selected for this app');
    return { app: found, podId: found.activePodId, rest: rest.startsWith('/') ? rest : `/${rest}` };
  }

  /** For connections that are open already: the address and the pod may have been taken from the app. */
  const stillOpen = async (url: string, podId: string) => {
    const { app: a } = await open(url);
    if (!a.podIds.includes(podId)) throw new PodkilnError('pod_not_allowed', 'This app may not use that pod any more');
  };

  /** Starts the pod by the rules of the app and waits for it, up to the hold time. */
  async function wake(a: AppView, podId: string, gone: AbortSignal): Promise<LivePod> {
    if (!a.wakeOnRequest) throw new PodkilnError('pod_asleep', 'The pod is not running');
    const { policy } = await settings.get();
    return wakeAndWait(kiln, { podId, appId: a.id, policy: a.policy ?? policy }, gone);
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const gone = clientGone(res);
    const { app: a, podId, rest } = await open(req.url ?? '');
    const live = coordinator.livePod(podId);
    if (req.method === 'OPTIONS' && !live) {
      // The real request follows and wakes the pod.
      res.writeHead(204, {
        ...ANY_ORIGIN,
        'access-control-allow-methods': '*',
        'access-control-allow-headers': req.headers['access-control-request-headers'] ?? '*',
      });
      return void res.end();
    }
    const pod = live ?? (await pods.resolve(podId));
    const adapter = adapterFor(pod);
    const passive = req.method === 'OPTIONS' || adapter.isPassive(req.method ?? 'GET', pathOf(rest), pod);

    if (!live && passive) {
      const answer = adapter.answerAsleep?.(pathOf(rest), pod);
      if (!answer) throw new PodkilnError('pod_asleep', 'The pod is not running');
      req.resume();
      res
        .writeHead(answer.status, { 'content-type': 'application/json', ...ANY_ORIGIN })
        .end(JSON.stringify(answer.body));
      return;
    }
    await use(
      req,
      podId,
      passive,
      async () => live ?? wake(a, podId, gone),
      ({ address }) =>
        whileAllowed(
          () => stillOpen(req.url ?? '', podId),
          gone,
          (gone) => forward(req, res, address + rest, gone, SANDBOX),
        ),
    );
  }

  async function upgrade(req: IncomingMessage, socket: Duplex, head: Buffer): Promise<void> {
    const watched = watchClient(socket, head);
    const { app: a, podId, rest } = await open(req.url ?? '');
    const live = coordinator.livePod(podId);
    const pod = live ?? (await pods.resolve(podId));
    const passive = adapterFor(pod).isPassive('GET', pathOf(rest), pod);
    if (!live && passive) throw new PodkilnError('pod_asleep', 'The pod is not running');
    await use(
      req,
      podId,
      passive,
      async () => live ?? wake(a, podId, watched.gone),
      ({ address }) => {
        const stopAsking = recheck(
          () => stillOpen(req.url ?? '', podId),
          () => socket.destroy(),
        );
        return tunnel(req, socket, watched, address + rest).finally(stopAsking);
      },
    );
  }

  app.register(async (scope) => {
    // The body goes to the pod as it is; nothing here reads it.
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser('*', (_req, _payload, done) => done(null));
    scope.all('/e/*', { schema: { hide: true } }, async (req, reply) => {
      reply.hijack();
      await handle(req.raw, reply.raw).catch((e) => sendError(reply.raw, e, ANY_ORIGIN));
    });
  });

  const sockets = new Set<Duplex>();
  app.addHook('preClose', async () => {
    for (const s of sockets) s.destroy();
  });
  app.server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    upgrade(req, socket, head).catch((e) => refuse(socket, e));
  });
}
