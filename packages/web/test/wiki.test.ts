import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { ERROR_STATUS } from '@podkiln/shared';
import { describe, expect, test } from 'vitest';
import { de } from '../src/i18n/de.ts';
import { en } from '../src/i18n/en.ts';
import { anchor, read, search } from '../src/lib/wiki.ts';
import { WIKI_PAGES } from '../src/wiki/pages.ts';

const docs = new URL('../../../docs/', import.meta.url);
const load = (lang: string) =>
  Object.fromEntries(
    readdirSync(new URL(`${lang}/`, docs)).map((f) => [
      f.slice(0, -3),
      readFileSync(new URL(`${lang}/${f}`, docs), 'utf8'),
    ]),
  );

describe.each([
  ['en', en],
  ['de', de],
] as const)('the wiki in %s', (lang, t) => {
  const files = load(lang);
  const pages = Object.fromEntries(Object.entries(files).map(([name, text]) => [name, read(text)]));
  test('has every page, and nothing the menu does not show', () => {
    expect(Object.keys(files).sort()).toEqual([...WIKI_PAGES].sort());
  });
  test('uses the titles of the menu', () => {
    for (const name of WIKI_PAGES) expect(pages[name]?.title).toBe(t.wiki.pages[name]);
  });
  test('has no two sections with the same address', () => {
    for (const [name, { sections }] of Object.entries(pages)) {
      const ids = sections.map((s) => s.id);
      expect(new Set(ids).size, name).toBe(ids.length);
    }
  });
  test('has no link that leads nowhere', () => {
    for (const [name, text] of Object.entries(files))
      for (const [, link = ''] of text.matchAll(/\]\(([^)\s]+)\)/g)) {
        if (/^https:/.test(link)) continue;
        const [file = '', id] = link.split('#');
        const where = `${name}: ${link}`;
        if (file.startsWith('../')) expect(existsSync(new URL(`${lang}/${file}`, docs)), where).toBe(true);
        else {
          const target = pages[file ? file.replace(/\.md$/, '') : name];
          expect(target, where).toBeTruthy();
          if (id)
            expect(
              target?.sections.map((s) => s.id),
              where,
            ).toContain(id);
        }
      }
  });
  test('explains every error code', () => {
    for (const code of Object.keys(ERROR_STATUS)) expect(files.troubleshooting, code).toContain(`| \`${code}\``);
  });
});

test('both languages have the same sections', () => {
  const [a, b] = [load('en'), load('de')];
  const shape = (text = '') => read(text).sections.map((s) => s.depth);
  for (const name of WIKI_PAGES) expect(shape(b[name]), name).toEqual(shape(a[name]));
});

test('headings get the anchors GitHub gives them', () => {
  expect(anchor('Settings in .env')).toBe('settings-in-env');
  expect(anchor('3. The control API')).toBe('3-the-control-api');
  expect(anchor('Ein Template ändern')).toBe('ein-template-ändern');
});

describe('search', () => {
  const pages = {
    one: read(
      '# Pods\n\nIntro.\n\n## Starting a pod\n\nUse `Start`. See [Apps](apps.md).\n\n```\n# not a heading\n```\n',
    ),
    two: read('# Apps\n\n## Address\n\nThe first request is starting the pod.\n'),
  };
  test('finds sections with all the words, headings first', () => {
    expect(search(pages, 'starting pod').map((h) => [h.page, h.id])).toEqual([
      ['one', 'starting-a-pod'],
      ['two', 'address'],
    ]);
    expect(search(pages, 'nonsense')).toEqual([]);
    expect(search(pages, '  ')).toEqual([]);
  });
  test('shows plain text without marks', () => {
    expect(search(pages, 'see apps')[0]?.snippet).toBe('Use Start . See Apps. not a heading');
  });
});
