import type { IncomingMessage, ServerResponse } from 'node:http';
import { type ErrorCode, PodkilnError } from '@podkiln/shared';
import type { Waiting } from './wake.ts';

/**
 * Whether a person opens the page itself in a browser, not one of its parts
 * and not a program. Browsers say so, but only over HTTPS. Over plain HTTP they
 * still ask for a safe address whenever they open a page, and programs do not.
 */
export function isVisit(req: IncomingMessage): boolean {
  if (req.method !== 'GET' || req.headers['sec-purpose'] || req.headers.purpose) return false;
  const [mode, dest] = [req.headers['sec-fetch-mode'], req.headers['sec-fetch-dest']];
  if (mode || dest) return mode === 'navigate' && dest === 'document';
  return req.headers['upgrade-insecure-requests'] === '1' && Boolean(req.headers.accept?.includes('text/html'));
}

const MARK = 'podkiln-visit=';
/** The address a person opened, and the visit if it is the waiting page that looks again. */
export function visitIn(url = '/'): { visit: string | null; path: string; query: string } {
  const [path = '/', ...rest] = url.split('?');
  const parts = rest.join('?').split('&');
  return {
    visit: parts.find((p) => p.startsWith(MARK))?.slice(MARK.length) ?? null,
    // Two slashes at the start would lead to another website.
    path: path.replace(/^[\\/]+/, '/'),
    query: parts.filter((p) => !p.startsWith(MARK)).join('&'),
  };
}

/** The pod is there, so the waiting page goes back to the address the person opened. */
export function sendBack(req: IncomingMessage, res: ServerResponse): void {
  const { path, query } = visitIn(req.url);
  res.writeHead(302, { location: path + (query && `?${query}`), 'cache-control': 'no-store' }).end();
}

type Text = [title: string, text: string];
type Language = 'en' | 'de';
const WAITING: Record<Language, Record<Waiting['step'], Text>> = {
  en: {
    starting: ['Starting', 'This page opens by itself as soon as the pod is ready.'],
    waiting: ['Waiting for memory', 'Other pods are using the memory. This page opens by itself once there is room.'],
    asking: ['Waiting for an answer', 'Other pods have to stop first. The owner can decide that in Podkiln.'],
  },
  de: {
    starting: ['Startet', 'Diese Seite öffnet sich von selbst, sobald der Pod bereit ist.'],
    waiting: [
      'Wartet auf Speicher',
      'Andere Pods benutzen den Speicher. Diese Seite öffnet sich von selbst, sobald Platz ist.',
    ],
    asking: ['Wartet auf eine Antwort', 'Andere Pods müssen vorher stoppen. Das lässt sich in Podkiln entscheiden.'],
  },
};
const ERRORS: Record<Language, Partial<Record<ErrorCode, Text>> & { stopped: Text; other: Text }> = {
  en: {
    unauthorized: ['Sign in first', 'This page belongs to Podkiln. Sign in there with this browser, then come back.'],
    pod_asleep: ['Not running', 'This pod is off. It can be started in Podkiln.'],
    stopped: ['Not running', 'This pod is off.'],
    cancelled: ['Not started', 'The start was cancelled.'],
    memory_busy: ['No room', 'Other pods are still using the memory.'],
    awaiting_confirmation: ['No answer yet', 'Other pods have to stop first, and nobody has decided that yet.'],
    insufficient_total_memory: ['No room', 'This pod needs more memory than the machine can give.'],
    other: ['Not reachable', 'This pod did not start or does not answer. Its log in Podkiln says why.'],
  },
  de: {
    unauthorized: [
      'Erst anmelden',
      'Diese Seite gehört zu Podkiln. Melde dich dort mit diesem Browser an und komm dann zurück.',
    ],
    pod_asleep: ['Läuft nicht', 'Dieser Pod ist aus. In Podkiln lässt er sich starten.'],
    stopped: ['Läuft nicht', 'Dieser Pod ist aus.'],
    cancelled: ['Nicht gestartet', 'Der Start wurde abgebrochen.'],
    memory_busy: ['Kein Platz', 'Andere Pods benutzen den Speicher noch.'],
    awaiting_confirmation: [
      'Noch keine Antwort',
      'Andere Pods müssen vorher stoppen, und das hat noch niemand entschieden.',
    ],
    insufficient_total_memory: ['Kein Platz', 'Dieser Pod braucht mehr Speicher, als der Rechner geben kann.'],
    other: [
      'Nicht erreichbar',
      'Dieser Pod ist nicht gestartet oder antwortet nicht. Der Grund steht in seinem Log in Podkiln.',
    ],
  },
};
const AGAIN: Record<Language, string> = { en: 'Try again', de: 'Erneut versuchen' };
const EVERY_SEC = 2;
const escaped = (text: string) => text.replace(/[&"<>]/g, (c) => `&#${c.charCodeAt(0)};`);

const STYLE = `:root{color-scheme:dark}*{box-sizing:border-box;margin:0}
body{min-height:100vh;display:grid;place-content:center;gap:10px;padding:32px;background:#060708;color:#a3a8b1;
font:400 15px/1.5 system-ui,sans-serif;text-align:center}
h1{color:#f3f4f6;font-size:22px;font-weight:600}p{max-width:42ch}
a{justify-self:center;margin-top:12px;padding:9px 16px;border-radius:9px;background:#f3f4f6;color:#060708;text-decoration:none}
i{justify-self:center;width:26px;height:26px;margin-bottom:8px;border:2px solid #2c3037;border-top-color:#ff6a2b;border-radius:50%;
animation:r 1s linear infinite}@keyframes r{to{rotate:1turn}}
@media (prefers-reduced-motion:reduce){i{animation:none}}`;

/** A page for people, in the place of the one the pod would show. While it waits, it asks again by itself. */
export function sendPage(req: IncomingMessage, res: ServerResponse, what: Waiting | Error): void {
  if (res.headersSent) return void res.destroy();
  const language = /^\s*de\b/i.test(req.headers['accept-language'] ?? '') ? 'de' : 'en';
  const error = what instanceof Error ? what : null;
  const { visit, query } = visitIn(req.url);
  const code = error instanceof PodkilnError ? error.code : 'internal';
  if (code === 'internal' && error) console.error('proxy error:', error);
  // Whoever waited here may start the pod, so the page offers it.
  const kind = code === 'pod_asleep' && visit ? 'stopped' : code;
  const [title, text] =
    what instanceof Error ? (ERRORS[language][kind] ?? ERRORS[language].other) : WAITING[language][what.step];
  const again = error && kind !== 'pod_asleep';
  const next = what instanceof Error ? '' : escaped(`?${query && `${query}&`}${MARK}${what.visit}`);
  const html = `<!doctype html><html lang="${language}"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
${next && `<meta http-equiv="refresh" content="${EVERY_SEC};url=${next}">`}<title>${title}</title><style>${STYLE}</style>
${error ? '' : '<i></i>'}<h1>${title}</h1><p>${text}</p>${again ? `<a href="?${escaped(query)}">${AGAIN[language]}</a>` : ''}</html>`;
  res.writeHead(error instanceof PodkilnError ? error.status : error ? 500 : 503, {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store',
    // Nothing on this page needs a script, whatever the address says.
    'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'",
    connection: 'close',
    ...(error ? { 'x-podkiln-error': code } : { 'retry-after': String(EVERY_SEC) }),
  });
  res.end(html);
}
