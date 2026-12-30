import type { AdapterName, GpuProfile, ModelRole } from '@podkiln/shared';

/** A pod with every placeholder filled in, ready to run. */
export type ResolvedPod = {
  id: string;
  name: string;
  image: string;
  command?: string[];
  env: Record<string, string>;
  /** Absolute host paths. */
  volumes: { host: string; container: string; readOnly: boolean }[];
  gpu: GpuProfile;
  containerPort: number;
  adapter: AdapterName;
  models: { role: ModelRole; name: string }[];
  healthPath?: string;
  /** Planned memory; the simulated machine uses it as the real one. */
  memoryMB: number;
  graceSec: number;
  startTimeoutSec: number;
};

export type RunningContainer = { podId: string; containerId: string; address: string; running: boolean };

export interface Runtime {
  hasImage(image: string): Promise<boolean>;
  /** Resolves at once when the image is already there. */
  pull(image: string, onProgress: (percent: number) => void): Promise<void>;
  start(pod: ResolvedPod): Promise<{ containerId: string; address: string }>;
  stop(podId: string, graceSec: number): Promise<void>;
  list(): Promise<RunningContainer[]>;
  logs(podId: string, opts: { tail: number; follow: boolean; signal?: AbortSignal }): AsyncIterable<string>;
  stats(podId: string): Promise<{ cpuPct: number; memMB: number }>;
  /** Bytes in each folder directly below `root`. Pods own their files, so Podkiln itself may not be able to look. */
  folderSizes(root: string): Promise<Record<string, number>>;
  /** Removes a folder directly below `root` with everything in it. Nothing happens if it is not there. */
  removeFolder(root: string, name: string): Promise<void>;
  onExit(cb: (podId: string, exitCode: number) => void): void;
  close(): Promise<void>;
}
