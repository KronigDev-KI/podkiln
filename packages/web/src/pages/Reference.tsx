import { ERROR_STATUS } from '@podkiln/shared';
import { useQuery } from '@tanstack/react-query';
import { ArrowUpRight, Download, Send } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { Link } from 'wouter';
import { apiDe } from '../i18n/api.de.ts';
import { useI18n } from '../i18n/index.tsx';
import { api } from '../lib/api.ts';
import { facts } from '../lib/api-file.ts';
import {
  address,
  code,
  type Entry,
  example,
  groups,
  type Language,
  type OpenApi,
  rows,
  type Schema,
  variants,
} from '../lib/openapi.ts';
import { ApiFileDialog } from '../ui/ApiFileDialog.tsx';
import { Code, Docs } from '../ui/Docs.tsx';
import { Button, ButtonLink, Empty, Field, Loaded } from '../ui/kit.tsx';
import { Page } from '../ui/Shell.tsx';

/** Descriptions come from the server, in English. */
function useWords() {
  const { lang } = useI18n();
  return (text = '') => (lang === 'de' ? (apiDe[text] ?? text) : text);
}

const Verb = ({ method }: { method: string }) => <b className={`verb ${method}`}>{method.toUpperCase()}</b>;
const pretty = (value: unknown) => JSON.stringify(value, null, 2);

/** Written by the server from its own code, so it cannot be out of date. */
export function Reference({ id }: { id?: string | undefined }) {
  const { t } = useI18n();
  const r = t.reference;
  const words = useWords();
  const [query, setQuery] = useState('');
  const [saving, setSaving] = useState(false);
  const doc = useQuery({ queryKey: ['openapi'], queryFn: () => api.get<OpenApi>('/openapi.json') });
  const list = doc.data ? groups(doc.data) : [];
  const entry = list.flatMap((g) => g.operations).find((o) => o.id === id);
  const title = (tag: string) => (r.groups as Record<string, string>)[tag] ?? tag;
  const wanted = query.trim().toLowerCase();
  const matching = list
    .map(({ tag, operations }) => ({
      tag,
      operations: operations.filter((o) =>
        `${o.method} ${o.path} ${words(o.summary)} ${title(tag)}`.toLowerCase().includes(wanted),
      ),
    }))
    .filter((g) => g.operations.length > 0);

  const contents = (
    <>
      <Link href="/reference" aria-current={id ? undefined : 'page'}>
        {r.intro}
      </Link>
      {matching.length === 0 && doc.data && <p className="empty">{t.palette.empty}</p>}
      {matching.map(({ tag, operations }) => (
        <div key={tag}>
          <h6>{title(tag)}</h6>
          {operations.map((o) => (
            <Link
              key={o.id}
              href={`/reference/${o.id}`}
              className="op-link"
              aria-current={o.id === id ? 'page' : undefined}
            >
              <Verb method={o.method} />
              <span>{words(o.summary)}</span>
            </Link>
          ))}
        </div>
      ))}
    </>
  );

  return (
    <Page
      title={r.title}
      className="p-docs"
      actions={
        <>
          <a className="b" href="/api/openapi.json" target="_blank" rel="noreferrer" aria-label="OpenAPI">
            <ArrowUpRight className="ic" aria-hidden />
            <span>OpenAPI</span>
          </a>
          <Button icon={Download} disabled={!doc.data} onClick={() => setSaving(true)} aria-label={r.file.button}>
            {r.file.button}
          </Button>
        </>
      }
    >
      <Docs label={r.title} query={query} onQuery={setQuery} contents={contents}>
        <Loaded query={doc}>
          {entry ? (
            <Operation key={entry.id} entry={entry} group={title(entry.tag)} />
          ) : id ? (
            <Empty title={t.common.notFound} lead={r.unknown}>
              <ButtonLink href="/reference">{r.intro}</ButtonLink>
            </Empty>
          ) : (
            <Intro version={doc.data?.info?.version} list={list} title={title} />
          )}
        </Loaded>
      </Docs>
      {saving && doc.data && <ApiFileDialog doc={doc.data} words={words} onClose={() => setSaving(false)} />}
    </Page>
  );
}

function Intro({
  version,
  list,
  title,
}: {
  version: string | undefined;
  list: ReturnType<typeof groups>;
  title(tag: string): string;
}) {
  const { t } = useI18n();
  const r = t.reference;
  const words = useWords();
  const { origin } = location;
  return (
    <div className="prose">
      <p>{r.lead}</p>
      <h2>{r.base}</h2>
      <Code text={`${origin}/api`} />
      <p>
        {r.baseText}
        {version && ` ${r.version(version)}`}
      </p>
      <h2>{r.signIn}</h2>
      <p>{r.signInText}</p>
      <Code text={`curl -H "Authorization: Bearer $PODKILN_KEY" ${origin}/api/v1/memory`} />
      <div className="row">
        <ButtonLink href="/settings">{r.toKeys}</ButtonLink>
        <ButtonLink href="/wiki/api" kind="ghost">
          {r.toGuide}
        </ButtonLink>
      </div>
      <h2>{r.calls}</h2>
      {list.map(({ tag, operations }) => (
        <section key={tag}>
          <h3>{title(tag)}</h3>
          <ul className="calls">
            {operations.map((o) => (
              <li key={o.id}>
                <Link href={`/reference/${o.id}`}>
                  <Verb method={o.method} />
                  <code>{o.path}</code>
                  <span>{words(o.summary)}</span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ))}
      <h2>{r.errors}</h2>
      <p>{r.errorsText}</p>
      <Code text={pretty({ error: { code: 'pod_not_allowed', message: 'This app may not use that pod' } })} />
      <Errors codes={Object.keys(ERROR_STATUS)} />
    </div>
  );
}

function Errors({ codes }: { codes: string[] }) {
  const { t } = useI18n();
  const status = ERROR_STATUS as Record<string, number>;
  return (
    <ul className="props">
      {[...codes]
        .sort((a, b) => (status[a] ?? 0) - (status[b] ?? 0))
        .map((c) => (
          <li key={c}>
            <code>{c}</code>
            <span>{status[c]}</span>
            <p>{(t.errors as Record<string, string>)[c]}</p>
          </li>
        ))}
    </ul>
  );
}

function Props({ schema, answer = false }: { schema: Schema; answer?: boolean }) {
  const { t } = useI18n();
  const r = t.reference;
  const words = useWords();
  const kinds = variants(schema);
  if (kinds)
    return kinds.map((k) => (
      <section key={k.name}>
        <h4>
          <code>{k.name}</code>
        </h4>
        <Props schema={k.schema} answer={answer} />
      </section>
    ));
  const list = rows(schema);
  if (list.length === 0) return <p>{words(schema.description)}</p>;
  return (
    <ul className="props">
      {list.map((row) => {
        const { name, type, required, schema: s } = row;
        const notes = facts(row, r, answer);
        return (
          <li key={name}>
            <code>{name}</code>
            <span>{type}</span>
            {!answer && required && <em>{r.required}</em>}
            {s.description && <p>{words(s.description)}</p>}
            {notes.length > 0 && <small>{notes.join(' · ')}</small>}
          </li>
        );
      })}
    </ul>
  );
}

const LANGUAGES: Record<Language, string> = { curl: 'curl', javascript: 'JavaScript', python: 'Python' };

function Operation({ entry, group }: { entry: Entry; group: string }) {
  const { t } = useI18n();
  const r = t.reference;
  const words = useWords();
  const [language, setLanguage] = useState<Language>('curl');
  const [values, setValues] = useState<Record<string, string>>({});
  const [body, setBody] = useState(() => (entry.body ? pretty(example(entry.body, true)) : ''));
  let valid = true;
  try {
    if (body.trim()) JSON.parse(body);
  } catch {
    valid = false;
  }
  const sent = entry.body && body.trim() && valid ? body : null;
  const url = `${location.origin}${address(entry, values)}`;
  const part = (title: string, content: ReactNode) => (
    <section>
      <h3>{title}</h3>
      {content}
    </section>
  );
  const fields = (list: Entry['params']) => (
    <Props
      schema={{
        type: 'object',
        required: list.filter((p) => p.required).map((p) => p.name),
        properties: Object.fromEntries(
          list.map((p) => [p.name, { ...p.schema, ...(p.description && { description: p.description }) }]),
        ),
      }}
    />
  );
  return (
    <div className="op">
      <header>
        <small>{group}</small>
        <h2>{words(entry.summary)}</h2>
        <p className="where">
          <Verb method={entry.method} />
          <code>{entry.path}</code>
        </p>
        <p>
          {entry.tag === 'control' ? r.access.control : entry.auth.includes('session') ? r.access.admin : r.access.open}
        </p>
      </header>
      <div className="op-text">
        {entry.params.length > 0 && part(r.path, fields(entry.params))}
        {entry.query.length > 0 && part(r.query, fields(entry.query))}
        {entry.body &&
          part(
            r.body,
            <>
              {entry.bodyOptional && <p>{r.bodyOptional}</p>}
              <Props schema={entry.body} />
            </>,
          )}
        {entry.upload &&
          part(
            r.body,
            <p>
              {r.bodyFile} {words(entry.upload.description)}.
            </p>,
          )}
        {part(
          `${r.answer} ${entry.status}`,
          entry.answer ? (
            <>
              {entry.stream && <p>{r.stream}</p>}
              {entry.answer.items && <p>{r.list}</p>}
              <Props schema={entry.answer} answer />
            </>
          ) : (
            <p>{r.empty}</p>
          ),
        )}
        {entry.errors.length > 0 && part(r.errors, <Errors codes={entry.errors} />)}
      </div>
      <div className="op-code">
        <section>
          <header className="row">
            <h3 className="g">{r.example}</h3>
            <fieldset className="seg" aria-label={r.language}>
              {(Object.keys(LANGUAGES) as Language[]).map((l) => (
                <button key={l} type="button" aria-pressed={l === language} onClick={() => setLanguage(l)}>
                  {LANGUAGES[l]}
                </button>
              ))}
            </fieldset>
          </header>
          <Code text={code(language, entry, url, sent)} />
        </section>
        {entry.answer && (
          <section>
            <h3>{r.exampleAnswer}</h3>
            {(variants(entry.answer) ?? [{ name: 'only', schema: entry.answer }]).map(({ name, schema }) => (
              <Code
                key={name}
                text={entry.stream ? `data: ${JSON.stringify(example(schema))}` : pretty(example(schema))}
              />
            ))}
          </section>
        )}
        {!entry.stream && (
          <Try
            entry={entry}
            values={values}
            onValue={(name, value) => setValues((old) => ({ ...old, [name]: value }))}
            body={body}
            onBody={setBody}
            valid={valid}
          />
        )}
      </div>
    </div>
  );
}

type Result = { status: number; ms: number; text: string };

/** Sends the real thing. Calls for programs need a key, everything else uses the signed in browser. */
function Try({
  entry,
  values,
  onValue,
  body,
  onBody,
  valid,
}: {
  entry: Entry;
  values: Record<string, string>;
  onValue(name: string, value: string): void;
  body: string;
  onBody(text: string): void;
  valid: boolean;
}) {
  const { t } = useI18n();
  const r = t.reference;
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const needsKey = entry.tag === 'control';
  const needed = [...entry.params, ...entry.query.filter((q) => q.required)];
  const ready =
    needed.every((p) => values[p.name]?.trim()) && (!needsKey || key.trim()) && valid && (!entry.upload || file);
  const send = async () => {
    setBusy(true);
    const since = performance.now();
    try {
      // Not the usual client: a refused key must not look like the end of the session.
      const res = await fetch(address(entry, values), {
        method: entry.method.toUpperCase(),
        headers: {
          ...(needsKey && { authorization: `Bearer ${key.trim()}` }),
          ...(entry.body && body.trim() && { 'content-type': 'application/json' }),
          ...(entry.upload && { 'content-type': entry.upload.type }),
        },
        ...(entry.body && body.trim() && { body }),
        ...(entry.upload && { body: file }),
      });
      const text = await res.text();
      let shown = text;
      try {
        shown = pretty(JSON.parse(text));
      } catch {
        // Not JSON, or nothing at all.
      }
      setResult({ status: res.status, ms: Math.round(performance.now() - since), text: shown });
    } catch {
      setResult({ status: 0, ms: 0, text: t.errors.offline });
    }
    setBusy(false);
  };
  return (
    <section>
      <h3>{r.tryIt}</h3>
      <form
        className="try"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          if (ready && !busy) void send();
        }}
      >
        {needsKey && (
          <Field label={r.key} hint={r.keyHint}>
            {(p) => (
              <input {...p} type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} />
            )}
          </Field>
        )}
        {[...entry.params, ...entry.query].map((q) => (
          <Field key={q.name} label={q.required ? q.name : `${q.name} (${t.common.optional})`}>
            {(p) => (
              <input
                {...p}
                type="text"
                className="mono"
                autoComplete="off"
                spellCheck={false}
                value={values[q.name] ?? ''}
                onChange={(e) => onValue(q.name, e.target.value)}
              />
            )}
          </Field>
        ))}
        {entry.body && (
          <Field label={r.body} error={valid ? undefined : r.badJson}>
            {(p) => (
              <textarea
                {...p}
                className="mono"
                rows={Math.min(14, body.split('\n').length + 1)}
                spellCheck={false}
                value={body}
                onChange={(e) => onBody(e.target.value)}
              />
            )}
          </Field>
        )}
        {entry.upload && (
          <Field label={r.pick}>
            {(p) => <input {...p} type="file" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />}
          </Field>
        )}
        <div className="row">
          <Button type="submit" icon={Send} busy={busy} disabled={!ready}>
            {r.send}
          </Button>
          {entry.method !== 'get' && <small>{r.real}</small>}
        </div>
      </form>
      {result && (
        <div role="status">
          <p className={result.status >= 200 && result.status < 300 ? 'ok' : 'bad'}>
            {result.status > 0 && `${result.status} · ${result.ms} ms`}
          </p>
          {result.text ? <Code text={result.text} /> : <p>{r.empty}</p>}
        </div>
      )}
    </section>
  );
}
