import { desc, lt } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { audit } from '../db/schema.ts';

export type AuditEntry = {
  /** `user`, `system` or `app:<slug>` */
  actor: string;
  action: string;
  podId?: string;
  podName?: string;
  appId?: string | null;
  appName?: string;
  detail?: Record<string, unknown>;
};

export class AuditLog {
  readonly #db: Db;
  constructor(db: Db) {
    this.#db = db;
  }

  async write(entry: AuditEntry): Promise<void> {
    await this.#db.insert(audit).values({ detail: {}, ...entry });
  }

  /** A year is enough to look something up. */
  async prune(now = Date.now()): Promise<void> {
    await this.#db.delete(audit).where(lt(audit.at, new Date(now - 365 * 86_400_000)));
  }

  list(limit = 100, beforeId?: number) {
    return this.#db
      .select()
      .from(audit)
      .where(beforeId ? lt(audit.id, beforeId) : undefined)
      .orderBy(desc(audit.id))
      .limit(limit);
  }
}
