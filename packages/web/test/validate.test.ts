import { AppSpec, TemplateInput } from '@podkiln/shared';
import { expect, test } from 'vitest';
import { en } from '../src/i18n/en.ts';
import { validate } from '../src/lib/validate.ts';
import { slugOf } from '../src/pages/AppForm.tsx';
import { envRow, toEnv } from '../src/ui/EnvEditor.tsx';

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

test('names become short names', () => {
  expect(['Größte Übung!', '  A  B ', '日本', `${'x'.repeat(39)} y`].map(slugOf)).toEqual([
    'groesste-uebung',
    'a-b',
    '',
    'x'.repeat(39),
  ]);
});
