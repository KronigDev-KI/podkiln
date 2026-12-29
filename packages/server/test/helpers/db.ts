import { randomBytes } from 'node:crypto';
import postgres from 'postgres';
import { inject } from 'vitest';
import { createDb, type Db } from '../../src/db/client.ts';

export const ADMIN_URL = process.env.TEST_DATABASE_URL ?? 'postgres://postgres:test@127.0.0.1:55432/postgres';

/** A freshly migrated database that only the calling test file uses. */
export async function withTestDb(): Promise<{ db: Db; url: string; close(): Promise<void> }> {
  const name = `test_${randomBytes(6).toString('hex')}`;
  const admin = postgres(ADMIN_URL, { max: 1, onnotice: () => {} });
  await admin.unsafe(`create database ${name} template ${inject('templateDb')}`);
  const url = Object.assign(new URL(ADMIN_URL), { pathname: `/${name}` }).toString();
  const db = createDb(url);
  return {
    db,
    url,
    async close() {
      await db.$client.end({ timeout: 1 });
      await admin.unsafe(`drop database ${name} with (force)`);
      await admin.end();
    },
  };
}
