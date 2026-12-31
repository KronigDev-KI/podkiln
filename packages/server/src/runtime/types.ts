import type { Readable } from 'node:stream';
import type { AdapterName, GpuProfile, ModelRole } from '@podkiln/shared';

/** One container with every placeholder filled in. */
export type ResolvedContainer = {
  image: string;
  command?: string[];
  env: Record<string, string>;
  /** Absolute host paths. */
  volumes: { host: string; container: string; readOnly: boolean }[];
  gpu: GpuProfile;
};
export type ResolvedSidecar = ResolvedContainer & { name: string; port?: number; healthPath?: string };

/** A pod with every placeholder filled in, ready to run. */
export type ResolvedPod = ResolvedContainer & {
  id: string;
  name: string;
  /** Containers that run next to the program. They share its network and start before it. */
  sidecars: ResolvedSidecar[];
  containerPort: number;
  adapter: AdapterName;
  models: { role: ModelRole; name: string }[];
  healthPath?: string;
  /** From this share of all processors on, the pod counts as working. */
  busyCpuPct?: number;
  /** Planned memory; the simulated machine uses it as the real one. */
  memoryMB: number;
  graceSec: number;
  startTimeoutSec: number;
};

export type StartedPod = {
  containerId: string;
  address: string;
  /** Address of the pod in the network of the pods, to recognize its own requests. */
  ip?: string | null;
};
/** `running` only when every container of the pod runs. */
export type RunningContainer = StartedPod & { podId: string; running: boolean };

export type RegistryAuth = { host: string; username: string; password: string };
export type ImageInfo = { id: string; tags: string[]; sizeBytes: number; createdAt: Date };
export type ExecOptions = { container: string; command: string[]; timeoutMs: number };
/** Without an exit code, the command was still running when the time was up. */
export type ExecResult = { exitCode: number | null; output: string; truncated: boolean };
export type BuildSource = {
  image: string;
  dockerfile: string;
  /** Address of a Git repository, or a tar archive with the files. */
  from: string | Readable;
  auths: RegistryAuth[];
};

export interface Runtime {
  hasImage(image: string): Promise<boolean>;
  /** Resolves at once when the image is already there. */
  pull(image: string, onProgress: (percent: number) => void, auth?: RegistryAuth): Promise<void>;
  /** `beforeMain` runs once the sidecars are started; the program itself starts after it. */
  start(pod: ResolvedPod, beforeMain?: () => Promise<void>): Promise<StartedPod>;
  /** Where something in the pod listens. */
  addressOf(podId: string, port: number): string;
  stop(podId: string, graceSec: number): Promise<void>;
  /** Stops what still runs of a broken pod. Its containers stay, so their logs can be read. */
  halt(podId: string, graceSec: number): Promise<void>;
  list(): Promise<RunningContainer[]>;
  logs(
    podId: string,
    opts: { tail: number; follow: boolean; signal?: AbortSignal; container?: string },
  ): AsyncIterable<string>;
  exec(podId: string, opts: ExecOptions): Promise<ExecResult>;
  /** All containers of the pod together. The CPU share has one decimal. */
  stats(podId: string): Promise<{ cpuPct: number; memMB: number }>;
  /** Asks the registry whether it accepts the sign-in. */
  checkLogin(auth: RegistryAuth): Promise<void>;
  /** Images that have a name. */
  images(): Promise<ImageInfo[]>;
  /** Reads an archive made by `docker save` and returns the names of its images. */
  importImages(archive: Readable): Promise<string[]>;
  build(source: BuildSource, onLine: (line: string) => void, signal: AbortSignal): Promise<void>;
  removeImage(image: string): Promise<void>;
  /** Bytes in each folder directly below `root`. Pods own their files, so Podkiln itself may not be able to look. */
  folderSizes(root: string): Promise<Record<string, number>>;
  /** Removes a folder directly below `root` with everything in it. Nothing happens if it is not there. */
  removeFolder(root: string, name: string): Promise<void>;
  /** `container` is the name of a sidecar, or undefined for the program itself. */
  onExit(cb: (podId: string, exitCode: number, container?: string) => void): void;
  close(): Promise<void>;
}
