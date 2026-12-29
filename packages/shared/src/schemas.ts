import { z } from 'zod';

export const Policy = z.enum(['rule', 'ask', 'replace']);
export type Policy = z.infer<typeof Policy>;

export const PodState = z.enum(['stopped', 'queued', 'starting', 'ready', 'stopping', 'error']);
export type PodState = z.infer<typeof PodState>;

export const ModelRole = z.enum(['text', 'image', 'vae', 'mmproj', 'other']);
export type ModelRole = z.infer<typeof ModelRole>;

export const EnvVar = z.strictObject({
  name: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/),
  value: z.string().optional(),
  kind: z.enum(['plain', 'secret', 'placeholder']),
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
  container: z.number().int().min(1).max(65535),
  /** Offers an "Open" button on its own port. */
  web: z.boolean().default(false),
});

export const VolumeSpec = z.strictObject({
  /** Relative paths are below the Podkiln data folder. */
  host: z.string().min(1),
  container: z.string().startsWith('/'),
  readOnly: z.boolean().default(false),
});

export const GpuProfile = z.enum(['none', 'amd-vulkan', 'amd-rocm', 'nvidia']);
export type GpuProfile = z.infer<typeof GpuProfile>;

export const AdapterName = z.enum(['generic', 'koboldcpp', 'comfyui']);
export type AdapterName = z.infer<typeof AdapterName>;

export const TemplateSpec = z.strictObject({
  image: ImageRef,
  icon: z.string().max(40).optional(),
  description: z.string().max(500).optional(),
  command: z.array(z.string()).optional(),
  env: z
    .array(EnvVar)
    .default([])
    .refine((env) => new Set(env.map((e) => e.name)).size === env.length, 'env names must be unique'),
  /** The first port is the one apps are connected to. */
  ports: z.array(PortSpec).min(1).max(8),
  volumes: z.array(VolumeSpec).default([]),
  gpu: GpuProfile.default('none'),
  adapter: AdapterName.default('generic'),
  /** Models the template can load. */
  modelRoles: z.array(ModelRole).default([]),
  /** Memory needed on top of the models. */
  memoryMB: z.number().int().min(0).default(0),
  healthPath: z.string().startsWith('/').optional(),
  startTimeoutSec: z.number().int().min(5).max(7200).default(600),
  graceSec: z.number().int().min(0).max(300).default(15),
});
export type TemplateSpec = z.infer<typeof TemplateSpec>;

const Name = z.string().trim().min(1).max(80);

export const TemplateInput = z.strictObject({ name: Name, spec: TemplateSpec });
export type TemplateInput = z.infer<typeof TemplateInput>;

export const TemplateExport = z.strictObject({ podkiln: z.literal(1), name: Name, spec: TemplateSpec });
export type TemplateExport = z.infer<typeof TemplateExport>;

export function exportTemplate(name: string, spec: TemplateSpec): TemplateExport {
  const env = spec.env.map((e) => (e.kind === 'secret' ? { name: e.name, kind: e.kind } : e));
  return { podkiln: 1, name, spec: { ...spec, env } };
}

const IdleLimit = z.number().int().min(0).max(604_800);
const IdleStop = z.number().int().min(60).max(604_800).nullable();
const ManualMB = z.number().int().min(1).nullable();

/** What a user sets on a pod. The template is copied, so later template edits do not change it. */
export const PodSpec = z.strictObject({
  name: Name,
  templateId: z.uuid(),
  env: z.array(EnvVar).default([]),
  models: z.array(z.strictObject({ modelId: z.uuid(), role: ModelRole })).default([]),
  protected: z.boolean().default(false),
  idleLimitSec: IdleLimit.default(600),
  idleStopSec: IdleStop.default(null),
  manualMB: ManualMB.default(null),
  /** Adds the new pod to the list of this app. */
  appId: z.uuid().optional(),
});
export type PodSpec = z.infer<typeof PodSpec>;

/** Settings that may change while a pod runs. Missing fields stay as they are. */
export const PodPatch = z.strictObject({
  name: Name.optional(),
  protected: z.boolean().optional(),
  idleLimitSec: IdleLimit.optional(),
  idleStopSec: IdleStop.optional(),
  manualMB: ManualMB.optional(),
});
export type PodPatch = z.infer<typeof PodPatch>;

export const AppSpec = z.strictObject({
  name: Name,
  slug: z.string().regex(/^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/),
  policy: Policy.nullable().default(null),
  wakeOnRequest: z.boolean().default(true),
  podIds: z.array(z.uuid()).default([]),
  defaultPodId: z.uuid().nullable().default(null),
});
export type AppSpec = z.infer<typeof AppSpec>;

export const Settings = z.strictObject({
  policy: Policy.default('rule'),
  reserveMB: z.number().int().min(0).default(8192),
  holdSec: z.number().int().min(1).max(3600).default(240),
  askExpirySec: z.number().int().min(10).max(86_400).default(300),
  apiExpirySec: z.number().int().min(10).max(86_400).default(900),
  webhookUrl: z
    .url({ protocol: /^https?$/ })
    .nullable()
    .default(null),
});
export type Settings = z.infer<typeof Settings>;
