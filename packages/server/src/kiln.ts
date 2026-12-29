import { type Adapter, adapters } from './adapters/index.ts';
import { Activity } from './coordinator/activity.ts';
import { Coordinator, type CoordinatorDeps } from './coordinator/coordinator.ts';
import type { Db } from './db/client.ts';
import { EventBus } from './events.ts';
import type { HostProbe } from './host/types.ts';
import type { ResolvedPod, Runtime } from './runtime/types.ts';
import { AppService } from './services/apps.ts';
import { AuditLog } from './services/audit.ts';
import { PodService } from './services/pods.ts';
import { SettingsService } from './services/settings.ts';
import { TemplateService } from './services/templates.ts';

export type KilnOptions = {
  db: Db;
  runtime: Runtime;
  probe: HostProbe;
  secretKey: Buffer;
  mountRoots: string[];
  podPorts: { from: number; to: number };
  now?: () => number;
  readyPollMs?: number;
  adapterFor?: (pod: ResolvedPod) => Adapter;
  onAsk?: CoordinatorDeps['onAsk'];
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
  const apps = new AppService(o.db, o.secretKey);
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
    now,
    readyPollMs: o.readyPollMs ?? 500,
    ...(o.onAsk && { onAsk: o.onAsk }),
  });
  await coordinator.init();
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
    apps,
    coordinator,
    adapterFor,
    close: () => coordinator.close(),
  };
}

export type Kiln = Awaited<ReturnType<typeof createKiln>>;
