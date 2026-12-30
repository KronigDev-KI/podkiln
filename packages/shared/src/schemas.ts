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

export const TemplateSpec = z.strictObject({
  image: ImageRef.describe('Container image with a tag or digest').meta({ examples: ['ghcr.io/name/tool:1.2'] }),
  icon: z.string().max(40).optional().describe('message, image, video, audio, code or box'),
  description: z.string().max(500).optional().describe('A note for people'),
  command: z
    .array(z.string())
    .optional()
    .describe('Replaces the command of the image, one entry per argument. Placeholders work.'),
  env: z
    .array(EnvVar)
    .default([])
    .refine((env) => new Set(env.map((e) => e.name)).size === env.length, 'env names must be unique')
    .describe('Variables of the program'),
  ports: z.array(PortSpec).min(1).max(8).describe('Apps are connected to the first one'),
  volumes: z.array(VolumeSpec).default([]).describe('Folders of the server the pod may use'),
  gpu: GpuProfile.default('none').describe('Access to the GPU'),
  adapter: AdapterName.default('generic').describe('Program in the image, so Podkiln knows when it is ready and works'),
  modelRoles: z.array(ModelRole).default([]).describe('Kinds of models a pod may choose'),
  memoryMB: z.number().int().min(0).default(0).describe('Memory needed on top of the models'),
  healthPath: z.string().startsWith('/').optional().describe('Path that answers once the program is ready'),
  startTimeoutSec: z.number().int().min(5).max(7200).default(600).describe('A start fails after this time'),
  graceSec: z.number().int().min(0).max(300).default(15).describe('Time to shut down before the container is killed'),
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
  const env = spec.env.map((e) => (e.kind === 'secret' ? { name: e.name, kind: e.kind } : e));
  return { podkiln: 1, name, spec: { ...spec, env } };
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
});
export type PodVolume = z.infer<typeof PodVolume>;
export const PodVolumes = z
  .array(PodVolume)
  .max(32)
  .refine((list) => new Set(list.map((v) => mountPath(v.container))).size === list.length, 'paths must be unique')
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
});
export type PodPatch = z.infer<typeof PodPatch>;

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
