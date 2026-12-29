import type { Config } from './config.ts';
import { createSimulatedProbe } from './host/simulated.ts';
import type { HostProbe } from './host/types.ts';
import { SimulatedRuntime } from './runtime/simulated.ts';
import type { Runtime } from './runtime/types.ts';

/** The machine pods run on: the real one, or a made-up one for demo mode. */
export async function openMachine(config: Config): Promise<{ runtime: Runtime; probe: HostProbe }> {
  if (config.demo) {
    const runtime = new SimulatedRuntime({ totalMB: 128_000 });
    return { runtime, probe: createSimulatedProbe(runtime) };
  }
  // Loaded only here, so demo mode cannot reach Docker at all.
  const { default: Docker } = await import('dockerode');
  const { DockerRuntime } = await import('./runtime/docker.ts');
  const runtime = new DockerRuntime({ docker: new Docker(), network: config.podNetwork, gpuGroups: config.gpuGroups });
  await runtime.init();
  const options = { diskPaths: config.mountRoots };
  if (config.gpu === 'nvidia') {
    const { createNvidiaProbe } = await import('./host/nvidia.ts');
    return { runtime, probe: createNvidiaProbe(options) };
  }
  if (config.gpu === 'none') {
    const { createCpuProbe } = await import('./host/cpu.ts');
    return { runtime, probe: createCpuProbe(options) };
  }
  const { createAmdProbe } = await import('./host/amd.ts');
  return { runtime, probe: createAmdProbe(options) };
}
