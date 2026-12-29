import type { FastifyReply } from 'fastify';

/** Turns the reply into an event stream. `closed` aborts when the client leaves. */
export function openStream(reply: FastifyReply): { send(data: unknown): void; end(): void; closed: AbortSignal } {
  const abort = new AbortController();
  reply.hijack();
  const { raw } = reply;
  raw.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', 'x-accel-buffering': 'no' });
  raw.flushHeaders();
  const beat = setInterval(() => raw.write(':\n\n'), 25_000);
  raw.once('close', () => {
    clearInterval(beat);
    abort.abort();
  });
  return {
    send: (data) => void raw.write(`data: ${JSON.stringify(data)}\n\n`),
    end: () => void raw.end(),
    closed: abort.signal,
  };
}
