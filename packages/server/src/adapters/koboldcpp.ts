import { type Adapter, getJson } from './types.ts';

const PASSIVE = new Set([
  '/api/v1/model',
  '/v1/models',
  '/api/v1/info/version',
  '/api/v1/config/max_context_length',
  '/api/extra/version',
  '/api/extra/perf',
  '/api/extra/true_max_context_length',
  '/api/extra/abort',
  '/api/extra/generate/check',
  '/sdapi/v1/sd-models',
  '/sdapi/v1/options',
]);

export const koboldcpp: Adapter = {
  async ready(base) {
    try {
      const { result } = (await getJson(`${base}/api/v1/model`)) as { result?: string };
      if (result && result !== 'inactive') return true;
      // Without a text model the name stays "inactive", but the pod can still draw, speak or listen.
      const can = (await getJson(`${base}/api/extra/version`)) as Record<string, unknown>;
      return ['txt2img', 'transcribe', 'tts', 'embeddings', 'music'].some((what) => can[what] === true);
    } catch {
      return false;
    }
  },
  async busy(base) {
    const perf = (await getJson(`${base}/api/extra/perf`)) as { idle?: number; queue?: number };
    return perf.idle === 0 || (perf.queue ?? 0) > 0;
  },
  isPassive: (_method, path) => PASSIVE.has(path),
  answerAsleep(path, pod) {
    const model = pod.models.find((m) => m.role === 'text') ?? pod.models[0];
    const name = `koboldcpp/${model?.name ?? pod.name}`;
    switch (path) {
      case '/v1/models':
        return { status: 200, body: { object: 'list', data: [{ id: name, object: 'model', owned_by: 'koboldcpp' }] } };
      case '/api/v1/model':
        return { status: 200, body: { result: name } };
      case '/api/v1/info/version':
        return { status: 200, body: { result: '1.2.5' } };
      case '/api/extra/version':
        return { status: 200, body: { result: 'KoboldCpp', version: '1.127.1' } };
      case '/api/extra/abort':
        return { status: 200, body: { success: 'false', done: 'false' } };
      default:
        return null;
    }
  },
};
