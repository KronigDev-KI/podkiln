import { exportTemplate, PodkilnError, type TemplateExport, TemplateInput, TemplateSpec } from '@podkiln/shared';
import { asc, eq } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { templates } from '../db/schema.ts';
import { checkMount } from '../runtime/mounts.ts';
import { maskEnv, sealEnv } from './env.ts';

type Row = typeof templates.$inferSelect;

const view = (row: Row) => {
  const spec = row.spec as TemplateSpec;
  return { ...row, spec: { ...spec, env: maskEnv(spec.env) } };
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
      .set({ name, spec: await this.#seal(spec, old.spec as TemplateSpec), tested: false, updatedAt: new Date() })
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
    return exportTemplate(row.name, row.spec as TemplateSpec);
  }

  /** Adds or refreshes a template that ships with Podkiln. */
  async putBuiltin(key: string, name: string, spec: TemplateSpec, tested: boolean): Promise<void> {
    const parsed = TemplateSpec.parse(spec);
    await this.#db
      .insert(templates)
      .values({ builtin: key, name, spec: parsed, tested })
      .onConflictDoNothing({ target: templates.builtin });
  }

  async #seal(spec: TemplateSpec, stored: TemplateSpec | null): Promise<TemplateSpec> {
    for (const v of spec.volumes) await checkMount(v.host, this.#roots);
    return { ...spec, env: sealEnv(spec.env, stored?.env ?? [], this.#key) };
  }
}
