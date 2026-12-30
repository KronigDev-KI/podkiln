import { request } from 'undici';
import type { ResolvedPod } from '../runtime/types.ts';

export interface Adapter {
  ready(base: string, pod: ResolvedPod): Promise<boolean>;
  /** Throws when the pod does not answer; callers then treat it as busy. */
  busy(base: string): Promise<boolean>;
  /** Passive requests ask for status. They never start a pod and never count as use. */
  isPassive(method: string, path: string, pod: ResolvedPod): boolean;
  /** Lets clients that probe the connection first see a sleeping pod as reachable. */
  answerAsleep?(path: string, pod: ResolvedPod): { status: number; body: unknown } | null;
}

const TIMEOUT_MS = 4000;
/** A long ComfyUI queue takes a few megabytes. */
const MAX_BYTES = 32 * 1024 ** 2;

// Not fetch(): it refuses ports like 6000 or 6667, which a pod may well use.
const get = (url: string) => request(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });

export async function getJson(url: string): Promise<unknown> {
  const { statusCode, body } = await get(url);
  if (statusCode >= 300) {
    await body.dump();
    throw new Error(`${url} answered ${statusCode}`);
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of body) {
    size += chunk.length;
    if (size > MAX_BYTES) throw new Error(`${url} answered with more than ${MAX_BYTES} bytes`);
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

export async function statusOf(url: string): Promise<number | null> {
  try {
    const { statusCode, body } = await get(url);
    await body.dump();
    return statusCode;
  } catch {
    return null;
  }
}
