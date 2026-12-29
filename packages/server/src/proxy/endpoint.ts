import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';
import { PodkilnError } from '@podkiln/shared';
import type { FastifyInstance } from 'fastify';
import type { LivePod } from '../coordinator/coordinator.ts';
import type { Kiln } from '../kiln.ts';
import type { AppView } from '../services/apps.ts';
import { clientGone, forward, refuse, sendError, tunnel } from './forward.ts';

const PREFIX = /^\/e\/([^/?]+)(.*)$/;

/** For logs: the secret in an app address is as good as a password. */
export const redactUrl = (url: string) => url.replace(PREFIX, '/e/***$2');

const pathOf = (rest: string) => rest.split('?')[0] || '/';

export function registerEndpoint(app: FastifyInstance, kiln: Kiln): void {
  const { apps, coordinator, activity, adapterFor, pods, settings } = kiln;

  async function open(url: string): Promise<{ app: AppView; podId: string; rest: string }> {
    const [, secret = '', rest = ''] = url.match(PREFIX) ?? [];
    const found = await apps.findByEndpoint(secret);
    if (!found) throw new PodkilnError('not_found', 'Unknown address');
    if (!found.activePodId) throw new PodkilnError('pod_asleep', 'No pod is selected for this app');
    return { app: found, podId: found.activePodId, rest: rest.startsWith('/') ? rest : `/${rest}` };
  }

  /** Starts the pod by the rules of the app and waits for it, up to the hold time. */
  async function wake(a: AppView, podId: string, gone: AbortSignal): Promise<LivePod> {
    if (!a.wakeOnRequest) throw new PodkilnError('pod_asleep', 'The pod is not running');
    const { policy, holdSec } = await settings.get();
    const r = await coordinator.request({ podId, appId: a.id, origin: 'wake', policy: a.policy ?? policy });
    const timeout = AbortSignal.timeout(holdSec * 1000);
    try {
      return await coordinator.waitReady(r.id, AbortSignal.any([gone, timeout]));
    } catch (e) {
      if (!timeout.aborted) throw e;
      const { state } = await coordinator.get(r.id);
      const { freeMB } = await coordinator.memory();
      const details = { needMB: (await pods.get(podId)).need.mb, freeMB };
      if (state === 'starting')
        throw new PodkilnError('pod_starting', 'The pod is still loading; try again shortly', details);
      if (r.state === 'needs_confirmation') {
        throw new PodkilnError('awaiting_confirmation', 'The owner has to agree to stop other pods first', details);
      }
      throw new PodkilnError('memory_busy', 'Other pods are using the memory right now', details);
    }
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const gone = clientGone(res);
    const { app: a, podId, rest } = await open(req.url ?? '');
    let live = coordinator.livePod(podId);
    const pod = live ?? (await pods.resolve(podId));
    const adapter = adapterFor(pod);
    const passive = adapter.isPassive(req.method ?? 'GET', pathOf(rest));

    if (!live && passive) {
      const answer = adapter.answerAsleep?.(pathOf(rest), pod);
      if (!answer) throw new PodkilnError('pod_asleep', 'The pod is not running');
      req.resume();
      res.writeHead(answer.status, { 'content-type': 'application/json' }).end(JSON.stringify(answer.body));
      return;
    }
    live ??= await wake(a, podId, gone);
    const end = passive ? null : activity.begin(podId);
    try {
      await forward(req, res, live.address + rest, gone);
    } finally {
      end?.();
    }
  }

  async function upgrade(req: IncomingMessage, socket: Duplex, head: Buffer): Promise<void> {
    const { app: a, podId, rest } = await open(req.url ?? '');
    let live = coordinator.livePod(podId);
    const passive = adapterFor(live ?? (await pods.resolve(podId))).isPassive('GET', pathOf(rest));
    if (!live && passive) throw new PodkilnError('pod_asleep', 'The pod is not running');
    const gone = new AbortController();
    const onClose = () => gone.abort();
    socket.once('close', onClose);
    live ??= await wake(a, podId, gone.signal);
    socket.off('close', onClose);
    const end = passive ? null : activity.begin(podId);
    await tunnel(req, socket, head, live.address + rest).finally(() => end?.());
  }

  app.register(async (scope) => {
    // The body goes to the pod as it is; nothing here reads it.
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser('*', (_req, _payload, done) => done(null));
    scope.all('/e/*', { schema: { hide: true } }, async (req, reply) => {
      reply.hijack();
      await handle(req.raw, reply.raw).catch((e) => sendError(reply.raw, e));
    });
  });

  app.server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    socket.on('error', () => socket.destroy());
    upgrade(req, socket, head).catch((e) => refuse(socket, e));
  });
}
