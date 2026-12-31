import type { RemoteFile } from '@podkiln/shared';
import {
  type AnyPgColumn,
  bigint,
  bigserial,
  boolean,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';

const at = (name: string) => timestamp(name, { withTimezone: true });
const createdAt = () => at('created_at').notNull().defaultNow();
const updatedAt = () => at('updated_at').notNull().defaultNow();

export const podState = pgEnum('pod_state', ['stopped', 'queued', 'starting', 'ready', 'stopping', 'error']);
export const policy = pgEnum('policy', ['rule', 'ask', 'replace']);
export const modelRole = pgEnum('model_role', ['text', 'image', 'vae', 'mmproj', 'other']);
export const requestOrigin = pgEnum('request_origin', ['manual', 'api', 'wake']);
export const requestState = pgEnum('request_state', [
  'waiting',
  'needs_confirmation',
  'starting',
  'ready',
  'failed',
  'cancelled',
  'expired',
]);
export const keyScope = pgEnum('key_scope', ['admin', 'app']);

export const settings = pgTable('settings', { key: text().primaryKey(), value: jsonb().notNull() });

/** Exactly one row (id 1) once setup is done. */
export const admin = pgTable('admin', {
  id: integer().primaryKey(),
  passwordHash: text('password_hash').notNull(),
  createdAt: createdAt(),
});

export const sessions = pgTable('sessions', {
  tokenHash: text('token_hash').primaryKey(),
  expiresAt: at('expires_at').notNull(),
  createdAt: createdAt(),
});

export const templates = pgTable('templates', {
  id: uuid().primaryKey().defaultRandom(),
  name: text().notNull(),
  spec: jsonb().notNull(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const pods = pgTable('pods', {
  id: uuid().primaryKey().defaultRandom(),
  name: text().notNull(),
  templateId: uuid('template_id').references(() => templates.id, { onDelete: 'set null' }),
  spec: jsonb().notNull(),
  state: podState().notNull().default('stopped'),
  error: text(),
  containerId: text('container_id'),
  address: text(),
  port: integer().unique(),
  protected: boolean().notNull().default(false),
  idleLimitSec: integer('idle_limit_sec').notNull().default(600),
  /** Stop after this much idle time even without a conflict. Null: never. */
  idleStopSec: integer('idle_stop_sec'),
  manualMB: integer('manual_mb'),
  measuredPeakMB: integer('measured_peak_mb'),
  estimateMB: integer('estimate_mb').notNull().default(0),
  /** Start again after a restart of the server. */
  autoStart: boolean('auto_start').notNull().default(false),
  /** Started and not stopped on purpose since. A crash does not change it, and neither does the machine going down. */
  wanted: boolean().notNull().default(false),
  wakeOnVisit: boolean('wake_on_visit').notNull().default(true),
  openAccess: boolean('open_access').notNull().default(false),
  startedAt: at('started_at'),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const models = pgTable('models', {
  id: uuid().primaryKey().defaultRandom(),
  name: text().notNull(),
  /** Relative to the models folder. For split files, the first part. */
  path: text().notNull().unique(),
  sizeBytes: bigint('size_bytes', { mode: 'number' }).notNull(),
  source: text(),
  sha256: text(),
  /** Known, but no longer in the folder. */
  missing: boolean().notNull().default(false),
  createdAt: createdAt(),
});

export const downloadState = pgEnum('download_state', ['queued', 'running', 'checking', 'failed']);
/** Only what is still to do. A finished download becomes a model. */
export const downloads = pgTable('downloads', {
  id: uuid().primaryKey().defaultRandom(),
  name: text().notNull(),
  folder: text().notNull(),
  files: jsonb().$type<RemoteFile[]>().notNull(),
  /** Names of the files this download has completed. */
  made: jsonb().$type<string[]>().notNull().default([]),
  state: downloadState().notNull().default('queued'),
  error: text(),
  receivedBytes: bigint('received_bytes', { mode: 'number' }).notNull().default(0),
  totalBytes: bigint('total_bytes', { mode: 'number' }),
  createdAt: createdAt(),
});

export const podModels = pgTable(
  'pod_models',
  {
    podId: uuid('pod_id')
      .notNull()
      .references(() => pods.id, { onDelete: 'cascade' }),
    modelId: uuid('model_id')
      .notNull()
      .references(() => models.id, { onDelete: 'restrict' }),
    role: modelRole().notNull(),
  },
  (t) => [primaryKey({ columns: [t.podId, t.role, t.modelId] })],
);

/** Named folders below `volumes` in the data folder. */
export const volumes = pgTable('volumes', {
  id: uuid().primaryKey().defaultRandom(),
  name: text().notNull(),
  folder: text().notNull().unique(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const podVolumes = pgTable(
  'pod_volumes',
  {
    podId: uuid('pod_id')
      .notNull()
      .references(() => pods.id, { onDelete: 'cascade' }),
    volumeId: uuid('volume_id')
      .notNull()
      .references(() => volumes.id, { onDelete: 'restrict' }),
    /** Empty for the program itself. */
    sidecar: text().notNull().default(''),
    container: text().notNull(),
    readOnly: boolean('read_only').notNull().default(false),
  },
  (t) => [primaryKey({ columns: [t.podId, t.sidecar, t.container] })],
);

export const apps = pgTable('apps', {
  id: uuid().primaryKey().defaultRandom(),
  slug: text().notNull().unique(),
  name: text().notNull(),
  /** Null: use the global policy. */
  policy: policy(),
  wakeOnRequest: boolean('wake_on_request').notNull().default(true),
  defaultPodId: uuid('default_pod_id').references((): AnyPgColumn => pods.id, { onDelete: 'set null' }),
  activePodId: uuid('active_pod_id').references((): AnyPgColumn => pods.id, { onDelete: 'set null' }),
  endpointHash: text('endpoint_hash').notNull().unique(),
  endpointSecret: text('endpoint_secret').notNull(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const appPods = pgTable(
  'app_pods',
  {
    appId: uuid('app_id')
      .notNull()
      .references(() => apps.id, { onDelete: 'cascade' }),
    podId: uuid('pod_id')
      .notNull()
      .references(() => pods.id, { onDelete: 'cascade' }),
  },
  (t) => [primaryKey({ columns: [t.appId, t.podId] })],
);

/** Sign-ins for registries with private images. */
export const registries = pgTable('registries', {
  id: uuid().primaryKey().defaultRandom(),
  host: text().notNull().unique(),
  username: text().notNull(),
  /** Encrypted. */
  password: text().notNull(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const apiKeys = pgTable('api_keys', {
  id: uuid().primaryKey().defaultRandom(),
  name: text().notNull(),
  hash: text().notNull().unique(),
  prefix: text().notNull(),
  scope: keyScope().notNull(),
  appId: uuid('app_id').references(() => apps.id, { onDelete: 'cascade' }),
  lastUsedAt: at('last_used_at'),
  createdAt: createdAt(),
});

export const requests = pgTable(
  'requests',
  {
    id: uuid().primaryKey().defaultRandom(),
    podId: uuid('pod_id')
      .notNull()
      .references(() => pods.id, { onDelete: 'cascade' }),
    appId: uuid('app_id').references(() => apps.id, { onDelete: 'set null' }),
    origin: requestOrigin().notNull(),
    policy: policy().notNull(),
    state: requestState().notNull(),
    /** Pods that would be stopped, and pods in the way. */
    proposal: jsonb().$type<string[]>().notNull().default([]),
    blockers: jsonb().$type<string[]>().notNull().default([]),
    error: text(),
    expiresAt: at('expires_at'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('requests_state_idx').on(t.state)],
);

/** Names are copied so entries stay readable after a pod or app is deleted. */
export const audit = pgTable(
  'audit',
  {
    id: bigserial({ mode: 'number' }).primaryKey(),
    at: at('at').notNull().defaultNow(),
    actor: text().notNull(),
    action: text().notNull(),
    podId: uuid('pod_id'),
    podName: text('pod_name'),
    appId: uuid('app_id'),
    appName: text('app_name'),
    detail: jsonb().notNull().default({}),
  },
  (t) => [index('audit_at_idx').on(t.at)],
);

export const metrics = pgTable(
  'metrics',
  {
    at: at('at').notNull(),
    /** Seconds covered by the row: 10 for raw samples, 900 for averages. */
    resolution: integer().notNull(),
    data: jsonb().notNull(),
  },
  (t) => [primaryKey({ columns: [t.resolution, t.at] })],
);
