import {
  AppSpec,
  DownloadInput,
  PodkilnError,
  PodPatch,
  PodSpec,
  Settings,
  TemplateExport,
  TemplateInput,
} from '@podkiln/shared';
import type { FastifyPluginAsync, FastifyReply } from 'fastify';
import { z } from 'zod';
import type { Guard } from '../auth/guard.ts';
import type { KeyService } from '../auth/keys.ts';
import type { StartRequest } from '../coordinator/coordinator.ts';
import type { Kiln } from '../kiln.ts';
import type { PortManager } from '../proxy/ports.ts';
import { onAbort, openStream } from './sse.ts';

const Id = z.strictObject({ id: z.uuid() });
type Id = z.infer<typeof Id>;
/** Without a body, the proposed pods stop. */
const Confirm = z.strictObject({ stop: z.array(z.uuid()).max(100).optional() }).nullish();
const PodConfig = PodSpec.pick({ env: true, models: true });
const KeyInput = z
  .strictObject({
    name: z.string().trim().min(1).max(80),
    scope: z.enum(['admin', 'app']),
    appId: z.uuid().nullable().default(null),
  })
  .refine((k) => (k.scope === 'app') === (k.appId !== null), {
    path: ['appId'],
    message: 'app keys need an app, admin keys must not have one',
  });

export function adminRoutes(kiln: Kiln, keys: KeyService, guard: Guard, ports: PortManager): FastifyPluginAsync {
  const { templates, pods, apps, models, coordinator, settings, audit } = kiln;

  /** Starts by hand: anything that would stop another pod comes back as a question. */
  async function startByHand(podId: string, appId: string | null, reply: FastifyReply) {
    const r = await coordinator.request({ podId, appId, origin: 'manual', policy: 'rule' });
    return answer(r, reply);
  }

  async function answer(r: StartRequest, reply: FastifyReply) {
    if (r.state === 'failed') {
      throw new PodkilnError(r.error ?? 'internal', 'The pod cannot start', {
        requestId: r.id,
        needMB: (await pods.get(r.podId)).need.mb,
      });
    }
    if (r.state === 'needs_confirmation') {
      const memory = await coordinator.memory();
      throw new PodkilnError('needs_confirmation', 'Other pods have to stop first', {
        requestId: r.id,
        needMB: (await pods.get(r.podId)).need.mb,
        freeMB: memory.freeMB,
        proposal: r.proposal,
        pods: await Promise.all(
          memory.pods.map(async ({ podId, usedMB }) => {
            const p = await pods.row(podId);
            const busy = await coordinator.isBusy(podId);
            return {
              id: podId,
              name: p.name,
              usedMB,
              busy,
              idleSec: Math.min(kiln.activity.idleSec(podId), 1e9),
              protected: p.protected,
            };
          }),
        ),
      });
    }
    if (r.state === 'cancelled' || r.state === 'expired') {
      throw new PodkilnError('conflict', 'This request is already over', { state: r.state });
    }
    return reply.code(202).send(r);
  }

  return async (app) => {
    // Before the body is even parsed, so strangers learn nothing about it.
    app.addHook('onRequest', guard.admin);
    // Pods come and go only through these routes; their ports follow.
    app.addHook('onSend', async (req) => {
      if (req.method !== 'GET' && req.routeOptions.url?.startsWith('/api/admin/pods')) await ports.sync();
    });

    // Templates
    {
      const tags = ['templates'];
      app.get('/templates', { schema: { tags, summary: 'List templates' } }, () => templates.list());
      app.post<{ Body: TemplateInput }>(
        '/templates',
        { schema: { tags, summary: 'Create a template', body: TemplateInput } },
        async (req, reply) => reply.code(201).send(await templates.create(req.body)),
      );
      app.post<{ Body: TemplateExport }>(
        '/templates/import',
        { schema: { tags, summary: 'Create a template from an exported file', body: TemplateExport } },
        async (req, reply) =>
          reply.code(201).send(await templates.create({ name: req.body.name, spec: req.body.spec })),
      );
      app.get<{ Params: Id }>('/templates/:id', { schema: { tags, summary: 'Read a template', params: Id } }, (req) =>
        templates.get(req.params.id),
      );
      app.put<{ Params: Id; Body: TemplateInput }>(
        '/templates/:id',
        {
          schema: {
            tags,
            summary: 'Change a template; existing pods stay as they are',
            params: Id,
            body: TemplateInput,
          },
        },
        (req) => templates.update(req.params.id, req.body),
      );
      app.delete<{ Params: Id }>(
        '/templates/:id',
        { schema: { tags, summary: 'Delete a template', params: Id } },
        async (req, reply) => {
          await templates.remove(req.params.id);
          return reply.code(204).send();
        },
      );
      app.get<{ Params: Id }>(
        '/templates/:id/export',
        { schema: { tags, summary: 'Export without secret values', params: Id } },
        (req) => templates.export(req.params.id),
      );
    }

    // Pods
    {
      const tags = ['pods'];
      app.get('/pods', { schema: { tags, summary: 'List pods' } }, () => pods.list());
      app.post<{ Body: PodSpec }>(
        '/pods',
        { schema: { tags, summary: 'Create a pod from a template', body: PodSpec } },
        async (req, reply) => reply.code(201).send(await pods.create(req.body)),
      );
      app.get<{ Params: Id }>('/pods/:id', { schema: { tags, summary: 'Read a pod', params: Id } }, (req) =>
        pods.get(req.params.id),
      );
      app.patch<{ Params: Id; Body: PodPatch }>(
        '/pods/:id',
        {
          schema: {
            tags,
            summary: 'Change name, protection, idle limits or memory; works while running',
            params: Id,
            body: PodPatch,
          },
        },
        (req) => pods.update(req.params.id, req.body),
      );
      app.put<{ Params: Id; Body: z.infer<typeof PodConfig> }>(
        '/pods/:id/config',
        { schema: { tags, summary: 'Replace env values and models of a stopped pod', params: Id, body: PodConfig } },
        (req) => pods.configure(req.params.id, req.body),
      );
      app.delete<{ Params: Id }>(
        '/pods/:id',
        { schema: { tags, summary: 'Delete a stopped pod', params: Id } },
        async (req, reply) => {
          await coordinator.withdraw(req.params.id);
          const { state } = await pods.row(req.params.id);
          if (state === 'error') await coordinator.stopPod(req.params.id, 'user');
          await pods.remove(req.params.id);
          return reply.code(204).send();
        },
      );
      app.post<{ Params: Id }>(
        '/pods/:id/start',
        {
          schema: { tags, summary: 'Start a pod; answers 409 needs_confirmation when others have to stop', params: Id },
        },
        (req, reply) => startByHand(req.params.id, null, reply),
      );
      app.post<{ Params: Id }>(
        '/pods/:id/stop',
        { schema: { tags, summary: 'Stop a pod', params: Id } },
        async (req) => {
          await coordinator.stopPod(req.params.id, 'user');
          return pods.get(req.params.id);
        },
      );
      app.post<{ Params: Id }>(
        '/pods/:id/update-from-template',
        { schema: { tags, summary: 'Take over the current template', params: Id } },
        (req) => pods.updateFromTemplate(req.params.id),
      );
      app.get<{ Params: Id }>(
        '/pods/:id/stats',
        { schema: { tags, summary: 'CPU and system memory of a pod', params: Id } },
        (req) => kiln.runtime.stats(req.params.id),
      );
      app.get<{ Params: Id }>(
        '/pods/:id/logs',
        { schema: { tags, summary: 'Follow the log (event stream)', params: Id } },
        async (req, reply) => {
          await pods.row(req.params.id);
          const stream = openStream(reply);
          try {
            for await (const line of kiln.runtime.logs(req.params.id, {
              tail: 500,
              follow: true,
              signal: stream.closed,
            }))
              stream.send(line);
          } finally {
            stream.end();
          }
        },
      );
    }

    // Apps
    {
      const tags = ['apps'];
      const Activate = z.strictObject({ podId: z.uuid() });
      app.get('/apps', { schema: { tags, summary: 'List apps' } }, () => apps.list());
      app.post<{ Body: AppSpec }>(
        '/apps',
        { schema: { tags, summary: 'Create an app', body: AppSpec } },
        async (req, reply) => reply.code(201).send(await apps.create(req.body)),
      );
      app.get<{ Params: Id }>('/apps/:id', { schema: { tags, summary: 'Read an app', params: Id } }, (req) =>
        apps.get(req.params.id),
      );
      app.put<{ Params: Id; Body: AppSpec }>(
        '/apps/:id',
        { schema: { tags, summary: 'Change an app', params: Id, body: AppSpec } },
        (req) => apps.update(req.params.id, req.body),
      );
      app.delete<{ Params: Id }>(
        '/apps/:id',
        { schema: { tags, summary: 'Delete an app; its pods stay', params: Id } },
        async (req, reply) => {
          await apps.remove(req.params.id);
          return reply.code(204).send();
        },
      );
      app.post<{ Params: Id; Body: z.infer<typeof Activate> }>(
        '/apps/:id/activate',
        { schema: { tags, summary: 'Select and start a pod for the app', params: Id, body: Activate } },
        (req, reply) => startByHand(req.body.podId, req.params.id, reply),
      );
      app.get<{ Params: Id }>(
        '/apps/:id/endpoint',
        { schema: { tags, summary: 'The secret address of the app', params: Id } },
        async (req) => ({
          path: `/e/${await apps.endpointSecret(req.params.id)}`,
        }),
      );
      app.post<{ Params: Id }>(
        '/apps/:id/endpoint',
        { schema: { tags, summary: 'Replace the secret address; the old one stops working', params: Id } },
        async (req) => ({ path: `/e/${await apps.rotateEndpoint(req.params.id)}` }),
      );
    }

    // Models
    {
      const tags = ['models'];
      const Address = z.strictObject({ address: z.string().trim().min(1).max(4000) });
      const Token = z.strictObject({ token: z.string().trim().min(1).max(500).nullable() });
      app.get('/models', { schema: { tags, summary: 'Models, unfinished downloads and free disk space' } }, () =>
        models.overview(),
      );
      app.post('/models/scan', { schema: { tags, summary: 'Look for files added by hand' } }, async () => {
        await models.scan();
        return models.overview();
      });
      app.post<{ Body: z.infer<typeof Address> }>(
        '/models/inspect',
        { schema: { tags, summary: 'List the models behind an address', body: Address } },
        (req) => models.inspect(req.body.address),
      );
      app.delete<{ Params: Id }>(
        '/models/:id',
        { schema: { tags, summary: 'Delete the files of a model no pod uses', params: Id } },
        async (req, reply) => {
          await models.remove(req.params.id);
          return reply.code(204).send();
        },
      );
      app.post<{ Body: DownloadInput }>(
        '/downloads',
        { schema: { tags, summary: 'Download a model', body: DownloadInput } },
        async (req, reply) => reply.code(202).send(await models.download(req.body)),
      );
      app.post<{ Params: Id }>(
        '/downloads/:id/retry',
        { schema: { tags, summary: 'Continue a failed download', params: Id } },
        (req) => models.retry(req.params.id),
      );
      app.delete<{ Params: Id }>(
        '/downloads/:id',
        { schema: { tags, summary: 'Cancel a download and remove what is there', params: Id } },
        async (req, reply) => {
          await models.cancel(req.params.id);
          return reply.code(204).send();
        },
      );
      app.put<{ Body: z.infer<typeof Token> }>(
        '/models/token',
        { schema: { tags, summary: 'Hugging Face token for protected models; null removes it', body: Token } },
        async (req, reply) => {
          await models.setToken(req.body.token);
          return reply.code(204).send();
        },
      );
    }

    // Start requests
    {
      const tags = ['requests'];
      app.get('/requests', { schema: { tags, summary: 'Requests that are still open' } }, async () =>
        coordinator.listOpen(),
      );
      app.get<{ Params: Id }>('/requests/:id', { schema: { tags, summary: 'Read a request', params: Id } }, (req) =>
        coordinator.get(req.params.id),
      );
      app.post<{ Params: Id; Body: z.infer<typeof Confirm> }>(
        '/requests/:id/confirm',
        {
          schema: { tags, summary: 'Agree to stop the proposed pods, or the ones you name', params: Id, body: Confirm },
        },
        async (req, reply) => answer(await coordinator.confirm(req.params.id, req.body?.stop), reply),
      );
      app.post<{ Params: Id }>(
        '/requests/:id/cancel',
        { schema: { tags, summary: 'Cancel a request', params: Id } },
        async (req) => {
          await coordinator.cancel(req.params.id);
          return coordinator.get(req.params.id);
        },
      );
    }

    // Keys
    {
      const tags = ['keys'];
      app.get('/keys', { schema: { tags, summary: 'List API keys' } }, () => keys.list());
      app.post<{ Body: z.infer<typeof KeyInput> }>(
        '/keys',
        { schema: { tags, summary: 'Create an API key; it is shown only once', body: KeyInput } },
        async (req, reply) => {
          if (req.body.appId) await apps.get(req.body.appId);
          return reply.code(201).send(await keys.create(req.body));
        },
      );
      app.delete<{ Params: Id }>(
        '/keys/:id',
        { schema: { tags, summary: 'Delete an API key', params: Id } },
        async (req, reply) => {
          await keys.remove(req.params.id);
          return reply.code(204).send();
        },
      );
    }

    // Machine
    {
      const tags = ['machine'];
      const Range = z.strictObject({ range: z.enum(['1h', '24h', '30d']).default('24h') });
      const Page = z.strictObject({
        limit: z.coerce.number().int().min(1).max(500).default(100),
        before: z.coerce.number().int().optional(),
      });
      app.get('/host', { schema: { tags, summary: 'Current load and memory' } }, async () => {
        const memory = await coordinator.memory();
        const pods = memory.pods.map(async (p) => {
          const busy = p.state === 'ready' && (await coordinator.isBusy(p.podId));
          return { ...p, busy, idleSec: busy ? 0 : Math.min(kiln.activity.idleSec(p.podId), 1e9) };
        });
        return {
          sample: kiln.latest() ?? (await kiln.probe.read()),
          memory: { ...memory, pods: await Promise.all(pods) },
        };
      });
      app.get<{ Querystring: z.infer<typeof Range> }>(
        '/metrics',
        { schema: { tags, summary: 'History', querystring: Range } },
        (req) => kiln.history.query(req.query.range),
      );
      app.get<{ Querystring: z.infer<typeof Page> }>(
        '/audit',
        { schema: { tags, summary: 'Who started or stopped what', querystring: Page } },
        (req) => audit.list(req.query.limit, req.query.before),
      );
      app.get('/settings', { schema: { tags, summary: 'Read settings' } }, () => settings.get());
      app.put<{ Body: Settings }>(
        '/settings',
        { schema: { tags, summary: 'Change settings', body: Settings } },
        (req) => settings.set(req.body),
      );
      app.get(
        '/events',
        { schema: { tags, summary: 'Everything that happens (event stream)' } },
        async (_req, reply) => {
          const stream = openStream(reply);
          onAbort(stream.closed, kiln.events.subscribe(stream.send));
        },
      );
    }
  };
}
