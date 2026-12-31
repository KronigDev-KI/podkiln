import { ERROR_STATUS } from '@podkiln/shared';
import type { Messages } from '../i18n/en.ts';
import {
  allowed,
  code,
  type Entry,
  example,
  fixed,
  groups,
  limits,
  type OpenApi,
  type Row,
  rows,
  type Schema,
  variants,
} from './openapi.ts';
import type { App, Pod } from './types.ts';
import { read } from './wiki.ts';

/** What else is worth knowing about a field: choices, limits and the default. */
export function facts({ schema }: Row, r: Messages['reference'], answer = false): string[] {
  const options = allowed(schema);
  const range = answer ? null : limits(schema);
  return [
    // The full list of error codes has its own place.
    options.length > 0 && options.length < 20 && r.oneOf(options.join(', ')),
    fixed(schema) !== undefined && r.always(String(fixed(schema))),
    range && r.limit[range.what](range.min, range.max),
    !answer && schema.default !== undefined && r.standard(JSON.stringify(schema.default)),
  ].filter((x) => typeof x === 'string');
}

const block = (language: string, text: string) => `\`\`\`${language}\n${text}\n\`\`\``;
const pretty = (value: unknown) => JSON.stringify(value, null, 2);
const inline = (text: string) => `\`${text.replaceAll('`', "'")}\``;

/** For one app the file holds only what this app needs. */
export type ExportedApp = {
  app: Pick<App, 'name' | 'slug' | 'podIds' | 'activePodId'>;
  pods: Pick<Pod, 'id' | 'name' | 'adapter' | 'models'>[];
  /** Only when the owner wants to hand out access as well. */
  access?: { address: string; key: string };
};

type Input = {
  doc: OpenApi;
  /** The page "Using the API" of the wiki. */
  guide: string;
  origin: string;
  date: string;
  t: Messages;
  words(text?: string): string;
  only?: ExportedApp;
};

/** One Markdown file that explains the API to somebody who has never seen this server, a person or an AI. */
export function apiFile({ doc, guide, origin, date, t, words, only }: Input): string {
  const r = t.reference;
  const x = r.file;
  const list = groups(doc).filter((g) => !only || g.tag === 'control');
  const title = (tag: string) => (r.groups as Record<string, string>)[tag] ?? tag;
  const errors = t.errors as Record<string, string>;
  const status = ERROR_STATUS as Record<string, number>;

  const fields = (schema: Schema, answer = false): string =>
    variants(schema)
      ?.map((v) => `**${inline(v.name)}**\n\n${fields(v.schema, answer)}`)
      .join('\n\n') ??
    (rows(schema)
      .map((row) => {
        const notes = [
          words(row.schema.description),
          ...facts(row, r, answer),
          !answer && row.required ? r.required : '',
        ];
        return `- ${inline(row.name)} (${row.type}): ${notes.filter(Boolean).join('. ')}`;
      })
      .join('\n') ||
      words(schema.description));
  const params = (entries: Entry['params']) =>
    fields({
      type: 'object',
      required: entries.filter((p) => p.required).map((p) => p.name),
      properties: Object.fromEntries(
        entries.map((p) => [p.name, { ...p.schema, ...(p.description && { description: p.description }) }]),
      ),
    });

  const operation = (e: Entry) => {
    const path = only ? e.path.replace('{slug}', only.app.slug) : e.path;
    const sent = e.body ? pretty(example(e.body, true)) : null;
    const url = `${origin}${path.replace(/\{(\w+)\}/g, '<$1>')}`;
    return [
      `#### ${words(e.summary)}`,
      inline(`${e.method.toUpperCase()} ${path}`),
      e.tag === 'control' ? r.access.control : e.auth.includes('session') ? r.access.admin : r.access.open,
      ...(e.params.length ? [`${r.path}:`, params(e.params)] : []),
      ...(e.query.length ? [`${r.query}:`, params(e.query)] : []),
      ...(e.body ? [`${r.body}:${e.bodyOptional ? ` ${r.bodyOptional}` : ''}`, fields(e.body)] : []),
      ...(e.upload ? [`${r.body}: ${r.bodyFile} ${words(e.upload.description)}.`] : []),
      `${r.example}:`,
      block('bash', code('curl', e, url, sent)),
      `${r.answer} ${e.status}:${e.stream ? ` ${r.stream}` : ''}${e.answer?.items ? ` ${r.list}` : ''}${e.answer ? '' : ` ${r.empty}`}`,
      ...(e.answer
        ? [
            fields(e.answer, true),
            ...(variants(e.answer) ?? [{ schema: e.answer }]).map(({ schema }) =>
              e.stream
                ? block('text', `data: ${JSON.stringify(example(schema))}`)
                : block('json', pretty(example(schema))),
            ),
          ]
        : []),
      ...(e.errors.length ? [`${r.errors}: ${e.errors.map(inline).join(', ')}`] : []),
    ].join('\n\n');
  };

  const about = only && [
    `## ${x.app(only.app.name)}`,
    x.appText(only.app.slug),
    ...(only.pods.length
      ? [
          `${x.pods}:`,
          only.pods
            .map((p) => {
              const models = p.models.map((m) => `${t.templateForm.role[m.role]}: ${m.name}`).join(', ');
              const chosen = p.id === only.app.activePodId ? ` (${x.selected})` : '';
              return `- **${p.name}**${chosen}, id ${inline(p.id)}, ${t.templateForm.adapters[p.adapter]}${models && `. ${models}`}`;
            })
            .join('\n'),
        ]
      : []),
    ...(only.access ? [x.secret, block('bash', `export APP="${only.access.address}"`)] : [x.askAddress]),
    ...(only.pods.some((p) => p.adapter === 'koboldcpp')
      ? [
          x.kobold,
          block(
            'bash',
            `curl "$APP/v1/chat/completions" \\\n  -H "Content-Type: application/json" \\\n  -d '{"messages":[{"role":"user","content":"${x.hello}"}],"max_tokens":200,"stream":false}'`,
          ),
        ]
      : []),
    ...(only.pods.some((p) => p.adapter === 'comfyui') ? [x.comfy] : []),
  ];

  // The guide names an example machine and links to other pages, which the reader does not have.
  const { title: guideTitle, body } = read(guide);
  const guideText = body
    .replace(/http:\/\/<[^>]+>:7070/g, origin)
    .replaceAll('apps/storyteller', `apps/${only?.app.slug ?? 'storyteller'}`)
    .replaceAll('Ember 24B', only?.pods[0]?.name ?? 'Ember 24B')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/^## /gm, '### ')
    .trim();

  const codes = Object.keys(status)
    .filter((c) => !only || c === 'unauthorized' || list.some((g) => g.operations.some((o) => o.errors.includes(c))))
    .concat(only ? ['pod_asleep', 'pod_starting', 'memory_busy', 'awaiting_confirmation', 'pod_failed'] : [])
    .filter((c, i, all) => all.indexOf(c) === i)
    .sort((a, b) => (status[a] ?? 0) - (status[b] ?? 0));

  return `${[
    `# ${x.title}`,
    x.lead(origin, doc.info?.version ?? '?', date),
    ...(only?.access ? [`> ${x.careful}`] : []),
    `## ${x.start}`,
    [
      `- ${r.base}: ${inline(`${origin}/api`)}. ${r.baseText}`,
      `- ${only ? x.keyApp : r.signInText}`,
      `- ${x.rules}`,
      ...(origin.startsWith('https:') ? [`- ${x.certificate}`] : []),
    ].join('\n'),
    block('bash', `export PODKILN_KEY="${only?.access?.key ?? '<key>'}"`),
    ...(about ?? []),
    `## ${guideTitle}`,
    guideText,
    `## ${only ? title('control') : r.calls}`,
    ...list.flatMap((g) => [...(only ? [] : [`### ${title(g.tag)}`]), ...g.operations.map(operation)]),
    `## ${x.codes}`,
    r.errorsText,
    codes.map((c) => `- ${inline(c)} (${status[c]}): ${errors[c] ?? ''}`).join('\n'),
  ].join('\n\n')}\n`;
}
