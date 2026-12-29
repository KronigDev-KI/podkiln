import { Dialog } from '@base-ui/react/dialog';
import { BookOpen, Search } from 'lucide-react';
import { Fragment, type KeyboardEvent, type ReactNode, useEffect, useRef, useState } from 'react';
import { useLocation } from 'wouter';
import { useI18n } from '../i18n/index.tsx';
import { usePodViews } from '../lib/data.ts';
import { WIKI_PAGES } from '../wiki/pages.ts';
import { Glyph } from './kit.tsx';
import { PAGES } from './Shell.tsx';
import { useAppState } from './state.tsx';

type Item = { key: string; group: string; name: string; size?: string; note?: string; glyph: ReactNode; run(): void };

/** Opened and closed many times a day, so nothing here is animated. */
export function Palette() {
  const { palette, setPalette } = useAppState();
  const { t } = useI18n();
  const input = useRef<HTMLInputElement>(null);
  return (
    <Dialog.Root open={palette} onOpenChange={setPalette}>
      <Dialog.Portal>
        <Dialog.Backdrop className="veil quick" />
        <Dialog.Popup className="cmd" aria-label={t.common.search} initialFocus={input}>
          <Content input={input} />
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function Content({ input }: { input: React.RefObject<HTMLInputElement | null> }) {
  const { t, f } = useI18n();
  const { setPalette, start, select } = useAppState();
  const [, navigate] = useLocation();
  const { list, host } = usePodViews();
  const [text, setText] = useState('');
  const [index, setIndex] = useState(0);
  const box = useRef<HTMLDivElement>(null);

  const free = host?.memory.freeMB ?? 0;
  const items: Item[] = [
    ...list.map((p) => {
      const off = p.status === 'off' || p.status === 'error';
      return {
        key: p.id,
        group: t.palette.start,
        name: p.name,
        size: f.gb(p.need.mb),
        note: !off ? t.running : p.need.mb > free ? t.missing(f.gb(p.need.mb - free)) : t.fits,
        glyph: <Glyph icon={p.icon} adapter={p.adapter} color={p.color} />,
        run: () => (off ? void start(p.id) : select(p.id)),
      };
    }),
    ...PAGES.map(({ key, href, icon: Icon }) => ({
      key,
      group: t.palette.pages,
      name: t.nav[key],
      glyph: (
        <span className="glyph">
          <Icon className="ic" aria-hidden />
        </span>
      ),
      run: () => navigate(href),
    })),
    // Only for a search; the list would be long without one.
    ...(text.trim() ? WIKI_PAGES : []).map((page) => ({
      key: `wiki-${page}`,
      group: t.nav.wiki,
      name: t.wiki.pages[page],
      glyph: (
        <span className="glyph">
          <BookOpen className="ic" aria-hidden />
        </span>
      ),
      run: () => navigate(page === 'start' ? '/wiki' : `/wiki/${page}`),
    })),
  ].filter((i) => i.name.toLowerCase().includes(text.trim().toLowerCase()));
  const at = Math.min(index, Math.max(0, items.length - 1));

  useEffect(() => {
    box.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' });
  }, [at]);

  const run = (item: Item | undefined) => {
    if (!item) return;
    setPalette(false);
    item.run();
  };
  const onKeyDown = (e: KeyboardEvent) => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (step && items.length) setIndex((at + step + items.length) % items.length);
    else if (e.key === 'Enter' && !e.nativeEvent.isComposing) run(items[at]);
    else return;
    e.preventDefault();
  };

  return (
    <>
      <div className="q">
        <Search className="ic" aria-hidden />
        <input
          ref={input}
          type="text"
          role="combobox"
          aria-expanded="true"
          aria-controls="palette-list"
          aria-activedescendant={items[at] && `palette-${items[at].key}`}
          aria-label={t.palette.placeholder}
          placeholder={t.palette.placeholder}
          autoComplete="off"
          spellCheck={false}
          value={text}
          onKeyDown={onKeyDown}
          onChange={(e) => {
            setText(e.target.value);
            setIndex(0);
          }}
        />
      </div>
      <div className="cl" id="palette-list" role="listbox" aria-label={t.common.search} ref={box}>
        {items.map((item, i) => (
          <Fragment key={item.key}>
            {item.group !== items[i - 1]?.group && <h6 role="presentation">{item.group}</h6>}
            <button
              type="button"
              role="option"
              tabIndex={-1}
              id={`palette-${item.key}`}
              aria-selected={i === at}
              onClick={() => run(item)}
            >
              {item.glyph}
              <b>{item.name}</b>
              {item.size && <small>{item.size}</small>}
              {item.note && <em>{item.note}</em>}
            </button>
          </Fragment>
        ))}
        {items.length === 0 && <p className="empty">{t.palette.empty}</p>}
      </div>
    </>
  );
}
