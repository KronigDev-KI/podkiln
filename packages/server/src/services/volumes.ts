import { setTimeout as sleep } from 'node:timers/promises';
import { PodkilnError, VolumeInput } from '@podkiln/shared';
import { asc, eq } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { pods, podVolumes, volumes } from '../db/schema.ts';
import { checkMount } from '../runtime/mounts.ts';
import type { Runtime } from '../runtime/types.ts';

/** All volumes are below this folder of the data folder, and nothing else is. */
const ROOT = 'volumes';
export const volumePath = (folder: string) => `${ROOT}/${folder}`;
/** Measuring reads every folder, so opening the page again and again must not repeat it each time. */
const SIZE_TTL_MS = 30_000;
/** Very large volumes take longer; the list does not wait for them, a later look has their size. */
const PATIENCE_MS = 5000;

const slug = (name: string) =>
  name
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .slice(0, 40)
    .replace(/^-+|-+$/g, '') || 'volume';

/** Named folders for the files of pods. They outlive the pods that use them. */
export class VolumeService {
  readonly #db: Db;
  readonly #roots: string[];
  readonly #runtime: Pick<Runtime, 'folderSizes' | 'removeFolder'>;
  readonly #now: () => number;
  /** `until` is set once the measuring is done. */
  #sizes: { until: number; found: Promise<Record<string, number> | null> } | null = null;

  constructor(
    db: Db,
    mountRoots: string[],
    runtime: Pick<Runtime, 'folderSizes' | 'removeFolder'>,
    now: () => number = Date.now,
  ) {
    this.#db = db;
    this.#roots = mountRoots;
    this.#runtime = runtime;
    this.#now = now;
  }

  async list() {
    const [rows, uses] = await Promise.all([
      this.#db.select().from(volumes).orderBy(asc(volumes.name)),
      this.#db
        .select({ volumeId: podVolumes.volumeId, id: pods.id, name: pods.name })
        .from(podVolumes)
        .innerJoin(pods, eq(pods.id, podVolumes.podId))
        .orderBy(asc(pods.name)),
    ]);
    const sizes = rows.length > 0 ? await this.#measure() : {};
    return rows.map(({ folder, ...row }) => {
      const used = uses.filter((u) => u.volumeId === row.id);
      return {
        ...row,
        path: volumePath(folder),
        sizeBytes: sizes === null ? null : (sizes[folder] ?? 0),
        // A pod can have the same volume in two places.
        pods: [...new Map(used.map(({ id, name }) => [id, { id, name }])).values()],
      };
    });
  }

  async get(id: string) {
    const found = (await this.list()).find((v) => v.id === id);
    if (!found) throw missing(id);
    return found;
  }

  async create(input: VolumeInput) {
    const { name } = VolumeInput.parse(input);
    const id = crypto.randomUUID();
    // The id keeps two volumes with the same name apart, also after one was renamed.
    const folder = `${slug(name)}-${id.slice(0, 8)}`;
    const [row] = await this.#db.insert(volumes).values({ id, name, folder }).returning();
    if (!row) throw new Error('the database did not return the new volume');
    const { folder: _, ...rest } = row;
    return {
      ...rest,
      path: volumePath(folder),
      sizeBytes: 0 as number | null,
      pods: [] as { id: string; name: string }[],
    };
  }

  /** The folder keeps its name, so running pods do not notice. */
  async rename(id: string, input: VolumeInput) {
    const { name } = VolumeInput.parse(input);
    const [row] = await this.#db
      .update(volumes)
      .set({ name, updatedAt: new Date() })
      .where(eq(volumes.id, id))
      .returning({ id: volumes.id });
    if (!row) throw missing(id);
    return this.get(id);
  }

  /** Removes the files too. If that fails, the volume stays in the list. */
  async remove(id: string): Promise<void> {
    await this.#db.transaction(async (tx) => {
      // The lock keeps a pod from taking the volume while its files are being removed.
      const [row] = await tx.select().from(volumes).where(eq(volumes.id, id)).for('update');
      if (!row) throw missing(id);
      const [user] = await tx
        .select({ name: pods.name })
        .from(podVolumes)
        .innerJoin(pods, eq(pods.id, podVolumes.podId))
        .where(eq(podVolumes.volumeId, id))
        .limit(1);
      if (user) throw new PodkilnError('volume_in_use', `The pod "${user.name}" uses this volume`, { id });
      await tx.delete(volumes).where(eq(volumes.id, id));
      await this.#runtime.removeFolder(await checkMount(ROOT, this.#roots), row.folder);
    });
    this.#sizes = null;
  }

  async #measure(): Promise<Record<string, number> | null> {
    if (!this.#sizes || this.#now() > this.#sizes.until) {
      const found = checkMount(ROOT, this.#roots)
        .then((root) => this.#runtime.folderSizes(root))
        .catch((e: Error) => {
          // The list is useful without sizes.
          console.error('measuring volumes failed:', e.message);
          return null;
        })
        .finally(() => {
          mine.until = this.#now() + SIZE_TTL_MS;
        });
      const mine = { until: Number.POSITIVE_INFINITY, found };
      this.#sizes = mine;
    }
    const patience = new AbortController();
    try {
      return await Promise.race([this.#sizes.found, sleep(PATIENCE_MS, null, { signal: patience.signal, ref: false })]);
    } finally {
      patience.abort();
    }
  }
}

const missing = (id: string) => new PodkilnError('volume_not_found', 'No such volume', { id });
