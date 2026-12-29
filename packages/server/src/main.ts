import { buildApp } from './app.ts';
import { loadConfig } from './config.ts';
import { createDb, migrate } from './db/client.ts';

const config = loadConfig(process.env);
const db = createDb(config.databaseUrl);
await migrate(db);
const app = await buildApp({ db, logger: true });
await app.listen({ host: '0.0.0.0', port: config.port });

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, async () => {
    await app.close();
    await db.$client.end({ timeout: 5 });
    process.exit(0);
  });
}
