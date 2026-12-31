import { AppSpec, GitBuildInput, RegistryInput, TemplateInput } from '@podkiln/shared';
import { expect, test } from 'vitest';
import { en } from '../src/i18n/en.ts';
import { validate } from '../src/lib/validate.ts';
import { slugOf } from '../src/pages/AppForm.tsx';
import { envProblems, envRow, toEnv } from '../src/ui/EnvEditor.tsx';
import { sidecarDraft, sidecarProblems, toSidecar } from '../src/ui/SidecarEditor.tsx';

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

test('problems of another container are named at that container', () => {
  const problems = (...sidecars: object[]) => {
    const spec = { image: 'example/tool:1', ports: [{ container: 80 }], sidecars };
    const result = validate(TemplateInput, { name: 'Tool', spec }, en);
    return 'errors' in result ? result.errors : {};
  };
  const db = { name: 'db', image: 'example/db:1' };
  expect(problems(db)).toEqual({});
  expect(
    problems(db, {
      name: 'main',
      image: 'no-tag',
      env: [{ name: '1', kind: 'plain', value: '' }],
      port: 80,
      healthPath: 'x',
    }),
  ).toEqual({
    'spec.sidecars.1.name': en.invalid.containerName,
    'spec.sidecars.1.image': en.invalid.image,
    'spec.sidecars.1.env': en.invalid.env,
    'spec.sidecars.1.healthPath': en.invalid.path,
  });
  expect(problems({ ...db, name: '' })).toEqual({ 'spec.sidecars.0.name': en.invalid.required });
  expect(problems(db, db)).toEqual({ 'spec.sidecars': en.invalid.containers });
  expect(problems({ ...db, healthPath: '/' })).toEqual({ 'spec.sidecars': en.invalid.containers });
});

test('a container comes out of the form as it went in', () => {
  const stored = {
    name: 'db',
    image: 'example/db:1',
    command: ['run', '--fast'],
    env: [{ name: 'PASSWORD', kind: 'secret' as const, set: true }],
    volumes: [{ host: 'db', container: '/data', readOnly: false }],
    gpu: 'none' as const,
    port: 5432,
    healthPath: '/health',
  };
  expect(toSidecar(sidecarDraft(stored))).toEqual({ ...stored, env: [{ name: 'PASSWORD', kind: 'secret' }] });
  // What was left empty is not sent at all.
  expect(toSidecar({ ...sidecarDraft(), name: ' web ', image: ' example/web:1 ' })).toEqual({
    name: 'web',
    image: 'example/web:1',
    env: [],
    volumes: [],
    gpu: 'none',
  });
});

test('with a new name, a container needs its secrets again', () => {
  const draft = sidecarDraft({
    name: 'db',
    image: 'example/db:1',
    env: [{ name: 'PASSWORD', kind: 'secret', set: true }],
    volumes: [],
    gpu: 'none',
  });
  const [row] = draft.env;
  expect(sidecarProblems(draft, en)).toEqual({});
  expect(sidecarProblems({ ...draft, name: 'database' }, en)).toEqual({ [row?.key ?? '']: en.invalid.secretMoved });
  expect(
    sidecarProblems({ ...draft, name: 'database', env: draft.env.map((e) => ({ ...e, value: 'x' })) }, en),
  ).toEqual({});
});

test('a registry is a host name, and a repository a complete address', () => {
  const sign = (host: string) => validate(RegistryInput, { host, username: 'me', password: 'x' }, en);
  expect(sign('https://ghcr.io')).toEqual({ errors: { host: en.invalid.registry } });
  expect(sign('')).toEqual({ errors: { host: en.invalid.required } });
  expect(sign(' GHCR.io ')).toMatchObject({ data: { host: 'ghcr.io' } });
  expect(validate(GitBuildInput, { image: 'tool', git: 'github.com/name/tool' }, en)).toEqual({
    errors: { image: en.invalid.image, git: en.invalid.url },
  });
});
