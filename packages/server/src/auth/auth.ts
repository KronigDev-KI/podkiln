import { timingSafeEqual } from 'node:crypto';
import { PodkilnError } from '@podkiln/shared';
import { eq, lt, ne } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { admin, sessions } from '../db/schema.ts';
import { hashToken, randomToken } from '../services/secrets.ts';
import { hashPassword, verifyPassword } from './password.ts';

const SESSION_MS = 30 * 86_400_000;
const WINDOW_MS = 60_000;
const MAX_FAILURES = 5;

const same = (a: string, b: string) => timingSafeEqual(Buffer.from(hashToken(a)), Buffer.from(hashToken(b)));

export class AuthService {
  readonly #db: Db;
  readonly #code = randomToken(9);
  /** Failed attempts per client address within the last minute. */
  readonly #failures = new Map<string, number[]>();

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
    this.#guard(client);
    if (!same(code, this.#code)) {
      this.#fail(client);
      throw new PodkilnError('invalid_setup_code', 'The setup code is wrong; it is in the container log');
    }
    const created = await this.#db
      .insert(admin)
      .values({ id: 1, passwordHash: await hashPassword(password) })
      .onConflictDoNothing()
      .returning();
    if (created.length === 0) throw new PodkilnError('already_set_up', 'Podkiln already has an owner');
    return this.#open();
  }

  async login(password: string, client: string): Promise<string> {
    this.#guard(client);
    if (!(await this.#matches(password))) {
      this.#fail(client);
      throw new PodkilnError('invalid_credentials', 'Wrong password');
    }
    this.#failures.delete(client);
    return this.#open();
  }

  /** Changes the password and signs out everywhere else. */
  async changePassword(current: string, next: string, token: string, client: string): Promise<void> {
    this.#guard(client);
    if (!(await this.#matches(current))) {
      this.#fail(client);
      throw new PodkilnError('invalid_credentials', 'Wrong password');
    }
    await this.#db.update(admin).set({ passwordHash: await hashPassword(next) });
    await this.#db.delete(sessions).where(ne(sessions.tokenHash, hashToken(token)));
  }

  async check(token: string): Promise<boolean> {
    const [row] = await this.#db
      .select()
      .from(sessions)
      .where(eq(sessions.tokenHash, hashToken(token)));
    return Boolean(row && row.expiresAt.getTime() > Date.now());
  }

  async logout(token: string): Promise<void> {
    await this.#db.delete(sessions).where(eq(sessions.tokenHash, hashToken(token)));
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

  #guard(client: string): void {
    const recent = (this.#failures.get(client) ?? []).filter((t) => t > Date.now() - WINDOW_MS);
    if (recent.length === 0) this.#failures.delete(client);
    else this.#failures.set(client, recent);
    if (recent.length >= MAX_FAILURES) throw new PodkilnError('rate_limited', 'Too many attempts; wait a minute');
  }

  #fail(client: string): void {
    this.#failures.set(client, [...(this.#failures.get(client) ?? []), Date.now()]);
  }
}
