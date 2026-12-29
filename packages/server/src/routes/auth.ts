import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AuthService } from '../auth/auth.ts';
import { type Guard, SESSION_COOKIE } from '../auth/guard.ts';
import { AuthStatus, SignedIn } from './answers.ts';

const Password = z.string().min(10).max(500).describe('New password');
const tags = ['auth'];

export function authRoutes(auth: AuthService, guard: Guard): FastifyPluginAsync {
  const setCookie = (req: FastifyRequest, reply: FastifyReply, token: string) =>
    reply.setCookie(SESSION_COOKIE, token, {
      path: '/',
      httpOnly: true,
      sameSite: 'strict',
      maxAge: 30 * 86_400,
      secure: req.headers['x-forwarded-proto'] === 'https',
    });

  return async (app) => {
    app.addHook('onRequest', async (req) => {
      if (req.method !== 'GET') guard.sameOrigin(req);
    });

    app.get(
      '/status',
      { schema: { tags, summary: 'Whether an owner exists and you are signed in', response: { 200: AuthStatus } } },
      async (req) => ({
        setUp: await auth.isSetUp(),
        signedIn: await guard.signedIn(req),
      }),
    );

    const Setup = z.strictObject({ code: z.string().describe('Setup code from the log'), password: Password });
    app.post<{ Body: z.infer<typeof Setup> }>(
      '/setup',
      {
        schema: {
          tags,
          summary: 'Create the owner with the code from the log',
          response: { 200: SignedIn },
          errors: ['invalid_setup_code', 'already_set_up', 'rate_limited'],
          body: Setup,
        },
      },
      async (req, reply) => {
        setCookie(req, reply, await auth.setup(req.body.code, req.body.password, req.ip));
        return { signedIn: true };
      },
    );

    const Login = z.strictObject({ password: z.string().max(500).describe('Password') });
    app.post<{ Body: z.infer<typeof Login> }>(
      '/login',
      {
        schema: {
          tags,
          summary: 'Sign in',
          response: { 200: SignedIn },
          errors: ['invalid_credentials', 'rate_limited'],
          body: Login,
        },
      },
      async (req, reply) => {
        setCookie(req, reply, await auth.login(req.body.password, req.ip));
        return { signedIn: true };
      },
    );

    app.post('/logout', { schema: { tags, summary: 'Sign out', response: { 200: SignedIn } } }, async (req, reply) => {
      const token = req.cookies[SESSION_COOKIE];
      if (token) await auth.logout(token);
      reply.clearCookie(SESSION_COOKIE, { path: '/' });
      return { signedIn: false };
    });

    const Change = z.strictObject({ current: z.string().max(500).describe('Current password'), next: Password });
    app.post<{ Body: z.infer<typeof Change> }>(
      '/password',
      {
        schema: {
          tags,
          summary: 'Change the password and sign out everywhere else',
          response: { 200: SignedIn },
          errors: ['unauthorized', 'invalid_credentials', 'forbidden', 'rate_limited'],
          body: Change,
        },
        onRequest: guard.admin,
      },
      async (req) => {
        await auth.changePassword(req.body.current, req.body.next, req.cookies[SESSION_COOKIE] ?? '', req.ip);
        return { signedIn: true };
      },
    );
  };
}
