import { type Adapter, getJson, statusOf } from './types.ts';

export const comfyui: Adapter = {
  ready: async (base) => (await statusOf(`${base}/system_stats`)) === 200,
  async busy(base) {
    const q = (await getJson(`${base}/queue`)) as { queue_running?: unknown[]; queue_pending?: unknown[] };
    return (q.queue_running?.length ?? 0) + (q.queue_pending?.length ?? 0) > 0;
  },
  isPassive: (method, path) =>
    method === 'GET' && /^(?:\/api)?\/(?:queue|system_stats|ws|history(?:\/.*)?)$/.test(path),
};
