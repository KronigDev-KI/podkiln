import {
  DownloadInput,
  type DownloadState,
  type ErrorCode,
  groupFiles,
  modelName,
  PodkilnError,
  type RemoteModel,
} from '@podkiln/shared';
import { asc, eq, inArray, sql } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { downloads, models, podModels, pods, settings } from '../db/schema.ts';
import type { EventBus } from '../events.ts';
import { type ModelStore, SPARE_BYTES } from '../models/types.ts';
import { decryptSecret, encryptSecret } from './secrets.ts';

type Row = typeof downloads.$inferSelect;
const TOKEN = 'huggingface';
/** After the database was away. */
const AGAIN_MS = 2000;

const pathOf = (row: Pick<Row, 'folder'>, name: string) => `${row.folder}/${name}`;
/** Addresses can carry a token in their query. */
const withoutQuery = (address: string) => address.replace(/[?#].*$/, '');

/** Knows every model file and loads new ones, one after the other. */
export class ModelService {
  readonly #db: Db;
  readonly #store: ModelStore;
  readonly #key: Buffer;
  readonly #events: EventBus;
  #current: { id: string; abort: AbortController; done: Promise<void>; made: Set<string> } | null = null;
  #work: Promise<void> | null = null;
  #again = false;
  #closed = false;
  #scan: Promise<void> | null = null;

  constructor(o: { db: Db; store: ModelStore; key: Buffer; events: EventBus }) {
    this.#db = o.db;
    this.#store = o.store;
    this.#key = o.key;
    this.#events = o.events;
  }

  /** Picks up downloads that a restart interrupted. */
  async start(): Promise<void> {
    this.#wake();
    await this.scan();
  }

  async close(): Promise<void> {
    this.#closed = true;
    this.#current?.abort.abort();
    await this.#work;
  }

  /** Resolves once nothing is left to load. */
  async idle(): Promise<void> {
    while (this.#work) await this.#work;
  }

  async overview() {
    const [rows, open, uses, space, token] = await Promise.all([
      this.#db.select().from(models).orderBy(asc(models.name)),
      this.#db.select().from(downloads).orderBy(asc(downloads.createdAt)),
      this.#db
        .select({ modelId: podModels.modelId, id: pods.id, name: pods.name })
        .from(podModels)
        .innerJoin(pods, eq(pods.id, podModels.podId))
        .orderBy(asc(pods.name)),
      // The list is useful without it.
      this.#store.space().catch(() => null),
      this.#token(),
    ]);
    return {
      models: rows.map(({ id, name, path, sizeBytes, source, missing }) => ({
        id,
        name,
        path,
        sizeBytes,
        source,
        missing,
        pods: uses.filter((u) => u.modelId === id).map((u) => ({ id: u.id, name: u.name })),
      })),
      downloads: open.map(view),
      space,
      hasToken: token !== null,
    };
  }

  /** Files put into the folder by hand appear, deleted ones go. */
  scan(): Promise<void> {
    this.#scan ??= this.#look().finally(() => {
      this.#scan = null;
    });
    return this.#scan;
  }

  async #look(): Promise<void> {
    // First the list, then the folder: a download that ends in between is not taken for a deleted file.
    const known = await this.#db.select().from(models);
    const found = await this.#store.scan();
    const paths = new Set(found.map((f) => f.path));
    let changed = false;
    for (const f of found) {
      const old = known.find((k) => k.path === f.path);
      if (old && old.sizeBytes === f.sizeBytes && !old.missing) continue;
      // Reading a large folder takes a while; the file may be gone by now.
      if (!(await this.#store.exists(f.path))) continue;
      changed = true;
      await this.#db
        .insert(models)
        .values(f)
        .onConflictDoUpdate({ target: models.path, set: { sizeBytes: f.sizeBytes, missing: false } });
    }
    for (const k of known) {
      if (paths.has(k.path) || k.missing || (await this.#store.exists(k.path))) continue;
      changed = true;
      // A pod may still name it; then the person should see what is wrong.
      await this.#db.update(models).set({ missing: true }).where(eq(models.id, k.id));
    }
    await this.#db.execute(
      sql`delete from ${models} m where m.missing and not exists (select 1 from ${podModels} p where p.model_id = m.id)`,
    );
    if (changed) this.#events.emit({ type: 'models' });
  }

  async inspect(address: string): Promise<RemoteModel[]> {
    return this.#store.inspect(address, await this.#token());
  }

  async download(input: DownloadInput) {
    const { folder, files } = DownloadInput.parse(input);
    const [set, ...more] = groupFiles(files.map((f) => ({ path: f.name })));
    if (!set || more.length > 0 || set.files.length !== files.length)
      throw new PodkilnError('invalid_input', 'The files have to be one model with all its parts');
    const paths = files.map((f) => pathOf({ folder }, f.name));
    for (const path of paths)
      if (await this.#store.exists(path))
        throw new PodkilnError('model_exists', 'This model is already here', { path });
    const total = files.some((f) => f.sizeBytes === null)
      ? null
      : files.reduce((sum, f) => sum + (f.sizeBytes ?? 0), 0);

    const row = await this.#db.transaction(async (tx) => {
      // One at a time, or two clicks could order the same file twice.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext('podkiln.downloads'))`);
      const open = await tx.select().from(downloads);
      if (open.some((o) => o.files.some((f) => paths.includes(pathOf(o, f.name)))))
        throw new PodkilnError('model_exists', 'This model is already being downloaded', { path: paths[0] });
      await this.#checkSpace(
        (total ?? 0) + open.reduce((sum, o) => sum + Math.max(0, (o.totalBytes ?? 0) - o.receivedBytes), 0),
      );
      const [created] = await tx
        .insert(downloads)
        .values({ name: modelName(set.path), folder, files, totalBytes: total })
        .returning();
      return created as Row;
    });
    this.#events.emit({ type: 'models' });
    this.#wake();
    return view(row);
  }

  async retry(id: string) {
    const [row] = await this.#db
      .update(downloads)
      .set({ state: 'queued', error: null })
      .where(sql`${downloads.id} = ${id} and ${downloads.state} = 'failed'`)
      .returning();
    if (!row) throw new PodkilnError('download_not_found', 'No such failed download', { id });
    this.#events.emit({ type: 'models' });
    this.#wake();
    return view(row);
  }

  async cancel(id: string): Promise<void> {
    const [row] = await this.#db.delete(downloads).where(eq(downloads.id, id)).returning();
    if (!row) throw new PodkilnError('download_not_found', 'No such download', { id });
    const made = new Set(row.made);
    if (this.#current?.id === id) {
      const current = this.#current;
      current.abort.abort();
      // The file is closed only after the loader let go of it.
      await current.done;
      for (const name of current.made) made.add(name);
    }
    const paths = row.files.map((f) => pathOf(row, f.name));
    const [kept] = await this.#db.select().from(models).where(inArray(models.path, paths)).limit(1);
    for (const f of row.files) {
      // Complete parts go too, but only those this download made: somebody may have put a file here by hand.
      await this.#store.discard(pathOf(row, f.name), { finished: !kept && made.has(f.name) });
    }
    this.#events.emit({ type: 'models' });
  }

  async remove(id: string): Promise<void> {
    const [row] = await this.#db.select().from(models).where(eq(models.id, id));
    if (!row) throw new PodkilnError('model_not_found', 'No such model', { id });
    const users = await this.#db
      .select({ id: pods.id, name: pods.name })
      .from(podModels)
      .innerJoin(pods, eq(pods.id, podModels.podId))
      .where(eq(podModels.modelId, id));
    if (users.length) throw new PodkilnError('model_in_use', 'A pod uses this model', { pods: users });
    // First the row: a pod created this moment makes this fail, and the file stays.
    await this.#db
      .delete(models)
      .where(eq(models.id, id))
      .catch(() => {
        throw new PodkilnError('model_in_use', 'A pod uses this model');
      });
    await this.#store.remove(row.path);
    this.#events.emit({ type: 'models' });
  }

  async setToken(token: string | null): Promise<void> {
    if (token === null) await this.#db.delete(settings).where(eq(settings.key, TOKEN));
    else {
      const value = encryptSecret(token, this.#key);
      await this.#db
        .insert(settings)
        .values({ key: TOKEN, value })
        .onConflictDoUpdate({ target: settings.key, set: { value } });
    }
    this.#events.emit({ type: 'models' });
  }

  async #token(): Promise<string | null> {
    const [row] = await this.#db.select().from(settings).where(eq(settings.key, TOKEN));
    return typeof row?.value === 'string' ? decryptSecret(row.value, this.#key) : null;
  }

  async #checkSpace(needed: number): Promise<void> {
    const { freeBytes } = await this.#store.space();
    if (needed + SPARE_BYTES > freeBytes)
      throw new PodkilnError('disk_full', 'There is not enough free disk space', { needed, freeBytes });
  }

  #wake(): void {
    this.#again = true;
    this.#work ??= this.#run()
      .catch((e) => {
        console.error('downloading failed:', e.message);
        setTimeout(() => {
          if (!this.#closed) this.#wake();
        }, AGAIN_MS).unref();
      })
      .finally(() => {
        this.#work = null;
        if (this.#again && !this.#closed) this.#wake();
      });
  }

  async #run(): Promise<void> {
    while (!this.#closed) {
      this.#again = false;
      // Nothing is being loaded here, so these were interrupted by a restart or a database that was away.
      await this.#db
        .update(downloads)
        .set({ state: 'queued' })
        .where(inArray(downloads.state, ['running', 'checking']));
      const [next] = await this.#db
        .select()
        .from(downloads)
        .where(eq(downloads.state, 'queued'))
        .orderBy(asc(downloads.createdAt))
        .limit(1);
      if (!next) return;
      const abort = new AbortController();
      let release = () => {};
      const done = new Promise<void>((resolve) => {
        release = resolve;
      });
      const made = new Set<string>();
      this.#current = { id: next.id, abort, done, made };
      try {
        await this.#load(next, abort.signal, made);
      } finally {
        this.#current = null;
        release();
      }
    }
  }

  async #load(row: Row, signal: AbortSignal, made: Set<string>): Promise<void> {
    let state = 'running' as DownloadState;
    const received = row.files.map(() => 0);
    const sum = () => received.reduce((a, b) => a + b, 0);
    let last = { at: Date.now(), bytes: -1, speed: 0 };
    const tell = (force = false) => {
      const now = Date.now();
      if (!force && now - last.at < 1000) return;
      const bytes = sum();
      const seconds = (now - last.at) / 1000;
      // The first look only says where we start; continued files would seem infinitely fast.
      const speed = last.bytes < 0 || seconds <= 0 ? 0 : Math.max(0, Math.round((bytes - last.bytes) / seconds));
      last = { at: now, bytes, speed };
      this.#events.emit({
        type: 'download',
        downloadId: row.id,
        state,
        receivedBytes: bytes,
        totalBytes: row.totalBytes,
        bytesPerSec: speed,
      });
      void this.#db
        .update(downloads)
        .set({ receivedBytes: bytes })
        .where(eq(downloads.id, row.id))
        .catch(() => {});
    };
    const enter = async (next: DownloadState) => {
      state = next;
      const still = await this.#db
        .update(downloads)
        .set({ state })
        .where(eq(downloads.id, row.id))
        .returning({ id: downloads.id });
      tell(true);
      return still.length > 0;
    };

    try {
      // Cancelled between being picked and now.
      if (!(await enter('running'))) return;
      const token = await this.#token();
      for (const [i, file] of row.files.entries()) {
        const path = pathOf(row, file.name);
        const there = await this.#store.exists(path);
        await this.#store.fetch(path, file, {
          signal,
          token,
          onBytes: (n) => {
            received[i] = n;
            tell();
          },
          onChecking: () => void enter('checking').catch(() => {}),
        });
        if (!there) {
          made.add(file.name);
          await this.#db
            .update(downloads)
            .set({ made: [...new Set([...row.made, ...made])] })
            .where(eq(downloads.id, row.id));
        }
        if (state === 'checking') await enter('running');
      }
      const path = pathOf(row, groupFiles(row.files.map((f) => ({ path: f.name })))[0]?.path ?? '');
      const first = row.files[0];
      await this.#db.transaction(async (tx) => {
        const value = {
          name: row.name,
          path,
          sizeBytes: sum(),
          source: withoutQuery(first?.url ?? ''),
          sha256: row.files.length === 1 ? (first?.sha256 ?? null) : null,
          missing: false,
        };
        const [open] = await tx.delete(downloads).where(eq(downloads.id, row.id)).returning();
        // Cancelled at the last moment.
        if (open) await tx.insert(models).values(value).onConflictDoUpdate({ target: models.path, set: value });
      });
      this.#events.emit({ type: 'models' });
    } catch (e) {
      // Cancelled, or Podkiln is shutting down; then it goes on after the start.
      if (signal.aborted) return;
      const error: ErrorCode = e instanceof PodkilnError ? e.code : 'internal';
      if (error === 'internal') console.error(`downloading "${row.name}" failed:`, e);
      await this.#db
        .update(downloads)
        .set({ state: 'failed', error, receivedBytes: sum() })
        .where(eq(downloads.id, row.id));
      this.#events.emit({ type: 'models' });
    }
  }
}

function view({ files, made: _made, ...row }: Row) {
  return { ...row, parts: files.length, source: withoutQuery(files[0]?.url ?? '') };
}
