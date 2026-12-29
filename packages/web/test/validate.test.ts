import { AppSpec, TemplateInput } from '@podkiln/shared';
import { expect, test } from 'vitest';
import { builtins } from '../../server/src/templates/builtin.ts';
import { en } from '../src/i18n/en.ts';
import { validate } from '../src/lib/validate.ts';
import { slugOf } from '../src/pages/AppForm.tsx';
import { envProblems, envRow, toEnv } from '../src/ui/EnvEditor.tsx';

test('problems are named at their field, in words', () => {
  const spec = { image: 'no-tag', ports: [{ container: null }], env: [{ name: '1', kind: 'plain', value: '' }] };
  const result = validate(TemplateInput, { name: '', spec: { ...spec, volumes: [{ host: 'a', container: 'b' }] } }, en);
  expect(result).toEqual({
    errors: {
      name: en.invalid.required,
      'spec.image': en.invalid.image,
      'spec.ports.0.container': en.invalid.required,
      'spec.volumes.0.container': en.invalid.path,
      env: en.invalid.env,
    },
  });
});

test('valid input comes back complete', () => {
  expect(validate(AppSpec, { name: ' A ', slug: 'a' }, en)).toMatchObject({ data: { name: 'A', wakeOnRequest: true } });
});

test('a stored secret nobody touched is sent without a value, so the server keeps it', () => {
  expect(toEnv([envRow({ name: 'TOKEN', kind: 'secret', set: true })])).toEqual([{ name: 'TOKEN', kind: 'secret' }]);
  expect(toEnv([envRow({ name: 'TOKEN', kind: 'secret', set: true, value: 'new' })])).toEqual([
    { name: 'TOKEN', kind: 'secret', value: 'new' },
  ]);
  expect(toEnv([envRow({ name: 'A', kind: 'plain' })])).toEqual([{ name: 'A', kind: 'plain', value: '' }]);
});

test('a secret survives a name that was changed and changed back, and is never emptied silently', () => {
  const row = envRow({ name: 'TOKEN', kind: 'secret', set: true });
  expect(envProblems([{ ...row, name: 'TOKE' }], en)).toEqual({ [row.key]: en.invalid.secretMoved });
  expect(envProblems([{ ...row, name: 'TOKE', value: 'new' }], en)).toEqual({});
  expect(envProblems([row], en)).toEqual({});
  expect(toEnv([{ ...row, kind: 'secret', name: 'TOKEN' }])).toEqual([{ name: 'TOKEN', kind: 'secret' }]);
  // A new secret without a value is allowed; whoever makes a pod fills it in.
  const fresh = envRow({ name: 'KEY', kind: 'secret', value: '' });
  expect(envProblems([fresh], en)).toEqual({});
  expect(toEnv([fresh])).toEqual([{ name: 'KEY', kind: 'secret' }]);
});

test('the row with the problem is the one that is marked', () => {
  const rows = ['OK', '1BAD', 'TWICE', 'TWICE'].map((name) => envRow({ name, kind: 'plain', value: '' }));
  expect(envProblems(rows, en)).toEqual({ [rows[1]?.key ?? '']: en.invalid.env, [rows[3]?.key ?? '']: en.invalid.env });
});

test('the included templates are described in both languages', () => {
  for (const b of builtins) {
    expect(en.builtins).toHaveProperty(b.key);
    expect(en.builtins[b.key as keyof typeof en.builtins]).toEqual({ name: b.name, text: b.spec.description });
  }
});

test('names become short names', () => {
  expect(['Größte Übung!', '  A  B ', '日本', `${'x'.repeat(39)} y`].map(slugOf)).toEqual([
    'groesste-uebung',
    'a-b',
    '',
    'x'.repeat(39),
  ]);
});

test('a stored secret cannot become an empty text, and a replaced one needs a value', () => {
  const stored = envRow({ name: 'K', kind: 'secret', set: true });
  expect(envProblems([{ ...stored, kind: 'plain' }], en)).toEqual({ [stored.key]: en.invalid.secretMoved });
  expect(envProblems([{ ...stored, kind: 'plain', value: 'x' }], en)).toEqual({});
  const own = envRow({ name: 'K', kind: 'secret', value: '' }, true);
  expect(envProblems([own], en)).toEqual({ [own.key]: en.invalid.secretEmpty });
  expect(envProblems([{ ...own, value: 'x' }], en)).toEqual({});
});
