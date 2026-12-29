import { sql } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { metrics } from '../db/schema.ts';
import type { HostSample } from './types.ts';

const KEYS = ['gpuUsedMB', 'memUsedMB', 'gpuPct', 'cpuPct', 'tempC', 'powerW'] as const;
export type MetricPoint = { at: string } & Record<(typeof KEYS)[number], number | null>;

const RAW = 10;
const COARSE = 900;
const DAY_MS = 86_400_000;
const RANGES = {
  '1h': { ms: DAY_MS / 24, step: 10 },
  '24h': { ms: DAY_MS, step: 300 },
  '30d': { ms: 30 * DAY_MS, step: 7200 },
} as const;

const averages = sql.raw(`jsonb_build_object(${KEYS.map((k) => `'${k}', avg((data->>'${k}')::float8)`).join(', ')})`);
const bucket = sql.raw(`date_bin('15 minutes', at, 'epoch'::timestamptz)`);

export class History {
  readonly #db: Db;

  constructor(db: Db) {
    this.#db = db;
  }

  async record(s: HostSample, at = new Date()): Promise<void> {
    const data = {
      gpuUsedMB: s.memory.gpuUsedMB,
      memUsedMB: s.memory.memTotalMB - s.memory.memAvailableMB,
      gpuPct: s.gpu.utilPct,
      cpuPct: s.cpuPct,
      tempC: s.gpu.tempC,
      powerW: s.gpu.powerW,
    };
    await this.#db.insert(metrics).values({ at, resolution: RAW, data }).onConflictDoNothing();
  }

  /** Turns detail older than a day into 15 minute averages and drops everything older than 30 days. */
  async compact(now = new Date()): Promise<void> {
    // Only whole buckets, so an average is never based on half its samples.
    const cutoff = new Date(Math.floor((now.getTime() - DAY_MS) / (COARSE * 1000)) * COARSE * 1000).toISOString();
    const oldest = new Date(now.getTime() - 30 * DAY_MS).toISOString();
    await this.#db.transaction(async (tx) => {
      await tx.execute(sql`
        insert into metrics (at, resolution, data)
        select ${bucket}, ${COARSE}::int, ${averages} from metrics
        where resolution = ${RAW} and at < ${cutoff}::timestamptz group by 1
        on conflict do nothing`);
      await tx.execute(sql`delete from metrics where resolution = ${RAW} and at < ${cutoff}::timestamptz`);
      await tx.execute(sql`delete from metrics where at < ${oldest}::timestamptz`);
    });
  }

  /** A few hundred averaged points, however long the range is. */
  async query(range: keyof typeof RANGES, now = new Date()): Promise<MetricPoint[]> {
    const { ms, step } = RANGES[range];
    const since = new Date(now.getTime() - ms).toISOString();
    const bin = sql.raw(`date_bin('${step} seconds', at, 'epoch'::timestamptz)`);
    const rows = await this.#db.execute<{ at: string; data: Omit<MetricPoint, 'at'> }>(sql`
      select ${bin} as at, ${averages} as data from metrics where at >= ${since}::timestamptz group by 1 order by 1`);
    return rows.map((r) => ({ ...r.data, at: new Date(r.at).toISOString() }));
  }
}
