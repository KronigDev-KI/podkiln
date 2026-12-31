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
  throw refused(res.status, await res.json().catch(() => null));
}

type ErrorBody = { error?: { code: Code; details?: Record<string, unknown> } } | null;
function refused(status: number, body: ErrorBody): ApiError {
  // Something in front of Podkiln answers without our error format.
  const code = body?.error?.code ?? (status >= 502 ? 'offline' : 'internal');
  if (status === 401 && code === 'unauthorized') onSignedOut();
  return new ApiError(code, status, body?.error?.details);
}

/** Sends a file and tells which share of it arrived, which `fetch` cannot. */
export const upload = <T>(path: string, file: Blob, onSent: (share: number) => void, signal: AbortSignal) =>
  new Promise<T>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `/api${path}`);
    xhr.setRequestHeader('content-type', 'application/x-tar');
    xhr.upload.onprogress = (e) => onSent(e.loaded / (e.total || 1));
    xhr.onerror = () => reject(new ApiError('offline', 0));
    xhr.onabort = () => reject(signal.reason);
    xhr.onload = () => {
      let body: unknown = null;
      try {
        body = JSON.parse(xhr.responseText);
      } catch {
        // Not from Podkiln itself.
      }
      if (xhr.status >= 200 && xhr.status < 300) resolve(body as T);
      else reject(refused(xhr.status, body as ErrorBody));
    };
    signal.addEventListener('abort', () => xhr.abort());
    xhr.send(file);
  });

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
