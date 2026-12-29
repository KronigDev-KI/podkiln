import { AppSpec, PodkilnError } from '@podkiln/shared';
import { and, asc, eq, ne } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { appPods, apps } from '../db/schema.ts';
import { decryptSecret, encryptSecret, hashToken, randomToken } from './secrets.ts';

type Row = typeof apps.$inferSelect;

export class AppService {
  readonly #db: Db;
  readonly #key: Buffer;
  constructor(db: Db, key: Buffer) {
    this.#db = db;
    this.#key = key;
  }

  async list() {
    const rows = await this.#db.select().from(apps).orderBy(asc(apps.name));
    return Promise.all(rows.map((r) => this.#view(r)));
  }

  async get(id: string) {
    const [row] = await this.#db.select().from(apps).where(eq(apps.id, id));
    if (!row) throw new PodkilnError('app_not_found', 'No such app', { id });
    return this.#view(row);
  }

  async getBySlug(slug: string) {
    const [row] = await this.#db.select().from(apps).where(eq(apps.slug, slug));
    if (!row) throw new PodkilnError('app_not_found', 'No such app', { slug });
    return this.#view(row);
  }

  async findByEndpoint(secret: string) {
    const [row] = await this.#db
      .select()
      .from(apps)
      .where(eq(apps.endpointHash, hashToken(secret)));
    return row ? this.#view(row) : null;
  }

  async create(input: AppSpec) {
    const { podIds, ...spec } = this.#check(input);
    const id = await this.#guardSlug(spec.slug, () =>
      this.#db.transaction(async (tx) => {
        const [row] = await tx
          .insert(apps)
          .values({ ...spec, ...this.#newEndpoint(), activePodId: spec.defaultPodId })
          .returning({ id: apps.id });
        const appId = row?.id ?? '';
        if (podIds.length) await tx.insert(appPods).values(podIds.map((podId) => ({ appId, podId })));
        return appId;
      }),
    );
    return this.get(id);
  }

  async update(id: string, input: AppSpec) {
    const { podIds, ...spec } = this.#check(input);
    const old = await this.get(id);
    const activePodId = old.activePodId && podIds.includes(old.activePodId) ? old.activePodId : spec.defaultPodId;
    await this.#guardSlug(spec.slug, () =>
      this.#db.transaction(async (tx) => {
        await tx
          .update(apps)
          .set({ ...spec, activePodId, updatedAt: new Date() })
          .where(eq(apps.id, id));
        await tx.delete(appPods).where(eq(appPods.appId, id));
        if (podIds.length) await tx.insert(appPods).values(podIds.map((podId) => ({ appId: id, podId })));
      }),
    );
    return this.get(id);
  }

  async remove(id: string): Promise<void> {
    await this.get(id);
    await this.#db.delete(apps).where(eq(apps.id, id));
  }

  /** Makes a pod the one behind the app's address. */
  async select(id: string, podId: string): Promise<void> {
    const app = await this.get(id);
    if (!app.podIds.includes(podId))
      throw new PodkilnError('pod_not_allowed', 'This app may not use that pod', { podId });
    await this.#db.update(apps).set({ activePodId: podId }).where(eq(apps.id, id));
  }

  async selectedByOthers(podId: string, appId: string): Promise<boolean> {
    const rows = await this.#db
      .select({ id: apps.id })
      .from(apps)
      .where(and(eq(apps.activePodId, podId), ne(apps.id, appId)))
      .limit(1);
    return rows.length > 0;
  }

  async endpointSecret(id: string): Promise<string> {
    const [row] = await this.#db.select({ secret: apps.endpointSecret }).from(apps).where(eq(apps.id, id));
    if (!row) throw new PodkilnError('app_not_found', 'No such app', { id });
    return decryptSecret(row.secret, this.#key);
  }

  async rotateEndpoint(id: string): Promise<string> {
    await this.get(id);
    const next = this.#newEndpoint();
    await this.#db
      .update(apps)
      .set({ ...next, updatedAt: new Date() })
      .where(eq(apps.id, id));
    return decryptSecret(next.endpointSecret, this.#key);
  }

  #newEndpoint() {
    const secret = randomToken();
    return { endpointHash: hashToken(secret), endpointSecret: encryptSecret(secret, this.#key) };
  }

  #check(input: AppSpec): AppSpec {
    const spec = AppSpec.parse(input);
    if (spec.defaultPodId && !spec.podIds.includes(spec.defaultPodId)) {
      throw new PodkilnError('pod_not_allowed', 'The default pod must be on the list', { podId: spec.defaultPodId });
    }
    return { ...spec, podIds: [...new Set(spec.podIds)] };
  }

  async #guardSlug<T>(slug: string, run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (e) {
      const cause = ((e as { cause?: unknown }).cause ?? e) as { code?: string };
      if (cause.code === '23505') throw new PodkilnError('conflict', 'This short name is taken', { slug });
      throw e;
    }
  }

  async #view(row: Row) {
    const { endpointHash: _hash, endpointSecret: _secret, ...rest } = row;
    const list = await this.#db.select({ podId: appPods.podId }).from(appPods).where(eq(appPods.appId, row.id));
    return { ...rest, podIds: list.map((p) => p.podId) };
  }
}

export type AppView = Awaited<ReturnType<AppService['get']>>;
