import { PodkilnError, RegistryInput, registryOf } from '@podkiln/shared';
import { asc, eq } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { registries } from '../db/schema.ts';
import type { RegistryAuth, Runtime } from '../runtime/types.ts';
import { decryptSecret, encryptSecret } from './secrets.ts';

type Row = typeof registries.$inferSelect;
const view = ({ password: _, ...rest }: Row) => rest;
const missing = (id: string) => new PodkilnError('registry_not_found', 'No such registry', { id });

/** Sign-ins for private images. A password goes to its own registry and nowhere else. */
export class RegistryService {
  readonly #db: Db;
  readonly #key: Buffer;
  readonly #runtime: Pick<Runtime, 'checkLogin'>;
  constructor(db: Db, key: Buffer, runtime: Pick<Runtime, 'checkLogin'>) {
    this.#db = db;
    this.#key = key;
    this.#runtime = runtime;
  }

  async list() {
    return (await this.#rows()).map(view);
  }

  async create(input: RegistryInput) {
    const { host, username, password } = RegistryInput.parse(input);
    if (password === undefined) throw new PodkilnError('invalid_input', 'A new sign-in needs a password');
    await this.#free(host);
    return this.#save({ host, username, password }, (values) => this.#db.insert(registries).values(values).returning());
  }

  /** Without a password, the stored one stays, but only for the same registry. */
  async update(id: string, input: RegistryInput) {
    const { host, username, password } = RegistryInput.parse(input);
    const [old] = await this.#db.select().from(registries).where(eq(registries.id, id));
    if (!old) throw missing(id);
    if (password === undefined && host !== old.host)
      throw new PodkilnError('invalid_input', 'Another registry needs its own password');
    await this.#free(host, id);
    const auth = { host, username, password: password ?? decryptSecret(old.password, this.#key) };
    return this.#save(auth, (values) =>
      this.#db
        .update(registries)
        .set({ ...values, updatedAt: new Date() })
        .where(eq(registries.id, id))
        .returning(),
    );
  }

  async remove(id: string): Promise<void> {
    const gone = await this.#db.delete(registries).where(eq(registries.id, id)).returning({ id: registries.id });
    if (gone.length === 0) throw missing(id);
  }

  async authFor(image: string): Promise<RegistryAuth | undefined> {
    const [row] = await this.#db
      .select()
      .from(registries)
      .where(eq(registries.host, registryOf(image)));
    return row && this.#open(row);
  }

  /** All of them, for a build that says only later which images it needs. */
  async auths(): Promise<RegistryAuth[]> {
    return (await this.#rows()).map((r) => this.#open(r));
  }

  #rows() {
    return this.#db.select().from(registries).orderBy(asc(registries.host));
  }

  #open({ host, username, password }: Row): RegistryAuth {
    return { host, username, password: decryptSecret(password, this.#key) };
  }

  async #free(host: string, except?: string): Promise<void> {
    const [taken] = await this.#db.select({ id: registries.id }).from(registries).where(eq(registries.host, host));
    if (taken && taken.id !== except) throw new PodkilnError('conflict', `There is a sign-in for ${host} already`);
  }

  /** Asks the registry first, so a typing error shows here and not at the next start. */
  async #save(auth: RegistryAuth, write: (values: RegistryAuth) => Promise<Row[]>) {
    await this.#runtime.checkLogin(auth);
    const [row] = await write({ ...auth, password: encryptSecret(auth.password, this.#key) });
    if (!row) throw new Error('the database did not return the registry');
    return view(row);
  }
}
