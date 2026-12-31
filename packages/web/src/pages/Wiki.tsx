import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, ArrowRight } from 'lucide-react';
import { Children, isValidElement, type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import Markdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Link, useLocation } from 'wouter';
import { useI18n } from '../i18n/index.tsx';
import { anchor, read, search } from '../lib/wiki.ts';
import { Code, Docs } from '../ui/Docs.tsx';
import { ButtonLink, Empty, Loaded } from '../ui/kit.tsx';
import { Page } from '../ui/Shell.tsx';
import { isWikiPage, WIKI, WIKI_PAGES, type WikiGroup } from '../wiki/pages.ts';

const SOURCES = { en: () => import('../wiki/en.ts'), de: () => import('../wiki/de.ts') };
const REPOSITORY = 'https://github.com/KronigDev-KI/podkiln/blob/main/';

const textOf = (node: ReactNode): string =>
  Children.toArray(node)
    .map((n) => (isValidElement<{ children?: ReactNode }>(n) ? textOf(n.props.children) : String(n)))
    .join('');

function heading(Tag: 'h2' | 'h3') {
  return ({ children }: { children?: ReactNode }) => <Tag id={anchor(textOf(children))}>{children}</Tag>;
}

const components: Components = {
  h2: heading('h2'),
  h3: heading('h3'),
  a({ href = '', children }) {
    const [, page, hash = ''] = /^(\w+)\.md(#.*)?$/.exec(href) ?? [];
    if (page) return <Link href={`/wiki/${page}${hash}`}>{children}</Link>;
    if (href.startsWith('#')) return <a href={href}>{children}</a>;
    const target = href.startsWith('../') ? REPOSITORY + href.replaceAll('../', '') : href;
    return (
      <a href={target} target="_blank" rel="noreferrer">
        {children}
      </a>
    );
  },
  pre: ({ children, node }) => {
    const inner = node?.children[0];
    const text = inner?.type === 'element' ? inner.children[0] : undefined;
    return text?.type === 'text' ? <Code text={text.value.trimEnd()} /> : <pre>{children}</pre>;
  },
  table: ({ children }) => (
    // biome-ignore lint/a11y/noNoninteractiveTabindex: a wide table has to be scrollable with the keyboard
    <div className="wide-table" tabIndex={0}>
      <table>{children}</table>
    </div>
  ),
};

export function Wiki({ page = 'start' }: { page?: string | undefined }) {
  const { t, lang } = useI18n();
  const w = t.wiki;
  const [at] = useLocation();
  const [query, setQuery] = useState('');
  const top = useRef<HTMLDivElement>(null);
  const source = useQuery({
    queryKey: ['wiki', lang],
    queryFn: async () => (await SOURCES[lang]()).default,
    staleTime: Number.POSITIVE_INFINITY,
  });
  const pages = useMemo(() => {
    const files = Object.entries(source.data ?? {}).map(([path, text]) => [path.split('/').at(-1)?.slice(0, -3), text]);
    return Object.fromEntries(WIKI_PAGES.map((name) => [name, read(files.find(([f]) => f === name)?.[1] ?? '')]));
  }, [source.data]);
  const article = pages[page];
  const hits = useMemo(() => search(pages, query), [pages, query]);
  const shown = article?.body;

  // Pages open at their top, or at the section the address names.
  useEffect(() => {
    if (!shown) return;
    const target = document.getElementById(decodeURIComponent(location.hash.slice(1)));
    (location.hash && target ? target : top.current?.closest('.scroll')?.firstElementChild)?.scrollIntoView();
  }, [at, shown]);

  if (!isWikiPage(page))
    return (
      <Page title={t.nav.wiki}>
        <Empty title={t.common.notFound} lead={w.missing}>
          <ButtonLink href="/wiki">{w.pages.start}</ButtonLink>
        </Empty>
      </Page>
    );

  const index = WIKI_PAGES.indexOf(page);
  const [before, after] = [WIKI_PAGES[index - 1], WIKI_PAGES[index + 1]];
  const inside = article?.sections.filter((s) => s.depth === 2) ?? [];
  const contents = query.trim() ? (
    <>
      <h6 role="status">{w.found(hits.length)}</h6>
      {hits.map((h) => (
        <Link
          key={`${h.page}#${h.id}`}
          className="hit"
          href={`/wiki/${h.page}${h.id ? `#${h.id}` : ''}`}
          onClick={() => setQuery('')}
        >
          <b>{h.section || h.title}</b>
          <small>{h.section ? h.title : ''}</small>
          <span>{h.snippet}</span>
        </Link>
      ))}
    </>
  ) : (
    Object.entries(WIKI).map(([group, names]) => (
      <div key={group}>
        <h6>{w.groups[group as WikiGroup]}</h6>
        {names.map((name) => (
          <Link
            key={name}
            href={name === 'start' ? '/wiki' : `/wiki/${name}`}
            aria-current={name === page ? 'page' : undefined}
          >
            {w.pages[name]}
          </Link>
        ))}
      </div>
    ))
  );

  return (
    <Page title={w.pages[page]} className="p-docs">
      <Docs label={t.nav.wiki} query={query} onQuery={setQuery} contents={contents}>
        <Loaded query={source}>
          <div className="read" ref={top}>
            {inside.length > 2 && (
              <ul className="inside-page" aria-label={w.onPage}>
                {inside.map((s) => (
                  <li key={s.id}>
                    <a href={`#${s.id}`}>{s.title}</a>
                  </li>
                ))}
              </ul>
            )}
            <article className="prose">
              <Markdown remarkPlugins={[remarkGfm]} components={components}>
                {article?.body}
              </Markdown>
            </article>
            <footer className="turn">
              {before && (
                <ButtonLink href={before === 'start' ? '/wiki' : `/wiki/${before}`} icon={ArrowLeft} kind="ghost">
                  {w.pages[before]}
                </ButtonLink>
              )}
              <span className="g" />
              {after && (
                <Link className="b ghost" href={`/wiki/${after}`}>
                  <span>{w.pages[after]}</span>
                  <ArrowRight className="ic" aria-hidden />
                </Link>
              )}
            </footer>
          </div>
        </Loaded>
      </Docs>
    </Page>
  );
}
