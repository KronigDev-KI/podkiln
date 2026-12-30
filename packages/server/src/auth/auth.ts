import { timingSafeEqual } from 'node:crypto';
import { PodkilnError } from '@podkiln/shared';
import { and, gt, inArray, lt, notInArray } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { admin, sessions } from '../db/schema.ts';
import { hashToken, randomToken } from '../services/secrets.ts';
import { hashPassword, verifyPassword } from './password.ts';

const SESSION_MS = 30 * 86_400_000;
const WINDOW_MS = 60_000;
const MAX_ATTEMPTS = 5;

const same = (a: string, b: string) => timingSafeEqual(Buffer.from(hashToken(a)), Buffer.from(hashToken(b)));

export class AuthService {
  readonly #db: Db;
  readonly #code = randomToken(9);
  /** Attempts per client address within the last minute. */
  readonly #attempts = new Map<string, number[]>();

  constructor(db: Db) {
    this.#db = db;
  }

  /** Printed to the log until an owner exists. */
  async setupCode(): Promise<string | null> {
    return (await this.isSetUp()) ? null : this.#code;
  }

  async isSetUp(): Promise<boolean> {
    return (await this.#db.select({ id: admin.id }).from(admin)).length > 0;
  }

  async setup(code: string, password: string, client: string): Promise<string> {
    if (await this.isSetUp()) throw new PodkilnError('already_set_up', 'Podkiln already has an owner');
    this.#attempt(client);
    if (!same(code, this.#code)) {
      throw new PodkilnError('invalid_setup_code', 'The setup code is wrong; it is in the container log');
    }
    const created = await this.#db
      .insert(admin)
      .values({ id: 1, passwordHash: await hashPassword(password) })
      .onConflictDoNothing()
      .returning();
    this.#attempts.delete(client);
    if (created.length === 0) throw new PodkilnError('already_set_up', 'Podkiln already has an owner');
    return this.#open();
  }

  async login(password: string, client: string): Promise<string> {
    this.#attempt(client);
    if (!(await this.#matches(password))) {
      throw new PodkilnError('invalid_credentials', 'Wrong password');
    }
    this.#attempts.delete(client);
    return this.#open();
  }

  /** Changes the password and signs out everywhere else. */
  async changePassword(current: string, next: string, tokens: string[], client: string): Promise<void> {
    this.#attempt(client);
    if (!(await this.#matches(current))) {
      throw new PodkilnError('invalid_credentials', 'Wrong password');
    }
    this.#attempts.delete(client);
    await this.#db.update(admin).set({ passwordHash: await hashPassword(next) });
    await this.#db.delete(sessions).where(notInArray(sessions.tokenHash, ['', ...tokens].map(hashToken)));
  }

  /** Whether one of the tokens belongs to a session. */
  async check(tokens: string[]): Promise<boolean> {
    if (tokens.length === 0) return false;
    const found = await this.#db
      .select({ hash: sessions.tokenHash })
      .from(sessions)
      .where(and(inArray(sessions.tokenHash, tokens.map(hashToken)), gt(sessions.expiresAt, new Date())));
    return found.length > 0;
  }

  async logout(tokens: string[]): Promise<void> {
    if (tokens.length) await this.#db.delete(sessions).where(inArray(sessions.tokenHash, tokens.map(hashToken)));
  }

  async #open(): Promise<string> {
    const token = randomToken();
    await this.#db.delete(sessions).where(lt(sessions.expiresAt, new Date()));
    await this.#db
      .insert(sessions)
      .values({ tokenHash: hashToken(token), expiresAt: new Date(Date.now() + SESSION_MS) });
    return token;
  }

  async #matches(password: string): Promise<boolean> {
    const [row] = await this.#db.select().from(admin);
    return row ? verifyPassword(password, row.passwordHash) : false;
  }

  /** Counts the attempt before the slow check, or many at once would all slip through. */
  #attempt(client: string): void {
    const recent = (this.#attempts.get(client) ?? []).filter((t) => t > Date.now() - WINDOW_MS);
    if (recent.length >= MAX_ATTEMPTS) throw new PodkilnError('rate_limited', 'Too many attempts; wait a minute');
    this.#attempts.set(client, [...recent, Date.now()]);
  }
}
