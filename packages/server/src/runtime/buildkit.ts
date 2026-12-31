import { performServerHandshake, type ServerHttp2Session } from 'node:http2';
import type { Duplex } from 'node:stream';
import { registryHost } from '@podkiln/shared';
import type { RegistryAuth } from './types.ts';

/**
 * The few parts of BuildKit's protocol a build through the Docker API needs:
 * its progress, which comes as protobuf, and the session in which it asks for
 * the sign-in of a registry. A library would answer with the same password
 * whatever registry asks, and so hand it to the wrong one.
 */

type Field = { no: number; int: number; bytes: Buffer };
const NONE = Buffer.alloc(0);

/** Reads the fields of a protobuf message. */
export function fields(buf: Buffer): Field[] {
  const out: Field[] = [];
  let at = 0;
  const varint = () => {
    let value = 0;
    for (let factor = 1; at < buf.length; factor *= 128) {
      const byte = buf[at++] ?? 0;
      value += (byte & 127) * factor;
      if (byte < 128) return value;
    }
    throw new Error('the message is cut off');
  };
  while (at < buf.length) {
    const tag = varint();
    const no = Math.floor(tag / 8);
    const kind = tag % 8;
    if (kind === 0) out.push({ no, int: varint(), bytes: NONE });
    else if (kind === 2) {
      const size = varint();
      if (at + size > buf.length) throw new Error('the message is cut off');
      out.push({ no, int: 0, bytes: buf.subarray(at, at + size) });
      at += size;
    } else if (kind === 1 || kind === 5) at += kind === 1 ? 8 : 4;
    else throw new Error(`unknown kind of field: ${kind}`);
  }
  return out;
}

const text = (list: Field[], no: number) => list.find((f) => f.no === no)?.bytes.toString('utf8') ?? '';

/** Turns the progress of a build into lines as a person would want to read them. */
export function buildLog(onLine: (line: string) => void): { trace(base64: string): void; end(): void } {
  const shown = new Set<string>();
  const partial = new Map<string, string>();
  return {
    trace(base64) {
      const status = fields(Buffer.from(base64, 'base64'));
      for (const { bytes } of status.filter((f) => f.no === 1)) {
        const step = fields(bytes);
        const [id, name, error] = [text(step, 1), text(step, 3), text(step, 7)];
        const cached = step.some((f) => f.no === 4 && f.int === 1);
        if (!shown.has(id) && step.some((f) => f.no === 5)) {
          shown.add(id);
          onLine(cached ? `${name} (cached)` : name);
        }
        if (error && !/context canceled/.test(error)) onLine(error);
      }
      for (const { bytes } of status.filter((f) => f.no === 3)) {
        const log = fields(bytes);
        const key = text(log, 1);
        const parts = ((partial.get(key) ?? '') + text(log, 4)).split('\n');
        partial.set(key, parts.pop() ?? '');
        // Programs redraw their progress in place; only the last state of such a line counts.
        for (const line of parts) onLine(line.replace(/\r$/, '').replace(/^.*\r/s, ''));
      }
    },
    end() {
      for (const rest of partial.values()) if (rest) onLine(rest);
    },
  };
}

function message(...values: string[]): Buffer {
  return Buffer.concat(
    values.flatMap((value, i) => {
      const bytes = Buffer.from(value);
      const size: number[] = [];
      for (let n = bytes.length; ; n = Math.floor(n / 128)) {
        if (n < 128) {
          size.push(n);
          break;
        }
        size.push((n % 128) + 128);
      }
      return [Buffer.from([(i + 1) * 8 + 2, ...size]), bytes];
    }),
  );
}

const CREDENTIALS = '/moby.filesync.v1.Auth/Credentials';
export const SESSION_METHODS = [CREDENTIALS, '/grpc.health.v1.Health/Check'];

/** Answers BuildKit on the connection it was given. Every registry gets only its own sign-in. */
export function serveSession(socket: Duplex, auths: RegistryAuth[]): ServerHttp2Session {
  const answer = (path: string, body: Buffer): Buffer | null => {
    if (path === '/grpc.health.v1.Health/Check') return Buffer.from([8, 1]);
    if (path !== CREDENTIALS) return null;
    const host = registryHost(text(fields(body), 1));
    const auth = auths.find((a) => a.host === host);
    return auth ? message(auth.username, auth.password) : NONE;
  };
  const session = performServerHandshake(socket as Parameters<typeof performServerHandshake>[0]);
  session.on('error', () => socket.destroy());
  session.on('stream', (stream, headers) => {
    const chunks: Buffer[] = [];
    stream.on('error', () => {});
    stream.on('data', (chunk: Buffer) => chunks.push(chunk));
    stream.on('end', () => {
      const type = { ':status': 200, 'content-type': 'application/grpc' };
      // Five bytes in front of every message: a flag and its size.
      const reply = answer(String(headers[':path']), Buffer.concat(chunks).subarray(5));
      if (!reply) return void stream.respond({ ...type, 'grpc-status': '12' }, { endStream: true });
      const head = Buffer.alloc(5);
      head.writeUInt32BE(reply.length, 1);
      stream.respond(type, { waitForTrailers: true });
      stream.on('wantTrailers', () => stream.sendTrailers({ 'grpc-status': '0' }));
      stream.end(Buffer.concat([head, reply]));
    });
  });
  return session;
}
