import { sql } from 'drizzle-orm';
import Fastify, { type FastifyInstance } from 'fastify';
import type { Db } from './db/client.ts';

export type AppDeps = { db: Db; logger?: boolean };

export async function buildApp({ db, logger = false }: AppDeps): Promise<FastifyInstance> {
  const app = Fastify({ logger });

  app.get('/healthz', async (_req, reply) => {
    try {
      await db.execute(sql`select 1`);
      return { status: 'ok', db: 'ok' };
    } catch {
      return reply.code(503).send({ status: 'error', db: 'down' });
    }
  });

  return app;
}
