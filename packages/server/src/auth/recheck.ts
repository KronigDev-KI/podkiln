import { PodkilnError } from '@podkiln/shared';

export const RECHECK = { everyMs: 25_000 };

/**
 * A key can be deleted while a connection that used it stays open, so long
 * connections are asked again. Only a clear no ends them, not a short problem
 * with the database. Returns how to stop asking.
 */
export function recheck(allowed: () => Promise<unknown>, end: () => void): () => void {
  const timer = setInterval(() => {
    allowed().catch((e) => {
      if (e instanceof PodkilnError) end();
    });
  }, RECHECK.everyMs);
  return () => clearInterval(timer);
}
