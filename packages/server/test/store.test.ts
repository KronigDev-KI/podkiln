import { createHash, randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { DiskStore } from '../src/models/disk.ts';

const BODY = randomBytes(300_000);
const SHA = createHash('sha256').update(BODY).digest('hex');
let dir = '';
let server: Server;
let base = '';
let seen: IncomingMessage[] = [];
let answer: (req: IncomingMessage, res: ServerResponse) => void;

/** Serves BODY like a well-behaved file server, optionally hanging up early. */
const file =
  ({ cut = Number.POSITIVE_INFINITY, hang = false, ranges = true, tag = '"one"', body = BODY } = {}) =>
  (req: IncomingMessage, res: ServerResponse) => {
    const from = ranges ? Number(/bytes=(\d+)-/.exec(req.headers.range ?? '')?.[1] ?? 0) : 0;
    const fresh = req.headers['if-range'] && req.headers['if-range'] !== tag;
    const start = fresh ? 0 : from;
    res.writeHead(start ? 206 : 200, {
      etag: tag,
      'content-length': body.length - start,
      ...(start && { 'content-range': `bytes ${start}-${body.length - 1}/${body.length}` }),
    });
    const part = body.subarray(start, start + cut);
    if (part.length < body.length - start) res.write(part, () => hang || setTimeout(() => res.destroy(), 20));
    else res.end(part);
  };

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'podkiln-store-'));
  seen = [];
  server = createServer((req, res) => {
    seen.push(req);
    answer(req, res);
  }).listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(async () => {
  server.closeAllConnections();
  server.close();
  await rm(dir, { recursive: true, force: true });
});

const store = (over = {}) => new DiskStore(join(dir, 'models'), { hub: base, retryMs: 1, stallMs: 2000, ...over });
const get = (over = {}, options = {}) =>
  store().fetch(
    'text/a.gguf',
    { url: `${base}/a.gguf`, name: 'a.gguf', sizeBytes: null, sha256: null, ...over },
    {
      signal: AbortSignal.timeout(5000),
      ...options,
    },
  );
const saved = () => readFile(join(dir, 'models/text/a.gguf'));
const left = () => readdir(join(dir, 'models/text'));

test('downloads a file, reports progress and leaves nothing else behind', async () => {
  answer = file();
  const progress: number[] = [];
  await get({ sha256: SHA }, { onBytes: (n: number) => progress.push(n) });
  expect((await saved()).equals(BODY)).toBe(true);
  expect(progress.at(-1)).toBe(BODY.length);
  expect(await left()).toEqual(['a.gguf']);
});

test('goes on where a broken connection stopped', async () => {
  answer = (req, res) => file({ cut: seen.length < 3 ? 100_000 : undefined })(req, res);
  await get({ sha256: SHA });
  expect((await saved()).equals(BODY)).toBe(true);
  expect(seen.length).toBe(3);
  expect(seen[2]?.headers.range).toMatch(/^bytes=[1-9]\d+-$/);
});

test('goes on after a restart of Podkiln too', async () => {
  answer = file({ cut: 100_000, hang: true });
  await expect(get({}, { signal: AbortSignal.timeout(300) })).rejects.toThrow();
  answer = file();
  seen = [];
  await get();
  expect((await saved()).equals(BODY)).toBe(true);
  expect(seen[0]?.headers.range).toBeDefined();
});

test('starts over when the file changed meanwhile, or the server cannot continue', async () => {
  answer = file({ cut: 100_000, hang: true });
  await expect(get({}, { signal: AbortSignal.timeout(300) })).rejects.toThrow();
  const other = randomBytes(200_000);
  answer = file({ tag: '"two"', body: other });
  await get();
  expect((await saved()).equals(other)).toBe(true);

  await rm(join(dir, 'models/text/a.gguf'));
  answer = (req, res) => file({ ranges: false, cut: seen.length === 1 ? 100_000 : undefined })(req, res);
  seen = [];
  await get();
  expect((await saved()).equals(BODY)).toBe(true);
});

test('a wrong checksum is refused and the broken file removed', async () => {
  answer = file();
  await expect(get({ sha256: '0'.repeat(64) })).rejects.toMatchObject({ code: 'checksum_mismatch' });
  expect(await left()).toEqual([]);
});

test.each([
  [401, 'source_forbidden'],
  [403, 'source_forbidden'],
  [404, 'source_not_found'],
  [500, 'source_unreachable'],
])('status %i becomes %s', async (status, code) => {
  answer = (_req, res) => res.writeHead(status).end();
  await expect(get()).rejects.toMatchObject({ code });
});

test('a web page instead of a file is not saved', async () => {
  answer = (_req, res) => res.writeHead(200, { 'content-type': 'text/html' }).end('<p>Please log in');
  await expect(get()).rejects.toMatchObject({ code: 'not_a_model' });
});

test('stops at once when cancelled, and a silent server does not hang forever', async () => {
  answer = (_req, res) => res.writeHead(200, { 'content-length': 10 }).write('x');
  const abort = new AbortController();
  setTimeout(() => abort.abort(), 50);
  await expect(get({}, { signal: abort.signal })).rejects.toThrow();
  const slow = store({ stallMs: 30, tries: 2 });
  const wanted = { url: `${base}/b.gguf`, name: 'b.gguf', sizeBytes: null, sha256: null };
  await expect(slow.fetch('text/b.gguf', wanted, { signal: AbortSignal.timeout(5000) })).rejects.toMatchObject({
    code: 'source_unreachable',
  });
});

test('the token goes to the hub only, also when it redirects elsewhere', async () => {
  const other: IncomingMessage[] = [];
  const cdn = createServer((req, res) => {
    other.push(req);
    file()(req, res);
  }).listen(0, '127.0.0.1');
  await new Promise((r) => cdn.once('listening', r));
  const there = `http://127.0.0.1:${(cdn.address() as AddressInfo).port}`;
  answer = (_req, res) => res.writeHead(302, { location: `${there}/x` }).end();
  await get({}, { token: 'hf_secret' });
  expect(seen[0]?.headers.authorization).toBe('Bearer hf_secret');
  expect(other[0]?.headers.authorization).toBeUndefined();
  await store().fetch(
    'text/c.gguf',
    { url: `${there}/c`, name: 'c.gguf', sizeBytes: null, sha256: null },
    {
      token: 'hf_secret',
      signal: AbortSignal.timeout(5000),
    },
  );
  expect(other[1]?.headers.authorization).toBeUndefined();
  cdn.closeAllConnections();
  cdn.close();
});

const tree = [
  { type: 'file', path: 'README.md', size: 10 },
  { type: 'file', path: 'Tiny-Q4.gguf', size: 5, lfs: { oid: SHA, size: 5 } },
  { type: 'file', path: 'big/Big-Q8-00002-of-00002.gguf', size: 7, lfs: { oid: SHA, size: 7 } },
  { type: 'file', path: 'big/Big-Q8-00001-of-00002.gguf', size: 7, lfs: { oid: SHA, size: 7 } },
];

test('a repository lists its models with sizes, parts and checksums', async () => {
  answer = (_req, res) => res.end(JSON.stringify(tree));
  const found = await store().inspect('someone/some-models');
  expect(seen[0]?.url).toBe('/api/models/someone/some-models/tree/main?recursive=true');
  expect(found.map((m) => [m.name, m.sizeBytes, m.files.length, m.folder])).toEqual([
    ['Big-Q8', 14, 2, 'text'],
    ['Tiny-Q4', 5, 1, 'text'],
  ]);
  expect(found[1]?.files[0]).toEqual({
    url: `${base}/someone/some-models/resolve/main/Tiny-Q4.gguf`,
    name: 'Tiny-Q4.gguf',
    sizeBytes: 5,
    sha256: SHA,
  });
});

test('an address of one file, or of one part, finds the whole model', async () => {
  answer = (_req, res) => res.end(JSON.stringify(tree));
  const one = await store().inspect(`${base}/someone/some-models/blob/v2/Tiny-Q4.gguf?download=true`);
  expect(one.map((m) => m.name)).toEqual(['Tiny-Q4']);
  expect(seen[0]?.url).toContain('/tree/v2?');
  const part = await store().inspect(`${base}/someone/some-models/resolve/main/big/Big-Q8-00002-of-00002.gguf`);
  expect(part.map((m) => [m.name, m.files.length])).toEqual([['Big-Q8', 2]]);
});

test('long lists come in pages', async () => {
  answer = (req, res) => {
    if (!req.url?.includes('cursor')) res.setHeader('link', `<${base}${req.url}&cursor=2>; rel="next"`);
    res.end(JSON.stringify(req.url?.includes('cursor') ? [tree[1]] : [tree[0]]));
  };
  expect((await store().inspect('someone/some-models')).map((m) => m.name)).toEqual(['Tiny-Q4']);
});

test('a direct address says name and size', async () => {
  answer = (_req, res) =>
    res
      .writeHead(200, { 'content-length': 300_000, 'content-disposition': 'attachment; filename="paint.safetensors"' })
      .end(BODY);
  const direct = new DiskStore(join(dir, 'models'), { hub: 'https://hub.invalid' });
  expect(await direct.inspect(`${base}/api/download/123?token=x`)).toEqual([
    {
      name: 'paint',
      folder: 'checkpoints',
      sizeBytes: 300_000,
      files: [{ url: `${base}/api/download/123?token=x`, name: 'paint.safetensors', sizeBytes: 300_000, sha256: null }],
    },
  ]);
  await expect(direct.inspect('not an address')).rejects.toMatchObject({ code: 'not_a_model' });
  await expect(direct.inspect('ftp://x.test/a.gguf')).rejects.toMatchObject({ code: 'not_a_model' });
});

test('finds what is in the folder and deletes every part', async () => {
  const root = join(dir, 'models');
  await mkdir(join(root, 'text/sub'), { recursive: true });
  await mkdir(join(dir, 'outside'));
  await writeFile(join(dir, 'outside/secret.gguf'), 'x');
  await symlink(join(dir, 'outside'), join(root, 'link'), 'junction');
  for (const name of [
    'text/a.gguf',
    'text/sub/b-00001-of-00002.gguf',
    'text/sub/b-00002-of-00002.gguf',
    'text/c.gguf.part',
    'text/notes.txt',
  ])
    await writeFile(join(root, name), 'abc');
  const s = store();
  expect(await s.scan()).toEqual([
    { path: 'text/a.gguf', name: 'a', sizeBytes: 3 },
    { path: 'text/sub/b-00001-of-00002.gguf', name: 'b', sizeBytes: 6 },
  ]);
  await s.remove('text/sub/b-00001-of-00002.gguf');
  expect(await readdir(join(root, 'text/sub'))).toEqual([]);
  await expect(s.remove('../outside/secret.gguf')).rejects.toMatchObject({ code: 'path_not_allowed' });
  await expect(s.remove('link/secret.gguf')).rejects.toMatchObject({ code: 'path_not_allowed' });
  expect((await s.space()).freeBytes).toBeGreaterThan(0);
});

test('an empty or missing folder is no error', async () => {
  expect(await store().scan()).toEqual([]);
  expect((await store().space()).totalBytes).toBeGreaterThan(0);
});

test('a file that is not the announced one is refused after one look, not loaded forever', async () => {
  answer = file();
  await expect(get({ sizeBytes: BODY.length + 5 })).rejects.toMatchObject({ code: 'source_changed' });
  await expect(get({ sizeBytes: BODY.length - 5 })).rejects.toMatchObject({ code: 'source_changed' });
  expect(seen).toHaveLength(2);
  expect(await left()).toEqual([]);
});

test('loading the same bytes again is no progress', async () => {
  // Says nothing about its size and always breaks off at the same place.
  answer = (_req, res) => {
    res.writeHead(200);
    res.write(BODY.subarray(0, 1000), () => setTimeout(() => res.destroy(), 5));
  };
  await expect(get({ sizeBytes: BODY.length })).rejects.toMatchObject({ code: 'source_unreachable' });
  // On a busy machine the first tries may get fewer bytes, so some later ones do get further.
  expect(seen.length).toBeLessThan(20);
});

test('a server that ignores the mark cannot mix two versions', async () => {
  answer = file({ cut: 100_000, hang: true });
  await expect(get({}, { signal: AbortSignal.timeout(300) })).rejects.toThrow();
  const other = randomBytes(BODY.length);
  answer = (req, res) => {
    delete req.headers['if-range'];
    file({ tag: '"two"', body: other })(req, res);
  };
  await get();
  expect((await saved()).equals(other)).toBe(true);
});

test('stops before the disk is full, also when the size was not known before', async () => {
  answer = file();
  const full = store({ spareBytes: Number.MAX_SAFE_INTEGER });
  const wanted = { url: `${base}/a.gguf`, name: 'a.gguf', sizeBytes: null, sha256: null };
  await expect(full.fetch('text/a.gguf', wanted, { signal: AbortSignal.timeout(5000) })).rejects.toMatchObject({
    code: 'disk_full',
  });
});

test('a planted link is replaced, not followed', async (t) => {
  const victim = join(dir, 'victim');
  await mkdir(join(dir, 'models/text'), { recursive: true });
  await writeFile(victim, 'precious');
  try {
    await symlink(victim, join(dir, 'models/text/a.gguf.part'), 'file');
    await symlink(victim, join(dir, 'models/text/a.gguf.part.tag'), 'file');
  } catch {
    return t.skip(); // Windows needs a special right for this
  }
  answer = file();
  await get();
  expect(await readFile(victim, 'utf8')).toBe('precious');
  expect((await saved()).equals(BODY)).toBe(true);
});

test('hub addresses with odd signs', async () => {
  answer = (_req, res) => res.end('[]');
  await store().inspect(`${base}/a/b/blob/main/50%.gguf`);
  expect(seen[0]?.url).toContain('/tree/main?');
  await store().inspect(`${base}/a/b/blob/refs%2Fpr%2F1/x.gguf`);
  expect(seen[1]?.url).toContain('/tree/refs%2Fpr%2F1?');
});

test('a folder that cannot be read is an error, a missing one is empty', async () => {
  expect(await store().scan()).toEqual([]);
  await writeFile(join(dir, 'models'), 'not a folder');
  await expect(store().scan()).rejects.toThrow();
});

/** Sends what was asked for, from start to end, in small bites so that several pieces overlap. */
const ranged =
  ({ most = Number.POSITIVE_INFINITY, bite = 5000, tag = '"one"', body = BODY } = {}) =>
  (req: IncomingMessage, res: ServerResponse) => {
    open_++;
    peak = Math.max(peak, open_);
    // The client may ask for its next piece as soon as it has the last byte, before we notice the end.
    let counted = true;
    const done = () => {
      if (counted) open_--;
      counted = false;
    };
    res.once('close', done);
    sockets.add(req.socket);
    if (open_ > most) return void res.writeHead(429).end();
    const [, from = '0', to = ''] = /bytes=(\d+)-(\d*)/.exec(req.headers.range ?? '') ?? [];
    const [start, end] = [Number(from), to ? Number(to) + 1 : body.length];
    res.writeHead(206, {
      etag: tag,
      'content-length': end - start,
      'content-range': `bytes ${start}-${end - 1}/${body.length}`,
    });
    const send = (at: number): void => {
      if (at >= end) return void res.end();
      if (res.destroyed) return;
      if (at + bite >= end) done();
      res.write(body.subarray(at, Math.min(end, at + bite)), () => setTimeout(send, 1, at + bite));
    };
    send(start);
  };
let open_ = 0;
let peak = 0;
const sockets = new Set<unknown>();
const fast = (over = {}, options = {}) =>
  store({ connections: 4, pieceBytes: 40_000 }).fetch(
    'text/a.gguf',
    { url: `${base}/a.gguf`, name: 'a.gguf', sizeBytes: null, sha256: null, ...over },
    { signal: AbortSignal.timeout(5000), ...options },
  );

test('large files load over several connections and come out whole', async () => {
  open_ = peak = 0;
  sockets.clear();
  answer = ranged();
  const progress: number[] = [];
  await fast({ sha256: SHA }, { onBytes: (n: number) => progress.push(n) });
  expect((await saved()).equals(BODY)).toBe(true);
  expect(peak).toBe(4);
  expect(sockets.size).toBe(4);
  expect(progress.at(-1)).toBe(BODY.length);
  expect(progress).toEqual([...progress].sort((a, b) => a - b));
  expect(await left()).toEqual(['a.gguf']);
});

test('after a stop with several connections only the missing pieces are loaded', async () => {
  answer = ranged();
  let got = 0;
  const stop = new AbortController();
  const onBytes = (n: number) => {
    got = n;
    if (n > 150_000) stop.abort();
  };
  await expect(fast({}, { signal: stop.signal, onBytes })).rejects.toThrow();
  let sent = 0;
  answer = (req, res) => {
    const write = res.write.bind(res) as (...a: unknown[]) => boolean;
    res.write = ((chunk: Buffer, ...rest: unknown[]) => {
      sent += chunk.length;
      return write(chunk, ...rest);
    }) as typeof res.write;
    ranged()(req, res);
  };
  await fast();
  expect((await saved()).equals(BODY)).toBe(true);
  // What was on its way when it stopped is sent again.
  expect(sent).toBeLessThan(BODY.length - got + 40_000);
});

test('a server that allows one connection only still gives the whole file', async () => {
  open_ = 0;
  answer = ranged({ most: 1 });
  await fast({ sha256: SHA });
  expect((await saved()).equals(BODY)).toBe(true);
});

test('broken connections in the middle of pieces do not matter', async () => {
  answer = (req, res) => {
    ranged()(req, res);
    if (seen.length % 3 === 0) setTimeout(() => res.destroy(), 4);
  };
  await fast({ sha256: SHA });
  expect((await saved()).equals(BODY)).toBe(true);
});

test('pieces of two versions never mix', async () => {
  const other = randomBytes(BODY.length);
  answer = (req, res) => ranged(seen.length < 4 ? {} : { tag: '"two"', body: other })(req, res);
  await fast();
  expect((await saved()).equals(other)).toBe(true);
});

test('a file that an older Podkiln began is continued', async () => {
  await mkdir(join(dir, 'models/text'), { recursive: true });
  await writeFile(join(dir, 'models/text/a.gguf.part'), BODY.subarray(0, 120_000));
  await writeFile(join(dir, 'models/text/a.gguf.part.tag'), '"one"');
  answer = ranged();
  await fast();
  expect((await saved()).equals(BODY)).toBe(true);
  expect(seen.map((r) => Number(/=(\d+)/.exec(r.headers.range ?? '')?.[1])).sort((a, b) => a - b)[0]).toBe(120_000);
});
