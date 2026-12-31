import { describe, expect, test } from 'vitest';
import {
  exportTemplate,
  listedImage,
  PodkilnError,
  registryOf,
  renderEnv,
  renderText,
  TemplateSpec,
} from '../src/index.ts';

const base = { image: 'ghcr.io/acme/tool:1.2.3', adapter: 'generic', ports: [{ container: 8080 }] };

describe('TemplateSpec', () => {
  test('fills in defaults', () => {
    const t = TemplateSpec.parse(base);
    expect(t).toMatchObject({ gpu: 'none', env: [], volumes: [], graceSec: 15, startTimeoutSec: 600 });
  });

  test.each(['1BAD', 'WITH SPACE', 'A=B', ''])('rejects the env name %j', (name) => {
    expect(TemplateSpec.safeParse({ ...base, env: [{ name, value: 'x', kind: 'plain' }] }).success).toBe(false);
  });

  test('rejects duplicate env names', () => {
    const env = [
      { name: 'A', value: '1', kind: 'plain' },
      { name: 'A', value: '2', kind: 'plain' },
    ];
    expect(TemplateSpec.safeParse({ ...base, env }).success).toBe(false);
  });

  test.each(['tool', 'acme/tool', 'localhost:5000/tool', 'tool:'])('rejects the unpinned image %j', (image) => {
    expect(TemplateSpec.safeParse({ ...base, image }).success).toBe(false);
  });

  test.each([
    'tool:1',
    'localhost:5000/tool:1',
    `acme/tool@sha256:${'a'.repeat(64)}`,
    `tool:1@sha256:${'b'.repeat(64)}`,
  ])('accepts the pinned image %j', (image) => {
    expect(TemplateSpec.safeParse({ ...base, image }).success).toBe(true);
  });

  test('rejects unknown keys such as privileged', () => {
    expect(TemplateSpec.safeParse({ ...base, privileged: true }).success).toBe(false);
  });
});

describe('placeholders', () => {
  const vars = { 'model.text.path': '/models/a.gguf', 'model.text.name': 'a' };

  test('fills in placeholders and leaves other values alone', () => {
    const env = [
      { name: 'ARGS', value: '--model {{model.text.path}}', kind: 'placeholder' as const },
      { name: 'RAW', value: '{{not.touched}}', kind: 'plain' as const },
    ];
    expect(renderEnv(env, vars)).toEqual({ ARGS: '--model /models/a.gguf', RAW: '{{not.touched}}' });
  });

  test('keeps a section only when the model exists', () => {
    const text =
      'x{{#model.text}} --model {{model.text.path}}{{/model.text}}{{#model.image}} --sdmodel {{model.image.path}}{{/model.image}}';
    expect(renderText(text, vars)).toBe('x --model /models/a.gguf');
  });

  test('names the unknown placeholder', () => {
    expect(() => renderText('{{model.vae.path}}', vars)).toThrowError(
      expect.objectContaining({ code: 'unknown_placeholder', details: { name: 'model.vae.path' } }),
    );
  });
});

test('an exported template keeps secret names but not their values', () => {
  const spec = TemplateSpec.parse({
    ...base,
    env: [
      { name: 'TOKEN', value: 'hush', kind: 'secret' },
      { name: 'MODE', value: 'fast', kind: 'plain' },
    ],
  });
  const out = exportTemplate('Tool', spec);
  expect(JSON.stringify(out)).not.toContain('hush');
  expect(out).toMatchObject({
    podkiln: 1,
    name: 'Tool',
    spec: { env: [{ name: 'TOKEN', kind: 'secret' }, { value: 'fast' }] },
  });
});

test('errors serialize to the public shape', () => {
  expect(new PodkilnError('pod_not_found', 'No such pod', { id: 'x' }).toJSON()).toEqual({
    error: { code: 'pod_not_found', message: 'No such pod', details: { id: 'x' } },
  });
});

describe('sidecars', () => {
  const parse = (...sidecars: object[]) => TemplateSpec.safeParse({ ...base, sidecars }).success;
  const db = { name: 'db', image: 'example/db:1' };
  test('need a name of their own, and a port for their health path', () => {
    expect(parse(db, { ...db, name: 'cache' })).toBe(true);
    expect(parse(db, db)).toBe(false);
    for (const name of ['main', 'Db', '-db', 'db_1', '', 'x'.repeat(33)])
      expect(parse({ ...db, name }), name).toBe(false);
    expect(parse({ ...db, healthPath: '/ok' })).toBe(false);
    expect(parse({ ...db, healthPath: '/ok', port: 80 })).toBe(true);
  });
  test('leave no secret value in an export', () => {
    const env = [{ name: 'KEY', value: 'hush', kind: 'secret' }];
    const out = exportTemplate('Tool', TemplateSpec.parse({ ...base, env, sidecars: [{ ...db, env }] }));
    expect(JSON.stringify(out)).not.toContain('hush');
    expect(out.spec.sidecars[0]?.env).toEqual([{ name: 'KEY', kind: 'secret' }]);
  });
});

test.each([
  ['tool:1', 'docker.io'],
  ['me/tool:1', 'docker.io'],
  ['index.docker.io/me/tool:1', 'docker.io'],
  ['ghcr.io/me/tool:1', 'ghcr.io'],
  ['localhost/tool:1', 'localhost'],
  ['10.0.0.5:5000/a/b/tool:1', '10.0.0.5:5000'],
])('%s comes from %s', (image, host) => {
  expect(registryOf(image)).toBe(host);
});

const DIGEST = `sha256:${'a'.repeat(64)}`;
test.each([
  ['docker.io/library/tool:1', 'tool:1'],
  ['library/tool:1', 'tool:1'],
  ['index.docker.io/me/tool:1', 'me/tool:1'],
  ['library/a/tool:1', 'library/a/tool:1'],
  [`me/tool:1@${DIGEST}`, 'me/tool:1'],
  [`me/tool@${DIGEST}`, `me/tool@${DIGEST}`],
  ['GHCR.io/library/tool:1', 'ghcr.io/library/tool:1'],
  [`localhost:5000/tool:1@${DIGEST}`, 'localhost:5000/tool:1'],
])('%s is listed as %s', (image, name) => {
  expect(listedImage(image)).toBe(name);
});
