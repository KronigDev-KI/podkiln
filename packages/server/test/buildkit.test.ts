import { connect as connectHttp2 } from 'node:http2';
import { type AddressInfo, connect, createServer } from 'node:net';
import { expect, test } from 'vitest';
import { buildLog, fields, serveSession } from '../src/runtime/buildkit.ts';

/** Writes protobuf the way BuildKit does: numbers and nested bytes. */
function proto(...parts: [no: number, value: number | string | Buffer][]): Buffer {
  const varint = (n: number): number[] => (n < 128 ? [n] : [(n % 128) + 128, ...varint(Math.floor(n / 128))]);
  return Buffer.concat(
    parts.flatMap(([no, value]) => {
      if (typeof value === 'number') return [Buffer.from([...varint(no * 8), ...varint(value)])];
      const bytes = Buffer.from(value);
      return [Buffer.from([...varint(no * 8 + 2), ...varint(bytes.length)]), bytes];
    }),
  );
}
const read = (...traces: Buffer[]) => {
  const lines: string[] = [];
  const log = buildLog((l) => lines.push(l));
  for (const t of traces) log.trace(t.toString('base64'));
  log.end();
  return lines;
};

test('reads messages of any size and refuses broken ones', () => {
  const long = 'x'.repeat(300);
  expect(fields(proto([1, 300], [2, long])).map((f) => [f.no, f.int, f.bytes.toString()])).toEqual([
    [1, 300, ''],
    [2, 0, long],
  ]);
  expect(() => fields(proto([2, long]).subarray(0, 20))).toThrow(/cut off/);
  expect(() => fields(Buffer.from([0x80]))).toThrow(/cut off/);
});

test('shows each step once, its output and why it failed', () => {
  const started = proto([1, 1]);
  const step = proto([1, 'sha256:a'], [3, '[1/2] FROM example/base:1'], [5, started]);
  const again = proto([1, 'sha256:b'], [3, '[2/2] RUN make'], [4, 1], [5, started]);
  const output = (text: string) => proto([3, proto([1, 'sha256:b'], [4, text])]);
  expect(
    read(
      proto([1, proto([1, 'sha256:a'], [3, 'not begun yet'])]),
      proto([1, step], [1, again]),
      proto([1, step]),
      output('10%\r50%\r100%\nhal'),
      output('f a line\r\nthe rest'),
      proto([1, proto([1, 'sha256:b'], [3, '[2/2] RUN make'], [5, started], [7, 'exit code: 2'])]),
      proto([1, proto([1, 'sha256:a'], [5, started], [7, 'context canceled'])]),
    ),
  ).toEqual([
    '[1/2] FROM example/base:1',
    '[2/2] RUN make (cached)',
    '100%',
    'half a line',
    'exit code: 2',
    'the rest',
  ]);
});

test('gives every registry only its own sign-in', async () => {
  const auths = [
    { host: 'docker.io', username: 'hub', password: 'for-hub' },
    { host: 'ghcr.io', username: 'gh', password: 'for-github' },
  ];
  const server = createServer((socket) => void serveSession(socket, auths));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address() as AddressInfo;
  const client = connectHttp2('http://session', { createConnection: () => connect(port, '127.0.0.1') });
  const call = async (path: string, body: Buffer) => {
    const head = Buffer.alloc(5);
    head.writeUInt32BE(body.length, 1);
    const stream = client.request({ ':method': 'POST', ':path': path, 'content-type': 'application/grpc' });
    let status: unknown;
    stream.on('response', (h) => (status = h['grpc-status']));
    stream.on('trailers', (h) => (status = h['grpc-status']));
    stream.end(Buffer.concat([head, body]));
    const chunks: Buffer[] = [];
    for await (const chunk of stream) chunks.push(chunk as Buffer);
    return { status, answer: fields(Buffer.concat(chunks).subarray(5)).map((f) => f.bytes.toString()) };
  };
  const ask = (host: string) => call('/moby.filesync.v1.Auth/Credentials', proto([1, host]));
  expect(await ask('ghcr.io')).toEqual({ status: '0', answer: ['gh', 'for-github'] });
  expect(await ask('registry-1.docker.io')).toEqual({ status: '0', answer: ['hub', 'for-hub'] });
  expect(await ask('evil.example')).toEqual({ status: '0', answer: [] });
  expect((await call('/moby.filesync.v1.FileSync/DiffCopy', Buffer.alloc(0))).status).toBe('12');
  client.close();
  server.close();
});
