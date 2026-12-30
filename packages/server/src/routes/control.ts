import { PodkilnError, type PodkilnEvent } from '@podkiln/shared';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Guard } from '../auth/guard.ts';
import type { FoundKey } from '../auth/keys.ts';
import type { StartRequest } from '../coordinator/coordinator.ts';
import type { Kiln } from '../kiln.ts';
import type { AppView } from '../services/apps.ts';
import { ControlApp, ControlRequest, Event, Memory, Released } from './answers.ts';
import { onAbort, openStream } from './sse.ts';

const Slug = z.strictObject({
  slug: z
    .string()
    .max(40)
    .describe('Short name of the app')
    .meta({ examples: ['storyteller'] }),
});
const Id = z.strictObject({ id: z.uuid().describe('Id of the request') });
const Activate = z
  .strictObject({
    pod: z
      .string()
      .max(80)
      .optional()
      .describe('Id or name of the pod. Without it, the selected pod starts.')
      .meta({ examples: ['Ember 24B'] }),
  })
  .nullish();
type Slug = z.infer<typeof Slug>;
type Id = z.infer<typeof Id>;

/** What apps use. An app key sees its own app; other pods show up only as occupied memory. */
export function controlRoutes(kiln: Kiln, guard: Guard): FastifyPluginAsync {
  const { apps, pods, coordinator, activity, settings, events } = kiln;
  const tags = ['control'];
  const callers = new WeakMap<FastifyRequest, FoundKey>();
  const caller = (req: FastifyRequest) => callers.get(req) as FoundKey;

  /** The pods a key may know by name; null means all of them. */
  async function visible(key: FoundKey): Promise<Set<string> | null> {
    if (key.scope === 'admin') return null;
    return new Set(key.appId ? (await apps.get(key.appId)).podIds : []);
  }

  async function appFor(req: FastifyRequest<{ Params: Slug }>): Promise<AppView> {
    const key = caller(req);
    const app = await apps.getBySlug(req.params.slug).catch((e) => {
      // An app key must not learn which other apps exist.
      if (key.scope === 'admin') throw e;
      return null;
    });
    if (!app || (key.scope === 'app' && key.appId !== app.id))
      throw new PodkilnError('forbidden', 'This key belongs to another app');
    return app;
  }

  async function requestFor(req: FastifyRequest<{ Params: Id }>): Promise<StartRequest> {
    const key = caller(req);
    const r = await coordinator.get(req.params.id);
    if (key.scope === 'app' && r.appId !== key.appId)
      throw new PodkilnError('request_not_found', 'No such request', { id: r.id });
    return r;
  }

  async function occupied(ids: Set<string> | null) {
    const memory = await coordinator.memory();
    const list = await Promise.all(
      memory.pods.map(async ({ podId, usedMB }) => {
        if (ids && !ids.has(podId)) return { id: null, usedMB };
        return { id: podId, name: (await pods.row(podId)).name, usedMB };
      }),
    );
    return { ...memory, pods: list };
  }

  async function show(r: StartRequest, key: FoundKey) {
    const waiting = r.state === 'waiting' || r.state === 'needs_confirmation';
    const { pods: list } = waiting ? await occupied(await visible(key)) : { pods: [] };
    return {
      id: r.id,
      pod: r.podId,
      state: r.state,
      error: r.error,
      expiresAt: r.expiresAt,
      blockedBy: list.map(anonymous),
    };
  }

  return async (app) => {
    app.addHook('onRequest', async (req) => {
      callers.set(req, await guard.key(req));
    });

    app.get<{ Params: Slug }>(
      '/apps/:slug',
      {
        schema: {
          tags,
          summary: 'The app, its selected pod and the pods to choose from',
          response: { 200: ControlApp },
          errors: ['forbidden', 'app_not_found'],
          params: Slug,
        },
      },
      async (req) => {
        const a = await appFor(req);
        const list = (await pods.list()).filter((p) => a.podIds.includes(p.id));
        return {
          slug: a.slug,
          name: a.name,
          active: a.activePodId,
          policy: a.policy ?? (await settings.get()).policy,
          pods: list.map((p) => ({
            id: p.id,
            name: p.name,
            state: p.state,
            needMB: p.need.mb,
            models: p.models.map(({ role, name }) => ({ role, name })),
          })),
        };
      },
    );

    app.post<{ Params: Slug; Body: z.infer<typeof Activate> }>(
      '/apps/:slug/activate',
      {
        schema: {
          tags,
          summary: 'Select a pod by id or name and start it',
          response: { 202: ControlRequest },
          errors: ['forbidden', 'pod_not_allowed', 'app_not_found', 'pod_not_found'],
          params: Slug,
          body: Activate,
        },
      },
      async (req, reply) => {
        const a = await appFor(req);
        const own = (await pods.list()).filter((p) => a.podIds.includes(p.id));
        const wanted = req.body?.pod ?? a.activePodId;
        if (!wanted) throw new PodkilnError('pod_not_found', 'No pod is selected for this app');
        const pod = own.find((p) => p.id === wanted) ?? own.find((p) => p.name === wanted);
        if (!pod) throw new PodkilnError('pod_not_allowed', 'This app may not use that pod');
        const policy = a.policy ?? (await settings.get()).policy;
        const r = await coordinator.request({ podId: pod.id, appId: a.id, origin: 'api', policy });
        return reply.code(202).send(await show(r, caller(req)));
      },
    );

    app.post<{ Params: Slug }>(
      '/apps/:slug/release',
      {
        schema: {
          tags,
          summary: 'Say that the pod is no longer needed, so others may have its memory',
          response: { 200: Released },
          errors: ['forbidden', 'app_not_found'],
          params: Slug,
        },
      },
      async (req) => {
        const a = await appFor(req);
        const shared = !a.activePodId || (await apps.selectedByOthers(a.activePodId, a.id));
        if (!shared && a.activePodId) activity.release(a.activePodId);
        return { released: !shared };
      },
    );

    app.get<{ Params: Id }>(
      '/requests/:id',
      {
        schema: {
          tags,
          summary: 'Follow a start request',
          response: { 200: ControlRequest },
          errors: ['request_not_found'],
          params: Id,
        },
      },
      async (req) => show(await requestFor(req), caller(req)),
    );
    app.delete<{ Params: Id }>(
      '/requests/:id',
      {
        schema: {
          tags,
          summary: 'Cancel a start request',
          response: { 200: ControlRequest },
          errors: ['request_not_found'],
          params: Id,
        },
      },
      async (req) => {
        const r = await requestFor(req);
        await coordinator.cancel(r.id);
        return show(await coordinator.get(r.id), caller(req));
      },
    );

    app.get(
      '/memory',
      { schema: { tags, summary: 'Memory for pods: total, free and in use', response: { 200: Memory } } },
      async (req) => {
        const memory = await occupied(await visible(caller(req)));
        return { ...memory, pods: memory.pods.map(anonymous) };
      },
    );

    app.get(
      '/events',
      { schema: { tags, summary: 'What happens to your pods and requests (event stream)', stream: Event } },
      async (req, reply) => {
        const key = caller(req);
        let ids = await visible(key);
        const concerns = (e: PodkilnEvent) => {
          if (key.scope === 'admin') return true;
          if (e.type === 'request') return e.appId === key.appId;
          return 'podId' in e && Boolean(ids?.has(e.podId));
        };
        const stream = openStream(reply, async () => {
          await guard.key(req);
          ids = await visible(key);
        });
        const stop = events.subscribe((e) => {
          if (concerns(e)) stream.send(e);
        });
        onAbort(stream.closed, stop);
      },
    );
  };
}

/** Pods without an id belong to someone else; only their size is shown. */
const anonymous = (p: { id: string | null; usedMB: number }) => (p.id === null ? { usedMB: p.usedMB } : p);
