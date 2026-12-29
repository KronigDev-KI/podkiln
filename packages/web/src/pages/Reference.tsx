import { useQuery } from '@tanstack/react-query';
import { ArrowUpRight } from 'lucide-react';
import { useI18n } from '../i18n/index.tsx';
import { api } from '../lib/api.ts';
import { example, groups, type OpenApi } from '../lib/openapi.ts';
import { CopyButton, Loaded } from '../ui/kit.tsx';
import { Page } from '../ui/Shell.tsx';

/** Written by the server from its own code, so it cannot be out of date. */
export function Reference() {
  const { t } = useI18n();
  const r = t.reference;
  const doc = useQuery({ queryKey: ['openapi'], queryFn: () => api.get<OpenApi>('/openapi.json') });
  const { origin } = location;
  const hello = `curl -H "Authorization: Bearer YOUR_KEY" ${origin}/api/v1/memory`;
  return (
    <Page
      title={r.title}
      actions={
        <a className="b" href="/api/openapi.json" target="_blank" rel="noreferrer" aria-label="OpenAPI">
          <ArrowUpRight className="ic" aria-hidden />
          <span>OpenAPI</span>
        </a>
      }
    >
      <p className="lead">{r.lead}</p>
      <div className="row secret">
        <code className="g">{hello}</code>
        <CopyButton text={hello} label={t.common.copy} />
      </div>
      <Loaded query={doc}>
        {doc.data &&
          groups(doc.data).map(({ tag, operations }) => (
            <section className="ref" key={tag}>
              <h2>{(r.groups as Record<string, string>)[tag] ?? tag}</h2>
              {operations.map((o) => (
                <details key={`${o.method} ${o.path}`}>
                  <summary>
                    <b className={`verb ${o.method}`}>{o.method.toUpperCase()}</b>
                    <code>{o.path}</code>
                    {/* The description comes from the code, which is English. */}
                    <span lang="en">{o.summary}</span>
                  </summary>
                  <div>
                    {o.query.length > 0 && (
                      <p>
                        {r.query} <code>{o.query.join(', ')}</code>
                      </p>
                    )}
                    {o.body ? (
                      <>
                        <p>{r.body}</p>
                        <pre>{JSON.stringify(example(o.body), null, 2)}</pre>
                      </>
                    ) : (
                      <p>{r.noBody}</p>
                    )}
                  </div>
                </details>
              ))}
            </section>
          ))}
      </Loaded>
    </Page>
  );
}
