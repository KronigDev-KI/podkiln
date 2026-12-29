import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { createAmdProbe } from '../src/host/amd.ts';
import { createCpuProbe } from '../src/host/cpu.ts';
import { History } from '../src/host/history.ts';
import { parseNvidiaSmi } from '../src/host/nvidia.ts';
import type { HostSample } from '../src/host/types.ts';
import { withTestDb } from './helpers/db.ts';

const MB = 1024 * 1024;

describe('AMD probe', () => {
  let root: string;
  const put = async (path: string, text: string | number) => {
    const file = join(root, path);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, `${text}\n`);
  };
  const card = 'sys/class/drm/card1/device';
  const memory = async (vram: number, gtt: number) => {
    await put(`${card}/vendor`, '0x1002');
    await put(`${card}/mem_info_vram_total`, vram * MB);
    await put(`${card}/mem_info_vram_used`, 100 * MB);
    await put(`${card}/mem_info_gtt_total`, gtt * MB);
    await put(`${card}/mem_info_gtt_used`, 5000 * MB);
  };

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'podkiln-host-'));
    await put('proc/meminfo', 'MemTotal:       131072000 kB\nMemFree: 1 kB\nMemAvailable:   102400000 kB');
    await put('proc/stat', 'cpu  100 0 100 800 0 0 0 0 0 0');
  });
  afterEach(() => rm(root, { recursive: true, force: true }));
  const probe = () => createAmdProbe({ sys: join(root, 'sys'), proc: join(root, 'proc'), diskPaths: [root] });

  test('adds VRAM and GTT on an APU and marks the memory as unified', async () => {
    await memory(512, 126_976);
    expect((await probe().read()).memory).toEqual({
      unified: true,
      gpuTotalMB: 127_488,
      gpuUsedMB: 5100,
      memTotalMB: 128_000,
      memAvailableMB: 100_000,
    });
  });

  test('counts only VRAM on a discrete card', async () => {
    await memory(24_576, 16_384);
    expect((await probe().read()).memory).toMatchObject({ unified: false, gpuTotalMB: 24_576, gpuUsedMB: 100 });
  });

  test('ignores connector folders and other vendors', async () => {
    await memory(512, 126_976);
    await put('sys/class/drm/card0/device/vendor', '0x8086');
    await put('sys/class/drm/card1-HDMI-A-1/status', 'connected');
    expect((await probe().read()).memory.gpuTotalMB).toBe(127_488);
  });

  test('reads load, temperature and power', async () => {
    await memory(512, 126_976);
    await put(`${card}/gpu_busy_percent`, 73);
    await put(`${card}/hwmon/hwmon4/temp1_input`, 61_000);
    await put(`${card}/hwmon/hwmon4/power1_average`, 87_500_000);
    expect((await probe().read()).gpu).toMatchObject({ utilPct: 73, tempC: 61, powerW: 87.5 });
  });

  test('a missing sensor is null, not zero', async () => {
    await memory(512, 126_976);
    expect((await probe().read()).gpu).toMatchObject({ utilPct: null, tempC: null, powerW: null });
  });

  test('derives CPU load from two readings', async () => {
    await memory(512, 126_976);
    const p = probe();
    expect((await p.read()).cpuPct).toBeNull();
    await put('proc/stat', 'cpu  150 0 150 900 0 0 0 0 0 0');
    expect((await p.read()).cpuPct).toBe(50);
  });

  test('says so when there is no AMD GPU', async () => {
    await expect(probe().read()).rejects.toMatchObject({ code: 'gpu_not_found' });
  });

  test('without a GPU, pods share the system memory', async () => {
    const sample = await createCpuProbe({ proc: join(root, 'proc'), diskPaths: [root] }).read();
    expect(sample.memory).toEqual({
      unified: true,
      gpuTotalMB: 128_000,
      gpuUsedMB: 28_000,
      memTotalMB: 128_000,
      memAvailableMB: 100_000,
    });
    expect(sample.gpu).toEqual({ name: 'No GPU', utilPct: null, tempC: null, powerW: null });
  });
});

test('parses nvidia-smi output and keeps unsupported values null', () => {
  expect(parseNvidiaSmi('NVIDIA GeForce RTX 4090, 24564, 1200, 5, 41, [N/A]')).toEqual({
    totalMB: 24_564,
    usedMB: 1200,
    gpu: { name: 'NVIDIA GeForce RTX 4090', utilPct: 5, tempC: 41, powerW: null },
  });
});

describe('History', () => {
  let ctx: Awaited<ReturnType<typeof withTestDb>>;
  beforeAll(async () => {
    ctx = await withTestDb();
  });
  afterAll(() => ctx.close());

  const sample = (gpuUsedMB: number, utilPct: number | null = 10): HostSample => ({
    memory: { unified: true, gpuTotalMB: 100, gpuUsedMB, memTotalMB: 100, memAvailableMB: 50 },
    gpu: { name: 'x', utilPct, tempC: 40, powerW: null },
    cpuPct: 1,
    disks: [],
  });
  const now = new Date('2026-06-30T12:00:00Z');
  const ago = (hours: number, sec = 0) => new Date(now.getTime() - hours * 3_600_000 + sec * 1000);

  test('keeps a day of detail, then 15 minute averages, then nothing', async () => {
    const h = new History(ctx.db);
    await h.record(sample(10), ago(1));
    await h.record(sample(20), ago(30));
    await h.record(sample(40, null), ago(30, 10));
    await h.record(sample(99), ago(24 * 31));
    await h.compact(now);
    await h.compact(now); // running twice must not change anything

    const day = await h.query('24h', now);
    expect(day.map((p) => p.gpuUsedMB)).toEqual([10]);
    const month = await h.query('30d', now);
    expect(month.map((p) => p.gpuUsedMB)).toEqual([30, 10]);
    expect(month[0]).toMatchObject({ gpuPct: 10, powerW: null });
  });
});
