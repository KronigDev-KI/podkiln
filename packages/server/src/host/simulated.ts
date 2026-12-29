import type { HostProbe } from './types.ts';

export type SimulatedMachine = { totalMB: number; podsUsedMB(): number; load(): number };

/** System memory the made-up machine uses for itself. */
const SYSTEM_MB = 4000;

export function createSimulatedProbe(machine: SimulatedMachine): HostProbe {
  return {
    async read() {
      const used = machine.podsUsedMB();
      const load = machine.load();
      return {
        memory: {
          unified: true,
          gpuTotalMB: machine.totalMB - SYSTEM_MB,
          gpuUsedMB: used,
          memTotalMB: machine.totalMB,
          memAvailableMB: Math.max(0, machine.totalMB - SYSTEM_MB - used),
        },
        gpu: {
          name: 'Simulated GPU',
          utilPct: Math.round(load * 100),
          tempC: Math.round(38 + load * 36),
          powerW: Math.round(12 + load * 108),
        },
        cpuPct: Math.round(4 + load * 20),
        disks: [{ path: '/srv/podkiln', totalMB: 2_000_000, freeMB: 1_240_000 }],
      };
    },
  };
}
