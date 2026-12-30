import { PodkilnError } from '@podkiln/shared';
import type { FastifyRequest } from 'fastify';
import type { AuthService } from './auth.ts';
import type { FoundKey, KeyService } from './keys.ts';

export const SESSION_COOKIE = 'podkiln_session';

/**
 * All session cookies of a request. The page of a pod can plant another one
 * under the same name, and the browser may send that one first.
 * Our tokens are plain base64url, so no decoding is needed.
 */
export const sessionTokens = (cookie = '') =>
  [...cookie.matchAll(/(?:^|;\s*)podkiln_session=([\w-]+)/g)].map((m) => m[1] ?? '');

export type Guard = ReturnType<typeof createGuard>;

export function createGuard(auth: AuthService, keys: KeyService) {
  const bearer = (req: Pick<FastifyRequest, 'headers'>) => req.headers.authorization?.match(/^Bearer (.+)$/i)?.[1];

  async function key(req: FastifyRequest): Promise<FoundKey> {
    const token = bearer(req);
    const found = token ? await keys.find(token) : null;
    if (!found) throw new PodkilnError('unauthorized', 'A valid API key is required');
    return found;
  }

  const signedIn = (req: FastifyRequest) => auth.check(sessionTokens(req.headers.cookie));

  /**
   * Pods run their own web pages on other ports of the same host. Browsers
   * treat those as the same site, so SameSite alone does not stop them.
   */
  function sameOrigin(req: FastifyRequest): void {
    const { origin } = req.headers;
    if (origin === undefined) return;
    if (!URL.canParse(origin) || new URL(origin).host !== req.headers.host) {
      throw new PodkilnError('bad_origin', 'This request came from another website');
    }
  }

  return {
    key,
    signedIn,
    sameOrigin,
    async admin(req: FastifyRequest): Promise<void> {
      if (bearer(req)) {
        if ((await key(req)).scope !== 'admin') throw new PodkilnError('forbidden', 'This key may not do that');
        return;
      }
      if (!(await signedIn(req))) throw new PodkilnError('unauthorized', 'Sign in first');
      if (req.method !== 'GET' && req.method !== 'HEAD') sameOrigin(req);
    },
  };
}
