import { readFile, statfs } from 'node:fs/promises';
import { join } from 'node:path';
import type { Disk } from './types.ts';

export async function readText(path: string): Promise<string | null> {
  try {
    return (await readFile(path, 'utf8')).trim();
  } catch {
    return null;
  }
}

export async function readNumber(path: string): Promise<number | null> {
  const text = await readText(path);
  if (!text) return null;
  const n = Number(text);
  return Number.isFinite(n) ? n : null;
}

export async function readMeminfo(proc: string): Promise<{ memTotalMB: number; memAvailableMB: number }> {
  const text = (await readText(join(proc, 'meminfo'))) ?? '';
  const mb = (key: string) => Math.round(Number(text.match(new RegExp(`^${key}:\\s+(\\d+) kB`, 'm'))?.[1] ?? 0) / 1024);
  return { memTotalMB: mb('MemTotal'), memAvailableMB: mb('MemAvailable') };
}

/** Load since the previous call; the first call has nothing to compare with. */
export function createCpuMeter(proc: string): () => Promise<number | null> {
  let last: { idle: number; total: number } | null = null;
  return async () => {
    const line = (await readText(join(proc, 'stat')))?.split('\n')[0] ?? '';
    const n = line.trim().split(/\s+/).slice(1, 9).map(Number);
    if (n.length < 5) return null;
    const now = { idle: (n[3] ?? 0) + (n[4] ?? 0), total: n.reduce((a, b) => a + b, 0) };
    const before = last;
    last = now;
    const total = before ? now.total - before.total : 0;
    if (!before || total <= 0) return null;
    return Math.round((1 - (now.idle - before.idle) / total) * 100);
  };
}

export async function readDisks(paths: string[]): Promise<Disk[]> {
  const disks = await Promise.all(
    paths.map(async (path) => {
      try {
        const s = await statfs(path);
        const mb = (blocks: number) => Math.round((blocks * s.bsize) / 1024 / 1024);
        return { path, totalMB: mb(s.blocks), freeMB: mb(s.bavail) };
      } catch {
        return null;
      }
    }),
  );
  return disks.filter((d) => d !== null);
}
