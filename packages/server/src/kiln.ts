import { and, inArray, lt } from 'drizzle-orm';
import { type Adapter, adapters } from './adapters/index.ts';
import { Activity } from './coordinator/activity.ts';
import { Coordinator } from './coordinator/coordinator.ts';
import type { Db } from './db/client.ts';
import { requests } from './db/schema.ts';
import { EventBus } from './events.ts';
import { History } from './host/history.ts';
import type { HostProbe, HostSample } from './host/types.ts';
import { reporter } from './log.ts';
import type { ModelStore } from './models/types.ts';
import type { ResolvedPod, Runtime } from './runtime/types.ts';
import { AppService } from './services/apps.ts';
import { AuditLog } from './services/audit.ts';
import { ImageService } from './services/images.ts';
import { ModelService } from './services/models.ts';
import { PodService } from './services/pods.ts';
import { RegistryService } from './services/registries.ts';
import { SettingsService } from './services/settings.ts';
import { TemplateService } from './services/templates.ts';
import { VolumeService } from './services/volumes.ts';
import { sendAskWebhook } from './webhook.ts';

export type KilnOptions = {
  db: Db;
  runtime: Runtime;
  probe: HostProbe;
  store: ModelStore;
  secretKey: Buffer;
  mountRoots: string[];
  podPorts: { from: number; to: number };
  now?: () => number;
  readyPollMs?: number;
  adapterFor?: (pod: ResolvedPod) => Adapter;
};

/** Wires the parts together. HTTP comes on top, in app.ts. */
export async function createKiln(o: KilnOptions) {
  const now = o.now ?? Date.now;
  const adapterFor = o.adapterFor ?? ((pod: ResolvedPod) => adapters[pod.adapter]);
  const events = new EventBus();
  const activity = new Activity(now);
  const settings = new SettingsService(o.db);
  const audit = new AuditLog(o.db);
  const templates = new TemplateService(o.db, o.secretKey, o.mountRoots);
  const pods = new PodService(o.db, o.secretKey, o.mountRoots, o.podPorts, templates);
  const volumes = new VolumeService(o.db, o.mountRoots, o.runtime, now);
  const apps = new AppService(o.db, o.secretKey);
  const models = new ModelService({ db: o.db, store: o.store, key: o.secretKey, events });
  const registries = new RegistryService(o.db, o.secretKey, o.runtime);
  const images = new ImageService({ db: o.db, runtime: o.runtime, registries, events });
  const coordinator = new Coordinator({
    db: o.db,
    runtime: o.runtime,
    probe: o.probe,
    pods,
    apps,
    settings,
    audit,
    activity,
    events,
    adapterFor,
    authFor: (image) => registries.authFor(image),
    now,
    readyPollMs: o.readyPollMs ?? 500,
    onAsk: (r) =>
      void sendAskWebhook(r, { settings, pods, apps }).catch((e) => console.error('webhook failed:', e.message)),
  });
  await coordinator.init();

  const history = new History(o.db);
  const timers: NodeJS.Timeout[] = [];
  let latest: HostSample | null = null;
  let samples = 0;

  async function sample(): Promise<void> {
    latest = await o.probe.read();
    events.emit({ type: 'metrics', sample: latest });
    if (samples++ % 5 === 0) await history.record(latest);
  }
  async function tidy(): Promise<void> {
    await history.compact();
    await audit.prune();
    const old = new Date(Date.now() - 30 * 86_400_000);
    const over = ['ready', 'failed', 'expired', 'cancelled'] as const;
    await o.db.delete(requests).where(and(lt(requests.updatedAt, old), inArray(requests.state, [...over])));
  }
  const every = (ms: number, what: string, run: () => Promise<void>) => {
    const report = reporter(what);
    timers.push(
      setInterval(
        () =>
          run().then(
            () => report(null),
            (e) => report(e),
          ),
        ms,
      ),
    );
  };

  return {
    db: o.db,
    runtime: o.runtime,
    probe: o.probe,
    events,
    activity,
    settings,
    audit,
    templates,
    pods,
    volumes,
    apps,
    models,
    registries,
    images,
    coordinator,
    adapterFor,
    history,
    sample,
    latest: () => latest,
    /** Starts the regular work. Tests drive it by hand instead. */
    start() {
      coordinator.start();
      void coordinator.resume();
      void models.start().catch((e) => console.error('looking for models failed:', e.message));
      every(2000, 'reading the machine', sample);
      void tidy().catch((e) => console.error('tidying up failed:', e.message));
      every(3_600_000, 'tidying up', tidy);
    },
    async close() {
      timers.forEach(clearInterval);
      await models.close();
      await images.close();
      await coordinator.close();
    },
  };
}

export type Kiln = Awaited<ReturnType<typeof createKiln>>;
