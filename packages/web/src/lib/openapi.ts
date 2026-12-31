export type Schema = {
  type?: string | string[];
  enum?: unknown[];
  const?: unknown;
  default?: unknown;
  examples?: unknown[];
  description?: string;
  format?: string;
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  minItems?: number;
  maxItems?: number;
  anyOf?: Schema[];
  oneOf?: Schema[];
  properties?: Record<string, Schema>;
  required?: string[];
  items?: Schema;
};
type Parameter = {
  in: string;
  name: string;
  description?: string;
  required?: boolean;
  example?: unknown;
  schema: Schema;
};
type Answer = { content?: Record<string, { schema?: Schema }> };
type Operation = {
  operationId?: string;
  summary?: string;
  tags?: string[];
  security?: Record<string, string[]>[];
  parameters?: Parameter[];
  requestBody?: { content?: Record<string, { schema?: Schema }> };
  responses?: Record<string, Answer>;
  'x-error-codes'?: string[];
};
export type OpenApi = { info?: { version?: string }; paths: Record<string, Record<string, Operation>> };

export type Entry = {
  id: string;
  method: string;
  path: string;
  tag: string;
  summary: string;
  params: Parameter[];
  query: Parameter[];
  body: Schema | null;
  bodyOptional: boolean;
  /** The body is a file of this kind instead. */
  upload: { type: string; description: string } | null;
  /** Ways to prove who is asking; empty when nobody has to. */
  auth: string[];
  status: string;
  answer: Schema | null;
  stream: boolean;
  errors: string[];
};

/** What other programs need comes first, signing in is for the browser and comes last. */
const rank = (tag: string) => (tag === 'control' ? 0 : tag === 'auth' ? 2 : 1);

/** One fixed value; the server writes it as a list with a single entry. */
export const fixed = (s: Schema) => s.const ?? (s.enum?.length === 1 ? s.enum[0] : undefined);
const isNull = (s: Schema) => s.type === 'null';
const choices = (s: Schema) => s.anyOf ?? s.oneOf;
/** The part of a schema that is not just "or null". */
const solid = (s: Schema): Schema => {
  const left = choices(s)?.filter((x) => !isNull(x));
  return left?.length === 1 ? { ...left[0], ...(s.description && { description: s.description }) } : s;
};

export function groups(doc: OpenApi): { tag: string; operations: Entry[] }[] {
  const all = new Map<string, Entry[]>();
  for (const [path, methods] of Object.entries(doc.paths))
    for (const [method, o] of Object.entries(methods)) {
      const tag = o.tags?.[0] ?? 'other';
      const body = o.requestBody?.content?.['application/json']?.schema ?? null;
      const file = Object.entries(o.requestBody?.content ?? {}).find(([, { schema }]) => schema?.format === 'binary');
      const [status, answer] = Object.entries(o.responses ?? {}).find(([code]) => code.startsWith('2')) ?? ['200', {}];
      const stream = answer.content?.['text/event-stream']?.schema;
      const entry: Entry = {
        id: o.operationId ?? `${method} ${path}`,
        method,
        path,
        tag,
        summary: o.summary ?? '',
        params: (o.parameters ?? []).filter((p) => p.in === 'path'),
        query: (o.parameters ?? []).filter((p) => p.in === 'query'),
        body: body && solid(body),
        bodyOptional: Boolean(body && choices(body)?.some(isNull)),
        upload: file ? { type: file[0], description: file[1].schema?.description ?? '' } : null,
        auth: (o.security ?? []).flatMap((s) => Object.keys(s)),
        status,
        answer: stream ?? answer.content?.['application/json']?.schema ?? null,
        stream: Boolean(stream),
        errors: o['x-error-codes'] ?? [],
      };
      all.set(tag, [...(all.get(tag) ?? []), entry]);
    }
  return [...all].map(([tag, operations]) => ({ tag, operations })).sort((a, b) => rank(a.tag) - rank(b.tag));
}

/** Alternatives that differ in their fields, such as the kinds of events. */
export function variants(s: Schema): { name: string; schema: Schema }[] | null {
  const list = choices(s)?.filter((x) => x.properties);
  if (!list || list.length < 2) return null;
  return list.map((schema) => ({
    name: String((schema.properties?.type && fixed(schema.properties.type)) ?? ''),
    schema,
  }));
}

export type Row = { name: string; type: string; required: boolean; schema: Schema };

function typeOf(s: Schema): string {
  const orNull = choices(s)?.some(isNull) || (Array.isArray(s.type) && s.type.includes('null'));
  const core = solid(s);
  const name = core.items
    ? `${typeOf(core.items)}[]`
    : core.enum || core.const !== undefined
      ? typeof (core.const ?? core.enum?.[0])
      : (core.format ?? (Array.isArray(core.type) ? core.type.find((t) => t !== 'null') : core.type) ?? 'any');
  return orNull ? `${name} | null` : name;
}

/** Every field with its place, such as `spec.ports[].container`. */
export function rows(s: Schema, at = ''): Row[] {
  const core = solid(s);
  if (core.items) return rows(core.items, `${at}[]`);
  return Object.entries(core.properties ?? {}).flatMap(([key, value]) => {
    const name = at ? `${at}.${key}` : key;
    const row = { name, type: typeOf(value), required: core.required?.includes(key) ?? false, schema: value };
    return [row, ...rows(value, name)];
  });
}

export const allowed = (s: Schema): string[] => {
  const core = solid(s);
  if (fixed(core) !== undefined) return [];
  return (core.enum ?? core.items?.enum ?? []).map(String);
};

/** "1 to 80", with the word for "to" left to the caller. */
export function limits(s: Schema): { min?: number; max?: number; what: 'value' | 'length' | 'items' } | null {
  const core = solid(s);
  const pick = (min: number | undefined, max: number | undefined, what: 'value' | 'length' | 'items') =>
    (min !== undefined && min > Number.MIN_SAFE_INTEGER) || (max !== undefined && max < Number.MAX_SAFE_INTEGER)
      ? {
          ...(min !== undefined && min > Number.MIN_SAFE_INTEGER && { min }),
          ...(max !== undefined && max < Number.MAX_SAFE_INTEGER && { max }),
          what,
        }
      : null;
  return (
    pick(core.minimum, core.maximum, 'value') ??
    pick(core.minLength, core.maxLength, 'length') ??
    pick(core.minItems, core.maxItems, 'items')
  );
}

const ID = '3f2b8c1e-7a54-4d0b-9c61-5e8f0a2d4b17';

/** A value that could really be sent or received. With `short`, only what has to be there. */
export function example(s: Schema, short = false, key = ''): unknown {
  // Usually nothing went wrong.
  if (key === 'error' && choices(s)?.some(isNull)) return null;
  if (s.examples?.length) return s.examples[0];
  if (s.const !== undefined) return s.const;
  if (short && s.default !== undefined) return s.default;
  const options = choices(s);
  if (options) return example(options.find((x) => !isNull(x)) ?? {}, short, key);
  if (s.enum) return s.enum[0];
  if (s.properties) {
    const must = Object.entries(s.properties).filter(([k]) => s.required?.includes(k));
    const shown = short && must.length > 0 ? must : Object.entries(s.properties);
    return Object.fromEntries(shown.map(([k, v]) => [k, example(v, short, k)]));
  }
  if (s.items) return [example(s.items, short, key)];
  const type = Array.isArray(s.type) ? s.type.find((x) => x !== 'null') : s.type;
  if (type === 'integer' || type === 'number')
    return typeof s.default === 'number' ? s.default : (s.minimum ?? 0) > 0 ? s.minimum : 0;
  if (type === 'boolean') return s.default ?? false;
  if (type === 'object') return {};
  if (s.format === 'uuid') return ID;
  if (s.format === 'date-time') return '2026-01-01T12:00:00.000Z';
  if (s.format === 'uri') return 'https://example.com';
  return key === 'name' ? 'Ember 24B' : key || 'text';
}

export type Language = 'curl' | 'javascript' | 'python';

/** The path with everything filled in that is known. */
export function address(entry: Entry, values: Record<string, string>): string {
  const path = entry.path.replace(/\{(\w+)\}/g, (_all, name: string) =>
    values[name] ? encodeURIComponent(values[name]) : `<${name}>`,
  );
  // Without what it needs, the call would only be refused.
  const query = entry.query.flatMap(({ name, required }) =>
    values[name] ? [`${name}=${encodeURIComponent(values[name])}`] : required ? [`${name}=<${name}>`] : [],
  );
  return path + (query.length ? `?${query.join('&')}` : '');
}

/** Code to copy. The key stays a placeholder, so nobody pastes a real one somewhere. */
export function code(language: Language, entry: Entry, url: string, body: string | null): string {
  const method = entry.method.toUpperCase();
  const key = entry.auth.includes('key');
  const file = 'file.tar';
  if (language === 'curl') {
    const parts = [
      `curl${entry.stream ? ' -N' : ''}${method === 'GET' ? '' : ` -X ${method}`} "${url}"`,
      ...(key ? ['-H "Authorization: Bearer $PODKILN_KEY"'] : []),
      ...(body ? ['-H "Content-Type: application/json"', `-d '${body.replaceAll("'", `'\\''`)}'`] : []),
      ...(entry.upload ? [`-H "Content-Type: ${entry.upload.type}"`, `-T ${file}`] : []),
    ];
    return parts.join(' \\\n  ');
  }
  if (language === 'javascript') {
    const headers = [
      // biome-ignore lint/suspicious/noTemplateCurlyInString: this is the code to copy
      ...(key ? ['Authorization: `Bearer ${process.env.PODKILN_KEY}`'] : []),
      ...(body ? ["'Content-Type': 'application/json'"] : []),
      ...(entry.upload ? [`'Content-Type': '${entry.upload.type}'`] : []),
    ];
    const options = [
      ...(method === 'GET' ? [] : [`  method: '${method}',`]),
      ...(headers.length ? [`  headers: { ${headers.join(', ')} },`] : []),
      ...(body ? [`  body: JSON.stringify(${body.replaceAll('\n', '\n  ')}),`] : []),
      ...(entry.upload ? [`  body: await openAsBlob('${file}'),`] : []),
    ];
    const before = entry.upload ? "const { openAsBlob } = await import('node:fs');\n" : '';
    const call = `${before}const res = await fetch('${url}'${options.length ? `, {\n${options.join('\n')}\n}` : ''});`;
    if (entry.stream)
      return `${call}\nfor await (const text of res.body.pipeThrough(new TextDecoderStream())) {\n  console.log(text);\n}`;
    return `${call}\nif (!res.ok) throw new Error((await res.json()).error.code);${entry.status === '204' ? '' : '\nconsole.log(await res.json());'}`;
  }
  const headers = [
    ...(key ? [`"Authorization": f"Bearer {os.environ['PODKILN_KEY']}"`] : []),
    ...(entry.upload ? [`"Content-Type": "${entry.upload.type}"`] : []),
  ];
  const args = [
    `    "${url}",`,
    ...(headers.length ? [`    headers={${headers.join(', ')}},`] : []),
    ...(entry.upload ? [`    data=open("${file}", "rb"),`] : []),
    ...(body ? [`    json=${python(JSON.parse(body))},`] : []),
    ...(entry.stream ? ['    stream=True,'] : []),
  ];
  return [
    ...(key ? ['import os'] : []),
    'import requests',
    '',
    `res = requests.${entry.method}(\n${args.join('\n')}\n)`,
    'res.raise_for_status()',
    ...(entry.stream
      ? ['for line in res.iter_lines(decode_unicode=True):', '    print(line)']
      : entry.status === '204'
        ? []
        : ['print(res.json())']),
  ].join('\n');
}

function python(value: unknown, pad = '    '): string {
  if (value === null) return 'None';
  if (typeof value === 'boolean') return value ? 'True' : 'False';
  if (typeof value !== 'object') return JSON.stringify(value);
  const inner = `${pad}    `;
  const list = Array.isArray(value)
    ? value.map((v) => python(v, inner))
    : Object.entries(value).map(([k, v]) => `${JSON.stringify(k)}: ${python(v, inner)}`);
  const [open, close] = Array.isArray(value) ? '[]' : '{}';
  return list.length ? `${open}\n${list.map((x) => `${inner}${x},`).join('\n')}\n${pad}${close}` : `${open}${close}`;
}
