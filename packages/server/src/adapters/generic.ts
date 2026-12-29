import { type Adapter, statusOf } from './types.ts';

export const generic: Adapter = {
  async ready(base, pod) {
    const status = await statusOf(base + (pod.healthPath ?? '/'));
    if (status === null) return false;
    return pod.healthPath ? status < 400 : status < 500;
  },
  // Open requests through the proxy are counted separately.
  busy: async () => false,
  isPassive: (method, path, pod) => method === 'GET' && path === pod.healthPath,
};
