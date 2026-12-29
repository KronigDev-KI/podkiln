import { describe, expect, test } from 'vitest';
import { planStart, type Running } from '../src/planner/evict.ts';
import { capacityMB, freeForPodsMB, type HostMemory, needMB } from '../src/planner/memory.ts';

const unified: HostMemory = {
  unified: true,
  gpuTotalMB: 124_000,
  gpuUsedMB: 20_000,
  memTotalMB: 128_000,
  memAvailableMB: 60_000,
};
const discrete: HostMemory = {
  ...unified,
  unified: false,
  gpuTotalMB: 24_000,
  gpuUsedMB: 4_000,
  memAvailableMB: 1_000,
};

describe('memory', () => {
  test('unified memory is limited by what the system has left', () => {
    expect(freeForPodsMB(unified, 8192, 10_000)).toBe(41_808);
  });
  test('unified memory is limited by the GPU range when that is smaller', () => {
    expect(freeForPodsMB({ ...unified, gpuUsedMB: 100_000 }, 8192, 0)).toBe(24_000 - 8192);
  });
  test('a discrete GPU ignores system memory', () => {
    expect(freeForPodsMB(discrete, 0, 0)).toBe(20_000);
  });
  test('never reports negative free memory', () => {
    expect(freeForPodsMB(discrete, 30_000, 0)).toBe(0);
  });
  test('capacity is the smaller total minus the reserve', () => {
    expect(capacityMB(unified, 8192)).toBe(124_000 - 8192);
    expect(capacityMB({ ...unified, memTotalMB: 96_000 }, 8192)).toBe(96_000 - 8192);
    expect(capacityMB(discrete, 1000)).toBe(23_000);
  });
  test('a manual value wins over a measured one, which wins over the estimate', () => {
    expect(needMB({ manualMB: 1, measuredPeakMB: 2, estimateMB: 3 })).toEqual({ mb: 1, source: 'manual' });
    expect(needMB({ measuredPeakMB: 2, estimateMB: 3 })).toEqual({ mb: 2, source: 'measured' });
    expect(needMB({ estimateMB: 3 })).toEqual({ mb: 3, source: 'estimate' });
  });
});

const pod = (podId: string, usedMB: number, over: Partial<Running> = {}): Running => ({
  podId,
  usedMB,
  busy: false,
  idleSec: 3600,
  idleLimitSec: 600,
  protected: false,
  ownPrevious: false,
  ...over,
});
const plan = (running: Running[], over: Partial<Parameters<typeof planStart>[0]> = {}) =>
  planStart({ needMB: 40_000, freeMB: 10_000, capacityMB: 116_000, running, policy: 'rule', manual: false, ...over });

describe('planStart', () => {
  test('starts right away when it fits', () => {
    expect(plan([pod('a', 50_000)], { freeMB: 40_000 })).toEqual({ kind: 'start', stop: [] });
  });

  test('rule: stops a pod past its idle limit, not one just below it', () => {
    expect(plan([pod('a', 50_000, { idleSec: 601 })])).toEqual({ kind: 'start', stop: ['a'] });
    expect(plan([pod('a', 50_000, { idleSec: 599 })])).toEqual({ kind: 'wait', blockers: ['a'] });
  });

  test('rule: never stops a busy pod', () => {
    expect(plan([pod('a', 50_000, { busy: true })])).toEqual({ kind: 'wait', blockers: ['a'] });
  });

  test("rule: the app's own previous pod goes at once, unless it is busy", () => {
    expect(plan([pod('a', 50_000, { ownPrevious: true, idleSec: 0 })])).toEqual({ kind: 'start', stop: ['a'] });
    expect(plan([pod('a', 50_000, { ownPrevious: true, idleSec: 0, busy: true })])).toEqual({
      kind: 'wait',
      blockers: ['a'],
    });
  });

  test('stops as few pods as possible', () => {
    const running = [
      pod('s1', 20_000, { idleSec: 9000 }),
      pod('big', 40_000, { idleSec: 700 }),
      pod('s2', 20_000, { idleSec: 9000 }),
    ];
    expect(plan(running)).toEqual({ kind: 'start', stop: ['big'] });
  });

  test('prefers the longest idle pod among equals', () => {
    expect(plan([pod('new', 40_000, { idleSec: 700 }), pod('old', 40_000, { idleSec: 5000 })])).toEqual({
      kind: 'start',
      stop: ['old'],
    });
  });

  test('combines pods when one is not enough', () => {
    const p = plan([pod('a', 20_000), pod('b', 15_000), pod('c', 1_000)]);
    expect(p).toEqual({ kind: 'start', stop: ['a', 'b'] });
  });

  test('replace: stops busy pods but never protected ones', () => {
    expect(plan([pod('a', 50_000, { busy: true })], { policy: 'replace' })).toEqual({ kind: 'start', stop: ['a'] });
    expect(plan([pod('a', 50_000, { protected: true })], { policy: 'replace' })).toEqual({
      kind: 'wait',
      blockers: ['a'],
    });
  });

  test('replace: spares a busy pod when an idle one does the job', () => {
    const running = [pod('busy', 60_000, { busy: true, idleSec: 0 }), pod('idle', 40_000, { idleSec: 10 })];
    expect(plan(running, { policy: 'replace' })).toEqual({ kind: 'start', stop: ['idle'] });
  });

  test.each([{ policy: 'ask' as const }, { manual: true }, { manual: true, policy: 'replace' as const }])(
    '%j asks before stopping anything',
    (over) => {
      expect(plan([pod('a', 50_000, { busy: true })], over)).toEqual({ kind: 'ask', proposal: ['a'], blockers: ['a'] });
      expect(plan([], { ...over, freeMB: 40_000 })).toEqual({ kind: 'start', stop: [] });
    },
  );

  test('manual: may propose a protected pod only as a last resort', () => {
    expect(plan([pod('p', 50_000, { protected: true }), pod('a', 50_000)], { manual: true })).toMatchObject({
      kind: 'ask',
      proposal: ['a'],
    });
    expect(plan([pod('p', 50_000, { protected: true })], { manual: true })).toMatchObject({
      kind: 'ask',
      proposal: ['p'],
    });
  });

  test('is impossible when it can never fit, whatever is running', () => {
    expect(plan([], { needMB: 116_001 })).toEqual({ kind: 'impossible' });
    expect(plan([pod('a', 50_000)], { needMB: 116_001, manual: true })).toEqual({ kind: 'impossible' });
  });

  test('waits when memory is held by something outside Podkiln', () => {
    expect(plan([])).toEqual({ kind: 'wait', blockers: [] });
  });
});
