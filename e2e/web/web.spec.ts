import { test as base, expect, type Page } from '@playwright/test';
import { de } from '../../packages/web/src/i18n/de.ts';
import { en, type Messages } from '../../packages/web/src/i18n/en.ts';
import { WIKI_PAGES } from '../../packages/web/src/wiki/pages.ts';
import { compose, PASSWORD, SERVERS } from './setup.ts';

/** `t` has the texts in the language of the browser, `quiet` fails a test whose page reported an error. */
const test = base.extend<{ t: Messages; quiet: undefined }>({
  t: async ({ locale }, use) => use(locale?.startsWith('de') ? de : en),
  quiet: [
    async ({ page }, use) => {
      const problems: string[] = [];
      page.on('pageerror', (e) => problems.push(e.message));
      page.on('console', (m) => {
        // The browser itself logs every refused request, and refusals are part of the design.
        if (m.type() === 'error' && !m.text().startsWith('Failed to load resource')) problems.push(m.text());
      });
      await use(undefined);
      expect(problems).toEqual([]);
    },
    { auto: true },
  ],
});

const PAGES = [
  '/',
  '/apps',
  '/apps/new',
  '/pods',
  '/pods/new',
  '/activity',
  '/templates',
  '/templates/new',
  '/models',
  '/volumes',
  '/images',
  '/settings',
  '/reference',
  '/reference/postV1AppsSlugActivate',
  '/reference/getAdminEvents',
  '/reference/postAdminImagesBuildsFiles',
  ...WIKI_PAGES.map((name) => `/wiki/${name}`),
];
const RUNNING = ['Cinder 70B', 'Coder 32B', 'Image Studio'];

// biome-ignore lint/suspicious/noExplicitAny: tests look at arbitrary JSON
async function api(page: Page, method: string, path: string, data?: unknown): Promise<any> {
  const res = await page.request.fetch(`/api/admin${path}`, { method, data });
  expect(res.ok(), `${method} ${path}: ${res.status()}`).toBe(true);
  return res.status() === 204 ? null : res.json();
}
const pods = (page: Page) =>
  api(page, 'GET', '/pods') as Promise<{ id: string; name: string; state: string; port: number }[]>;

test.beforeEach(async ({ page }) => {
  // Back to the three pods every test starts with.
  for (const p of await pods(page)) if (!RUNNING.includes(p.name)) await api(page, 'POST', `/pods/${p.id}/stop`);
  for (const p of await pods(page))
    if (RUNNING.includes(p.name) && p.state !== 'ready') await api(page, 'POST', `/pods/${p.id}/start`, {});
  await expect
    .poll(async () =>
      (await pods(page))
        .filter((p) => p.state === 'ready')
        .map((p) => p.name)
        .sort(),
    )
    .toEqual(RUNNING);
});

const row = (page: Page, name: string) => page.getByRole('row').filter({ hasText: name });

async function askForVideo(page: Page, t: Messages) {
  await page.goto('/pods');
  await page.getByRole('button', { name: `${t.pods.start}: Video Studio` }).click();
  const dialog = page.getByRole('dialog', { name: /Video Studio/ });
  await expect(dialog).toContainText('Video Studio');
  return dialog;
}

test('every page fits the screen and speaks the language of the browser', async ({ page, t, locale }) => {
  // More than thirty pages, each loaded anew.
  test.slow();
  for (const path of PAGES) {
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(page.locator('.wait')).toHaveCount(0);
    await expect(page.locator('html')).toHaveAttribute('lang', locale?.slice(0, 2) ?? '');
    const over = await page.locator('.scroll').evaluate((e) => e.scrollWidth - e.clientWidth);
    expect(over, path).toBe(0);
  }
  await page.goto('/apps');
  await expect(page.getByText(t.apps.lead)).toBeVisible();
});

test('a start that needs room says what has to stop, and does it', async ({ page, t }) => {
  const dialog = await askForVideo(page, t);
  await expect(dialog.getByRole('checkbox')).toHaveCount(3);
  await dialog.getByRole('button', { name: t.ask.confirm }).click();
  await expect(dialog).toBeHidden();
  await expect(row(page, 'Video Studio')).toContainText(t.state.idle);
  const off = (await pods(page)).filter((p) => RUNNING.includes(p.name) && p.state !== 'ready');
  expect(off.length).toBeGreaterThan(0);
});

test('I choose myself what stops, and too little is not accepted', async ({ page, t }) => {
  const dialog = await askForVideo(page, t);
  const box = (name: string) => dialog.getByRole('checkbox', { name });
  for (const name of RUNNING) await box(name).setChecked(name === 'Coder 32B');
  await expect(dialog.getByRole('button', { name: t.ask.confirm })).toBeDisabled();
  await box('Image Studio').check();
  await dialog.getByRole('button', { name: t.ask.confirm }).click();
  await expect(row(page, 'Video Studio')).toContainText(t.state.idle);
  const ready = (await pods(page)).filter((p) => p.state === 'ready').map((p) => p.name);
  expect(ready.sort()).toEqual(['Cinder 70B', 'Video Studio']);
});

test('cancelling changes nothing', async ({ page, t }) => {
  const dialog = await askForVideo(page, t);
  await dialog.getByRole('button', { name: t.common.cancel }).click();
  await expect(dialog).toBeHidden();
  expect(
    (await pods(page))
      .filter((p) => p.state === 'ready')
      .map((p) => p.name)
      .sort(),
  ).toEqual(RUNNING);
});

test('switching the model of an app asks as well', async ({ page, t }) => {
  await page.goto('/apps');
  await page.getByRole('button', { name: `${t.apps.model}: Image Studio` }).click();
  await page.getByRole('menuitem', { name: /Video Studio/ }).click();
  const dialog = page.getByRole('dialog', { name: /Video Studio/ });
  await expect(dialog).toContainText(t.ask.confirm);
  await dialog.getByRole('button', { name: t.common.cancel }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('button', { name: `${t.apps.model}: Image Studio` })).toBeVisible();
});

test('a pod shows its facts, log and variables', async ({ page, t }) => {
  await page.goto('/pods');
  await row(page, 'Coder 32B')
    .getByRole('button', { name: /Coder 32B/ })
    .first()
    .click();
  await expect(page.getByText('example/koboldcpp:1')).toBeVisible();
  await page.getByRole('tab', { name: t.pods.env }).click();
  await expect(page.getByText(t.pods.noEnv)).toBeVisible();
  await page.getByRole('tab', { name: t.pods.logs }).click();
  await expect(page.getByRole('tabpanel', { name: t.pods.logs })).not.toBeEmpty();
});

test('a running pod leads to its web page right from the list', async ({ page, t }) => {
  const { port } = (await pods(page)).find((p) => p.name === 'Coder 32B') ?? {};
  for (const path of ['/', '/pods']) {
    await page.goto(path);
    const link = row(page, 'Coder 32B').getByRole('link', { name: `${t.common.open}: Coder 32B` });
    await expect(link).toHaveAttribute('href', `http://127.0.0.1:${port}/`);
    await expect(link).toHaveAttribute('target', '_blank');
  }
  // Opening the page of a pod that is off starts it, unless its owner does not want that.
  const video = (await pods(page)).find((p) => p.name === 'Video Studio') ?? { id: '', port: 0 };
  const off = row(page, 'Video Studio').getByRole('link');
  await expect(off).toHaveAttribute('href', `http://127.0.0.1:${video.port}/`);
  await api(page, 'PATCH', `/pods/${video.id}`, { wakeOnVisit: false });
  await page.reload();
  await expect(row(page, 'Video Studio')).toBeVisible();
  await expect(off).toHaveCount(0);
  await api(page, 'PATCH', `/pods/${video.id}`, { wakeOnVisit: true });
  // Next to the apps the list is narrow, and nothing may stick out of it.
  await page.goto('/');
  // Without a graphics card, drawing the chip again for every width takes seconds.
  await page.addStyleTag({ content: '.hero { display: none }' });
  for (const width of [390, 900, 1200, 1240, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(row(page, 'Coder 32B').getByRole('link')).toBeVisible();
    // Measured at the edges, because the width of a container does not tell what sticks out of it.
    const over = await page.locator('table.pods').evaluate((e) => {
      const right = (x: typeof e) => x.getBoundingClientRect().right;
      return Math.max(...[...e.querySelectorAll<typeof e>('a, button')].map(right)) - right(e);
    });
    expect(over, `${width}`).toBeLessThan(1);
  }
  await page.goto('/pods');
  const opened = page.waitForEvent('popup');
  await row(page, 'Coder 32B').getByRole('link').click();
  await expect(await opened).toHaveURL(`http://127.0.0.1:${port}/`);
});

test('a template becomes a pod, and a stored secret survives saving', async ({ page, t }, info) => {
  const name = `Made in ${info.project.name}`;
  await page.goto('/pods/new');
  await page.getByRole('button', { name: t.common.create, exact: true }).click();
  await expect(page.getByText(t.invalid.required).first()).toBeVisible();

  await page.getByLabel(t.common.name, { exact: true }).first().fill(name);
  await page.getByRole('button', { name: t.env.add }).click();
  await page.getByRole('textbox', { name: t.env.name, exact: true }).last().fill('API_TOKEN');
  await page.getByRole('combobox', { name: t.env.kind }).selectOption('secret');
  await page.getByLabel(`${t.env.value} API_TOKEN`).fill('hidden-value');
  await page.getByRole('button', { name: t.common.create, exact: true }).click();
  await expect(row(page, name)).toBeVisible();

  const { id } = (await pods(page)).find((p) => p.name === name) ?? { id: '' };
  await page.goto(`/pods/${id}`);
  await expect(page.getByPlaceholder(t.env.keep)).toHaveValue('');
  await page.getByRole('button', { name: t.common.save, exact: true }).click();
  await expect(row(page, name)).toBeVisible();
  const saved = await api(page, 'GET', `/pods/${id}`);
  expect(JSON.stringify(saved)).toContain('API_TOKEN');
  expect(JSON.stringify(saved)).not.toContain('hidden-value');
  await api(page, 'DELETE', `/pods/${id}`);
});

test('a volume is made in the form of a pod, listed, renamed and deleted', async ({ page, t }, info) => {
  const [name, volume] = [`Keeps in ${info.project.name}`, `Files ${info.project.name}`];
  await page.goto('/pods/new');
  await page.getByLabel(t.common.name, { exact: true }).first().fill(name);
  await page.getByRole('button', { name: t.volumes.new }).click();
  const dialog = page.getByRole('dialog', { name: t.volumes.new });
  await dialog.getByRole('button', { name: t.common.create }).click();
  await expect(dialog.getByText(t.invalid.required)).toBeVisible();
  await dialog.getByLabel(t.common.name).fill(volume);
  await dialog.getByRole('button', { name: t.common.create }).click();
  await expect(dialog).toBeHidden();

  const path = page.getByLabel(t.templateForm.container);
  await expect(path).toHaveValue('/data');
  await path.fill('/proc');
  await page.getByRole('button', { name: t.common.create, exact: true }).click();
  await expect(page.getByText(t.invalid.mount)).toBeVisible();
  await path.fill('/keep');
  await page.getByRole('button', { name: t.common.create, exact: true }).click();
  await row(page, name).getByRole('button', { name }).first().click();
  await expect(page.getByRole('complementary', { name })).toContainText('/keep');

  await page.goto('/volumes');
  const entry = page.getByRole('listitem').filter({ hasText: volume });
  await expect(entry).toContainText(t.volumes.usedBy(name));
  await entry.getByRole('button', { name: t.common.delete }).click();
  await expect(page.getByText(t.volumes.inUse(name)).first()).toBeVisible();
  await entry.getByRole('button', { name: t.volumes.rename }).click();
  const rename = page.getByRole('dialog', { name: t.volumes.rename });
  await rename.getByLabel(t.common.name).fill(`${volume} 2`);
  await rename.getByRole('button', { name: t.common.save }).click();
  await expect(entry).toContainText(`${volume} 2`);

  const { id } = (await pods(page)).find((p) => p.name === name) ?? { id: '' };
  await page.goto(`/pods/${id}`);
  await page.getByRole('button', { name: `${t.common.remove} ${volume} 2` }).click();
  await page.getByRole('button', { name: t.common.save, exact: true }).click();
  await expect(row(page, name)).toBeVisible();
  await api(page, 'DELETE', `/pods/${id}`);
  await page.goto('/volumes');
  await entry.getByRole('button', { name: t.common.delete }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: t.common.delete }).click();
  await expect(entry).toHaveCount(0);
});

test('the server going away is said, and coming back is noticed', async ({ page, t }, info) => {
  test.setTimeout(60_000);
  const { name } = SERVERS[info.project.name as keyof typeof SERVERS];
  await page.goto('/pods');
  await expect(row(page, 'Cinder 70B')).toBeVisible();
  await compose(name, 'pause', 'podkiln');
  await expect(page.getByText(t.common.lost)).toBeVisible({ timeout: 25_000 });
  await compose(name, 'unpause', 'podkiln');
  await expect(page.getByText(t.common.lost)).toBeHidden({ timeout: 25_000 });
});

test('a session that ends while a form is open costs nothing that was typed', async ({ page, t }) => {
  await page.goto('/templates/new');
  await page.getByLabel(t.common.name, { exact: true }).first().fill('Half finished');
  await page.context().clearCookies();
  await expect(page.getByLabel(t.auth.password)).toBeVisible();
  // Nothing of the inside opens on top of the login.
  await page.keyboard.press('Control+k');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.getByLabel(t.auth.password).fill(PASSWORD);
  await page.getByRole('button', { name: t.auth.signIn }).click();
  await expect(page.getByLabel(t.common.name, { exact: true }).first()).toHaveValue('Half finished');
  await expect(page).toHaveTitle(`${t.templates.new} · Podkiln`);
});

test('a server that is away for a moment does not take the form with it', async ({ page, t }) => {
  await page.goto('/templates/new');
  await page.getByLabel(t.common.name, { exact: true }).first().fill('Half finished');
  await page.route('**/api/admin/templates', (r) => r.abort());
  await page.waitForTimeout(2500);
  const failed = page.waitForEvent('requestfailed');
  await page.evaluate("window.dispatchEvent(new Event('visibilitychange'))");
  await failed;
  await page.waitForTimeout(2500);
  await expect(page.getByLabel(t.common.name, { exact: true }).first()).toHaveValue('Half finished');
});

test('an open page notices that a pod begins to work', async ({ page, t }) => {
  await page.goto('/pods');
  await expect(row(page, 'Image Studio')).toContainText(t.state.idle);
  await page.waitForTimeout(5000);
  const { port } = (await api(page, 'GET', '/pods')).find((p: { name: string }) => p.name === 'Image Studio');
  const work = [0, 1, 2].map(() => page.request.post(`http://127.0.0.1:${port}/prompt`, { data: {} }));
  for (const res of await Promise.all(work)) expect(res.ok()).toBe(true);
  await expect(row(page, 'Image Studio')).toContainText(t.state.busy, { timeout: 5500 });
});

test('a question that lost its dialog is still there after loading the page again', async ({ page, t }) => {
  await askForVideo(page, t);
  await page.reload();
  await page.getByRole('button', { name: t.ask.decide }).click();
  const dialog = page.getByRole('dialog', { name: /Video Studio/ });
  await dialog.getByRole('button', { name: t.common.cancel }).click();
  await expect(page.getByRole('button', { name: t.ask.decide })).toHaveCount(0);
  expect(await api(page, 'GET', '/requests')).toEqual([]);
});

test('an open log follows the pod into its next run', async ({ page, t }) => {
  // It ran before, as most pods did.
  const coder = async () => (await pods(page)).find((p) => p.name === 'Coder 8B');
  await api(page, 'POST', `/pods/${(await coder())?.id}/start`, {});
  await expect.poll(async () => (await coder())?.state).toBe('ready');
  await api(page, 'POST', `/pods/${(await coder())?.id}/stop`);
  await page.goto('/pods');
  await row(page, 'Coder 8B')
    .getByRole('button', { name: /Coder 8B/ })
    .first()
    .click();
  await page.getByRole('tab', { name: t.pods.logs }).click();
  const log = page.getByRole('tabpanel', { name: t.pods.logs });
  await expect(log).toContainText(t.pods.noLogs);
  const { id } = (await pods(page)).find((p) => p.name === 'Coder 8B') ?? { id: '' };
  await api(page, 'POST', `/pods/${id}/start`, {});
  await expect(log).toContainText('Simulated start', { timeout: 6000 });
});

test('numbers stay as they were typed', async ({ page, t }) => {
  await page.goto('/settings');
  const reserve = page.getByLabel(t.settings.reserve);
  await reserve.fill('');
  await reserve.pressSequentially('7.3');
  await expect(reserve).toHaveValue('7.3');
  await page.getByRole('button', { name: t.common.save, exact: true }).first().click();
  await expect(page.getByText(t.common.saved, { exact: true })).toBeVisible();
  await page.reload();
  await expect(reserve).toHaveValue('7.3');
  const settings = await api(page, 'GET', '/settings');
  await api(page, 'PUT', '/settings', { ...settings, reserveMB: 8192 });
});

test('a model is found, downloaded, offered to a pod and deleted', async ({ page, t }) => {
  await page.goto('/models');
  await expect(page.getByText('text/Cinder-70B-Q4_K_M.gguf')).toBeVisible();
  await page.getByRole('button', { name: t.models.add }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel(t.models.address).fill('someone/cinder');
  await dialog.getByRole('button', { name: t.common.search }).click();
  await dialog.getByRole('radio', { name: /mmproj-Cinder/ }).check();
  await expect(dialog.getByLabel(t.models.folder)).toHaveValue('mmproj');
  await dialog.getByRole('button', { name: t.models.load, exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('progressbar', { name: 'mmproj-Cinder-8B-f16' })).toBeVisible();
  await expect(page.getByText('mmproj/mmproj-Cinder-8B-f16.gguf')).toBeVisible();
  const spec = { image: 'example/koboldcpp:1', ports: [{ container: 5001 }], modelRoles: ['text', 'mmproj'] };
  const { id } = await api(page, 'POST', '/templates', { name: 'Sees pictures', spec });
  await page.goto(`/pods/new?template=${id}`);
  await page
    .getByLabel(t.templateForm.role.mmproj, { exact: true })
    .selectOption({ label: `mmproj-Cinder-8B-f16 (819 MB)` });
  await page.goto('/models');
  await page.getByRole('button', { name: `${t.common.delete}: mmproj-Cinder-8B-f16` }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: t.common.delete }).click();
  await expect(page.getByText('mmproj/mmproj-Cinder-8B-f16.gguf')).toBeHidden();
});

test('an imported template is shown before anything is saved', async ({ page, t }) => {
  await page.goto('/templates');
  const spec = {
    image: 'example/surprise:9',
    ports: [{ container: 80 }],
    volumes: [{ host: 'secrets', container: '/look' }],
  };
  const buffer = Buffer.from(JSON.stringify({ podkiln: 1, name: 'From a friend', spec }));
  await page.locator('input[type=file]').setInputFiles({ name: 'x.json', mimeType: 'application/json', buffer });
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('example/surprise:9');
  await expect(dialog).toContainText('secrets → /look');
  await dialog.getByRole('button', { name: t.common.cancel }).click();
  const names = (await api(page, 'GET', '/templates')).map((x: { name: string }) => x.name);
  expect(names).not.toContain('From a friend');
});

test('signing in leads to the page that was asked for', async ({ browser, t, locale, viewport }) => {
  const context = await browser.newContext({ storageState: { cookies: [], origins: [] }, locale, viewport });
  const page = await context.newPage();
  await page.goto('/templates');
  await page.getByLabel(t.auth.password).fill('not the password');
  await page.getByRole('button', { name: t.auth.signIn }).click();
  await expect(page.getByText(t.errors.invalid_credentials)).toBeVisible();
  await page.getByLabel(t.auth.password).fill(PASSWORD);
  await page.getByRole('button', { name: t.auth.signIn }).click();
  await expect(page.getByText(t.templates.lead)).toBeVisible();
  await context.close();
});

test('long names and thirty pods keep the layout', async ({ page }) => {
  const { templateId } = await api(page, 'GET', `/pods/${(await pods(page))[0]?.id}`);
  const made: string[] = [];
  for (let i = 0; i < 24; i++) {
    const name = i ? `Pod ${i}` : 'Donaudampfschifffahrtsgesellschaftskapitän-Q8_K_XL-imatrix'.slice(0, 60);
    made.push((await api(page, 'POST', '/pods', { name, templateId, manualMB: 1024 })).id);
  }
  await api(page, 'POST', `/pods/${made[0]}/start`, {});
  for (const path of ['/', '/pods', '/apps/new']) {
    await page.goto(path);
    await expect(page.getByText(/Donaudampf/).first()).toBeVisible();
    expect(await page.locator('.scroll').evaluate((e) => e.scrollWidth - e.clientWidth), path).toBe(0);
  }
  await expect.poll(async () => (await pods(page)).find((p) => p.id === made[0])?.state).toBe('ready');
  await api(page, 'POST', `/pods/${made[0]}/stop`);
  await expect.poll(async () => (await pods(page)).find((p) => p.id === made[0])?.state).toBe('stopped');
  for (const id of made) await api(page, 'DELETE', `/pods/${id}`);
});

test('the wiki finds a section and opens it there', async ({ page, t }) => {
  await page.goto('/wiki');
  const contents = page.getByRole('navigation', { name: t.nav.wiki });
  await page.getByRole('searchbox').fill('insufficient_total_memory');
  await contents.getByRole('link', { name: new RegExp(t.wiki.pages.troubleshooting) }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(t.wiki.pages.troubleshooting);
  const section = page.locator(`[id="${decodeURIComponent(new URL(page.url()).hash.slice(1))}"]`);
  await expect(section).toBeInViewport();
  await expect(page.getByRole('searchbox')).toHaveValue('');

  // From page to page, always starting at the top.
  const wiki = page.getByRole('contentinfo').or(page.locator('footer.turn'));
  await wiki.getByRole('link', { name: t.wiki.pages.security }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(t.wiki.pages.security);
  expect(await page.locator('.scroll').evaluate((e) => e.scrollTop)).toBe(0);
  await page.goto('/wiki/nothing');
  await expect(page.getByText(t.wiki.missing)).toBeVisible();
});

test('a call can be tried on its page, and a wrong key does not sign out the dashboard', async ({ page, t }) => {
  const r = t.reference;
  await page.goto('/reference/getV1Memory');
  await page.getByLabel(r.key).fill('pk_wrong');
  await page.getByRole('button', { name: r.send }).click();
  await expect(page.getByRole('status').filter({ hasText: '401' })).toContainText('unauthorized');

  const { key } = await api(page, 'POST', '/keys', { name: 'Docs', scope: 'admin' });
  await page.getByLabel(r.key).fill(key);
  await page.getByRole('button', { name: r.send }).click();
  await expect(page.getByRole('status').filter({ hasText: '200' })).toContainText('freeMB');
  // The key is for this call only and never part of the code to copy.
  await expect(page.locator('.codebox').first()).not.toContainText(key);

  // Without a key, as the signed in browser.
  const [pod] = await pods(page);
  await page.goto('/reference/getAdminPodsId');
  await expect(page.getByRole('button', { name: r.send })).toBeDisabled();
  await page.getByLabel('id', { exact: true }).fill(pod?.id ?? '');
  await expect(page.locator('.codebox').first()).toContainText(pod?.id ?? '-');
  await page.getByRole('button', { name: 'Python' }).click();
  await expect(page.locator('.codebox').first()).toContainText('requests.get(');
  await page.getByRole('button', { name: r.send }).click();
  await expect(page.getByRole('status').filter({ hasText: '200' })).toContainText(pod?.name ?? '-');
  for (const k of await api(page, 'GET', '/keys')) if (k.name === 'Docs') await api(page, 'DELETE', `/keys/${k.id}`);
});

test('the API can be saved as a file, for one app also with access', async ({ page, t }) => {
  const r = t.reference;
  const saved = async () => {
    const waiting = page.waitForEvent('download');
    await page.getByRole('button', { name: r.file.save }).click();
    const file = await waiting;
    const chunks: Buffer[] = [];
    for await (const chunk of await file.createReadStream()) chunks.push(chunk);
    return { name: file.suggestedFilename(), text: Buffer.concat(chunks).toString('utf8') };
  };
  await page.goto('/reference');
  await page.getByRole('button', { name: r.file.button }).click();
  const all = await saved();
  expect(all.name).toBe('podkiln-api.md');
  expect(all.text).toContain('/api/admin/pods');
  expect(all.text).not.toMatch(/undefined|\[object/);
  await expect(page.getByRole('dialog')).toHaveCount(0);

  const [app] = await api(page, 'GET', '/apps');
  await page.getByRole('button', { name: r.file.button }).click();
  await page.getByLabel(r.file.scope, { exact: true }).selectOption({ label: app.name });
  await page.getByRole('switch', { name: r.file.access }).click();
  const one = await saved();
  expect(one.text).not.toContain('/api/admin');
  const key = /PODKILN_KEY="(pk_[^"]+)"/.exec(one.text)?.[1] ?? '';
  const res = await page.request.get(`/api/v1/apps/${app.slug}`, { headers: { authorization: `Bearer ${key}` } });
  expect(res.status()).toBe(200);
  for (const k of await api(page, 'GET', '/keys'))
    if (k.name === r.file.keyName(app.name)) await api(page, 'DELETE', `/keys/${k.id}`);
});

test('the version is at the bottom of the sidebar, on phones of the settings', async ({ page, isMobile }) => {
  const { version } = await api(page, 'GET', '/host');
  await page.goto('/settings');
  const shown = page.getByText(`Podkiln ${version}`, { exact: true }).filter({ visible: true });
  await expect(shown).toHaveCount(1);
  if (isMobile) await shown.scrollIntoViewIfNeeded();
  await expect(shown).toBeInViewport();
});

test('a visit starts a pod, for everyone only if its page is open', async ({ page, browser, t, locale }) => {
  const { id, port } = (await pods(page)).find((p) => p.name === 'Coder 8B') ?? { id: '', port: 0 };
  const guest = await browser.newContext({ storageState: { cookies: [], origins: [] }, locale });
  const visit = await guest.newPage();
  const url = `http://127.0.0.1:${port}/`;
  const title = (de: string, en: string) => (locale?.startsWith('de') ? de : en);
  await visit.goto(url);
  await expect(visit.getByRole('heading')).toHaveText(title('Erst anmelden', 'Sign in first'));
  expect((await pods(page)).find((p) => p.id === id)?.state).toBe('stopped');

  await page.goto(`/pods/${id}`);
  await page.getByRole('switch', { name: t.podForm.openAccess }).click();
  await expect(page.getByText(t.podForm.openAccessWakes)).toBeVisible();
  await page.getByRole('switch', { name: t.podForm.autoStart }).click();
  await page.getByRole('button', { name: t.common.save, exact: true }).click();
  await expect(row(page, 'Coder 8B')).toBeVisible();
  expect(await api(page, 'GET', `/pods/${id}`)).toMatchObject({ wakeOnVisit: true, openAccess: true, autoStart: true });

  await visit.goto(url);
  await expect(visit.getByRole('heading')).toHaveText(title('Startet', 'Starting'));
  // The waiting page makes way for the program by itself.
  await expect(visit).toHaveTitle('Simulated pod');
  await guest.close();
  await api(page, 'PATCH', `/pods/${id}`, { openAccess: false, autoStart: false });
});

test('a command runs in a pod, and what it wrote stays while I look elsewhere', async ({ page, t }) => {
  await page.goto('/pods');
  await row(page, 'Coder 32B')
    .getByRole('button', { name: /Coder 32B/ })
    .first()
    .click();
  await page.getByRole('tab', { name: t.pods.console }).click();
  const field = page.getByRole('textbox', { name: t.pods.command });
  await expect(page.getByRole('button', { name: t.pods.run })).toBeDisabled();
  await field.fill('ls /data | head');
  await field.press('Enter');
  const out = page.getByRole('tabpanel', { name: t.pods.console }).getByRole('log');
  await expect(out).toContainText('Nothing ran: ls /data | head');
  await expect(field).toHaveValue('');
  await field.press('ArrowUp');
  await expect(field).toHaveValue('ls /data | head');
  await page.getByRole('tab', { name: t.pods.logs }).click();
  await page.getByRole('tab', { name: t.pods.console }).click();
  await expect(out).toContainText('Nothing ran');
  await page.goto('/activity');
  await expect(page.getByText(t.activity.command).first()).toBeVisible();
});

test('a template with a second container becomes a pod that shows both', async ({ page, t }, info) => {
  const name = `Two in ${info.project.name}`;
  await page.goto('/templates/new');
  await page.getByLabel(t.common.name, { exact: true }).first().fill(name);
  await page.getByRole('textbox', { name: t.templateForm.image, exact: true }).fill('example/site:1');
  await page.getByLabel(t.templateForm.port, { exact: true }).fill('8080');
  await page.getByText(t.templateForm.advanced, { exact: true }).click();
  await page.getByRole('button', { name: t.templateForm.addSidecar }).click();
  const save = page.getByRole('button', { name: t.common.create, exact: true });
  await save.click();
  const beside = page.locator('.sidecar');
  await expect(beside.getByText(t.invalid.required).first()).toBeVisible();
  await beside.getByLabel(t.common.name, { exact: true }).fill('db');
  await beside.getByRole('textbox', { name: t.templateForm.image, exact: true }).fill('example/db:1');
  await beside.getByLabel(t.templateForm.sidecarPort).fill('5432');
  await page.getByLabel(t.templateForm.busyCpu).fill('5');
  await save.click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(t.nav.templates);
  const made = (await api(page, 'GET', '/templates')).find((x: { name: string }) => x.name === name);
  expect(made.spec).toMatchObject({ busyCpuPct: 5, sidecars: [{ name: 'db', image: 'example/db:1', port: 5432 }] });

  const pod = await api(page, 'POST', '/pods', { name, templateId: made.id, manualMB: 1024 });
  await api(page, 'POST', `/pods/${pod.id}/start`, {});
  await page.goto('/pods');
  await expect(row(page, name)).toContainText(t.state.idle);
  await row(page, name).getByRole('button', { name }).first().click();
  await page.getByRole('tab', { name: t.pods.logs }).click();
  const log = page.getByRole('tabpanel', { name: t.pods.logs });
  await expect(log).toContainText('Simulated start of example/site:1');
  await page.getByRole('combobox', { name: t.pods.container }).selectOption('db');
  await expect(log).toContainText('Simulated start of example/db:1');
  await page.getByRole('tab', { name: t.pods.console }).click();
  await page.getByRole('textbox', { name: t.pods.command }).fill('ls');
  await page.getByRole('button', { name: t.pods.run }).click();
  await expect(page.getByRole('tabpanel', { name: t.pods.console })).toContainText('simulated example/db:1');
  await api(page, 'POST', `/pods/${pod.id}/stop`);
  await expect.poll(async () => (await pods(page)).find((p) => p.id === pod.id)?.state).toBe('stopped');
  await api(page, 'DELETE', `/pods/${pod.id}`);
  await api(page, 'DELETE', `/templates/${made.id}`);
});

test('an image is built from Git, another one loaded, and both can go again', async ({ page, t }) => {
  const m = t.images;
  const entry = (name: string) =>
    page.getByRole('list', { name: t.nav.images }).getByRole('listitem').filter({ hasText: name });
  await page.goto('/images');
  // What a pod uses stays.
  await entry('example/comfyui:1').getByRole('button', { name: t.common.delete }).click();
  await expect(page.getByText(/Image Studio/).first()).toBeVisible();
  await expect(page.getByRole('alertdialog')).toHaveCount(0);

  await page.getByRole('button', { name: m.add }).click();
  const dialog = page.getByRole('dialog', { name: m.add });
  await dialog.getByRole('button', { name: m.build }).click();
  await expect(dialog.getByText(t.invalid.required).first()).toBeVisible();
  await dialog.getByLabel(m.git).fill('https://me:hush@example.com/name/tool.git#main');
  await dialog.getByLabel(m.name).fill('my-tool:1');
  await dialog.getByRole('button', { name: m.build }).click();
  const log = page.getByRole('dialog', { name: m.logTitle('my-tool:1') });
  await expect(log).toContainText('RUN install');
  await expect(log).toContainText(m.state.done);
  await log.getByRole('button', { name: t.common.close }).click();
  await expect(entry('my-tool:1')).toContainText(m.unused);
  const builds = page.getByRole('region', { name: m.builds });
  await expect(builds).toContainText('https://example.com/name/tool.git#main');
  await expect(builds).not.toContainText('hush');
  await builds.getByRole('button', { name: `${t.common.remove}: my-tool:1` }).click();
  await expect(builds).toHaveCount(0);

  await page.getByRole('button', { name: m.add }).click();
  await dialog.getByRole('button', { name: m.sources.image }).click();
  await dialog.getByRole('button', { name: m.load, exact: true }).click();
  await expect(dialog.getByText(t.invalid.file)).toBeVisible();
  const file = { name: 'tool.tar', mimeType: 'application/x-tar', buffer: Buffer.alloc(200_000, 1) };
  await dialog.getByLabel(m.file, { exact: true }).setInputFiles(file);
  await dialog.getByRole('button', { name: m.load, exact: true }).click();
  await expect(dialog).toBeHidden();
  for (const name of ['my-tool:1', 'example/imported:1']) {
    await entry(name).getByRole('button', { name: t.common.delete }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: t.common.delete }).click();
    await expect(entry(name)).toHaveCount(0);
  }
});

test('a sign-in for a registry is saved without ever showing its password again', async ({ page, t }) => {
  const r = t.settings.registries;
  await page.goto('/settings');
  await page.getByRole('button', { name: r.add }).click();
  const dialog = page.getByRole('dialog', { name: r.add });
  await dialog.getByLabel(r.host).fill('https://ghcr.io');
  await dialog.getByRole('button', { name: t.common.save }).click();
  await expect(dialog.getByText(t.invalid.registry)).toBeVisible();
  await dialog.getByLabel(r.host).fill('ghcr.io');
  await dialog.getByLabel(r.user).fill('somebody');
  await dialog.getByLabel(r.password).fill('hidden-value');
  await dialog.getByRole('button', { name: t.common.save }).click();
  await expect(dialog).toBeHidden();
  const entry = page.getByRole('listitem').filter({ hasText: 'ghcr.io' });
  await expect(entry).toContainText('somebody');

  await entry.getByRole('button', { name: r.edit }).click();
  const edit = page.getByRole('dialog', { name: r.edit });
  await expect(edit.getByLabel(r.password)).toHaveValue('');
  await edit.getByLabel(r.user).fill('somebody else');
  await edit.getByRole('button', { name: t.common.save }).click();
  await expect(entry).toContainText('somebody else');
  expect(JSON.stringify(await api(page, 'GET', '/registries'))).not.toContain('hidden-value');
  await entry.getByRole('button', { name: t.common.delete }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: t.common.delete }).click();
  await expect(entry).toHaveCount(0);
});
