import { sql } from 'drizzle-orm';
import { metrics, settings } from './db/schema.ts';
import type { Kiln } from './kiln.ts';

const GB = 1024;
const PODS = [
  { key: 'cinder', name: 'Cinder 70B', gb: 46, template: 'text', model: 'Cinder-70B-Q4_K_M' },
  { key: 'ember', name: 'Ember 24B', gb: 19, template: 'text', model: 'Ember-24B-Q5_K_M' },
  { key: 'image', name: 'Image Studio', gb: 24, template: 'image', model: null },
  { key: 'video', name: 'Video Studio', gb: 52, template: 'image', model: null },
  { key: 'coder', name: 'Coder 32B', gb: 26, template: 'code', model: 'Coder-32B-Q5_K_M' },
  { key: 'mini', name: 'Coder 8B', gb: 8, template: 'code', model: 'Coder-8B-Q4_K_M' },
] as const;
const APPS = [
  { name: 'Storyteller', slug: 'storyteller', pods: ['cinder', 'ember'], policy: null },
  { name: 'Atelier', slug: 'atelier', pods: ['image', 'video'], policy: 'ask' },
  { name: 'Copilot', slug: 'copilot', pods: ['coder', 'mini'], policy: 'replace' },
] as const;

/** Fills an empty demo with examples, once. What the visitor deletes stays deleted. */
export async function seedDemo(kiln: Kiln): Promise<void> {
  const [first] = await kiln.db
    .insert(settings)
    .values({ key: 'demo', value: true })
    .onConflictDoNothing()
    .returning({ key: settings.key });
  if (!first || (await kiln.pods.list()).length > 0) return;

  const make = async (name: string, icon: string, adapter: 'koboldcpp' | 'comfyui', container: number) => {
    const modelRoles = adapter === 'koboldcpp' ? ['text'] : [];
    const spec = { image: `example/${adapter}:1`, icon, adapter, modelRoles, ports: [{ container, web: true }] };
    return (await kiln.templates.create({ name, spec } as never)).id;
  };
  const templates = {
    text: await make('Story model', 'message', 'koboldcpp', 5001),
    code: await make('Code model', 'code', 'koboldcpp', 5001),
    image: await make('Image workflow', 'image', 'comfyui', 8188),
  };
  await kiln.models.scan();
  const { models: files } = await kiln.models.overview();
  const ids: Record<string, string> = {};
  for (const p of PODS) {
    const file = files.find((m) => m.name === p.model);
    const models = file ? [{ modelId: file.id, role: 'text' }] : [];
    const input = { name: p.name, templateId: templates[p.template], manualMB: p.gb * GB, models };
    ids[p.key] = (await kiln.pods.create(input as never)).id;
  }
  for (const { name, slug, pods, policy } of APPS) {
    const podIds = pods.map((key) => ids[key] ?? '');
    await kiln.apps.create({ name, slug, policy, podIds, defaultPodId: podIds[0] ?? null, wakeOnRequest: true });
  }
  // A day that looks like one: three jobs, quiet in between.
  await kiln.db.insert(metrics).select(sql`
    select now() - n * interval '1 minute', 10, jsonb_build_object(
      'gpuUsedMB', case when on_ then 98304 else 28672 end, 'memUsedMB', case when on_ then 102400 else 32768 end,
      'gpuPct', case when on_ then 84 + n % 7 else 2 + n % 3 end, 'cpuPct', case when on_ then 21 + n % 5 else 4 end,
      'tempC', case when on_ then 66 + n % 4 else 41 + n % 3 end, 'powerW', case when on_ then 108 + n % 9 else 14 + n % 4 end)
    from (select n, (n between 40 and 300 or n between 520 and 700 or n between 1000 and 1240) as on_
      from generate_series(1, 1435) n) day`);
  for (const key of ['cinder', 'image', 'coder'])
    await kiln.coordinator.request({ podId: ids[key] ?? '', origin: 'manual', policy: 'rule' });
}

/** Lets the first running text pod write now and then, so a demo has something to show. */
export function keepDemoBusy(kiln: Kiln): () => void {
  const since = Date.now();
  let running = false;
  const timer = setInterval(async () => {
    // Works for 40 seconds without a gap, then rests for 20.
    if (running || (Date.now() - since) % 60_000 >= 40_000) return;
    running = true;
    try {
      const pods = (await kiln.pods.list()).filter((p) => p.state === 'ready' && p.adapter === 'koboldcpp');
      const live = pods[0] && kiln.coordinator.livePod(pods.find((p) => p.name.startsWith('Cinder'))?.id ?? pods[0].id);
      if (live) await (await fetch(`${live.address}/api/v1/generate`, { method: 'POST' })).text();
    } catch {
      // The pod was stopped meanwhile.
    } finally {
      running = false;
    }
  }, 100);
  return () => clearInterval(timer);
}
