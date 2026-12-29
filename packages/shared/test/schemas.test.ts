import { describe, expect, test } from 'vitest';
import { exportTemplate, PodkilnError, renderEnv, renderText, TemplateSpec } from '../src/index.ts';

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
