import { createContext, type ReactNode, useContext, useEffect, useMemo, useState } from 'react';
import { formatter } from '../lib/format.ts';
import { de } from './de.ts';
import { en, type Messages } from './en.ts';

export type { Messages };

const languages = { en, de };
export type Lang = keyof typeof languages;
const KEY = 'podkiln.lang';

function initial(): Lang {
  try {
    const saved = localStorage.getItem(KEY);
    if (saved === 'en' || saved === 'de') return saved;
  } catch {
    // Storage may be switched off; then the browser decides.
  }
  return navigator.language.toLowerCase().startsWith('de') ? 'de' : 'en';
}

const Context = createContext<{ lang: Lang; setLang(lang: Lang): void } | null>(null);

export function I18nProvider({ children }: { children: ReactNode }) {
  const [lang, setLang] = useState(initial);
  useEffect(() => {
    document.documentElement.lang = lang;
    try {
      localStorage.setItem(KEY, lang);
    } catch {
      // Only means that the choice is not remembered.
    }
  }, [lang]);
  return <Context value={useMemo(() => ({ lang, setLang }), [lang])}>{children}</Context>;
}

export function useI18n() {
  const context = useContext(Context);
  if (!context) throw new Error('I18nProvider is missing');
  const { lang } = context;
  return { ...context, t: languages[lang], f: useMemo(() => formatter(lang), [lang]) };
}
