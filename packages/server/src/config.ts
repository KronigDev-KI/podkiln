import { z } from 'zod';

const Env = z.object({
  DATABASE_URL: z.string().min(1),
  /** 32 random bytes, base64. Encrypts secret values stored in the database. */
  PODKILN_SECRET_KEY: z
    .base64()
    .refine((v) => Buffer.from(v, 'base64').length === 32, 'must be 32 bytes, base64 encoded'),
  PODKILN_PORT: z.coerce.number().int().min(1).max(65535).default(7070),
  PODKILN_POD_PORTS: z
    .string()
    .regex(/^\d+-\d+$/)
    .default('7100-7149'),
  /** Folder on the host. Pods may only mount paths below it or below PODKILN_EXTRA_ROOTS. */
  PODKILN_DATA_DIR: z.string().default('/srv/podkiln'),
  PODKILN_EXTRA_ROOTS: z.string().default(''),
  PODKILN_GPU: z.enum(['amd', 'nvidia', 'none']).default('amd'),
  /** Host ids of the video and render groups, separated by ",". */
  PODKILN_GPU_GROUPS: z
    .string()
    .regex(/^(\d+(,\d+)*)?$/)
    .default(''),
  PODKILN_NETWORK: z.string().default('podkiln-pods'),
  /** Host name of the HTTPS proxy, set by compose.https.yml. */
  PODKILN_PROXY: z.string().default(''),
  /** 1: made-up machine with example pods. empty: the same without examples. */
  PODKILN_DEMO: z.enum(['', '0', '1', 'empty']).default(''),
});

export type Config = {
  databaseUrl: string;
  secretKey: Buffer;
  port: number;
  podPorts: { from: number; to: number };
  dataDir: string;
  mountRoots: string[];
  gpu: 'amd' | 'nvidia' | 'none';
  gpuGroups: string[];
  podNetwork: string;
  proxy: string;
  demo: boolean;
  demoContent: boolean;
};

export function loadConfig(env: NodeJS.ProcessEnv): Config {
  const parsed = Env.safeParse(env);
  if (!parsed.success) throw new Error(`Invalid configuration:\n${z.prettifyError(parsed.error)}`);
  const e = parsed.data;
  const [from = 0, to = 0] = e.PODKILN_POD_PORTS.split('-').map(Number);
  if (from > to) throw new Error('Invalid configuration: PODKILN_POD_PORTS must be ascending');
  return {
    databaseUrl: e.DATABASE_URL,
    secretKey: Buffer.from(e.PODKILN_SECRET_KEY, 'base64'),
    port: e.PODKILN_PORT,
    podPorts: { from, to },
    dataDir: e.PODKILN_DATA_DIR,
    mountRoots: [e.PODKILN_DATA_DIR, ...e.PODKILN_EXTRA_ROOTS.split(':').filter(Boolean)],
    gpu: e.PODKILN_GPU,
    gpuGroups: e.PODKILN_GPU_GROUPS.split(',').filter(Boolean),
    podNetwork: e.PODKILN_NETWORK,
    proxy: e.PODKILN_PROXY,
    demo: e.PODKILN_DEMO === '1' || e.PODKILN_DEMO === 'empty',
    demoContent: e.PODKILN_DEMO === '1',
  };
}
