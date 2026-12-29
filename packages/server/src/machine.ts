import { join } from 'node:path';
import type { Config } from './config.ts';
import { createSimulatedProbe } from './host/simulated.ts';
import type { HostProbe } from './host/types.ts';
import { DemoStore } from './models/demo.ts';
import type { ModelStore } from './models/types.ts';
import { SimulatedRuntime } from './runtime/simulated.ts';
import type { Runtime } from './runtime/types.ts';

/** The machine pods run on: the real one, or a made-up one for demo mode. */
export async function openMachine(config: Config): Promise<{ runtime: Runtime; probe: HostProbe; store: ModelStore }> {
  if (config.demo) {
    const runtime = new SimulatedRuntime({ totalMB: 131_072 });
    return { runtime, probe: createSimulatedProbe(runtime), store: new DemoStore() };
  }
  // Loaded only here, so demo mode cannot reach Docker at all.
  const { DiskStore } = await import('./models/disk.ts');
  const store = new DiskStore(join(config.dataDir, 'models'));
  const { default: Docker } = await import('dockerode');
  const { DockerRuntime } = await import('./runtime/docker.ts');
  const runtime = new DockerRuntime({ docker: new Docker(), network: config.podNetwork, gpuGroups: config.gpuGroups });
  await runtime.init();
  const options = { diskPaths: config.mountRoots };
  if (config.gpu === 'nvidia') {
    const { createNvidiaProbe } = await import('./host/nvidia.ts');
    return { runtime, store, probe: createNvidiaProbe(options) };
  }
  if (config.gpu === 'none') {
    const { createCpuProbe } = await import('./host/cpu.ts');
    return { runtime, store, probe: createCpuProbe(options) };
  }
  const { createAmdProbe } = await import('./host/amd.ts');
  return { runtime, store, probe: createAmdProbe(options) };
}
