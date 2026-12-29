import { randomBytes } from 'node:crypto';
import postgres from 'postgres';
import type { TestProject } from 'vitest/node';
import { createDb, migrate } from '../../src/db/client.ts';

const ADMIN_URL = process.env.TEST_DATABASE_URL ?? 'postgres://postgres:test@127.0.0.1:55432/postgres';

declare module 'vitest' {
  export interface ProvidedContext {
    templateDb: string;
  }
}

/** Runs the migrations once; every test database is a copy of the result. */
export default async function setup(project: TestProject) {
  const name = `template_${randomBytes(6).toString('hex')}`;
  const admin = postgres(ADMIN_URL, { max: 1, onnotice: () => {} });
  await admin.unsafe(`create database ${name}`);
  const db = createDb(Object.assign(new URL(ADMIN_URL), { pathname: `/${name}` }).toString());
  await migrate(db);
  await db.$client.end();
  project.provide('templateDb', name);
  return async () => {
    await admin.unsafe(`drop database ${name} with (force)`);
    await admin.end();
  };
}
