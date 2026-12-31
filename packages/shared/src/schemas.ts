import { z } from 'zod';

export const Policy = z.enum(['rule', 'ask', 'replace']);
export type Policy = z.infer<typeof Policy>;

export const PodState = z.enum(['stopped', 'queued', 'starting', 'ready', 'stopping', 'error']);
export type PodState = z.infer<typeof PodState>;

export const ModelRole = z.enum(['text', 'image', 'vae', 'mmproj', 'other']);
export type ModelRole = z.infer<typeof ModelRole>;

/** Descriptions appear in the API documentation; their German versions are in the web package. */
export const EnvVar = z.strictObject({
  name: z
    .string()
    .regex(/^[A-Za-z_][A-Za-z0-9_]*$/)
    .describe('Name of the variable'),
  value: z.string().optional().describe('Leave it out for a secret to keep the stored value'),
  kind: z
    .enum(['plain', 'secret', 'placeholder'])
    .describe('Text, a secret that is stored encrypted, or text with placeholders'),
});
export type EnvVar = z.infer<typeof EnvVar>;

/** A tag or digest is required, so a pod never changes under your feet without a visible edit. */
const IMAGE = /^(?:[\w.-]+(?::\d+)?\/)?[\w./-]+?(?::[\w][\w.-]*(?:@sha256:[a-f0-9]{64})?|@sha256:[a-f0-9]{64})$/;
export const ImageRef = z
  .string()
  .max(512)
  // The second check keeps a registry port from passing as a tag.
  .refine((ref) => IMAGE.test(ref) && ref.slice(ref.lastIndexOf('/') + 1).includes(':'), 'needs a tag or digest');

export const PortSpec = z.strictObject({
  container: z
    .number()
    .int()
    .min(1)
    .max(65535)
    .describe('Port on which the program listens in the container')
    .meta({ examples: [5001] }),
  web: z.boolean().default(false).describe('Whether it has a web page; the pod then gets its own port'),
});

export const VolumeSpec = z.strictObject({
  host: z.string().min(1).describe('Folder on the server. Relative paths are below the data folder.'),
  container: z.string().startsWith('/').describe('Where the folder appears in the container'),
  readOnly: z.boolean().default(false).describe('Whether the pod may only read'),
});

export const GpuProfile = z.enum(['none', 'amd-vulkan', 'amd-rocm', 'nvidia']);
export type GpuProfile = z.infer<typeof GpuProfile>;

export const AdapterName = z.enum(['generic', 'koboldcpp', 'comfyui']);
export type AdapterName = z.infer<typeof AdapterName>;

const Command = z
  .array(z.string())
  .optional()
  .describe('Replaces the command of the image, one entry per argument. Placeholders work.');
const Env = z
  .array(EnvVar)
  .default([])
  .refine((env) => new Set(env.map((e) => e.name)).size === env.length, 'env names must be unique')
  .describe('Variables of the program');

/** How the container of the program itself is called next to its sidecars. */
export const MAIN = 'main';
const ContainerName = z
  .string()
  .regex(/^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/)
  .refine((name) => name !== MAIN, 'this name belongs to the program itself');

/** Another container of the same pod, such as a database. */
export const SidecarSpec = z.strictObject({
  name: ContainerName.describe('Name of the container').meta({ examples: ['db'] }),
  image: ImageRef.describe('Container image with a tag or digest').meta({ examples: ['ghcr.io/name/tool:1.2'] }),
  command: Command,
  env: Env,
  volumes: z.array(VolumeSpec).default([]).describe('Folders of the server the container may use'),
  gpu: GpuProfile.default('none').describe('Access to the GPU'),
  port: z
    .number()
    .int()
    .min(1)
    .max(65535)
    .optional()
    .describe('Port that has to be open before the program starts. All containers of a pod share 127.0.0.1.')
    .meta({ examples: [5432] }),
  healthPath: z.string().startsWith('/').optional().describe('Path that has to answer there; needs the port'),
});
export type SidecarSpec = z.infer<typeof SidecarSpec>;
export type VolumeSpec = z.infer<typeof VolumeSpec>;

const Sidecars = z
  .array(SidecarSpec)
  .max(8)
  .default([])
  .refine((list) => new Set(list.map((c) => c.name)).size === list.length, 'container names must be unique')
  .refine((list) => list.every((c) => !c.healthPath || c.port), 'a health path needs a port')
  .describe('More containers that run next to the program. They start first, in this order.');

export const TemplateSpec = z.strictObject({
  image: ImageRef.describe('Container image with a tag or digest').meta({ examples: ['ghcr.io/name/tool:1.2'] }),
  icon: z.string().max(40).optional().describe('message, image, video, audio, code or box'),
  description: z.string().max(500).optional().describe('A note for people'),
  command: Command,
  env: Env,
  ports: z.array(PortSpec).min(1).max(8).describe('Apps are connected to the first one'),
  volumes: z.array(VolumeSpec).default([]).describe('Folders of the server the pod may use'),
  gpu: GpuProfile.default('none').describe('Access to the GPU'),
  adapter: AdapterName.default('generic').describe('Program in the image, so Podkiln knows when it is ready and works'),
  modelRoles: z.array(ModelRole).default([]).describe('Kinds of models a pod may choose'),
  memoryMB: z.number().int().min(0).default(0).describe('Memory needed on top of the models'),
  healthPath: z.string().startsWith('/').optional().describe('Path that answers once the program is ready'),
  startTimeoutSec: z.number().int().min(5).max(7200).default(600).describe('A start fails after this time'),
  graceSec: z.number().int().min(0).max(300).default(15).describe('Time to shut down before the container is killed'),
  busyCpuPct: z
    .number()
    .min(0.1)
    .max(100)
    .optional()
    .describe('The pod counts as working from this share of all processors on, also without a request')
    .meta({ examples: [2] }),
  sidecars: Sidecars,
});
export type TemplateSpec = z.infer<typeof TemplateSpec>;

const Name = z.string().trim().min(1).max(80).describe('Name shown in the dashboard');

export const TemplateInput = z.strictObject({ name: Name, spec: TemplateSpec.describe('How the program runs') });
export type TemplateInput = z.infer<typeof TemplateInput>;

export const TemplateExport = z.strictObject({
  podkiln: z.literal(1).describe('Version of the file format'),
  name: Name,
  spec: TemplateSpec.describe('How the program runs'),
});
export type TemplateExport = z.infer<typeof TemplateExport>;

export function exportTemplate(name: string, spec: TemplateSpec): TemplateExport {
  const bare = (env: EnvVar[]) => env.map((e) => (e.kind === 'secret' ? { name: e.name, kind: e.kind } : e));
  const sidecars = spec.sidecars.map((c) => ({ ...c, env: bare(c.env) }));
  return { podkiln: 1, name, spec: { ...spec, env: bare(spec.env), sidecars } };
}

export const VolumeInput = z.strictObject({ name: Name });
export type VolumeInput = z.infer<typeof VolumeInput>;

/** `/data/` and `/data` are the same place. */
export const mountPath = (path: string) => path.replace(/\/+$/, '');
/** Not the root of the container, no way back up, and none of the folders the system itself provides. */
const MOUNT = /^(?!\/(?:proc|sys|dev)(?:\/|$))(?:\/(?!\.{1,2}(?:\/|$))[^/:\0]+)+\/?$/;
export const PodVolume = z.strictObject({
  volumeId: z.uuid().describe('Id of the volume'),
  container: z
    .string()
    .max(500)
    .regex(MOUNT)
    .describe('Where the volume appears in the container. It replaces a folder of the template at the same place.')
    .meta({ examples: ['/data'] }),
  readOnly: z.boolean().default(false).describe('Whether the pod may only read'),
  sidecar: z
    .string()
    .max(32)
    .nullable()
    .default(null)
    .describe('Name of the sidecar that gets the volume; null means the program itself'),
});
export type PodVolume = z.infer<typeof PodVolume>;
export const PodVolumes = z
  .array(PodVolume)
  .max(32)
  .refine(
    (list) => new Set(list.map((v) => `${v.sidecar ?? ''}:${mountPath(v.container)}`)).size === list.length,
    'paths must be unique',
  )
  .describe('Volumes the pod uses');

const Protected = z.boolean().describe('Apps can never stop a protected pod');
const IdleLimit = z.number().int().min(0).max(604_800).describe('Unused for this long, others may take its memory');
const IdleStop = z
  .number()
  .int()
  .min(60)
  .max(604_800)
  .nullable()
  .describe('Unused for this long, it stops on its own; null means never');
const AutoStart = z.boolean().describe('After a restart of the server, the pod starts again if it was running before');
const WakeOnVisit = z.boolean().describe('Whether opening its web page starts the pod');
const OpenAccess = z
  .boolean()
  .describe('Whether its web page opens without signing in to Podkiln. Everyone who reaches the port can use it.');
const ManualMB = z.number().int().min(1).nullable().describe('Memory set by hand; null means automatic');

/** What a user sets on a pod. The template is copied, so later template edits do not change it. */
export const PodSpec = z.strictObject({
  name: Name,
  templateId: z.uuid().describe('Template the pod is made from'),
  env: z.array(EnvVar).default([]).describe('Replaces or extends the variables of the template'),
  models: z
    .array(
      z.strictObject({
        modelId: z.uuid().describe('Id of the model'),
        role: ModelRole.describe('What the model is used for'),
      }),
    )
    .default([])
    .describe('Models the pod loads'),
  volumes: PodVolumes.default([]),
  protected: Protected.default(false),
  idleLimitSec: IdleLimit.default(600),
  idleStopSec: IdleStop.default(null),
  manualMB: ManualMB.default(null),
  autoStart: AutoStart.default(false),
  wakeOnVisit: WakeOnVisit.default(true),
  openAccess: OpenAccess.default(false),
  appId: z.uuid().optional().describe('Adds the new pod to the list of this app'),
});
export type PodSpec = z.infer<typeof PodSpec>;

/** Settings that may change while a pod runs. Missing fields stay as they are. */
export const PodPatch = z.strictObject({
  name: Name.optional(),
  protected: Protected.optional(),
  idleLimitSec: IdleLimit.optional(),
  idleStopSec: IdleStop.optional(),
  manualMB: ManualMB.optional(),
  autoStart: AutoStart.optional(),
  wakeOnVisit: WakeOnVisit.optional(),
  openAccess: OpenAccess.optional(),
});
export type PodPatch = z.infer<typeof PodPatch>;

/** A command as a list, so nothing is interpreted on the way. */
export const ExecInput = z.strictObject({
  command: z
    .array(z.string().max(100_000))
    .min(1)
    .max(200)
    .describe('Program and arguments. For pipes and variables, use a shell: ["/bin/sh", "-c", "..."].')
    .meta({ examples: [['ls', '-la', '/']] }),
  container: z.string().max(32).default(MAIN).describe('Name of a sidecar, or main for the program itself'),
  timeoutSec: z.number().int().min(1).max(600).default(60).describe('How long to wait for the end'),
});
export type ExecInput = z.infer<typeof ExecInput>;

/** `docker.io` stands for Docker Hub, whatever name somebody knows it by. */
export const DOCKER_HUB = 'docker.io';
const HUB_NAMES = ['docker.io', 'index.docker.io', 'registry-1.docker.io', 'hub.docker.com', 'registry.hub.docker.com'];
export const registryHost = (host: string) => (HUB_NAMES.includes(host) ? DOCKER_HUB : host);

/** The first part is only a host if it looks like one, just as Docker sees it. */
function splitImage(image: string): { host: string; path: string } {
  const [first = '', ...rest] = image.split('/');
  const isHost = rest.length > 0 && (/[.:]/.test(first) || first === 'localhost');
  return isHost ? { host: registryHost(first.toLowerCase()), path: rest.join('/') } : { host: DOCKER_HUB, path: image };
}

/** The registry an image comes from. */
export const registryOf = (image: string) => splitImage(image).host;

/** The name Docker lists an image under, however it was written: `docker.io/library/redis:8` is `redis:8`. */
export function listedImage(image: string): string {
  const { host, path } = splitImage(image);
  // With a tag and a digest, the list shows the tag.
  const name = path.replace(/(:[\w.-]+)@sha256:[a-f0-9]{64}$/, '$1');
  return host === DOCKER_HUB ? name.replace(/^library\/(?=[^/]+$)/, '') : `${host}/${name}`;
}

export const RegistryInput = z.strictObject({
  host: z
    .string()
    .trim()
    .toLowerCase()
    .max(255)
    .regex(/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?(?::\d{1,5})?$/)
    .transform(registryHost)
    .describe('Host name of the registry, as at the start of its images; docker.io for Docker Hub')
    .meta({ examples: ['ghcr.io'] }),
  username: z.string().trim().min(1).max(255).describe('User name'),
  password: z
    .string()
    .min(1)
    .max(20_000)
    .optional()
    .describe('Password or access token. Leave it out to keep the stored one.'),
});
export type RegistryInput = z.infer<typeof RegistryInput>;

export const BuildInput = z.strictObject({
  image: ImageRef.describe('Name with a tag the image gets').meta({ examples: ['my-tool:1'] }),
  dockerfile: z
    .string()
    .trim()
    .min(1)
    .max(500)
    .default('Dockerfile')
    .describe('Path of the Dockerfile inside the repository or archive'),
});
export type BuildInput = z.infer<typeof BuildInput>;
/** The address goes into the body: it may hold a token, and addresses of requests end up in logs. */
export const GitBuildInput = BuildInput.extend({
  git: z
    .string()
    .trim()
    .max(2000)
    // A second @, or one after a slash, belongs to a password. Written like that, nobody could tell where it ends.
    .regex(/^https?:\/\/(?:[^\s/@#]+@)?[^\s@#]+(?:#\S*)?$/)
    .refine(URL.canParse)
    .describe('Git repository to build from, optionally with #branch or #branch:folder')
    .meta({ examples: ['https://github.com/name/tool.git#main'] }),
});
export type GitBuildInput = z.infer<typeof GitBuildInput>;
export type BuildState = 'running' | 'done' | 'failed' | 'cancelled';

export const AppSpec = z.strictObject({
  name: Name,
  slug: z
    .string()
    .regex(/^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/)
    .describe('Short name used by the control API')
    .meta({ examples: ['storyteller'] }),
  policy: Policy.nullable().default(null).describe('What to do when memory is short; null uses the settings'),
  wakeOnRequest: z.boolean().default(true).describe('Whether a request to its address starts the pod'),
  podIds: z.array(z.uuid()).default([]).describe('Pods the app may use'),
  defaultPodId: z.uuid().nullable().default(null).describe('Pod the app begins with'),
});
export type AppSpec = z.infer<typeof AppSpec>;

export const Settings = z.strictObject({
  policy: Policy.default('rule').describe('Rule for apps without their own'),
  reserveMB: z.number().int().min(0).default(8192).describe('Memory pods never get'),
  holdSec: z.number().int().min(1).max(3600).default(240).describe('How long a request to an app waits for its pod'),
  askExpirySec: z.number().int().min(10).max(86_400).default(300).describe('A question expires after this time'),
  apiExpirySec: z
    .number()
    .int()
    .min(10)
    .max(86_400)
    .default(900)
    .describe('A start by API or by hand expires after this time'),
  webhookUrl: z
    .url({ protocol: /^https?$/ })
    .nullable()
    .default(null)
    .describe('Address that is told when Podkiln asks'),
});
export type Settings = z.infer<typeof Settings>;
