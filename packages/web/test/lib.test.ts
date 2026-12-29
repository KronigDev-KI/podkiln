import { ERROR_STATUS } from '@podkiln/shared';
import { describe, expect, test } from 'vitest';
import { de } from '../src/i18n/de.ts';
import { en } from '../src/i18n/en.ts';
import { allocate, gridFor, largest, wanted } from '../src/lib/cells.ts';
import { linePath } from '../src/lib/chart.ts';
import { duration, formatter } from '../src/lib/format.ts';
import { example, groups } from '../src/lib/openapi.ts';
import { podColors } from '../src/lib/palette.ts';
import { withProgress } from '../src/lib/progress.ts';
import { sseLines } from '../src/lib/stream.ts';

describe('texts', () => {
  const paths = (o: object, at = ''): [string, unknown][] =>
    Object.entries(o).flatMap(([k, v]) => (v && typeof v === 'object' ? paths(v, `${at}${k}.`) : [[at + k, v]]));

  test('both languages have the same entries, and none is empty', () => {
    const [a, b] = [paths(en), paths(de)];
    expect(b.map(([k]) => k).sort()).toEqual(a.map(([k]) => k).sort());
    for (const [key, value] of [...a, ...b]) if (typeof value === 'string') expect(value.trim(), key).not.toBe('');
  });
  test('every error code of the server has a text', () => {
    for (const code of Object.keys(ERROR_STATUS)) {
      expect(en.errors, code).toHaveProperty(code);
      expect(de.errors, code).toHaveProperty(code);
    }
  });
});

describe('memory cells', () => {
  test('128 GB are 16 by 8 cells of 1 GB', () => {
    expect(gridFor(131_072)).toEqual({ cols: 16, rows: 8, cellGB: 1, count: 128, cells: 128 });
  });
  test('a machine that hides some memory still gets full rows', () => {
    // The places without memory behind them stay empty.
    expect(gridFor(127_500)).toMatchObject({ count: 128, cells: 125, cellGB: 1 });
  });
  test('small and huge machines stay readable', () => {
    for (const gb of [8, 16, 24, 48, 64, 96, 192, 256, 512, 1024]) {
      const g = gridFor(gb * 1024);
      expect(g.count).toBe(g.cols * g.rows);
      expect(g.count * g.cellGB, `${gb} GB`).toBeGreaterThanOrEqual(gb);
      expect(g.count).toBeLessThanOrEqual(280);
      expect(g.cols).toBeGreaterThanOrEqual(g.rows);
    }
    expect(gridFor(512 * 1024).cellGB).toBe(2);
  });
  test('pods keep their cells when others come and go', () => {
    const a = allocate(
      [],
      [
        { id: 'a', cells: 2 },
        { id: 'b', cells: 2 },
      ],
      8,
    );
    expect(a).toEqual(['a', 'a', 'b', 'b', null, null, null, null]);
    const b = allocate(
      a,
      [
        { id: 'b', cells: 3 },
        { id: 'c', cells: 2 },
      ],
      8,
    );
    expect(b).toEqual(['b', 'c', 'b', 'b', 'c', null, null, null]);
    expect(allocate(b, [{ id: 'b', cells: 1 }], 8).filter((id) => id === 'b')).toHaveLength(1);
  });
  test('more memory in use than cells does not break anything', () => {
    expect(allocate([], [{ id: 'a', cells: 9 }], 4)).toEqual(['a', 'a', 'a', 'a']);
  });
  test('a new pod takes free cells first, then those of pods that stop', () => {
    const owner = ['a', 'a', 'b', 'b', null, null];
    expect([...wanted(owner, new Set(['b']), 3)].sort()).toEqual([2, 4, 5]);
  });
});

test('every pod has its own colour, and keeps it when another is deleted', () => {
  const pods = Array.from({ length: 6 }, (_, i) => ({ id: `pod-${i}`, createdAt: `2026-01-0${i + 1}` }));
  const colors = podColors(pods);
  expect(new Set(Object.values(colors)).size).toBe(6);
  expect(podColors([...pods].reverse())).toEqual(colors);
  const less = podColors(pods.slice(0, 5));
  for (const { id } of pods.slice(0, 5)) expect(less[id]).toBe(colors[id]);
  const many = podColors(Array.from({ length: 30 }, (_, i) => ({ id: `${i}`, createdAt: `${i}` })));
  expect(Object.values(many).every(Boolean)).toBe(true);
});

describe('numbers', () => {
  test('unknown values are a dash, never a zero', () => {
    expect(formatter('en').num(null)).toBe('–');
    expect(formatter('en').gb(null)).toBe('–');
  });
  test('memory is given in GB, small amounts more exactly', () => {
    expect(formatter('en').gb(47_104)).toBe('46 GB');
    expect(formatter('de').gb(1536)).toBe('1,5 GB');
    expect(formatter('en').gb(200)).toBe('200 MB');
  });
  test('durations use the two largest units', () => {
    expect([20, 90, 3700, 90_000, 864_000].map((s) => duration(s, en))).toEqual([
      '< 1 min',
      '1 min',
      '1 h 1 min',
      '1 d 1 h',
      '10 d',
    ]);
  });
});

describe('charts', () => {
  const at = (s: number) => s * 1000;
  test('a gap in the data is a gap in the line', () => {
    const points = [0, 10, 20, 100, 110].map((s) => ({ t: at(s), v: 50 }));
    expect(linePath(points, { from: 0, to: at(110), max: 100, gapMs: at(30) }).match(/M/g)).toHaveLength(2);
  });
  test('unknown values are left out', () => {
    const points = [
      { t: 0, v: 1 },
      { t: 10, v: null },
      { t: 20, v: 1 },
    ];
    expect(linePath(points, { from: 0, to: 20, max: 1, gapMs: 1000 }).match(/M/g)).toHaveLength(2);
    expect(linePath([{ t: 0, v: null }], { from: 0, to: 20, max: 1, gapMs: 1000 })).toBe('');
  });
});

test('log lines survive being cut anywhere on the way', async () => {
  const text = 'data: "first ä"\n\n:\n\ndata: "second"\n\n';
  const bytes = new TextEncoder().encode(text);
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      for (let i = 0; i < bytes.length; i += 3) c.enqueue(bytes.slice(i, i + 3));
      c.close();
    },
  });
  const lines: unknown[] = [];
  for await (const line of sseLines(body)) lines.push(line);
  expect(lines).toEqual(['first ä', 'second']);
});

test('five pods are all named, of more only the four largest', () => {
  const pods = [3, 9, 1, 7, 5, 8].map((mb) => ({ id: `p${mb}`, mb }));
  const size = (p: { mb: number }) => p.mb;
  expect(largest(pods.slice(0, 5), size)).toEqual({ shown: pods.slice(0, 5), rest: [] });
  const { shown, rest } = largest(pods, size);
  // The order stays, so nothing jumps around when a value changes a little.
  expect(shown.map(size)).toEqual([9, 7, 5, 8]);
  expect(rest.map(size)).toEqual([3, 1]);
});

test('the API page puts what programs need first and shows bodies in the right shape', () => {
  const body = {
    type: 'object',
    properties: {
      name: { type: 'string' },
      kind: { enum: ['a', 'b'] },
      ids: { type: 'array', items: { type: 'integer' } },
    },
  };
  const doc = {
    paths: {
      '/login': { post: { tags: ['auth'], summary: 'In' } },
      '/pods': { post: { tags: ['pods'], requestBody: { content: { 'application/json': { schema: body } } } } },
      '/v1': { get: { tags: ['control'], parameters: [{ in: 'query', name: 'limit' }] } },
    },
  };
  const all = groups(doc);
  expect(all.map((g) => g.tag)).toEqual(['control', 'pods', 'auth']);
  expect(all[0]?.operations[0]?.query).toEqual(['limit']);
  expect(example(all[1]?.operations[0]?.body ?? {})).toEqual({ name: 'string', kind: 'a | b', ids: [0] });
});

test('sizes of files', () => {
  const f = formatter('en');
  expect([null, 0, 500, 5 * 1024 ** 2, 4.9 * 1024 ** 3, 1900 * 1024 ** 3].map((n) => f.bytes(n))).toEqual([
    '–',
    '0 KB',
    '1 KB',
    '5 MB',
    '4.9 GB',
    '1.9 TB',
  ]);
});

test('live progress shows until the list itself is newer', () => {
  const row = { id: '1', receivedBytes: 1, state: 'queued' };
  const list = { downloads: [row, { ...row, id: '2' }] };
  const now = { state: 'running' as const, receivedBytes: 50, totalBytes: 100, bytesPerSec: 5 };
  const progress = { 1: { ...now, at: 20 }, 9: { ...now, at: 20 } };
  expect(withProgress(list as never, 10, progress).downloads).toMatchObject([now, { receivedBytes: 1 }]);
  expect(withProgress(list as never, 30, progress)).toBe(list);
});
