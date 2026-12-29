import type { ErrorCode } from '@podkiln/shared';
import type { Messages } from '../i18n/en.ts';

export type Code = ErrorCode | 'offline';

export class ApiError extends Error {
  readonly code: Code;
  readonly status: number;
  readonly details: Record<string, unknown>;
  constructor(code: Code, status: number, details: Record<string, unknown> = {}) {
    super(code);
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

let onSignedOut = () => {};
/** Called when the server no longer accepts the session. */
export const whenSignedOut = (run: () => void) => {
  onSignedOut = run;
};

export async function request(path: string, init: RequestInit = {}): Promise<Response> {
  const res = await fetch(`/api${path}`, init).catch((e) => {
    if (init.signal?.aborted) throw e;
    throw new ApiError('offline', 0);
  });
  if (res.ok) return res;
  const body = (await res.json().catch(() => null)) as {
    error?: { code: Code; details?: Record<string, unknown> };
  } | null;
  // Something in front of Podkiln answers without our error format.
  const code = body?.error?.code ?? (res.status >= 502 ? 'offline' : 'internal');
  if (res.status === 401 && code === 'unauthorized') onSignedOut();
  throw new ApiError(code, res.status, body?.error?.details);
}

async function send<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await request(path, {
    method,
    ...(body !== undefined && { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
  });
  return (res.status === 204 ? undefined : await res.json()) as T;
}

export const api = {
  get: <T>(path: string) => send<T>('GET', path),
  post: <T>(path: string, body?: unknown) => send<T>('POST', path, body),
  put: <T>(path: string, body: unknown) => send<T>('PUT', path, body),
  patch: <T>(path: string, body: unknown) => send<T>('PATCH', path, body),
  remove: (path: string) => send<void>('DELETE', path),
};

export function errorText(error: unknown, t: Messages): string {
  const code = error instanceof ApiError ? error.code : 'internal';
  return (t.errors as Record<string, string>)[code] ?? t.errors.internal;
}
