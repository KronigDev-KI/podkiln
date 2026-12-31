import {
  type EnvVar,
  type ModelRole,
  mountPath,
  PodkilnError,
  type PodPatch,
  PodSpec,
  type PodState,
  type PodVolume,
  renderEnv,
  renderText,
  type TemplateSpec,
  type Vars,
} from '@podkiln/shared';
import { and, asc, eq, isNotNull, notInArray, sql } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { appPods, apps, models, podModels, pods, podVolumes, volumes } from '../db/schema.ts';
import { needMB } from '../planner/memory.ts';
import { checkBeside, checkVolumes } from '../runtime/mounts.ts';
import type { ResolvedPod } from '../runtime/types.ts';
import { maskEnv, openEnv, sealEnv } from './env.ts';
import { maskSidecars, specOf, type TemplateService } from './templates.ts';
import { volumePath } from './volumes.ts';

type Row = typeof pods.$inferSelect;
/** The template as it was when the pod was made, plus the pod's own values. */
type Stored = { template: TemplateSpec; env: EnvVar[] };
const storedOf = (row: Pick<Row, 'spec'>): Stored => {
  const { template, env } = row.spec as Stored;
  return { template: specOf(template), env };
};
type Model = { id: string; role: ModelRole; name: string; path: string; sizeBytes: number; missing?: boolean };

/** Loaded models need a little more room than their files. */
const MODEL_OVERHEAD = 1.08;
const estimate = (template: TemplateSpec, list: Model[]) =>
  template.memoryMB + Math.ceil((list.reduce((sum, m) => sum + m.sizeBytes, 0) / 1024 / 1024) * MODEL_OVERHEAD);

/** A volume of the pod. `sidecar` is empty for the program itself. */
type Own = { folder: string; sidecar: string; container: string; readOnly: boolean };
const folderOf = (v: Own) => ({ host: volumePath(v.folder), container: v.container, readOnly: v.readOnly });

/** A volume takes the place of a template's folder, so files of a program can move out of the template. */
function mounts(template: TemplateSpec, all: Own[], sidecar = '') {
  const c = sidecar ? template.sidecars.find((x) => x.name === sidecar) : template;
  if (!c) return [];
  const own = all.filter((v) => v.sidecar === sidecar);
  const taken = new Set(own.map((v) => mountPath(v.container)));
  return [...c.volumes.filter((v) => !taken.has(mountPath(v.container))), ...own.map(folderOf)];
}
const allMounts = (template: TemplateSpec, own: Own[]) =>
  ['', ...template.sidecars.map((c) => c.name)].flatMap((name) => mounts(template, own, name));

const modelsAt = (volumes: TemplateSpec['volumes']) => volumes.find((v) => v.host === 'models')?.container;

const isActive = (state: PodState) =>
  state === 'starting' || state === 'ready' || state === 'stopping' || state === 'queued';

/** Covering the models would only show when the program does not find them. */
function keepModels(template: TemplateSpec, own: Omit<Own, 'folder' | 'readOnly'>[]): void {
  for (const c of [{ ...template, name: '' }, ...template.sidecars]) {
    const at = modelsAt(c.volumes);
    if (at && own.some((v) => v.sidecar === c.name && mountPath(v.container) === mountPath(at)))
      throw new PodkilnError('path_taken', `The models are at "${at}" already`, { path: at });
  }
}

const PLACE = { sidecar: podVolumes.sidecar, container: podVolumes.container, readOnly: podVolumes.readOnly };

export class PodService {
  readonly #db: Db;
  readonly #key: Buffer;
  readonly #roots: string[];
  readonly #templates: TemplateService;
  readonly #ports: { from: number; to: number };

  constructor(
    db: Db,
    key: Buffer,
    mountRoots: string[],
    ports: { from: number; to: number },
    templates: TemplateService,
  ) {
    this.#db = db;
    this.#key = key;
    this.#roots = mountRoots;
    this.#ports = ports;
    this.#templates = templates;
  }

  async list() {
    const rows = await this.#db.select().from(pods).orderBy(asc(pods.name));
    return Promise.all(rows.map((r) => this.#view(r)));
  }

  async get(id: string) {
    return this.#view(await this.row(id));
  }

  async row(id: string): Promise<Row> {
    const [row] = await this.#db.select().from(pods).where(eq(pods.id, id));
    if (!row) throw new PodkilnError('pod_not_found', 'No such pod', { id });
    return row;
  }

  async create(input: PodSpec) {
    const spec = PodSpec.parse(input);
    const template = specOf((await this.#templates.row(spec.templateId)).spec);
    const own = await this.#loadVolumes(spec.volumes, template);
    await this.#checkOthers(allMounts(template, own));
    const list = await this.#loadModels(spec.models);
    const stored: Stored = { template, env: sealEnv(spec.env, [], this.#key) };
    const { env: _env, models: _models, volumes: _volumes, appId, ...columns } = spec;
    const id = await this.#db.transaction(async (tx) => {
      // One at a time, or two pods could pick the same port.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext('podkiln.ports'))`);
      const port = template.ports[0]?.web ? await this.#freePort(tx as unknown as Db) : null;
      const [row] = await tx
        .insert(pods)
        .values({ ...columns, spec: stored, port, estimateMB: estimate(template, list) })
        .returning({ id: pods.id });
      const podId = row?.id ?? '';
      if (list.length) await tx.insert(podModels).values(list.map((m) => ({ podId, modelId: m.id, role: m.role })));
      await this.#attach(tx as unknown as Db, podId, spec.volumes);
      if (appId) {
        const [app] = await tx
          .update(apps)
          .set({
            defaultPodId: sql`coalesce(${apps.defaultPodId}, ${podId})`,
            activePodId: sql`coalesce(${apps.activePodId}, ${podId})`,
          })
          .where(eq(apps.id, appId))
          .returning({ id: apps.id });
        if (!app) throw new PodkilnError('app_not_found', 'No such app', { id: appId });
        await tx.insert(appPods).values({ appId, podId });
      }
      return podId;
    });
    return this.get(id);
  }

  /** These settings may change while the pod runs. */
  async update(id: string, patch: PodPatch) {
    await this.row(id);
    await this.#db
      .update(pods)
      .set({ ...patch, updatedAt: new Date() })
      .where(eq(pods.id, id));
    return this.get(id);
  }

  /** Replaces env values and models; only while the pod is stopped. */
  async configure(id: string, config: Pick<PodSpec, 'env' | 'models'>) {
    const row = await this.#stoppedRow(id);
    const old = storedOf(row);
    const list = await this.#loadModels(config.models);
    await this.#db.transaction(async (tx) => {
      await tx.delete(podModels).where(eq(podModels.podId, id));
      if (list.length) await tx.insert(podModels).values(list.map((m) => ({ podId: id, modelId: m.id, role: m.role })));
      await tx
        .update(pods)
        .set({
          spec: { ...old, env: sealEnv(config.env, old.env, this.#key) },
          estimateMB: estimate(old.template, list),
          measuredPeakMB: null,
          updatedAt: new Date(),
        })
        .where(eq(pods.id, id));
    });
    return this.get(id);
  }

  /** Replaces the volumes; only while the pod is stopped. What was measured stays true. */
  async setVolumes(id: string, wanted: PodVolume[]) {
    const row = await this.#stoppedRow(id);
    const { template } = storedOf(row);
    await this.#checkOthers(allMounts(template, await this.#loadVolumes(wanted, template)), id);
    await this.#db.transaction(async (tx) => {
      await tx.delete(podVolumes).where(eq(podVolumes.podId, id));
      await this.#attach(tx as unknown as Db, id, wanted);
      await tx.update(pods).set({ updatedAt: new Date() }).where(eq(pods.id, id));
    });
    return this.get(id);
  }

  async updateFromTemplate(id: string) {
    const row = await this.#stoppedRow(id);
    if (!row.templateId) throw new PodkilnError('template_not_found', 'The template of this pod was deleted');
    const template = specOf((await this.#templates.row(row.templateId)).spec);
    const own = await this.#volumes(id);
    keepModels(template, own);
    await this.#checkOthers(allMounts(template, own), id);
    const port = template.ports[0]?.web ? (row.port ?? (await this.#freePort(this.#db))) : null;
    const estimateMB = estimate(template, await this.#models(id));
    const names = ['', ...template.sidecars.map((c) => c.name)];
    await this.#db.transaction(async (tx) => {
      // What belonged to a sidecar that is gone leaves the pod. The volume and its files stay.
      await tx.delete(podVolumes).where(and(eq(podVolumes.podId, id), notInArray(podVolumes.sidecar, names)));
      await tx
        .update(pods)
        .set({
          spec: { ...storedOf(row), template },
          port,
          estimateMB,
          measuredPeakMB: null,
          updatedAt: new Date(),
        })
        .where(eq(pods.id, id));
    });
    return this.get(id);
  }

  async remove(id: string): Promise<void> {
    await this.#stoppedRow(id);
    await this.#db.delete(pods).where(eq(pods.id, id));
  }

  /** Written by the coordinator, which alone decides about states. */
  async setState(
    id: string,
    state: PodState,
    over: { error?: string | null; containerId?: string | null; address?: string | null } = {},
  ) {
    await this.#db
      .update(pods)
      .set({ state, error: null, ...over, ...(state === 'ready' && { startedAt: new Date() }) })
      .where(eq(pods.id, id));
  }

  /** Whether the pod shall run as far as its owner is concerned. */
  async setWanted(id: string, wanted: boolean): Promise<void> {
    await this.#db.update(pods).set({ wanted }).where(eq(pods.id, id));
  }

  /** Pods that ran until the server went down and shall come back with it. */
  async toResume(): Promise<string[]> {
    const rows = await this.#db
      .select({ id: pods.id })
      .from(pods)
      .where(and(eq(pods.autoStart, true), eq(pods.wanted, true)))
      .orderBy(asc(pods.name));
    return rows.map((r) => r.id);
  }

  async recordPeak(id: string, mb: number): Promise<void> {
    await this.#db.update(pods).set({ measuredPeakMB: mb }).where(eq(pods.id, id));
  }

  /** With `running`, the pod has its models in memory already and does not need the files. */
  async resolve(id: string, { running = false } = {}): Promise<ResolvedPod> {
    const row = await this.row(id);
    const { template, env } = storedOf(row);
    const list = await this.#models(id);
    const lost = list.find((m) => m.missing);
    if (lost && !running)
      throw new PodkilnError('model_not_found', `The file of "${lost.name}" is gone`, { id: lost.id });
    // Every container may have the models in a place of its own.
    const varsFor = (folders: TemplateSpec['volumes']) => {
      const vars: Vars = { 'pod.name': row.name };
      for (const m of list) {
        vars[`model.${m.role}.name`] = m.name;
        vars[`model.${m.role}.path`] = `${mountPath(modelsAt(folders) ?? '/models')}/${m.path}`;
      }
      return vars;
    };
    // An own secret without a value must not hide the one of the template.
    const given = env.filter(
      (e) => e.kind !== 'secret' || e.value !== undefined || !template.env.some((x) => x.name === e.name),
    );
    const volumes = await this.#volumes(id);
    const folders = await checkVolumes(allMounts(template, volumes), this.#roots);
    await checkBeside(folders, await this.#volumesOfOthers(id), this.#roots);
    const own = new Set(given.map((e) => e.name));
    const merged = openEnv([...template.env.filter((e) => !own.has(e.name)), ...given], this.#key);
    const container = async (
      c: Pick<TemplateSpec, 'image' | 'command' | 'gpu' | 'volumes'>,
      env: EnvVar[],
      name = '',
    ) => {
      const vars = varsFor(c.volumes);
      return {
        image: c.image,
        ...(c.command && { command: c.command.map((part) => renderText(part, vars)) }),
        env: renderEnv(env, vars),
        volumes: await checkVolumes(mounts(template, volumes, name), this.#roots),
        gpu: c.gpu,
      };
    };
    return {
      id,
      name: row.name,
      ...(await container(template, merged)),
      sidecars: await Promise.all(
        template.sidecars.map(async (c) => ({
          name: c.name,
          ...(await container(c, openEnv(c.env, this.#key), c.name)),
          ...(c.port && { port: c.port }),
          ...(c.healthPath && { healthPath: c.healthPath }),
        })),
      ),
      containerPort: template.ports[0]?.container ?? 80,
      adapter: template.adapter,
      models: list.map(({ role, name }) => ({ role, name })),
      ...(template.healthPath && { healthPath: template.healthPath }),
      ...(template.busyCpuPct && { busyCpuPct: template.busyCpuPct }),
      memoryMB: needMB(row).mb,
      graceSec: template.graceSec,
      startTimeoutSec: template.startTimeoutSec,
    };
  }

  async #view(row: Row) {
    const { spec: _, wanted: _w, ...rest } = row;
    const { template, env } = storedOf(row);
    return {
      ...rest,
      need: needMB(row),
      image: template.image,
      icon: template.icon ?? null,
      adapter: template.adapter,
      env: maskEnv(env),
      /** What it took over from its template, which may have changed since. */
      template: {
        env: maskEnv(template.env),
        modelRoles: template.modelRoles ?? [],
        memoryMB: template.memoryMB,
        volumes: template.volumes,
        sidecars: maskSidecars(template.sidecars),
      },
      models: (await this.#models(row.id)).map(({ id, role, name }) => ({ id, role, name })),
      volumes: (await this.#volumes(row.id)).map(({ folder: _f, sidecar, ...v }) => ({
        ...v,
        sidecar: sidecar || null,
      })),
    };
  }

  async #volumesOfOthers(id?: string) {
    const [rows, own] = await Promise.all([
      this.#db.select({ id: pods.id, spec: pods.spec }).from(pods),
      this.#db
        .select({ podId: podVolumes.podId, folder: volumes.folder, ...PLACE })
        .from(podVolumes)
        .innerJoin(volumes, eq(volumes.id, podVolumes.volumeId)),
    ]);
    return rows
      .filter((r) => r.id !== id)
      .flatMap((r) =>
        allMounts(
          storedOf(r).template,
          own.filter((v) => v.podId === r.id),
        ),
      );
  }

  /** Says early what `resolve` would refuse later, for this pod or for one that exists already. */
  async #checkOthers(folders: TemplateSpec['volumes'], id?: string): Promise<void> {
    const others = await this.#volumesOfOthers(id);
    await checkBeside(folders, others, this.#roots);
    await checkBeside(others, folders, this.#roots, false);
  }

  async #stoppedRow(id: string): Promise<Row> {
    const row = await this.row(id);
    if (isActive(row.state)) throw new PodkilnError('pod_running', 'Stop the pod first', { id, state: row.state });
    return row;
  }

  #models(podId: string): Promise<Model[]> {
    return this.#db
      .select({
        id: models.id,
        role: podModels.role,
        name: models.name,
        path: models.path,
        sizeBytes: models.sizeBytes,
        missing: models.missing,
      })
      .from(podModels)
      .innerJoin(models, eq(models.id, podModels.modelId))
      .where(eq(podModels.podId, podId))
      .orderBy(asc(podModels.role), asc(models.name));
  }

  #volumes(podId: string) {
    return this.#db
      .select({ volumeId: volumes.id, name: volumes.name, folder: volumes.folder, ...PLACE })
      .from(podVolumes)
      .innerJoin(volumes, eq(volumes.id, podVolumes.volumeId))
      .where(eq(podVolumes.podId, podId))
      .orderBy(asc(podVolumes.sidecar), asc(podVolumes.container));
  }

  async #loadVolumes(wanted: PodVolume[], template: TemplateSpec): Promise<Own[]> {
    const lost = wanted.find((v) => v.sidecar && !template.sidecars.some((c) => c.name === v.sidecar));
    if (lost)
      throw new PodkilnError('invalid_input', `There is no container "${lost.sidecar}"`, { name: lost.sidecar });
    keepModels(
      template,
      wanted.map((v) => ({ container: v.container, sidecar: v.sidecar ?? '' })),
    );
    return Promise.all(
      wanted.map(async ({ volumeId, container, readOnly, sidecar }) => {
        const [v] = await this.#db.select().from(volumes).where(eq(volumes.id, volumeId));
        if (!v) throw new PodkilnError('volume_not_found', 'No such volume', { id: volumeId });
        return { folder: v.folder, sidecar: sidecar ?? '', container, readOnly };
      }),
    );
  }

  async #attach(tx: Db, podId: string, wanted: PodVolume[]): Promise<void> {
    if (wanted.length === 0) return;
    await tx
      .insert(podVolumes)
      .values(wanted.map((v) => ({ ...v, podId, sidecar: v.sidecar ?? '', container: mountPath(v.container) })));
  }

  async #loadModels(wanted: PodSpec['models']): Promise<Model[]> {
    return Promise.all(
      wanted.map(async ({ modelId, role }) => {
        const [m] = await this.#db.select().from(models).where(eq(models.id, modelId));
        if (!m) throw new PodkilnError('not_found', 'No such model', { id: modelId });
        return { id: m.id, role, name: m.name, path: m.path, sizeBytes: m.sizeBytes };
      }),
    );
  }

  async #freePort(db: Db): Promise<number | null> {
    const { from, to } = this.#ports;
    if (to === 0) return null; // ports are switched off
    const taken = new Set(
      (await db.select({ port: pods.port }).from(pods).where(isNotNull(pods.port))).map((r) => r.port),
    );
    for (let port = from; port <= to; port++) if (!taken.has(port)) return port;
    throw new PodkilnError('no_free_port', 'Every pod port is taken', { from, to });
  }
}
