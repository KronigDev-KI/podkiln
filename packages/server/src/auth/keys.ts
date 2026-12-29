import { PodkilnError } from '@podkiln/shared';
import { desc, eq } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { apiKeys } from '../db/schema.ts';
import { hashToken, randomToken } from '../services/secrets.ts';

export type KeyInput = { name: string; scope: 'admin' | 'app'; appId: string | null };
export type FoundKey = { id: string; scope: 'admin' | 'app'; appId: string | null };

export class KeyService {
  readonly #db: Db;
  constructor(db: Db) {
    this.#db = db;
  }

  /** The key itself is only ever returned here. */
  async create(input: KeyInput) {
    const key = `pk_${randomToken()}`;
    const [row] = await this.#db
      .insert(apiKeys)
      .values({ ...input, hash: hashToken(key), prefix: key.slice(0, 8) })
      .returning();
    if (!row) throw new PodkilnError('internal', 'The key was not saved');
    const { hash: _hash, ...rest } = row;
    return { ...rest, key };
  }

  async list() {
    const rows = await this.#db.select().from(apiKeys).orderBy(desc(apiKeys.createdAt));
    return rows.map(({ hash: _hash, ...rest }) => rest);
  }

  async remove(id: string): Promise<void> {
    const gone = await this.#db.delete(apiKeys).where(eq(apiKeys.id, id)).returning();
    if (gone.length === 0) throw new PodkilnError('not_found', 'No such key', { id });
  }

  async find(key: string): Promise<FoundKey | null> {
    if (!key.startsWith('pk_')) return null;
    const [row] = await this.#db
      .update(apiKeys)
      .set({ lastUsedAt: new Date() })
      .where(eq(apiKeys.hash, hashToken(key)))
      .returning();
    return row ? { id: row.id, scope: row.scope, appId: row.appId } : null;
  }
}
