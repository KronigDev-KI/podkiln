import { createCpuMeter, readDisks, readMeminfo } from './linux.ts';
import type { HostProbe } from './types.ts';

/** For machines without a GPU: pods share the system memory. */
export function createCpuProbe({ proc = '/proc', diskPaths = [] as string[] } = {}): HostProbe {
  const cpu = createCpuMeter(proc);
  return {
    async read() {
      const [mem, cpuPct, disks] = await Promise.all([readMeminfo(proc), cpu(), readDisks(diskPaths)]);
      const gpuUsedMB = mem.memTotalMB - mem.memAvailableMB;
      return {
        memory: { unified: true, gpuTotalMB: mem.memTotalMB, gpuUsedMB, ...mem },
        gpu: { name: 'No GPU', utilPct: null, tempC: null, powerW: null },
        cpuPct,
        disks,
      };
    },
  };
}
