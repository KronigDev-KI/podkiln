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

  list(limit = 100, beforeId?: number) {
    return this.#db
      .select()
      .from(audit)
      .where(beforeId ? lt(audit.id, beforeId) : undefined)
      .orderBy(desc(audit.id))
      .limit(limit);
  }
}
