import type { FastifyDynamicSwaggerOptions } from '@fastify/swagger';
import { ERROR_STATUS, type ErrorCode } from '@podkiln/shared';
import type { FastifySchema } from 'fastify';
import { z } from 'zod';
import pkg from '../package.json' with { type: 'json' };

declare module 'fastify' {
  interface FastifySchema {
    /** Errors of this call, besides those every call of its group can have. */
    errors?: ErrorCode[];
    /** The answer is an event stream of these. */
    stream?: z.ZodType;
    /** The body is a file; this says which one. */
    upload?: string;
  }
}

/** What starting a pod can run into before the container exists. */
export const START_ERRORS: ErrorCode[] = [
  'pod_not_found',
  'needs_confirmation',
  'insufficient_total_memory',
  'model_not_found',
  'path_not_allowed',
  'unknown_placeholder',
];

const ErrorBody = z.object({
  error: z.object({
    code: z.string().describe('Stable; your program may rely on it'),
    message: z.string().describe('For people; may change'),
    details: z.record(z.string(), z.unknown()).optional().describe('Facts about the error, if there are any'),
  }),
});

const json = (schema: z.ZodType, io: 'input' | 'output') =>
  z.toJSONSchema(schema, {
    io,
    unrepresentable: 'any',
    override: ({ jsonSchema }) => {
      // Later versions may answer with more fields; clients should not refuse them.
      if (io === 'output') delete jsonSchema.additionalProperties;
    },
  });

/** `POST /api/admin/pods/:id/start` becomes `postAdminPodsIdStart`. */
const operationId = (method: string, url: string) =>
  [
    method.toLowerCase(),
    ...url
      .split(/[^A-Za-z0-9]+/)
      .filter((part) => part && part !== 'api')
      .map((part) => part.charAt(0).toUpperCase() + part.slice(1)),
  ].join('');

/** Errors every call of a group can have, whatever it does. */
function commonErrors(url: string, method: string, schema: FastifySchema): ErrorCode[] {
  const out: ErrorCode[] = schema.body || schema.params || schema.querystring ? ['invalid_input'] : [];
  if (url.startsWith('/api/v1')) out.push('unauthorized');
  if (url.startsWith('/api/admin')) out.push('unauthorized', 'forbidden');
  if (url.startsWith('/api/auth') && method !== 'GET') out.push('bad_origin');
  return out;
}

const SECURITY = [
  ['/api/v1', [{ key: [] }]],
  ['/api/admin', [{ key: [] }, { session: [] }]],
  ['/api/auth/password', [{ key: [] }, { session: [] }]],
] as const;

export const openapi: FastifyDynamicSwaggerOptions = {
  openapi: {
    openapi: '3.1.0',
    info: {
      title: 'Podkiln',
      version: pkg.version,
      description:
        'Starts and switches pods and manages everything the dashboard can. Programs need only the group "control".',
      license: { name: 'MIT', identifier: 'MIT' },
    },
    externalDocs: { url: 'https://github.com/KronigDev-KI/podkiln/blob/main/docs/en/api.md' },
    tags: [
      { name: 'control', description: 'For programs. A key for one app reaches only this group.' },
      { name: 'templates', description: 'How programs run' },
      { name: 'pods', description: 'Programs with their own settings' },
      { name: 'apps', description: 'Fixed addresses in front of changing pods' },
      { name: 'models', description: 'Model files and downloads' },
      { name: 'images', description: 'Container images: load, build and delete' },
      { name: 'registries', description: 'Sign-ins for private images' },
      { name: 'requests', description: 'Starts that wait for memory or for an answer' },
      { name: 'keys', description: 'Access for programs' },
      { name: 'machine', description: 'Load, history and settings' },
      { name: 'auth', description: 'Signing in with the browser' },
    ],
    components: {
      securitySchemes: {
        key: { type: 'http', scheme: 'bearer', description: 'API key from the settings, starts with pk_' },
        session: { type: 'apiKey', in: 'cookie', name: 'podkiln_session', description: 'The signed in browser' },
      },
    },
  },
  transform: ({ schema, url, route }) => {
    const {
      errors = [],
      stream,
      upload,
      response,
      ...rest
    } = (schema ?? {}) as FastifySchema & Record<string, unknown>;
    if (rest.hide) return { schema: rest, url };
    const method = String(route.method);
    const out: Record<string, unknown> = { ...rest, operationId: operationId(method, url) };
    for (const part of ['body', 'params', 'querystring'] as const) {
      const value = rest[part];
      if (value instanceof z.ZodType) out[part] = json(value, 'input');
    }

    if (upload) {
      out.consumes = ['application/x-tar'];
      out.body = { type: 'string', format: 'binary', description: upload };
    }

    const answers: Record<string, unknown> = {};
    for (const [status, value] of Object.entries((response ?? {}) as Record<string, z.ZodType>))
      answers[status] = { ...json(value, 'output'), 'x-response-description': status === '204' ? 'Done' : 'OK' };
    if (stream)
      answers[200] = {
        description: 'Event stream; every "data:" line holds one of these',
        content: { 'text/event-stream': { schema: json(stream, 'output') } },
      };
    const codes = [...new Set([...commonErrors(url, method, rest), ...errors])];
    for (const code of codes) {
      const status = ERROR_STATUS[code];
      const same = codes.filter((c) => ERROR_STATUS[c] === status);
      answers[status] = { ...json(ErrorBody, 'output'), 'x-response-description': same.join(', ') };
    }
    out.response = answers;
    out['x-error-codes'] = codes;
    out.security = SECURITY.find(([prefix]) => url.startsWith(prefix))?.[1] ?? [];
    return { schema: out, url };
  },
};
