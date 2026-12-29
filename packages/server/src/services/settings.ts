import { Settings } from '@podkiln/shared';
import { eq } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { settings } from '../db/schema.ts';

const KEY = 'general';

export class SettingsService {
  readonly #db: Db;
  #cache: Settings | null = null;
  constructor(db: Db) {
    this.#db = db;
  }

  async get(): Promise<Settings> {
    if (!this.#cache) {
      const [row] = await this.#db.select().from(settings).where(eq(settings.key, KEY));
      this.#cache = Settings.parse(row?.value ?? {});
    }
    return this.#cache;
  }

  async set(value: Settings): Promise<Settings> {
    await this.#db
      .insert(settings)
      .values({ key: KEY, value })
      .onConflictDoUpdate({ target: settings.key, set: { value } });
    this.#cache = value;
    return value;
  }
}
