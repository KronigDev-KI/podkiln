/** The same anchors GitHub makes, so links work there and here. */
export const anchor = (heading: string) =>
  heading
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, '')
    .trim()
    .replaceAll(' ', '-');

const plain = (text: string) =>
  text
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s*\|?[\s|:-]+\|?\s*$/gm, ' ')
    .replace(/[`*|>]|^#+ /gm, ' ')
    .replace(/\s+/g, ' ')
    .trim();

export type Section = { title: string; id: string; depth: number; text: string };

/** The page without its title, which the header shows, and its sections. The first one has no heading. */
export function read(markdown: string): { title: string; body: string; sections: Section[] } {
  const [, title = '', body = ''] = /^# (.+)\r?\n([\s\S]*)$/.exec(markdown) ?? [];
  const sections: Section[] = [{ title: '', id: '', depth: 1, text: '' }];
  let fenced = false;
  for (const line of body.split(/\r?\n/)) {
    if (line.startsWith('```')) fenced = !fenced;
    const [, marks, name] = (!fenced && /^(#{2,3}) (.+)$/.exec(line)) || [];
    if (marks && name) {
      const text = plain(name);
      sections.push({ title: text, id: anchor(text), depth: marks.length, text: '' });
    } else (sections.at(-1) as Section).text += `${line}\n`;
  }
  return {
    title,
    body,
    sections: sections.map((s) => ({ ...s, text: plain(s.text.replace(/^\s*(?:-|\d+\.) /gm, '')) })),
  };
}

export type Hit = { page: string; title: string; section: string; id: string; snippet: string };

/** Sections with all the words. Those that have them in the heading come first. */
export function search(pages: Record<string, ReturnType<typeof read>>, query: string): Hit[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const hits: (Hit & { rank: number })[] = [];
  for (const [page, { title, sections }] of Object.entries(pages))
    for (const s of sections) {
      const head = `${s.id ? '' : title} ${s.title}`.toLowerCase();
      const all = `${title} ${s.title} ${s.text}`.toLowerCase();
      if (!words.every((w) => all.includes(w)) || !words.some((w) => `${head} ${s.text}`.toLowerCase().includes(w)))
        continue;
      const found = Math.max(0, s.text.toLowerCase().indexOf(words[0] ?? ''));
      const from = found < 40 ? 0 : s.text.indexOf(' ', found - 40) + 1;
      hits.push({
        page,
        title,
        section: s.title,
        id: s.id,
        snippet: `${from ? '… ' : ''}${s.text.slice(from, from + 120).trim()}${s.text.length > from + 120 ? ' …' : ''}`,
        rank: words.filter((w) => !head.includes(w)).length,
      });
    }
  return hits.sort((a, b) => a.rank - b.rank).slice(0, 20);
}
