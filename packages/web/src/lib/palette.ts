/** Told apart on near-black, and none of them reads as an error. */
const COLORS = [
  '#ff6a2b',
  '#3f8cff',
  '#22c7a4',
  '#f7b52c',
  '#f04a7b',
  '#a4d233',
  '#38c6f4',
  '#d98cff',
  '#e8c9a0',
  '#7f9bb8',
];

const hash = (text: string) =>
  [...text].reduce((h, c) => Math.imul(h ^ c.charCodeAt(0), 16_777_619) >>> 0, 2_166_136_261);

/** Older pods choose first, so a new or deleted pod rarely changes the colour of another. */
export function podColors(pods: { id: string; createdAt: string }[]): Record<string, string> {
  const result: Record<string, string> = {};
  let open = [...COLORS];
  for (const { id } of [...pods].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))) {
    if (open.length === 0) open = [...COLORS];
    // Counting on from the preferred colour to the next one nobody has.
    const start = hash(id) % COLORS.length;
    const pick = COLORS.map((_, i) => COLORS[(start + i) % COLORS.length] ?? '').find((c) => open.includes(c)) ?? '';
    open = open.filter((c) => c !== pick);
    result[id] = pick;
  }
  return result;
}
