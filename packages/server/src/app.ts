import cookie from '@fastify/cookie';
import files from '@fastify/static';
import swagger from '@fastify/swagger';
import { PodkilnError } from '@podkiln/shared';
import { sql } from 'drizzle-orm';
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AuthService } from './auth/auth.ts';
import { createGuard } from './auth/guard.ts';
import type { KeyService } from './auth/keys.ts';
import type { Kiln } from './kiln.ts';
import { openapi } from './openapi.ts';
import { redactUrl, registerEndpoint } from './proxy/endpoint.ts';
import { isWebSocket } from './proxy/forward.ts';
import type { PortManager } from './proxy/ports.ts';
import { adminRoutes } from './routes/admin.ts';
import { authRoutes } from './routes/auth.ts';
import { controlRoutes } from './routes/control.ts';

const CSP = [
  "default-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

export type AppDeps = {
  kiln: Kiln;
  auth: AuthService;
  keys: KeyService;
  ports: PortManager;
  /** Host name of the HTTPS proxy in front of Podkiln. It may tell who the client is. */
  proxy?: string;
  /** Built web interface. Without it only the API is served. */
  webDir?: string;
  logger?: { level: string; stream?: { write(line: string): void } } | false;
  /** Fails when an answer differs from its documentation. For tests. */
  checkAnswers?: boolean;
};

export async function buildApp({
  kiln,
  auth,
  keys,
  ports,
  proxy,
  webDir,
  logger = false,
  checkAnswers = false,
}: AppDeps): Promise<FastifyInstance> {
  const app = Fastify({
    forceCloseConnections: true,
    http: { shouldUpgradeCallback: isWebSocket },
    logger: logger && {
      ...logger,
      serializers: { req: (req: FastifyRequest) => ({ method: req.method, url: redactUrl(req.url), client: req.ip }) },
    },
  });
  const guard = createGuard(auth, keys);

  app.setValidatorCompiler(({ schema }) => (data) => {
    const result = (schema as unknown as z.ZodType).safeParse(data);
    return result.success ? { value: result.data } : { error: result.error };
  });

  // The answer schemas are documentation. Checking every answer would only cost time, so just the tests do it.
  app.setSerializerCompiler(({ schema, httpStatus, method, url }) => (data) => {
    const text = JSON.stringify(data);
    if (checkAnswers) {
      const result = (schema as unknown as z.ZodType).safeParse(JSON.parse(text));
      if (!result.success)
        throw new Error(`${method} ${url} answers ${httpStatus} unlike its schema:\n${z.prettifyError(result.error)}`);
    }
    return text;
  });

  // Plain objects on purpose: Fastify would serialize an Error its own way.
  app.setErrorHandler((error: Error & { statusCode?: number; cause?: unknown }, req, reply) => {
    const zod = error instanceof z.ZodError ? error : error.cause instanceof z.ZodError ? error.cause : null;
    if (zod) {
      const issues = zod.issues.map(({ path, message }) => ({ path, message }));
      return reply.code(400).send(new PodkilnError('invalid_input', 'The input is not valid', { issues }).toJSON());
    }
    if (error instanceof PodkilnError) return reply.code(error.status).send(error.toJSON());
    if (error.statusCode && error.statusCode < 500) {
      return reply.code(error.statusCode).send(new PodkilnError('invalid_input', error.message).toJSON());
    }
    req.log.error(error);
    return reply.code(500).send(new PodkilnError('internal', 'Something went wrong; the log has details').toJSON());
  });
  app.setNotFoundHandler((req, reply) => {
    // The interface has its own router, so every page address loads the same file.
    const page =
      webDir && req.method === 'GET' && !/^\/(api|e)(\/|$)/.test(req.url) && req.headers.accept?.includes('text/html');
    if (page) return reply.sendFile('index.html');
    return reply.code(404).send(new PodkilnError('not_found', 'Nothing here').toJSON());
  });
  if (webDir) {
    await app.register(files, {
      root: webDir,
      cacheControl: false,
      setHeaders(reply, path) {
        // Names under assets/ change with their content.
        const fixed = /[\\/]assets[\\/]/.test(path);
        reply.header('cache-control', fixed ? 'public, max-age=31536000, immutable' : 'no-cache');
        reply.header('content-security-policy', CSP);
        reply.header('x-content-type-options', 'nosniff');
        reply.header('referrer-policy', 'no-referrer');
      },
    });
  }

  await app.register(cookie);
  await app.register(swagger, openapi);

  app.get('/healthz', { logLevel: 'warn', schema: { hide: true } }, async (_req, reply) => {
    try {
      await kiln.db.execute(sql`select 1`);
      return { status: 'ok', db: 'ok' };
    } catch {
      return reply.code(503).send({ status: 'error', db: 'down' });
    }
  });
  app.get('/api/openapi.json', { schema: { hide: true } }, async () => app.swagger());

  await app.register(authRoutes(auth, guard, proxy), { prefix: '/api/auth' });
  await app.register(adminRoutes(kiln, keys, guard, ports), { prefix: '/api/admin' });
  await app.register(controlRoutes(kiln, guard), { prefix: '/api/v1' });
  registerEndpoint(app, kiln);
  return app;
}
