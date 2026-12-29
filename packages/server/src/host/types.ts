import type { HostMemory } from '../planner/memory.ts';

export type Disk = { path: string; totalMB: number; freeMB: number };

/** `null` means the machine does not tell us. */
export type GpuSample = { name: string; utilPct: number | null; tempC: number | null; powerW: number | null };

export type HostSample = { memory: HostMemory; gpu: GpuSample; cpuPct: number | null; disks: Disk[] };

export interface HostProbe {
  read(): Promise<HostSample>;
}
