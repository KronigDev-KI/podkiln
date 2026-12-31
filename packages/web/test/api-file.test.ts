import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { de } from '../src/i18n/de.ts';
import { en } from '../src/i18n/en.ts';
import { apiFile, type ExportedApp } from '../src/lib/api-file.ts';
import type { OpenApi } from '../src/lib/openapi.ts';

const json = (schema: object) => ({ content: { 'application/json': { schema } } });
const text = { type: 'string' };
const doc: OpenApi = {
  info: { version: '1.2.3' },
  paths: {
    '/api/v1/apps/{slug}/activate': {
      post: {
        tags: ['control'],
        summary: 'Select a pod',
        security: [{ key: [] }],
        parameters: [{ in: 'path', name: 'slug', required: true, schema: text }],
        requestBody: json({
          type: 'object',
          required: ['pod'],
          properties: { pod: { ...text, minLength: 1, description: 'Pod to start' } },
        }),
        responses: { '202': json({ type: 'object', properties: { state: { type: 'string', enum: ['a', 'b'] } } }) },
        'x-error-codes': ['pod_not_allowed'],
      },
    },
    '/api/admin/pods': {
      get: {
        tags: ['pods'],
        summary: 'List pods',
        security: [{ key: [] }, { session: [] }],
        responses: { '200': json({ type: 'array', items: { type: 'object', properties: { name: text } } }) },
        'x-error-codes': ['too_large'],
      },
    },
    '/api/admin/images/import': {
      post: {
        tags: ['images'],
        summary: 'Load images',
        security: [{ key: [] }],
        requestBody: {
          content: { 'application/x-tar': { schema: { ...text, format: 'binary', description: 'Archive' } } },
        },
        responses: { '201': json({ type: 'object', properties: { images: { type: 'array', items: text } } }) },
      },
    },
  },
};
const only: ExportedApp = {
  app: { name: 'Writer', slug: 'writer', podIds: ['p1'], activePodId: 'p1' },
  pods: [{ id: 'p1', name: 'Cinder 70B', adapter: 'koboldcpp', models: [{ id: 'm', role: 'text', name: 'cinder' }] }],
};

describe.each([
  ['en', en],
  ['de', de],
] as const)('the file in %s', (lang, t) => {
  const guide = readFileSync(new URL(`../../../docs/${lang}/api.md`, import.meta.url), 'utf8');
  const make = (app?: ExportedApp, origin = 'https://pod.example') =>
    apiFile({ doc, guide, origin, date: 'today', t, words: (x = '') => x, ...(app && { only: app }) });

  test('explains every call of the server, with fields, errors and an example', () => {
    const file = make();
    expect(file).toContain('POST /api/v1/apps/{slug}/activate');
    expect(file).toContain('GET /api/admin/pods');
    expect(file).toContain('- `pod` (string): Pod to start');
    expect(file).toContain('curl -X POST "https://pod.example/api/v1/apps/<slug>/activate"');
    expect(file).toContain(`- \`too_large\` (413): ${t.errors.too_large}`);
    expect(file).toContain(`${t.reference.body}: ${t.reference.bodyFile} Archive.`);
    expect(file).toContain('1.2.3');
  });

  test('names this server and leaves no link or placeholder of the wiki behind', () => {
    const file = make(only);
    expect(file).toContain('https://pod.example/e/');
    expect(file).not.toContain(':7070');
    expect(file).not.toContain('.md');
    expect(file).not.toMatch(/storyteller\/|Ember|undefined|\[object/);
  });

  test('for one app holds only what it may use', () => {
    const file = make(only);
    expect(file).toContain('POST /api/v1/apps/writer/activate');
    expect(file).toContain('Cinder 70B');
    expect(file).toContain('/v1/chat/completions');
    expect(file).not.toContain('/api/admin');
    expect(file).not.toContain('too_large');
    expect(file).toContain('`pod_starting` (503)');
  });

  test('contains access only when asked to, with a warning', () => {
    const access = { address: 'https://pod.example/e/SECRET', key: 'pk_SECRET' };
    expect(make(only)).not.toContain('SECRET');
    expect(make(only)).toContain('PODKILN_KEY="<key>"');
    const file = make({ ...only, access });
    expect(file).toContain('export APP="https://pod.example/e/SECRET"');
    expect(file).toContain('PODKILN_KEY="pk_SECRET"');
    expect(file).toContain(t.reference.file.careful);
  });

  test('mentions the certificate only with HTTPS, and every code block is closed', () => {
    expect(make(only)).toContain(t.reference.file.certificate);
    expect(make(only, 'http://pod.example')).not.toContain(t.reference.file.certificate);
    expect((make().match(/^```/gm) ?? []).length % 2).toBe(0);
  });
});
