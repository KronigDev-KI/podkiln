import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { PodkilnError } from '@podkiln/shared';
import { createCpuMeter, readDisks, readMeminfo } from './linux.ts';
import type { GpuSample, HostProbe } from './types.ts';

const run = promisify(execFile);

export function parseNvidiaSmi(line: string): { totalMB: number; usedMB: number; gpu: GpuSample } {
  const [name = '', total, used, util, temp, power] = line.split(',').map((s) => s.trim());
  const num = (s: string | undefined) => (s && Number.isFinite(Number(s)) ? Number(s) : null);
  return {
    totalMB: num(total) ?? 0,
    usedMB: num(used) ?? 0,
    gpu: { name, utilPct: num(util), tempC: num(temp), powerW: num(power) },
  };
}

/** Experimental: not yet verified on real hardware. Uses the first GPU. */
export function createNvidiaProbe({ proc = '/proc', diskPaths = [] as string[] } = {}): HostProbe {
  const cpu = createCpuMeter(proc);
  return {
    async read() {
      const { stdout } = await run(
        'nvidia-smi',
        [
          '--query-gpu=name,memory.total,memory.used,utilization.gpu,temperature.gpu,power.draw',
          '--format=csv,noheader,nounits',
        ],
        { timeout: 5000 },
      ).catch(() => {
        throw new PodkilnError('gpu_not_found', 'nvidia-smi does not answer');
      });
      const { totalMB, usedMB, gpu } = parseNvidiaSmi(stdout.split('\n')[0] ?? '');
      const [mem, cpuPct, disks] = await Promise.all([readMeminfo(proc), cpu(), readDisks(diskPaths)]);
      return { memory: { unified: false, gpuTotalMB: totalMB, gpuUsedMB: usedMB, ...mem }, gpu, cpuPct, disks };
    },
  };
}
