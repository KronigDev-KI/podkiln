import { afterEach, expect, test, vi } from 'vitest';
import { reporter } from '../src/log.ts';

afterEach(() => vi.restoreAllMocks());

test('logs a repeating problem once, and when it is over', () => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  const report = reporter('reading the machine');
  report(new Error('no card'));
  report(new Error('no card'));
  report(new Error('other'));
  report(null);
  report(null);
  expect(error.mock.calls).toEqual([['reading the machine failed: no card'], ['reading the machine failed: other']]);
  expect(log.mock.calls).toEqual([['reading the machine works again']]);
});
