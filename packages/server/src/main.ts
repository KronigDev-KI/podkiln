import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { buildApp } from './app.ts';
import { AuthService } from './auth/auth.ts';
import { KeyService } from './auth/keys.ts';
import { loadConfig } from './config.ts';
import { createDb, migrate } from './db/client.ts';
import { keepDemoBusy, seedDemo } from './demo.ts';
import { createKiln } from './kiln.ts';
import { openMachine } from './machine.ts';
import { PortManager } from './proxy/ports.ts';
import { builtins } from './templates/builtin.ts';

const config = loadConfig(process.env);
const db = createDb(config.databaseUrl);
await migrate(db);

const { runtime, probe, store } = await openMachine(config);
const kiln = await createKiln({
  db,
  runtime,
  probe,
  store,
  secretKey: config.secretKey,
  mountRoots: config.mountRoots,
  podPorts: config.podPorts,
});
for (const b of builtins) await kiln.templates.putBuiltin(b.key, b.name, b.spec, b.tested);
const auth = new AuthService(db);
const keys = new KeyService(db);
const ports = new PortManager(kiln, auth, keys);
const webDir = fileURLToPath(new URL('../../web/dist', import.meta.url));
const app = await buildApp({
  kiln,
  auth,
  keys,
  ports,
  logger: { level: 'info' },
  ...(existsSync(webDir) && { webDir }),
});
if (config.demoContent) await seedDemo(kiln);
await ports.sync();
await app.listen({ host: '0.0.0.0', port: config.port });
kiln.start();
const stopDemo = config.demoContent ? keepDemoBusy(kiln) : () => {};

const code = await auth.setupCode();
if (code) console.log(`\n  Welcome to Podkiln. Setup code: ${code}\n`);

// Pods and open streams should outlive a mistake in some corner.
process.on('unhandledRejection', (e) => console.error('unhandled error:', e));

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, async () => {
    stopDemo();
    await app.close();
    await ports.close();
    await kiln.close();
    await runtime.close();
    await db.$client.end({ timeout: 5 });
    process.exit(0);
  });
}
