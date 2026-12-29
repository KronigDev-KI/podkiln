export type HostMemory = {
  /** GPU and system share the same memory (APUs). */
  unified: boolean;
  gpuTotalMB: number;
  gpuUsedMB: number;
  memTotalMB: number;
  memAvailableMB: number;
};

export type NeedSource = 'manual' | 'measured' | 'estimate';

/** Memory a new pod may use now. `reservedMB` is promised to pods that are still loading. */
export function freeForPodsMB(host: HostMemory, reserveMB: number, reservedMB: number): number {
  const gpuFree = host.gpuTotalMB - host.gpuUsedMB;
  const free = host.unified ? Math.min(gpuFree, host.memAvailableMB) : gpuFree;
  return Math.max(0, free - reserveMB - reservedMB);
}

/** What the machine uses for itself while no pod runs. */
export type Baseline = { gpuMB: number; systemMB: number };

/** The most a single pod could ever get on this machine. */
export function capacityMB(host: HostMemory, reserveMB: number, own: Baseline = { gpuMB: 0, systemMB: 0 }): number {
  const gpu = host.gpuTotalMB - own.gpuMB;
  const total = host.unified ? Math.min(gpu, host.memTotalMB - own.systemMB) : gpu;
  return Math.max(0, total - reserveMB);
}

export function needMB(pod: { manualMB?: number | null; measuredPeakMB?: number | null; estimateMB: number }): {
  mb: number;
  source: NeedSource;
} {
  if (pod.manualMB != null) return { mb: pod.manualMB, source: 'manual' };
  if (pod.measuredPeakMB != null) return { mb: pod.measuredPeakMB, source: 'measured' };
  return { mb: pod.estimateMB, source: 'estimate' };
}
