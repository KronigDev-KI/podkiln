import { test as base, expect, type Page } from '@playwright/test';
import { de } from '../../packages/web/src/i18n/de.ts';
import { en, type Messages } from '../../packages/web/src/i18n/en.ts';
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
  '/settings',
];
const RUNNING = ['Cinder 70B', 'Coder 32B', 'Image Studio'];

// biome-ignore lint/suspicious/noExplicitAny: tests look at arbitrary JSON
async function api(page: Page, method: string, path: string, data?: unknown): Promise<any> {
  const res = await page.request.fetch(`/api/admin${path}`, { method, data });
  expect(res.ok(), `${method} ${path}: ${res.status()}`).toBe(true);
  return res.status() === 204 ? null : res.json();
}
const pods = (page: Page) => api(page, 'GET', '/pods') as Promise<{ id: string; name: string; state: string }[]>;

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
  for (const path of PAGES) {
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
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
  await expect(page.getByRole('dialog', { name: /Video Studio/ })).toContainText(t.ask.confirm);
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

test('after the session ends, signing in leads back to the same page', async ({ browser, t, locale, viewport }) => {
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
