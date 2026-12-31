import {
  AdapterName,
  AppSpec,
  EnvVar,
  ERROR_STATUS,
  type ErrorCode,
  ModelRole,
  type PodkilnEvent,
  PodState,
  PodVolume,
  Policy,
  RemoteFile,
  SidecarSpec,
  TemplateSpec,
  VolumeSpec,
} from '@podkiln/shared';
import { z } from 'zod';

/**
 * What the API answers. This is documentation, but not only: the tests compare
 * every answer with it, so it cannot drift away from what is really sent.
 */
const id = z.uuid().describe('Id');
const at = z.iso.datetime();
const createdAt = at.describe('Time of creation');
const updatedAt = at.describe('Time of the last change');
const name = z.string().describe('Name');
const mb = z.number();
const Code = z.enum(Object.keys(ERROR_STATUS) as [ErrorCode, ...ErrorCode[]]);

export const Nothing = z.null();

const MaskedEnvVar = EnvVar.extend({
  set: z.boolean().optional().describe('Only for secrets: whether a value is stored. The value itself is never sent.'),
});

const maskedEnv = z.array(MaskedEnvVar).describe('Variables of the program');
const sidecars = z
  .array(SidecarSpec.extend({ env: maskedEnv }))
  .describe('More containers that run next to the program');

export const Template = z.strictObject({
  id,
  name,
  spec: TemplateSpec.extend({ env: maskedEnv, sidecars }).describe('How the program runs'),
  createdAt,
  updatedAt,
});

export const Pod = z.strictObject({
  id,
  name,
  templateId: z.uuid().nullable().describe('Template it was made from; null once that is deleted'),
  state: PodState.describe('State of the pod'),
  error: z.string().nullable().describe('Error code of the last failed start'),
  containerId: z.string().nullable().describe('Id of the container while it runs'),
  address: z.string().nullable().describe('Address inside the pod network'),
  port: z.number().int().nullable().describe('Its own port, if it has a web page'),
  protected: z.boolean().describe('Apps can never stop a protected pod'),
  idleLimitSec: z.number().int().describe('Unused for this long, others may take its memory'),
  idleStopSec: z.number().int().nullable().describe('Unused for this long, it stops on its own; null means never'),
  manualMB: mb.nullable().describe('Memory set by hand; null means automatic'),
  autoStart: z.boolean().describe('After a restart of the server, the pod starts again if it was running before'),
  wakeOnVisit: z.boolean().describe('Whether opening its web page starts the pod'),
  openAccess: z
    .boolean()
    .describe('Whether its web page opens without signing in to Podkiln. Everyone who reaches the port can use it.'),
  measuredPeakMB: mb.nullable().describe('Highest use that was measured'),
  estimateMB: mb.describe('Estimate from the template and the models'),
  startedAt: at.nullable().describe('When it was last ready'),
  createdAt,
  updatedAt,
  need: z
    .strictObject({
      mb: mb.describe('Memory it is planned with'),
      source: z.enum(['manual', 'measured', 'estimate']).describe('Where the value comes from'),
    })
    .describe('Memory needed'),
  image: z.string().describe('Container image'),
  icon: z.string().nullable().describe('Icon in the dashboard'),
  adapter: AdapterName.describe('Program in the image'),
  env: z.array(MaskedEnvVar).describe('Its own variables'),
  template: z
    .strictObject({
      env: maskedEnv,
      modelRoles: z.array(ModelRole).describe('Kinds of models a pod may choose'),
      memoryMB: mb.describe('Memory needed on top of the models'),
      volumes: z.array(VolumeSpec).describe('Folders of the server the pod may use'),
      sidecars,
    })
    .describe('What it took over from its template'),
  models: z
    .array(z.strictObject({ id, role: ModelRole.describe('What the model is used for'), name }))
    .describe('Models the pod loads'),
  volumes: z.array(PodVolume.extend({ name })).describe('Volumes the pod uses'),
});

export const Volume = z.strictObject({
  id,
  name,
  path: z.string().describe('Folder below the data folder of the server'),
  sizeBytes: z.number().int().nullable().describe('Size of its files; null if it could not be measured'),
  pods: z.array(z.strictObject({ id, name })).describe('Pods that use it'),
  createdAt,
  updatedAt,
});

export const PodStats = z.strictObject({
  cpuPct: z.number().describe('Share of all processors in percent'),
  memMB: mb.describe('System memory in use'),
});

export const ExecResult = z.strictObject({
  exitCode: z
    .number()
    .int()
    .nullable()
    .describe('Exit code; null if the command was still running when the time was up'),
  output: z.string().describe('What it wrote, errors included'),
  truncated: z.boolean().describe('Whether there was more output than fits'),
});

const usedBy = z.array(z.strictObject({ id, name }));
export const Build = z.strictObject({
  id,
  image: z.string().describe('Name the image gets'),
  source: z.string().nullable().describe('Git repository; null for files that were sent'),
  state: z.enum(['running', 'done', 'failed', 'cancelled']).describe('State of the build'),
  error: z.string().nullable().describe('Reason if it failed'),
  startedAt: at.describe('When it began'),
  endedAt: at.nullable().describe('When it ended'),
});
export const ImageOverview = z.strictObject({
  images: z
    .array(
      z.strictObject({
        id: z.string().describe('Digest of the image'),
        name: z.string().describe('Name with its tag'),
        sizeBytes: z.number().describe('Size on the disk. Images can share parts of it.'),
        createdAt: at.describe('When the image was built'),
        pods: usedBy.describe('Pods that use it'),
        templates: usedBy.describe('Templates that use it'),
      }),
    )
    .describe('Images on the server'),
  builds: z.array(Build).describe('Running and recent builds, the newest first'),
});
export const Imported = z.strictObject({ images: z.array(z.string()).describe('Names of the images in the file') });

export const Registry = z.strictObject({
  id,
  host: z.string().describe('Host name of the registry; docker.io for Docker Hub'),
  username: z.string().describe('User name'),
  createdAt,
  updatedAt,
});

export const App = AppSpec.extend({
  id,
  policy: Policy.nullable().describe('What to do when memory is short; null uses the settings'),
  activePodId: z.uuid().nullable().describe('Pod its address leads to now'),
  createdAt,
  updatedAt,
});

export const Endpoint = z.strictObject({
  path: z.string().describe('Path with the secret; put the address of Podkiln in front'),
});

const RequestState = z.enum(['waiting', 'needs_confirmation', 'starting', 'ready', 'failed', 'cancelled', 'expired']);
const requestState = RequestState.describe('State of the request');
const requestError = Code.nullable().describe('Error code when it did not work out');
const expiresAt = at.nullable().describe('Until when it waits');

export const StartRequest = z.strictObject({
  id,
  podId: z.uuid().describe('Pod that shall start'),
  appId: z.uuid().nullable().describe('App it is for'),
  origin: z.enum(['manual', 'api', 'wake']).describe('By hand, by API, or by a request to an app'),
  policy: Policy.describe('Rule that applies'),
  state: requestState,
  proposal: z.array(z.uuid()).describe('Pods that would stop'),
  blockers: z.array(z.uuid()).describe('Pods that hold memory right now'),
  error: requestError,
  expiresAt,
});

export const Download = z.strictObject({
  id,
  name,
  folder: z.string().describe('Folder below the models folder'),
  state: z.enum(['queued', 'running', 'checking', 'failed']).describe('State of the download'),
  error: z.string().nullable().describe('Error code when it did not work out'),
  receivedBytes: z.number().describe('Bytes received so far'),
  totalBytes: z.number().nullable().describe('Size, if known'),
  parts: z.number().int().describe('Number of files'),
  source: z.string().describe('Where it comes from'),
  createdAt,
});

export const ModelOverview = z.strictObject({
  models: z
    .array(
      z.strictObject({
        id,
        name,
        path: z.string().describe('File below the models folder'),
        sizeBytes: z.number().describe('Size of all parts'),
        source: z.string().nullable().describe('Where it comes from'),
        missing: z.boolean().describe('Known, but the file is gone'),
        pods: z.array(z.strictObject({ id, name })).describe('Pods that use it'),
      }),
    )
    .describe('Models on the server'),
  downloads: z.array(Download).describe('Unfinished downloads, in their order'),
  space: z
    .strictObject({ freeBytes: z.number().describe('Free bytes'), totalBytes: z.number().describe('All bytes') })
    .nullable()
    .describe('Disk of the models folder'),
  hasToken: z.boolean().describe('Whether a Hugging Face token is stored'),
});

export const RemoteModel = z.strictObject({
  name,
  folder: z.string().describe('Suggested folder'),
  sizeBytes: z.number().nullable().describe('Size, if known'),
  files: z.array(RemoteFile).describe('Hand these over to download it'),
});

export const Key = z.strictObject({
  id,
  name,
  prefix: z.string().describe('First characters, to tell keys apart'),
  scope: z.enum(['admin', 'app']).describe('Everything, or one app'),
  appId: z.uuid().nullable().describe('App the key belongs to'),
  lastUsedAt: at.nullable().describe('When it was last used'),
  createdAt,
});
export const NewKey = Key.extend({ key: z.string().describe('The key itself. It is shown only this once.') });

const Sample = z.strictObject({
  memory: z
    .strictObject({
      unified: z.boolean().describe('Whether CPU and GPU share one memory'),
      gpuTotalMB: mb.describe('Memory the GPU can use'),
      gpuUsedMB: mb.describe('Memory the GPU uses'),
      memTotalMB: mb.describe('System memory'),
      memAvailableMB: mb.describe('Available system memory'),
    })
    .describe('Memory of the machine'),
  gpu: z
    .strictObject({
      name,
      utilPct: z.number().nullable().describe('Load in percent'),
      tempC: z.number().nullable().describe('Temperature in °C'),
      powerW: z.number().nullable().describe('Power in watts'),
    })
    .describe('GPU'),
  cpuPct: z.number().nullable().describe('CPU load in percent'),
  disks: z
    .array(
      z.strictObject({
        path: z.string().describe('Folder'),
        totalMB: mb.describe('Size'),
        freeMB: mb.describe('Free space'),
      }),
    )
    .describe('Disks of the allowed folders'),
});

const totalMB = mb.describe('Memory for all pods together');
const freeMB = mb.describe('Memory a new pod can have');
const usedMB = mb.describe('Memory set aside for it');

export const Host = z.strictObject({
  version: z.string().describe('Version of Podkiln'),
  sample: Sample.describe('Latest measurement'),
  memory: z
    .strictObject({
      totalMB,
      freeMB,
      pods: z
        .array(
          z.strictObject({
            podId: id,
            usedMB,
            state: z.enum(['starting', 'ready', 'stopping']).describe('State of the pod'),
            busy: z.boolean().describe('Whether it works right now'),
            idleSec: z.number().describe('Unused for this many seconds'),
          }),
        )
        .describe('Pods that hold memory'),
    })
    .describe('Memory for pods'),
});

export const MetricPoint = z.strictObject({
  at: at.describe('Start of the period'),
  gpuUsedMB: mb.nullable().describe('Memory the GPU uses'),
  memUsedMB: mb.nullable().describe('System memory in use'),
  gpuPct: z.number().nullable().describe('GPU load in percent'),
  cpuPct: z.number().nullable().describe('CPU load in percent'),
  tempC: z.number().nullable().describe('Temperature in °C'),
  powerW: z.number().nullable().describe('Power in watts'),
});

export const AuditEntry = z.strictObject({
  id: z.number().int().describe('Number of the entry; hand it over as before for older ones'),
  at: at.describe('Time'),
  actor: z.string().describe('user, system, visit for an opened web page, or app: with the short name'),
  action: z.string().describe('pod.start, pod.stop, pod.failed or pod.exec'),
  podId: z.uuid().nullable().describe('Id of the pod'),
  podName: z.string().nullable().describe('Name of the pod at that time'),
  appId: z.uuid().nullable().describe('App it is for'),
  appName: z.string().nullable().describe('Name of the app at that time'),
  detail: z.looseObject({}).describe('More about it, such as madeRoomFor, idle, code or container'),
});

/** Pods of others have only a size. */
const Occupied = z.strictObject({
  id: z.uuid().optional().describe('Id, if the key may see the pod'),
  name: z.string().optional().describe('Name, if the key may see the pod'),
  usedMB,
});
export const Memory = z.strictObject({ totalMB, freeMB, pods: z.array(Occupied).describe('Pods that hold memory') });

export const ControlApp = z.strictObject({
  slug: z.string().describe('Short name used by the control API'),
  name,
  active: z.uuid().nullable().describe('Pod its address leads to now'),
  policy: Policy.describe('Rule that applies'),
  pods: z
    .array(
      z.strictObject({
        id,
        name,
        state: PodState.describe('State of the pod'),
        needMB: mb.describe('Memory needed'),
        models: z
          .array(z.strictObject({ role: ModelRole.describe('What the model is used for'), name }))
          .describe('Models the pod loads'),
      }),
    )
    .describe('Pods the app may use'),
});

export const ControlRequest = z.strictObject({
  id,
  pod: z.uuid().describe('Pod that shall start'),
  state: requestState,
  error: requestError,
  expiresAt,
  blockedBy: z.array(Occupied).describe('While it waits: pods that hold memory'),
});

export const Released = z.strictObject({
  released: z.boolean().describe('False when another app uses the same pod'),
});

export const AuthStatus = z.strictObject({
  setUp: z.boolean().describe('Whether an owner exists'),
  signedIn: z.boolean().describe('Whether this browser is signed in'),
});
export const SignedIn = z.strictObject({ signedIn: z.boolean().describe('Whether this browser is signed in') });

export const LogLine = z.string().describe('One line of the log');

export const Event = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('pod'),
    podId: id,
    state: PodState.describe('State of the pod'),
    error: z.string().nullable().optional().describe('Error code of the last failed start'),
  }),
  z.strictObject({
    type: z.literal('pull'),
    podId: id,
    percent: z.number().describe('Progress of the image download'),
  }),
  z.strictObject({
    type: z.literal('request'),
    requestId: id,
    podId: z.uuid().describe('Pod that shall start'),
    appId: z.uuid().nullable().describe('App it is for'),
    state: requestState,
    error: requestError.optional(),
  }),
  z.strictObject({
    type: z.literal('download'),
    downloadId: id,
    state: z.enum(['queued', 'running', 'checking', 'failed']).describe('State of the download'),
    receivedBytes: z.number().describe('Bytes received so far'),
    totalBytes: z.number().nullable().describe('Size, if known'),
    bytesPerSec: z.number().describe('Speed'),
  }),
  z.strictObject({ type: z.literal('models').describe('The list of models or downloads changed') }),
  z.strictObject({ type: z.literal('images').describe('The list of images or builds changed') }),
  z.strictObject({ type: z.literal('metrics'), sample: Sample.describe('Latest measurement') }),
]) satisfies z.ZodType<PodkilnEvent>;
