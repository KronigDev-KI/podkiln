import { fileURLToPath } from 'node:url';
import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate as runMigrations } from 'drizzle-orm/postgres-js/migrator';
import postgres from 'postgres';
import * as schema from './schema.ts';

export function createDb(url: string) {
  return drizzle(postgres(url, { max: 10, connect_timeout: 5, onnotice: () => {} }), { schema });
}

export type Db = ReturnType<typeof createDb>;

export async function migrate(db: Db): Promise<void> {
  await runMigrations(db, { migrationsFolder: fileURLToPath(new URL('./migrations', import.meta.url)) });
}
