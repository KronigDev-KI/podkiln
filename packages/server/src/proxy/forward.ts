import { request as httpRequest, type IncomingHttpHeaders, type IncomingMessage, type ServerResponse } from 'node:http';
import { Socket } from 'node:net';
import type { Duplex } from 'node:stream';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { PodkilnError } from '@podkiln/shared';
import { Agent, request } from 'undici';
import { SESSION_COOKIE } from '../auth/guard.ts';
import { recheck } from '../auth/recheck.ts';

const MAX_BODY = 256 * 1024 * 1024;
/** Generating can take many minutes before the first byte, so nothing times out here. */
const agent = new Agent({ headersTimeout: 0, bodyTimeout: 0, connect: { timeout: 10_000 } });

const HOP_BY_HOP = [
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'proxy-connection',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'expect',
];

/** Everything the client sent, minus what is meant for Podkiln itself. */
function cleanHeaders(headers: IncomingHttpHeaders): IncomingHttpHeaders {
  const out = { ...headers };
  if (/^Bearer pk_/i.test(out.authorization ?? '')) delete out.authorization;
  if (out.cookie) {
    const kept = out.cookie.split(/;\s*/).filter((c) => !c.startsWith(`${SESSION_COOKIE}=`));
    if (kept.length) out.cookie = kept.join('; ');
    else delete out.cookie;
  }
  return out;
}

const without = (headers: IncomingHttpHeaders, names: string[]) =>
  Object.fromEntries(Object.entries(headers).filter(([k, v]) => v !== undefined && !names.includes(k)));

/** Reads the name as browsers do: with spaces around it, and also from `=name=value`, which has none. */
export const isOurCookie = (setCookie: string) =>
  setCookie
    .replace(/;.*/s, '')
    .replace(/^[\s=]+/, '')
    .split('=')[0]
    ?.trim() === SESSION_COOKIE;

/** A pod shares our host name, so it could otherwise overwrite the session cookie. */
function cleanAnswer(headers: IncomingHttpHeaders): Record<string, string | string[] | undefined> {
  const out = without(headers, HOP_BY_HOP);
  const cookies = [out['set-cookie'] ?? []].flat().filter((c) => !isOurCookie(c));
  if (cookies.length) out['set-cookie'] = cookies;
  else delete out['set-cookie'];
  return out;
}

function limited(): Transform {
  let size = 0;
  return new Transform({
    transform(chunk: Buffer, _enc, done) {
      size += chunk.length;
      done(size > MAX_BODY ? new PodkilnError('too_large', 'The request is larger than 256 MB') : null, chunk);
    },
  });
}

/** Aborts when the client goes away before the answer is complete. */
export function clientGone(res: ServerResponse): AbortSignal {
  const abort = new AbortController();
  res.once('close', () => {
    if (!res.writableFinished) abort.abort();
  });
  return abort.signal;
}

/** Sends the request to the pod and streams the answer back. Throws only while nothing has been sent yet. */
export async function forward(
  req: IncomingMessage,
  res: ServerResponse,
  target: string,
  gone: AbortSignal,
  extraHeaders: Record<string, string> = {},
): Promise<void> {
  if (Number(req.headers['content-length'] ?? 0) > MAX_BODY)
    throw new PodkilnError('too_large', 'The request is larger than 256 MB');
  const hasBody = req.headers['content-length'] !== undefined || req.headers['transfer-encoding'] !== undefined;
  const body = hasBody ? req.pipe(limited()) : null;
  let answer: Awaited<ReturnType<typeof request>>;
  try {
    answer = await request(target, {
      method: (req.method ?? 'GET') as 'GET',
      headers: without(cleanHeaders(req.headers), HOP_BY_HOP),
      body,
      signal: gone,
      dispatcher: agent,
    });
  } catch (e) {
    if (e instanceof PodkilnError) throw e;
    throw new PodkilnError(gone.aborted ? 'cancelled' : 'pod_failed', 'The pod did not answer');
  }
  res.writeHead(answer.statusCode, { ...cleanAnswer(answer.headers), ...extraHeaders });
  res.flushHeaders();
  // Once the answer has begun, a failure can only be shown by breaking off.
  await pipeline(answer.body, res).catch(() => res.destroy());
}

/** Runs `work` with a signal that also aborts when the client may no longer do this. */
export async function whileAllowed(
  allowed: () => Promise<unknown>,
  gone: AbortSignal,
  work: (gone: AbortSignal) => Promise<void>,
): Promise<void> {
  const revoked = new AbortController();
  const stopAsking = recheck(allowed, () => revoked.abort());
  await work(AbortSignal.any([gone, revoked.signal])).finally(stopAsking);
}

/** For `shouldUpgradeCallback`: other upgrades, like h2c, are answered as plain requests. */
export const isWebSocket = (req: IncomingMessage) => /^websocket$/i.test(req.headers.upgrade ?? '');

export type Watched = { gone: AbortSignal; early(): Buffer };

/** Notices when the client leaves. That only shows while reading, so early data is kept. */
export function watchClient(socket: Duplex, head: Buffer): Watched {
  const abort = new AbortController();
  const chunks = [head];
  let size = 0;
  const onData = (chunk: Buffer) => {
    size += chunk.length;
    if (size > 1_000_000) socket.destroy();
    else chunks.push(chunk);
  };
  const leave = () => abort.abort();
  socket.on('error', () => socket.destroy());
  socket.on('end', leave).on('close', leave).on('data', onData);
  // Finds out about clients that vanish without a word, like a laptop going to sleep.
  if (socket instanceof Socket) socket.setKeepAlive(true, 30_000);
  return {
    gone: abort.signal,
    early() {
      socket.off('data', onData);
      socket.pause();
      return Buffer.concat(chunks);
    },
  };
}

/** Connects a WebSocket straight through. Resolves when it ends. */
export function tunnel(req: IncomingMessage, client: Duplex, watched: Watched, target: string): Promise<void> {
  const { gone } = watched;
  return new Promise((resolve) => {
    if (gone.aborted) {
      client.destroy();
      return resolve();
    }
    const out = httpRequest(target, { method: req.method, headers: cleanHeaders(req.headers) });
    const leave = () => {
      out.destroy();
      client.destroy();
      resolve();
    };
    gone.addEventListener('abort', leave, { once: true });
    out.on('error', () => {
      if (!gone.aborted) refuse(client, new PodkilnError('pod_failed', 'The pod did not answer'));
      resolve();
    });
    out.on('response', (answer) => {
      answer.resume();
      client.end(
        `HTTP/1.1 ${answer.statusCode} ${answer.statusMessage}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`,
      );
      resolve();
    });
    out.on('upgrade', (answer, upstream, upstreamHead) => {
      gone.removeEventListener('abort', leave);
      const lines = [`HTTP/1.1 101 ${answer.statusMessage}`];
      for (let i = 0; i < answer.rawHeaders.length; i += 2) {
        const [name = '', value = ''] = answer.rawHeaders.slice(i, i + 2);
        if (!/^set-cookie$/i.test(name) || !isOurCookie(value)) lines.push(`${name}: ${value}`);
      }
      client.write(`${lines.join('\r\n')}\r\n\r\n`);
      if (upstreamHead.length) client.write(upstreamHead);
      const early = watched.early();
      if (early.length) upstream.write(early);
      const end = () => {
        upstream.destroy();
        client.destroy();
        resolve();
      };
      upstream.on('error', end).on('close', end);
      client.on('close', end);
      upstream.pipe(client).pipe(upstream);
      if (gone.aborted || client.destroyed) end();
    });
    out.end();
  });
}

export function sendError(res: ServerResponse, error: unknown, extraHeaders: Record<string, string> = {}): void {
  const e =
    error instanceof PodkilnError ? error : new PodkilnError('internal', 'Something went wrong; the log has details');
  if (e.code === 'internal') console.error('proxy error:', error);
  if (res.headersSent) return void res.destroy();
  const body = JSON.stringify(e.toJSON());
  res.writeHead(e.status, {
    ...extraHeaders,
    'content-type': 'application/json',
    connection: 'close',
    ...(e.status === 503 && { 'retry-after': '15' }),
  });
  res.end(body);
}

export function refuse(client: Duplex, error: unknown): void {
  const e = error instanceof PodkilnError ? error : new PodkilnError('internal', 'Something went wrong');
  const body = JSON.stringify(e.toJSON());
  client.end(
    `HTTP/1.1 ${e.status} ${e.code}\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`,
  );
}
