import Docker from 'dockerode';
import { buildApp } from './app.ts';
import { AuthService } from './auth/auth.ts';
import { KeyService } from './auth/keys.ts';
import { loadConfig } from './config.ts';
import { createDb, migrate } from './db/client.ts';
import { createAmdProbe } from './host/amd.ts';
import { createNvidiaProbe } from './host/nvidia.ts';
import { createSimulatedProbe } from './host/simulated.ts';
import { createKiln } from './kiln.ts';
import { PortManager } from './proxy/ports.ts';
import { DockerRuntime } from './runtime/docker.ts';
import { SimulatedRuntime } from './runtime/simulated.ts';

const config = loadConfig(process.env);
const db = createDb(config.databaseUrl);
await migrate(db);

async function machine() {
  if (config.demo) {
    const runtime = new SimulatedRuntime({ totalMB: 128_000 });
    return { runtime, probe: createSimulatedProbe(runtime) };
  }
  const runtime = new DockerRuntime({ docker: new Docker(), network: config.podNetwork, gpuGroups: config.gpuGroups });
  await runtime.init();
  const options = { diskPaths: config.mountRoots };
  return { runtime, probe: config.gpu === 'nvidia' ? createNvidiaProbe(options) : createAmdProbe(options) };
}

const { runtime, probe } = await machine();
const kiln = await createKiln({
  db,
  runtime,
  probe,
  secretKey: config.secretKey,
  mountRoots: config.mountRoots,
  podPorts: config.podPorts,
});
const auth = new AuthService(db);
const keys = new KeyService(db);
const ports = new PortManager(kiln, auth, keys);
const app = await buildApp({ kiln, auth, keys, ports, logger: { level: 'info' } });
await ports.sync();
await app.listen({ host: '0.0.0.0', port: config.port });
kiln.start();

const code = await auth.setupCode();
if (code) console.log(`\n  Welcome to Podkiln. Setup code: ${code}\n`);

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, async () => {
    await app.close();
    await ports.close();
    await kiln.close();
    await runtime.close();
    await db.$client.end({ timeout: 5 });
    process.exit(0);
  });
}
