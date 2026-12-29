import type { ErrorCode } from './errors.ts';
import type { PodState } from './schemas.ts';

export type RequestState = 'waiting' | 'needs_confirmation' | 'starting' | 'ready' | 'failed' | 'cancelled' | 'expired';

export type PodkilnEvent =
  | { type: 'pod'; podId: string; state: PodState; error?: string | null }
  | { type: 'pull'; podId: string; percent: number }
  | {
      type: 'request';
      requestId: string;
      podId: string;
      appId: string | null;
      state: RequestState;
      error?: ErrorCode | null;
    }
  | { type: 'metrics'; sample: unknown };
