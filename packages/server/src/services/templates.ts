import {
  exportTemplate,
  PodkilnError,
  type SidecarSpec,
  type TemplateExport,
  TemplateInput,
  type TemplateSpec,
} from '@podkiln/shared';
import { asc, eq } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { templates } from '../db/schema.ts';
import { checkVolumes } from '../runtime/mounts.ts';
import { maskEnv, sealEnv } from './env.ts';

type Row = typeof templates.$inferSelect;

/** Templates from before there were sidecars have none. */
export const specOf = (stored: unknown): TemplateSpec => ({
  ...(stored as TemplateSpec),
  sidecars: sidecarsOf(stored),
});
const sidecarsOf = (stored: unknown) => (stored as Partial<TemplateSpec>).sidecars ?? [];

export const maskSidecars = (list: SidecarSpec[]) => list.map((c) => ({ ...c, env: maskEnv(c.env) }));

const view = (row: Row) => {
  const spec = specOf(row.spec);
  return { ...row, spec: { ...spec, env: maskEnv(spec.env), sidecars: maskSidecars(spec.sidecars) } };
};

export class TemplateService {
  readonly #db: Db;
  readonly #key: Buffer;
  readonly #roots: string[];
  constructor(db: Db, key: Buffer, mountRoots: string[]) {
    this.#db = db;
    this.#key = key;
    this.#roots = mountRoots;
  }

  async list() {
    return (await this.#db.select().from(templates).orderBy(asc(templates.name))).map(view);
  }

  async get(id: string) {
    return view(await this.row(id));
  }

  /** Includes encrypted secrets; for use inside the server only. */
  async row(id: string): Promise<Row> {
    const [row] = await this.#db.select().from(templates).where(eq(templates.id, id));
    if (!row) throw new PodkilnError('template_not_found', 'No such template', { id });
    return row;
  }

  async create(input: TemplateInput) {
    const { name, spec } = TemplateInput.parse(input);
    const [row] = await this.#db
      .insert(templates)
      .values({ name, spec: await this.#seal(spec, null) })
      .returning();
    return view(row as Row);
  }

  async update(id: string, input: TemplateInput) {
    const old = await this.row(id);
    const { name, spec } = TemplateInput.parse(input);
    const [row] = await this.#db
      .update(templates)
      .set({ name, spec: await this.#seal(spec, specOf(old.spec)), updatedAt: new Date() })
      .where(eq(templates.id, id))
      .returning();
    return view(row as Row);
  }

  async remove(id: string): Promise<void> {
    await this.row(id);
    await this.#db.delete(templates).where(eq(templates.id, id));
  }

  async export(id: string): Promise<TemplateExport> {
    const row = await this.row(id);
    return exportTemplate(row.name, specOf(row.spec));
  }

  async #seal(spec: TemplateSpec, stored: TemplateSpec | null): Promise<TemplateSpec> {
    await checkVolumes(
      [spec, ...spec.sidecars].flatMap((c) => c.volumes),
      this.#roots,
    );
    // A secret stays with the container it was entered for.
    const envOf = (name: string) => stored?.sidecars.find((c) => c.name === name)?.env ?? [];
    return {
      ...spec,
      env: sealEnv(spec.env, stored?.env ?? [], this.#key),
      sidecars: spec.sidecars.map((c) => ({ ...c, env: sealEnv(c.env, envOf(c.name), this.#key) })),
    };
  }
}
