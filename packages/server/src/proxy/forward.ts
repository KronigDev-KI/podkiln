import { request as httpRequest, type IncomingHttpHeaders, type IncomingMessage, type ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { PodkilnError } from '@podkiln/shared';
import { Agent, request } from 'undici';
import { SESSION_COOKIE } from '../auth/guard.ts';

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
  res.writeHead(answer.statusCode, without(answer.headers, HOP_BY_HOP));
  res.flushHeaders();
  // Once the answer has begun, a failure can only be shown by breaking off.
  await pipeline(answer.body, res).catch(() => res.destroy());
}

/** Connects a WebSocket (or any other upgrade) straight through. Resolves when it ends. */
export function tunnel(req: IncomingMessage, client: Duplex, head: Buffer, target: string): Promise<void> {
  return new Promise((resolve) => {
    const finish = () => {
      client.destroy();
      resolve();
    };
    client.on('error', finish);
    const out = httpRequest(target, { method: req.method, headers: cleanHeaders(req.headers) });
    out.on('error', () => {
      refuse(client, new PodkilnError('pod_failed', 'The pod did not answer'));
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
      const lines = [`HTTP/1.1 101 ${answer.statusMessage}`];
      for (let i = 0; i < answer.rawHeaders.length; i += 2)
        lines.push(`${answer.rawHeaders[i]}: ${answer.rawHeaders[i + 1]}`);
      client.write(`${lines.join('\r\n')}\r\n\r\n`);
      if (upstreamHead.length) client.write(upstreamHead);
      if (head.length) upstream.write(head);
      const end = () => {
        upstream.destroy();
        finish();
      };
      upstream.on('error', end).on('close', end);
      client.on('close', end);
      upstream.pipe(client).pipe(upstream);
    });
    out.end();
  });
}

export function sendError(res: ServerResponse, error: unknown): void {
  const e =
    error instanceof PodkilnError ? error : new PodkilnError('internal', 'Something went wrong; the log has details');
  if (e.code === 'internal') console.error('proxy error:', error);
  if (res.headersSent) return void res.destroy();
  const body = JSON.stringify(e.toJSON());
  res.writeHead(e.status, {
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
