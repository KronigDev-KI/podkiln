import type {
  AdapterName,
  BuildState,
  DownloadState,
  EnvVar,
  ErrorCode,
  ModelRole,
  PodState,
  PodVolume,
  Policy,
  RequestState,
  SidecarSpec,
  TemplateSpec,
} from '@podkiln/shared';

/** What the server answers. */
export type MaskedEnvVar = EnvVar & { set?: boolean };
export type Sidecar = Omit<SidecarSpec, 'env'> & { env: MaskedEnvVar[] };
export type Pod = {
  id: string;
  name: string;
  templateId: string | null;
  state: PodState;
  error: string | null;
  port: number | null;
  protected: boolean;
  idleLimitSec: number;
  idleStopSec: number | null;
  manualMB: number | null;
  autoStart: boolean;
  wakeOnVisit: boolean;
  openAccess: boolean;
  startedAt: string | null;
  createdAt: string;
  need: { mb: number; source: 'manual' | 'measured' | 'estimate' };
  image: string;
  icon: string | null;
  adapter: AdapterName;
  env: MaskedEnvVar[];
  models: { id: string; role: ModelRole; name: string }[];
  /** What the pod took over from its template. */
  template: {
    env: MaskedEnvVar[];
    modelRoles: ModelRole[];
    memoryMB: number;
    volumes: TemplateSpec['volumes'];
    sidecars: Sidecar[];
  };
  volumes: (PodVolume & { name: string })[];
};
export type Volume = {
  id: string;
  name: string;
  /** Below the data folder. */
  path: string;
  /** Null if it could not be measured, or not yet. */
  sizeBytes: number | null;
  pods: { id: string; name: string }[];
};
export type App = {
  id: string;
  slug: string;
  name: string;
  policy: Policy | null;
  wakeOnRequest: boolean;
  defaultPodId: string | null;
  activePodId: string | null;
  podIds: string[];
};
export type Template = {
  id: string;
  name: string;
  spec: Omit<TemplateSpec, 'env' | 'sidecars'> & { env: MaskedEnvVar[]; sidecars: Sidecar[] };
};
export type Sample = {
  memory: {
    unified: boolean;
    gpuTotalMB: number;
    gpuUsedMB: number;
    memTotalMB: number;
    memAvailableMB: number;
  };
  gpu: { name: string; utilPct: number | null; tempC: number | null; powerW: number | null };
  cpuPct: number | null;
  disks: { path: string; totalMB: number; freeMB: number }[];
};
export type LivePod = {
  podId: string;
  usedMB: number;
  state: 'starting' | 'ready' | 'stopping';
  busy: boolean;
  idleSec: number;
};
export type Host = { version: string; sample: Sample; memory: { totalMB: number; freeMB: number; pods: LivePod[] } };
export type MetricKey = 'gpuUsedMB' | 'memUsedMB' | 'gpuPct' | 'cpuPct' | 'tempC' | 'powerW';
export type MetricPoint = { at: string } & Record<MetricKey, number | null>;
export type Range = '1h' | '24h' | '30d';
export type StartRequest = {
  id: string;
  podId: string;
  appId: string | null;
  origin: 'manual' | 'api' | 'wake';
  state: RequestState;
  proposal: string[];
  error: ErrorCode | null;
};
export type AuditEntry = {
  id: number;
  at: string;
  actor: string;
  action: string;
  podId: string | null;
  podName: string | null;
  appName: string | null;
  detail: { madeRoomFor?: string; idle?: boolean; code?: ErrorCode; container?: string };
};
export type Model = {
  id: string;
  name: string;
  /** Below the models folder. */
  path: string;
  sizeBytes: number;
  source: string | null;
  missing: boolean;
  pods: { id: string; name: string }[];
};
export type Download = {
  id: string;
  name: string;
  folder: string;
  state: DownloadState;
  error: string | null;
  receivedBytes: number;
  totalBytes: number | null;
  parts: number;
  source: string;
  /** Known only while events arrive. */
  bytesPerSec?: number;
};
export type ModelOverview = {
  models: Model[];
  downloads: Download[];
  space: { freeBytes: number; totalBytes: number } | null;
  hasToken: boolean;
};
export type Image = {
  id: string;
  /** With its tag. */
  name: string;
  sizeBytes: number;
  createdAt: string;
  pods: { id: string; name: string }[];
  templates: { id: string; name: string }[];
};
export type Build = {
  id: string;
  image: string;
  /** Null for files that were sent. */
  source: string | null;
  state: BuildState;
  error: string | null;
  startedAt: string;
  endedAt: string | null;
};
export type ImageOverview = { images: Image[]; builds: Build[] };
export type Registry = { id: string; host: string; username: string };
/** Without an exit code, the command was still running when the time was up. */
export type ExecResult = { exitCode: number | null; output: string; truncated: boolean };
export type ApiKey = {
  id: string;
  name: string;
  prefix: string;
  scope: 'admin' | 'app';
  appId: string | null;
  lastUsedAt: string | null;
};
