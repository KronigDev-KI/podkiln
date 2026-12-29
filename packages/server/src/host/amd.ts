import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { PodkilnError } from '@podkiln/shared';
import { createCpuMeter, readDisks, readMeminfo, readNumber, readText } from './linux.ts';
import type { HostProbe } from './types.ts';

export type AmdProbeOptions = { sys?: string; proc?: string; diskPaths?: string[] };

const toMB = (bytes: number | null) => Math.round((bytes ?? 0) / 1024 / 1024);
const scaled = (n: number | null, by: number) => (n === null ? null : n / by);

/**
 * Reads the amdgpu driver directly. On an APU most GPU memory is GTT, system
 * memory lent to the GPU, so VRAM alone would be far too low.
 */
export function createAmdProbe({ sys = '/sys', proc = '/proc', diskPaths = [] }: AmdProbeOptions = {}): HostProbe {
  const cpu = createCpuMeter(proc);

  async function findCard(): Promise<{ dir: string; vram: number; gtt: number }> {
    const drm = join(sys, 'class/drm');
    const names = (await readdir(drm).catch(() => [])).filter((n) => /^card\d+$/.test(n));
    const cards = await Promise.all(
      names.map(async (name) => {
        const dir = join(drm, name, 'device');
        if ((await readText(join(dir, 'vendor'))) !== '0x1002') return null;
        const vram = await readNumber(join(dir, 'mem_info_vram_total'));
        const gtt = await readNumber(join(dir, 'mem_info_gtt_total'));
        return vram === null ? null : { dir, vram, gtt: gtt ?? 0 };
      }),
    );
    const found = cards.filter((c) => c !== null).sort((a, b) => b.vram - a.vram)[0];
    if (!found) throw new PodkilnError('gpu_not_found', 'No AMD GPU found; is the amdgpu driver loaded?');
    return found;
  }

  async function sensor(dir: string, files: string[]): Promise<number | null> {
    for (const hwmon of await readdir(join(dir, 'hwmon')).catch(() => [])) {
      for (const file of files) {
        const value = await readNumber(join(dir, 'hwmon', hwmon, file));
        if (value !== null) return value;
      }
    }
    return null;
  }

  return {
    async read() {
      const { dir, vram, gtt } = await findCard();
      const unified = gtt > vram;
      const [vramUsed, gttUsed, mem, name, utilPct, temp, power, cpuPct, disks] = await Promise.all([
        readNumber(join(dir, 'mem_info_vram_used')),
        readNumber(join(dir, 'mem_info_gtt_used')),
        readMeminfo(proc),
        readText(join(dir, 'product_name')),
        readNumber(join(dir, 'gpu_busy_percent')),
        sensor(dir, ['temp1_input']),
        sensor(dir, ['power1_average', 'power1_input']),
        cpu(),
        readDisks(diskPaths),
      ]);
      return {
        memory: {
          unified,
          gpuTotalMB: toMB(vram + (unified ? gtt : 0)),
          gpuUsedMB: toMB((vramUsed ?? 0) + (unified ? (gttUsed ?? 0) : 0)),
          ...mem,
        },
        gpu: { name: name || 'AMD GPU', utilPct, tempC: scaled(temp, 1000), powerW: scaled(power, 1_000_000) },
        cpuPct,
        disks,
      };
    },
  };
}
