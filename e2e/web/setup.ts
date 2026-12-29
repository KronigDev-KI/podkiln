import { execFile } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { promisify } from 'node:util';
import { request } from '@playwright/test';

const run = promisify(execFile);

/** One server per language, so both can be tested at the same time. */
export const SERVERS = {
  de: { name: 'podkiln-e2e-de', port: 18_271, podPorts: '18310-18359' },
  en: { name: 'podkiln-e2e-en', port: 18_272, podPorts: '18360-18409' },
};
export const PASSWORD = 'a long password';
export const session = (project: string) => `.superpowers/session-${project}.json`;

export async function compose(name: string, ...args: string[]): Promise<string> {
  const server = Object.values(SERVERS).find((s) => s.name === name);
  const env = {
    ...process.env,
    PODKILN_PORT: String(server?.port),
    PODKILN_POD_PORTS: server?.podPorts,
    PODKILN_DEMO: '1',
  };
  const command = ['compose', '-p', name, '-f', 'compose.demo.yml', ...args];
  return (await run('docker', command, { env, maxBuffer: 1 << 26 })).stdout;
}

/** Starts the real image with the example pods and signs in once for all tests. */
export default async function setup() {
  await mkdir('.superpowers', { recursive: true });
  await compose(SERVERS.de.name, 'build');
  await Promise.all(
    Object.entries(SERVERS).map(async ([project, { name, port }]) => {
      await compose(name, 'down', '-v');
      await compose(name, 'up', '-d', '--wait');
      const code = (await compose(name, 'logs', 'podkiln')).match(/Setup code: (\S+)/)?.[1];
      const context = await request.newContext({ baseURL: `http://127.0.0.1:${port}` });
      const res = await context.post('/api/auth/setup', { data: { code, password: PASSWORD } });
      if (!res.ok()) throw new Error(`Setup answered ${res.status()}`);
      await context.storageState({ path: session(project) });
      await context.dispose();
    }),
  );
  return async () => {
    await Promise.all(Object.values(SERVERS).map(({ name }) => compose(name, 'down', '-v')));
  };
}
