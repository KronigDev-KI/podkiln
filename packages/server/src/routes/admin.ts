import type { Readable } from 'node:stream';
import {
  AppSpec,
  BuildInput,
  DownloadInput,
  type ErrorCode,
  ExecInput,
  GitBuildInput,
  MAIN,
  PodkilnError,
  PodPatch,
  PodSpec,
  PodVolumes,
  RegistryInput,
  Settings,
  TemplateExport,
  TemplateInput,
  VolumeInput,
} from '@podkiln/shared';
import type { FastifyPluginAsync, FastifyReply } from 'fastify';
import { z } from 'zod';
import pkg from '../../package.json' with { type: 'json' };
import type { Guard } from '../auth/guard.ts';
import type { KeyService } from '../auth/keys.ts';
import type { StartRequest as OpenRequest } from '../coordinator/coordinator.ts';
import type { Kiln } from '../kiln.ts';
import { START_ERRORS } from '../openapi.ts';
import type { PortManager } from '../proxy/ports.ts';
import {
  App,
  AuditEntry,
  Build,
  Download,
  Endpoint,
  Event,
  ExecResult,
  Host,
  ImageOverview,
  Imported,
  Key,
  LogLine,
  MetricPoint,
  ModelOverview,
  NewKey,
  Nothing,
  Pod,
  PodStats,
  Registry,
  RemoteModel,
  StartRequest,
  Template,
  Volume,
} from './answers.ts';
import { onAbort, openStream } from './sse.ts';

const Id = z.strictObject({ id: z.uuid().describe('Id') });
type Id = z.infer<typeof Id>;
/** Without a body, the proposed pods stop. */
const Confirm = z
  .strictObject({ stop: z.array(z.uuid()).max(100).optional().describe('Pods to stop instead of the proposed ones') })
  .nullish();
const PodConfig = PodSpec.pick({ env: true, models: true });
const VolumeList = z.strictObject({ volumes: PodVolumes });
const LogQuery = z.strictObject({
  container: z.string().max(32).default(MAIN).describe('Name of a sidecar, or main for the program itself'),
});
const KeyInput = z
  .strictObject({
    name: z.string().trim().min(1).max(80).describe('Name shown in the dashboard'),
    scope: z.enum(['admin', 'app']).describe('Everything, or one app'),
    appId: z.uuid().nullable().default(null).describe('Needed for the scope app'),
  })
  .refine((k) => (k.scope === 'app') === (k.appId !== null), {
    path: ['appId'],
    message: 'app keys need an app, admin keys must not have one',
  });

export function adminRoutes(kiln: Kiln, keys: KeyService, guard: Guard, ports: PortManager): FastifyPluginAsync {
  const { templates, pods, volumes, apps, models, images, registries, coordinator, settings, audit } = kiln;

  /** Starts by hand: anything that would stop another pod comes back as a question. */
  async function startByHand(podId: string, appId: string | null, reply: FastifyReply) {
    const r = await coordinator.request({ podId, appId, origin: 'manual', policy: 'rule' });
    return answer(r, reply);
  }

  async function answer(r: OpenRequest, reply: FastifyReply) {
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

  /** The pod, if it has a container of that name. */
  async function podWith(id: string, container: string) {
    const pod = await pods.get(id);
    if (container !== MAIN && !pod.template.sidecars.some((c) => c.name === container))
      throw new PodkilnError('invalid_input', `There is no container "${container}"`, { name: container });
    return pod;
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
      app.get('/templates', { schema: { tags, summary: 'List templates', response: { 200: z.array(Template) } } }, () =>
        templates.list(),
      );
      app.post<{ Body: TemplateInput }>(
        '/templates',
        {
          schema: {
            tags,
            summary: 'Create a template',
            response: { 201: Template },
            errors: ['path_not_allowed'],
            body: TemplateInput,
          },
        },
        async (req, reply) => reply.code(201).send(await templates.create(req.body)),
      );
      app.post<{ Body: TemplateExport }>(
        '/templates/import',
        {
          schema: {
            tags,
            summary: 'Create a template from an exported file',
            response: { 201: Template },
            errors: ['path_not_allowed'],
            body: TemplateExport,
          },
        },
        async (req, reply) =>
          reply.code(201).send(await templates.create({ name: req.body.name, spec: req.body.spec })),
      );
      app.get<{ Params: Id }>(
        '/templates/:id',
        {
          schema: {
            tags,
            summary: 'Read a template',
            response: { 200: Template },
            errors: ['template_not_found'],
            params: Id,
          },
        },
        (req) => templates.get(req.params.id),
      );
      app.put<{ Params: Id; Body: TemplateInput }>(
        '/templates/:id',
        {
          schema: {
            tags,
            summary: 'Change a template; existing pods stay as they are',
            response: { 200: Template },
            errors: ['template_not_found', 'path_not_allowed'],
            params: Id,
            body: TemplateInput,
          },
        },
        (req) => templates.update(req.params.id, req.body),
      );
      app.delete<{ Params: Id }>(
        '/templates/:id',
        {
          schema: {
            tags,
            summary: 'Delete a template',
            response: { 204: Nothing },
            errors: ['template_not_found'],
            params: Id,
          },
        },
        async (req, reply) => {
          await templates.remove(req.params.id);
          return reply.code(204).send();
        },
      );
      app.get<{ Params: Id }>(
        '/templates/:id/export',
        {
          schema: {
            tags,
            summary: 'Export without secret values',
            response: { 200: TemplateExport },
            errors: ['template_not_found'],
            params: Id,
          },
        },
        (req) => templates.export(req.params.id),
      );
    }

    // Pods
    {
      const tags = ['pods'];
      app.get('/pods', { schema: { tags, summary: 'List pods', response: { 200: z.array(Pod) } } }, () => pods.list());
      app.post<{ Body: PodSpec }>(
        '/pods',
        {
          schema: {
            tags,
            summary: 'Create a pod from a template',
            response: { 201: Pod },
            errors: [
              'template_not_found',
              'app_not_found',
              'not_found',
              'volume_not_found',
              'path_taken',
              'path_not_allowed',
              'no_free_port',
            ],
            body: PodSpec,
          },
        },
        async (req, reply) => reply.code(201).send(await pods.create(req.body)),
      );
      app.get<{ Params: Id }>(
        '/pods/:id',
        { schema: { tags, summary: 'Read a pod', response: { 200: Pod }, errors: ['pod_not_found'], params: Id } },
        (req) => pods.get(req.params.id),
      );
      app.patch<{ Params: Id; Body: PodPatch }>(
        '/pods/:id',
        {
          schema: {
            tags,
            summary: 'Change name, protection, idle limits, memory or how it starts and opens; works while running',
            response: { 200: Pod },
            errors: ['pod_not_found'],
            params: Id,
            body: PodPatch,
          },
        },
        (req) => pods.update(req.params.id, req.body),
      );
      app.put<{ Params: Id; Body: z.infer<typeof PodConfig> }>(
        '/pods/:id/config',
        {
          schema: {
            tags,
            summary: 'Replace env values and models of a stopped pod',
            response: { 200: Pod },
            errors: ['pod_not_found', 'not_found', 'pod_running'],
            params: Id,
            body: PodConfig,
          },
        },
        (req) => pods.configure(req.params.id, req.body),
      );
      app.put<{ Params: Id; Body: z.infer<typeof VolumeList> }>(
        '/pods/:id/volumes',
        {
          schema: {
            tags,
            summary: 'Replace the volumes of a stopped pod',
            response: { 200: Pod },
            errors: ['pod_not_found', 'volume_not_found', 'pod_running', 'path_taken', 'path_not_allowed'],
            params: Id,
            body: VolumeList,
          },
        },
        (req) => pods.setVolumes(req.params.id, req.body.volumes),
      );
      app.delete<{ Params: Id }>(
        '/pods/:id',
        {
          schema: {
            tags,
            summary: 'Delete a stopped pod',
            response: { 204: Nothing },
            errors: ['pod_not_found', 'pod_running'],
            params: Id,
          },
        },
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
          schema: {
            tags,
            summary: 'Start a pod; answers 409 needs_confirmation when others have to stop',
            response: { 202: StartRequest },
            errors: START_ERRORS,
            params: Id,
          },
        },
        (req, reply) => startByHand(req.params.id, null, reply),
      );
      app.post<{ Params: Id }>(
        '/pods/:id/stop',
        { schema: { tags, summary: 'Stop a pod', response: { 200: Pod }, errors: ['pod_not_found'], params: Id } },
        async (req) => {
          await coordinator.stopPod(req.params.id, 'user');
          return pods.get(req.params.id);
        },
      );
      app.post<{ Params: Id }>(
        '/pods/:id/update-from-template',
        {
          schema: {
            tags,
            summary: 'Take over the current template',
            response: { 200: Pod },
            errors: [
              'pod_not_found',
              'template_not_found',
              'pod_running',
              'path_taken',
              'path_not_allowed',
              'no_free_port',
            ],
            params: Id,
          },
        },
        (req) => pods.updateFromTemplate(req.params.id),
      );
      app.get<{ Params: Id }>(
        '/pods/:id/stats',
        { schema: { tags, summary: 'CPU and system memory of a pod', response: { 200: PodStats }, params: Id } },
        (req) => kiln.runtime.stats(req.params.id),
      );
      app.post<{ Params: Id; Body: ExecInput }>(
        '/pods/:id/exec',
        {
          schema: {
            tags,
            summary: 'Run a command in a running pod and wait for its end',
            response: { 200: ExecResult },
            errors: ['pod_not_found', 'pod_asleep'],
            params: Id,
            body: ExecInput,
          },
        },
        async (req) => {
          const { command, container, timeoutSec } = req.body;
          const { id, name, state } = await podWith(req.params.id, container);
          if (state !== 'ready' && state !== 'starting')
            throw new PodkilnError('pod_asleep', 'The pod is not running', { id, state });
          // Without the command itself: it may hold a password, and this log is kept for a year.
          await audit.write({ actor: 'user', action: 'pod.exec', podId: id, podName: name, detail: { container } });
          const end = kiln.activity.begin(id);
          try {
            return await kiln.runtime.exec(id, { container, command, timeoutMs: timeoutSec * 1000 });
          } finally {
            end();
          }
        },
      );
      app.get<{ Params: Id; Querystring: z.infer<typeof LogQuery> }>(
        '/pods/:id/logs',
        {
          schema: {
            tags,
            summary: 'Follow the log (event stream)',
            stream: LogLine,
            errors: ['pod_not_found'],
            params: Id,
            querystring: LogQuery,
          },
        },
        async (req, reply) => {
          const { container } = req.query;
          await podWith(req.params.id, container);
          const stream = openStream(reply, () => guard.admin(req));
          try {
            for await (const line of kiln.runtime.logs(req.params.id, {
              container,
              tail: 500,
              follow: true,
              signal: stream.closed,
            })) {
              stream.send(line);
              await stream.taken();
            }
          } finally {
            stream.end();
          }
        },
      );
    }

    // Volumes
    {
      const tags = ['volumes'];
      app.get(
        '/volumes',
        { schema: { tags, summary: 'List volumes with their size and pods', response: { 200: z.array(Volume) } } },
        () => volumes.list(),
      );
      app.post<{ Body: VolumeInput }>(
        '/volumes',
        { schema: { tags, summary: 'Create a volume', response: { 201: Volume }, body: VolumeInput } },
        async (req, reply) => reply.code(201).send(await volumes.create(req.body)),
      );
      app.get<{ Params: Id }>(
        '/volumes/:id',
        {
          schema: {
            tags,
            summary: 'Read a volume',
            response: { 200: Volume },
            errors: ['volume_not_found'],
            params: Id,
          },
        },
        (req) => volumes.get(req.params.id),
      );
      app.put<{ Params: Id; Body: VolumeInput }>(
        '/volumes/:id',
        {
          schema: {
            tags,
            summary: 'Rename a volume; its folder stays the same',
            response: { 200: Volume },
            errors: ['volume_not_found'],
            params: Id,
            body: VolumeInput,
          },
        },
        (req) => volumes.rename(req.params.id, req.body),
      );
      app.delete<{ Params: Id }>(
        '/volumes/:id',
        {
          schema: {
            tags,
            summary: 'Delete a volume and all its files',
            response: { 204: Nothing },
            errors: ['volume_not_found', 'volume_in_use'],
            params: Id,
          },
        },
        async (req, reply) => {
          await volumes.remove(req.params.id);
          return reply.code(204).send();
        },
      );
    }

    // Apps
    {
      const tags = ['apps'];
      const Activate = z.strictObject({ podId: z.uuid().describe('One of the pods of the app') });
      app.get('/apps', { schema: { tags, summary: 'List apps', response: { 200: z.array(App) } } }, () => apps.list());
      app.post<{ Body: AppSpec }>(
        '/apps',
        {
          schema: {
            tags,
            summary: 'Create an app',
            response: { 201: App },
            errors: ['pod_not_allowed', 'conflict'],
            body: AppSpec,
          },
        },
        async (req, reply) => reply.code(201).send(await apps.create(req.body)),
      );
      app.get<{ Params: Id }>(
        '/apps/:id',
        { schema: { tags, summary: 'Read an app', response: { 200: App }, errors: ['app_not_found'], params: Id } },
        (req) => apps.get(req.params.id),
      );
      app.put<{ Params: Id; Body: AppSpec }>(
        '/apps/:id',
        {
          schema: {
            tags,
            summary: 'Change an app',
            response: { 200: App },
            errors: ['app_not_found', 'pod_not_allowed', 'conflict'],
            params: Id,
            body: AppSpec,
          },
        },
        (req) => apps.update(req.params.id, req.body),
      );
      app.delete<{ Params: Id }>(
        '/apps/:id',
        {
          schema: {
            tags,
            summary: 'Delete an app; its pods stay',
            response: { 204: Nothing },
            errors: ['app_not_found'],
            params: Id,
          },
        },
        async (req, reply) => {
          await apps.remove(req.params.id);
          return reply.code(204).send();
        },
      );
      app.post<{ Params: Id; Body: z.infer<typeof Activate> }>(
        '/apps/:id/activate',
        {
          schema: {
            tags,
            summary: 'Select and start a pod for the app',
            response: { 202: StartRequest },
            errors: ['app_not_found', 'pod_not_allowed', ...START_ERRORS],
            params: Id,
            body: Activate,
          },
        },
        (req, reply) => startByHand(req.body.podId, req.params.id, reply),
      );
      app.get<{ Params: Id }>(
        '/apps/:id/endpoint',
        {
          schema: {
            tags,
            summary: 'The secret address of the app',
            response: { 200: Endpoint },
            errors: ['app_not_found'],
            params: Id,
          },
        },
        async (req) => ({
          path: `/e/${await apps.endpointSecret(req.params.id)}`,
        }),
      );
      app.post<{ Params: Id }>(
        '/apps/:id/endpoint',
        {
          schema: {
            tags,
            summary: 'Replace the secret address; the old one stops working',
            response: { 200: Endpoint },
            errors: ['app_not_found'],
            params: Id,
          },
        },
        async (req) => ({ path: `/e/${await apps.rotateEndpoint(req.params.id)}` }),
      );
    }

    // Models
    {
      const tags = ['models'];
      const Address = z.strictObject({
        address: z
          .string()
          .trim()
          .min(1)
          .max(4000)
          .describe('Hugging Face repository, a file in it, or a direct link')
          .meta({ examples: ['owner/model'] }),
      });
      const Token = z.strictObject({
        token: z.string().trim().min(1).max(500).nullable().describe('Access token; null removes it'),
      });
      app.get(
        '/models',
        {
          schema: {
            tags,
            summary: 'Models, unfinished downloads and free disk space',
            response: { 200: ModelOverview },
          },
        },
        () => models.overview(),
      );
      app.post(
        '/models/scan',
        { schema: { tags, summary: 'Look for files added by hand', response: { 200: ModelOverview } } },
        async () => {
          await models.scan();
          return models.overview();
        },
      );
      app.post<{ Body: z.infer<typeof Address> }>(
        '/models/inspect',
        {
          schema: {
            tags,
            summary: 'List the models behind an address',
            response: { 200: z.array(RemoteModel) },
            errors: ['not_a_model', 'source_unreachable', 'source_forbidden', 'source_not_found'],
            body: Address,
          },
        },
        (req) => models.inspect(req.body.address),
      );
      app.delete<{ Params: Id }>(
        '/models/:id',
        {
          schema: {
            tags,
            summary: 'Delete the files of a model no pod uses',
            response: { 204: Nothing },
            errors: ['model_not_found', 'model_in_use'],
            params: Id,
          },
        },
        async (req, reply) => {
          await models.remove(req.params.id);
          return reply.code(204).send();
        },
      );
      app.post<{ Body: DownloadInput }>(
        '/downloads',
        {
          schema: {
            tags,
            summary: 'Download a model',
            response: { 202: Download },
            errors: ['model_exists', 'disk_full'],
            body: DownloadInput,
          },
        },
        async (req, reply) => reply.code(202).send(await models.download(req.body)),
      );
      app.post<{ Params: Id }>(
        '/downloads/:id/retry',
        {
          schema: {
            tags,
            summary: 'Continue a failed download',
            response: { 200: Download },
            errors: ['download_not_found'],
            params: Id,
          },
        },
        (req) => models.retry(req.params.id),
      );
      app.delete<{ Params: Id }>(
        '/downloads/:id',
        {
          schema: {
            tags,
            summary: 'Cancel a download and remove what is there',
            response: { 204: Nothing },
            errors: ['download_not_found'],
            params: Id,
          },
        },
        async (req, reply) => {
          await models.cancel(req.params.id);
          return reply.code(204).send();
        },
      );
      app.put<{ Body: z.infer<typeof Token> }>(
        '/models/token',
        {
          schema: {
            tags,
            summary: 'Hugging Face token for protected models; null removes it',
            response: { 204: Nothing },
            body: Token,
          },
        },
        async (req, reply) => {
          await models.setToken(req.body.token);
          return reply.code(204).send();
        },
      );
    }

    // Images
    {
      const tags = ['images'];
      const Image = z.strictObject({
        image: z
          .string()
          .min(1)
          .max(512)
          .describe('Name with its tag')
          .meta({ examples: ['my-tool:1'] }),
      });
      app.get('/images', { schema: { tags, summary: 'Images and builds', response: { 200: ImageOverview } } }, () =>
        images.overview(),
      );
      app.delete<{ Querystring: z.infer<typeof Image> }>(
        '/images',
        {
          schema: {
            tags,
            summary: 'Delete an image no pod and no template uses',
            response: { 204: Nothing },
            errors: ['image_not_found', 'image_in_use'],
            querystring: Image,
          },
        },
        async (req, reply) => {
          await images.remove(req.query.image);
          return reply.code(204).send();
        },
      );
      app.get<{ Params: Id }>(
        '/images/builds/:id/log',
        {
          schema: {
            tags,
            summary: 'Follow a build (event stream)',
            stream: LogLine,
            errors: ['build_not_found'],
            params: Id,
          },
        },
        async (req, reply) => {
          images.find(req.params.id);
          const stream = openStream(reply, () => guard.admin(req));
          try {
            for await (const line of images.log(req.params.id, stream.closed)) {
              stream.send(line);
              await stream.taken();
            }
          } finally {
            stream.end();
          }
        },
      );
      app.delete<{ Params: Id }>(
        '/images/builds/:id',
        {
          schema: {
            tags,
            summary: 'Cancel a build, or take a finished one off the list',
            response: { 204: Nothing },
            errors: ['build_not_found'],
            params: Id,
          },
        },
        async (req, reply) => {
          images.cancel(req.params.id);
          return reply.code(204).send();
        },
      );
      app.post<{ Body: GitBuildInput }>(
        '/images/builds',
        {
          schema: {
            tags,
            summary: 'Build an image from a Git repository',
            response: { 202: Build },
            body: GitBuildInput,
          },
        },
        async (req, reply) => reply.code(202).send(await images.build(req.body, req.body.git)),
      );
      // Files of many gigabytes go straight on to Docker, whatever type the client calls them.
      await app.register(async (app) => {
        app.removeAllContentTypeParsers();
        app.addContentTypeParser('*', (_req, payload, done) => done(null, payload));
        app.post<{ Body: Readable | undefined }>(
          '/images/import',
          {
            schema: {
              tags,
              summary: 'Load images from a file',
              upload: 'Archive made by docker save, also compressed',
              response: { 201: Imported },
              errors: ['not_an_image'],
            },
          },
          async (req, reply) => {
            if (!req.body) throw new PodkilnError('not_an_image', 'Send the file as the body');
            return reply.code(201).send(await images.import(req.body));
          },
        );
        app.post<{ Querystring: BuildInput; Body: Readable | undefined }>(
          '/images/builds/files',
          {
            schema: {
              tags,
              summary: 'Build an image from files you send',
              upload: 'Archive (tar, also compressed) with the Dockerfile and its files',
              response: { 202: Build },
              querystring: BuildInput,
            },
          },
          async (req, reply) => {
            if (!req.body) throw new PodkilnError('invalid_input', 'Send the archive as the body');
            return reply.code(202).send(await images.build(req.query, req.body));
          },
        );
      });
    }

    // Registries
    {
      const tags = ['registries'];
      const errors: ErrorCode[] = ['conflict', 'registry_refused', 'source_unreachable'];
      app.get(
        '/registries',
        { schema: { tags, summary: 'List sign-ins for registries', response: { 200: z.array(Registry) } } },
        () => registries.list(),
      );
      app.post<{ Body: RegistryInput }>(
        '/registries',
        {
          schema: {
            tags,
            summary: 'Sign in to a registry for private images',
            response: { 201: Registry },
            errors,
            body: RegistryInput,
          },
        },
        async (req, reply) => reply.code(201).send(await registries.create(req.body)),
      );
      app.put<{ Params: Id; Body: RegistryInput }>(
        '/registries/:id',
        {
          schema: {
            tags,
            summary: 'Change the sign-in for a registry',
            response: { 200: Registry },
            errors: ['registry_not_found', ...errors],
            params: Id,
            body: RegistryInput,
          },
        },
        (req) => registries.update(req.params.id, req.body),
      );
      app.delete<{ Params: Id }>(
        '/registries/:id',
        {
          schema: {
            tags,
            summary: 'Sign out of a registry; its images stay',
            response: { 204: Nothing },
            errors: ['registry_not_found'],
            params: Id,
          },
        },
        async (req, reply) => {
          await registries.remove(req.params.id);
          return reply.code(204).send();
        },
      );
    }

    // Start requests
    {
      const tags = ['requests'];
      app.get(
        '/requests',
        { schema: { tags, summary: 'Requests that are still open', response: { 200: z.array(StartRequest) } } },
        async () => coordinator.listOpen(),
      );
      app.get<{ Params: Id }>(
        '/requests/:id',
        {
          schema: {
            tags,
            summary: 'Read a request',
            response: { 200: StartRequest },
            errors: ['request_not_found'],
            params: Id,
          },
        },
        (req) => coordinator.get(req.params.id),
      );
      app.post<{ Params: Id; Body: z.infer<typeof Confirm> }>(
        '/requests/:id/confirm',
        {
          schema: {
            tags,
            summary: 'Agree to stop the proposed pods, or the ones you name',
            response: { 202: StartRequest },
            errors: ['request_not_found', 'conflict', ...START_ERRORS],
            params: Id,
            body: Confirm,
          },
        },
        async (req, reply) => answer(await coordinator.confirm(req.params.id, req.body?.stop), reply),
      );
      app.post<{ Params: Id }>(
        '/requests/:id/cancel',
        {
          schema: {
            tags,
            summary: 'Cancel a request',
            response: { 200: StartRequest },
            errors: ['request_not_found'],
            params: Id,
          },
        },
        async (req) => {
          await coordinator.cancel(req.params.id);
          return coordinator.get(req.params.id);
        },
      );
    }

    // Keys
    {
      const tags = ['keys'];
      app.get('/keys', { schema: { tags, summary: 'List API keys', response: { 200: z.array(Key) } } }, () =>
        keys.list(),
      );
      app.post<{ Body: z.infer<typeof KeyInput> }>(
        '/keys',
        {
          schema: {
            tags,
            summary: 'Create an API key; it is shown only once',
            response: { 201: NewKey },
            errors: ['app_not_found'],
            body: KeyInput,
          },
        },
        async (req, reply) => {
          if (req.body.appId) await apps.get(req.body.appId);
          return reply.code(201).send(await keys.create(req.body));
        },
      );
      app.delete<{ Params: Id }>(
        '/keys/:id',
        {
          schema: { tags, summary: 'Delete an API key', response: { 204: Nothing }, errors: ['not_found'], params: Id },
        },
        async (req, reply) => {
          await keys.remove(req.params.id);
          return reply.code(204).send();
        },
      );
    }

    // Machine
    {
      const tags = ['machine'];
      const Range = z.strictObject({ range: z.enum(['1h', '24h', '30d']).default('24h').describe('Period') });
      const Page = z.strictObject({
        limit: z.coerce.number().int().min(1).max(500).default(100).describe('Number of entries'),
        before: z.coerce.number().int().optional().describe('Only entries before this number'),
      });
      app.get(
        '/host',
        { schema: { tags, summary: 'Current load and memory', response: { 200: Host }, errors: ['gpu_not_found'] } },
        async () => {
          const memory = await coordinator.memory();
          const pods = memory.pods.map(async (p) => {
            const busy = p.state === 'ready' && (await coordinator.isBusy(p.podId));
            return { ...p, busy, idleSec: busy ? 0 : Math.min(kiln.activity.idleSec(p.podId), 1e9) };
          });
          return {
            version: pkg.version,
            sample: kiln.latest() ?? (await kiln.probe.read()),
            memory: { ...memory, pods: await Promise.all(pods) },
          };
        },
      );
      app.get<{ Querystring: z.infer<typeof Range> }>(
        '/metrics',
        { schema: { tags, summary: 'History', response: { 200: z.array(MetricPoint) }, querystring: Range } },
        (req) => kiln.history.query(req.query.range),
      );
      app.get<{ Querystring: z.infer<typeof Page> }>(
        '/audit',
        {
          schema: {
            tags,
            summary: 'Who started or stopped what',
            response: { 200: z.array(AuditEntry) },
            querystring: Page,
          },
        },
        (req) => audit.list(req.query.limit, req.query.before),
      );
      app.get('/settings', { schema: { tags, summary: 'Read settings', response: { 200: Settings } } }, () =>
        settings.get(),
      );
      app.put<{ Body: Settings }>(
        '/settings',
        { schema: { tags, summary: 'Change settings', response: { 200: Settings }, body: Settings } },
        (req) => settings.set(req.body),
      );
      app.get(
        '/events',
        { schema: { tags, summary: 'Everything that happens (event stream)', stream: Event } },
        async (req, reply) => {
          const stream = openStream(reply, () => guard.admin(req));
          onAbort(stream.closed, kiln.events.subscribe(stream.send));
        },
      );
    }
  };
}
