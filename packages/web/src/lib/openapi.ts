export type Schema = {
  type?: string | string[];
  enum?: unknown[];
  const?: unknown;
  default?: unknown;
  format?: string;
  anyOf?: Schema[];
  properties?: Record<string, Schema>;
  required?: string[];
  items?: Schema;
};
type Operation = {
  summary?: string;
  tags?: string[];
  parameters?: { in: string; name: string }[];
  requestBody?: { content?: Record<string, { schema?: Schema }> };
};
export type OpenApi = { paths: Record<string, Record<string, Operation>> };

export type Entry = { method: string; path: string; summary: string; query: string[]; body: Schema | null };

/** What other programs need comes first, signing in is for the browser and comes last. */
const rank = (tag: string) => (tag === 'control' ? 0 : tag === 'auth' ? 2 : 1);

export function groups(doc: OpenApi): { tag: string; operations: Entry[] }[] {
  const all = new Map<string, Entry[]>();
  for (const [path, methods] of Object.entries(doc.paths))
    for (const [method, o] of Object.entries(methods)) {
      const tag = o.tags?.[0] ?? 'other';
      const entry = {
        method,
        path,
        summary: o.summary ?? '',
        query: (o.parameters ?? []).filter((p) => p.in === 'query').map((p) => p.name),
        body: o.requestBody?.content?.['application/json']?.schema ?? null,
      };
      all.set(tag, [...(all.get(tag) ?? []), entry]);
    }
  return [...all].map(([tag, operations]) => ({ tag, operations })).sort((a, b) => rank(a.tag) - rank(b.tag));
}

/** A body in the right shape. Choices show all their values. */
export function example(s: Schema): unknown {
  if (s.const !== undefined) return s.const;
  if (s.enum) return s.enum.join(' | ');
  if (s.anyOf) return example(s.anyOf.find((x) => x.type !== 'null') ?? {});
  if (s.properties) return Object.fromEntries(Object.entries(s.properties).map(([k, v]) => [k, example(v)]));
  if (s.items) return [example(s.items)];
  if (s.default !== undefined && s.default !== null) return s.default;
  const type = Array.isArray(s.type) ? s.type.find((x) => x !== 'null') : s.type;
  if (type === 'integer' || type === 'number') return 0;
  if (type === 'boolean') return false;
  if (type === 'object') return {};
  return s.format ?? 'string';
}
