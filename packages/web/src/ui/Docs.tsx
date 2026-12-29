import { ChevronDown, Search } from 'lucide-react';
import { type ReactNode, useEffect, useState } from 'react';
import { useLocation } from 'wouter';
import { useI18n } from '../i18n/index.tsx';
import { CopyButton } from './kit.tsx';

/** A list of contents next to a page. On a phone it folds away above it. */
export function Docs({
  label,
  query,
  onQuery,
  contents,
  children,
}: {
  label: string;
  query: string;
  onQuery(text: string): void;
  contents: ReactNode;
  children: ReactNode;
}) {
  const { t } = useI18n();
  const [at] = useLocation();
  const [open, setOpen] = useState(false);
  // Closes whenever another page opens.
  useEffect(() => setOpen(false), [at]);
  return (
    <div className="docs">
      <aside className={`toc ${open || query ? 'open' : ''}`}>
        <label className="find">
          <Search className="ic" aria-hidden />
          <input
            type="search"
            value={query}
            placeholder={t.common.search}
            aria-label={`${t.common.search}: ${label}`}
            onChange={(e) => onQuery(e.target.value)}
          />
        </label>
        <button type="button" className="b fold" aria-expanded={open} onClick={() => setOpen(!open)}>
          <span>{t.wiki.contents}</span>
          <ChevronDown className="ic" aria-hidden />
        </button>
        <nav aria-label={label}>{contents}</nav>
      </aside>
      <div className="docs-main">{children}</div>
    </div>
  );
}

export function Code({ text }: { text: string }) {
  const { t } = useI18n();
  return (
    <div className="codebox">
      <pre>{text}</pre>
      <CopyButton text={text} label={t.common.copy} />
    </div>
  );
}
