import { describe, expect, test } from 'vitest';
import {
  address,
  allowed,
  code,
  type Entry,
  example,
  groups,
  limits,
  type OpenApi,
  rows,
  variants,
} from '../src/lib/openapi.ts';

const orNull = (s: object) => ({ anyOf: [s, { type: 'null' }] });
const body = {
  type: 'object',
  required: ['name', 'kind'],
  properties: {
    name: { type: 'string', minLength: 1, maxLength: 80, description: 'Name' },
    kind: { type: 'string', enum: ['a', 'b'] },
    size: { ...orNull({ type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER }), description: 'Size' },
    parts: {
      type: 'array',
      default: [],
      items: { type: 'object', properties: { at: { type: 'integer', default: 3 } } },
    },
  },
};
const json = (schema: object) => ({ content: { 'application/json': { schema } } });
const doc: OpenApi = {
  paths: {
    '/login': { post: { tags: ['auth'], summary: 'In', responses: { '204': {}, '401': json({}) } } },
    '/pods/{id}': {
      put: {
        operationId: 'putPod',
        tags: ['pods'],
        security: [{ key: [] }, { session: [] }],
        parameters: [{ in: 'path', name: 'id', required: true, schema: { type: 'string' } }],
        requestBody: json(orNull(body)),
        responses: { '201': json(body), '400': json({}) },
        'x-error-codes': ['invalid_input'],
      },
    },
    '/events': {
      get: {
        tags: ['control'],
        security: [{ key: [] }],
        parameters: [{ in: 'query', name: 'app', schema: { type: 'string' } }],
        responses: { '200': { content: { 'text/event-stream': { schema: { type: 'object' } } } } },
      },
    },
  },
};
const all = groups(doc);
const [events, put, login] = all.map((g) => g.operations[0]) as [Entry, Entry, Entry];

test('what programs need comes first, signing in last', () => {
  expect(all.map((g) => g.tag)).toEqual(['control', 'pods', 'auth']);
  expect(put).toMatchObject({
    id: 'putPod',
    auth: ['key', 'session'],
    status: '201',
    bodyOptional: true,
    stream: false,
  });
  expect(put.errors).toEqual(['invalid_input']);
  expect(events).toMatchObject({ stream: true, status: '200' });
  expect(login).toMatchObject({ auth: [], body: null, answer: null, status: '204' });
});

describe('fields', () => {
  test('every field is listed with its place, type and whether it is needed', () => {
    expect(rows(put.body ?? {}).map((r) => [r.name, r.type, r.required])).toEqual([
      ['name', 'string', true],
      ['kind', 'string', true],
      ['size', 'integer | null', false],
      ['parts', 'object[]', false],
      ['parts[].at', 'integer', false],
    ]);
  });
  test('limits that only say "any number" are left out', () => {
    const [name, kind, size] = rows(body).map((r) => r.schema);
    expect(limits(name ?? {})).toEqual({ min: 1, max: 80, what: 'length' });
    expect(limits(kind ?? {})).toBeNull();
    expect(limits(size ?? {})).toEqual({ min: 1, what: 'value' });
    expect(allowed(kind ?? {})).toEqual(['a', 'b']);
  });
  test('kinds of events are told apart by their type', () => {
    const kind = (name: string) => ({ type: 'object', properties: { type: { type: 'string', enum: [name] } } });
    expect(variants({ anyOf: [kind('pod'), kind('host')] })?.map((v) => v.name)).toEqual(['pod', 'host']);
    expect(variants(orNull(body))).toBeNull();
  });
});

test('examples hold values that could be sent, short ones only what is needed', () => {
  expect(example(body)).toEqual({ name: 'Ember 24B', kind: 'a', size: 1, parts: [{ at: 3 }] });
  expect(example(body, true)).toEqual({ name: 'Ember 24B', kind: 'a' });
});

describe('code to copy', () => {
  const sent = JSON.stringify({ name: "It's", on: true, none: null }, null, 2);
  test('the address holds what is known and shows what is missing', () => {
    expect(address(put, {})).toBe('/pods/<id>');
    expect(address(put, { id: 'a b' })).toBe('/pods/a%20b');
    expect(address(events, { app: 'x&y' })).toBe('/events?app=x%26y');
    expect(address(events, { app: '' })).toBe('/events');
  });
  test('curl survives quotes in the body and never holds a real key', () => {
    const text = code('curl', put, 'http://h/pods/1', sent);
    expect(text).toContain(`-X PUT "http://h/pods/1"`);
    expect(text).toContain(`It'\\''s`);
    expect(text).toContain('Bearer $PODKILN_KEY');
    expect(code('curl', login, 'http://h/login', null)).toBe('curl -X POST "http://h/login"');
    expect(code('curl', events, 'http://h/e', null)).toContain('curl -N "http://h/e"');
  });
  test('Python gets its own words for true and null', () => {
    const text = code('python', put, 'http://h/pods/1', sent);
    expect(text).toContain('"on": True');
    expect(text).toContain('"none": None');
    expect(text).toContain('requests.put(');
  });
  test('JavaScript is valid', () => {
    const AsyncFunction = (async () => {}).constructor as new (text: string) => unknown;
    for (const entry of [events, put, login])
      expect(() => new AsyncFunction(code('javascript', entry, 'http://h', entry === put ? sent : null))).not.toThrow();
  });
});

test('a call that takes a file says so, and its code sends one', () => {
  const text = (name: string, required: boolean) => ({ in: 'query', name, required, schema: { type: 'string' } });
  const file = { type: 'string', format: 'binary', description: 'An archive' };
  const [build] = groups({
    paths: {
      '/builds': {
        post: {
          tags: ['images'],
          security: [{ key: [] }],
          parameters: [text('image', true), text('dockerfile', false)],
          requestBody: { content: { 'application/x-tar': { schema: file } } },
          responses: { '202': json(body) },
        },
      },
    },
  }).flatMap((g) => g.operations) as [Entry];
  expect(build).toMatchObject({ body: null, upload: { type: 'application/x-tar', description: 'An archive' } });
  expect(put.upload).toBeNull();
  // What it cannot do without is shown even when it is missing.
  expect(address(build, {})).toBe('/builds?image=<image>');
  expect(address(build, { image: 'tool:1', dockerfile: 'a/b' })).toBe('/builds?image=tool%3A1&dockerfile=a%2Fb');

  const url = 'http://h/builds?image=tool%3A1';
  expect(code('curl', build, url, null)).toContain('-H "Content-Type: application/x-tar" \\\n  -T file.tar');
  expect(code('python', build, url, null)).toContain('data=open("file.tar", "rb")');
  const js = code('javascript', build, url, null);
  expect(js).toContain("body: await openAsBlob('file.tar')");
  const AsyncFunction = (async () => {}).constructor as new (text: string) => unknown;
  expect(() => new AsyncFunction(js)).not.toThrow();
});
