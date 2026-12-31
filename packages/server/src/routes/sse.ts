import { once } from 'node:events';
import type { FastifyReply } from 'fastify';
import { recheck } from '../auth/recheck.ts';

/** Turns the reply into an event stream. `closed` aborts when the client leaves or is no longer `allowed`. */
export function openStream(
  reply: FastifyReply,
  allowed: () => Promise<unknown>,
): { send(data: unknown): void; taken(): Promise<void>; end(): void; closed: AbortSignal } {
  const abort = new AbortController();
  reply.hijack();
  const { raw } = reply;
  raw.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', 'x-accel-buffering': 'no' });
  raw.flushHeaders();
  /** A client that does not read must not fill our memory. */
  const write = (text: string) => {
    if (raw.writableLength > 4_000_000) raw.destroy();
    else raw.write(text);
  };
  const beat = setInterval(() => write(':\n\n'), 25_000);
  const stopAsking = recheck(allowed, () => raw.destroy());
  const closed = () => {
    stopAsking();
    clearInterval(beat);
    abort.abort();
  };
  raw.once('close', closed);
  if (raw.destroyed) closed();
  return {
    send: (data) => write(`data: ${JSON.stringify(data)}\n\n`),
    /** Waits until the client has read enough, for logs that are there already and longer than any buffer. */
    taken: async () => {
      if (raw.writableNeedDrain) await once(raw, 'drain', { signal: abort.signal }).catch(() => {});
    },
    end: () => void raw.end(),
    closed: abort.signal,
  };
}

/** Also runs when the signal was aborted before. */
export function onAbort(signal: AbortSignal, run: () => void): void {
  if (signal.aborted) run();
  else signal.addEventListener('abort', run, { once: true });
}
