import { useEffect, useRef, useState } from 'react';
import { useI18n } from '../i18n/index.tsx';
import { request } from '../lib/api.ts';
import { sseLines } from '../lib/stream.ts';

const MAX_LINES = 2000;
type Line = { id: number; text: string };
let lineId = 0;

/** The lines of an event stream. The element around it scrolls and stays at the end, unless somebody scrolled up. */
export function LogView({
  path,
  live,
  empty,
  ended,
}: {
  path: string;
  /** Something runs or is about to, so a stream that ends is followed by another one. */
  live: boolean;
  empty: string;
  ended: string;
}) {
  const { t } = useI18n();
  const [lines, setLines] = useState<Line[]>([]);
  const [state, setState] = useState<'open' | 'ended' | 'failed'>('open');
  const box = useRef<HTMLPreElement>(null);
  const follow = useRef(true);

  useEffect(() => {
    const abort = new AbortController();
    const { signal } = abort;
    let waiting: Line[] = [];
    let fresh = false;
    // Programs may write thousands of lines at once.
    const flush = setInterval(() => {
      if (waiting.length === 0) return;
      const add = waiting;
      waiting = [];
      // A new connection tells everything again.
      const replace = fresh;
      fresh = false;
      setLines((old) => (replace ? add : [...old, ...add]).slice(-MAX_LINES));
    }, 100);
    (async () => {
      while (!signal.aborted) {
        let result: 'ended' | 'failed' = 'ended';
        let first = true;
        try {
          const res = await request(path, { signal });
          setState('open');
          if (res.body)
            for await (const line of sseLines(res.body)) {
              if (first) {
                fresh = true;
                waiting = [];
              }
              first = false;
              waiting.push({ id: lineId++, text: String(line) });
            }
        } catch {
          result = 'failed';
        }
        if (signal.aborted) return;
        if (!live) return setState(result);
        await new Promise((resolve) => setTimeout(resolve, 2000));
      }
    })();
    return () => {
      clearInterval(flush);
      abort.abort();
    };
  }, [path, live]);

  useEffect(() => {
    const scroller = box.current?.parentElement;
    if (scroller && follow.current) scroller.scrollTop = scroller.scrollHeight;
  }, [lines]);
  useEffect(() => {
    const scroller = box.current?.parentElement;
    const onScroll = () => {
      if (scroller) follow.current = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 40;
    };
    scroller?.addEventListener('scroll', onScroll);
    return () => scroller?.removeEventListener('scroll', onScroll);
  }, []);

  return (
    <pre ref={box}>
      {lines.map((l) => (
        <span key={l.id}>{l.text}</span>
      ))}
      {state === 'failed' && <small className="bad">{t.common.failed}</small>}
      {state !== 'failed' && lines.length === 0 && <small>{empty}</small>}
      {state === 'ended' && lines.length > 0 && <small>{ended}</small>}
    </pre>
  );
}
