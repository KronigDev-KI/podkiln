export type Grid = {
  cols: number;
  rows: number;
  cellGB: number;
  count: number /** Places that have memory behind them. */;
  cells: number;
};

/** One cell per gigabyte. Above 256 GB a cell stands for more, so the chip stays readable. */
export function gridFor(totalMB: number): Grid {
  const gb = Math.max(1, Math.ceil(totalMB / 1024 - 0.05));
  let cellGB = 1;
  while (gb / cellGB > 256) cellGB *= 2;
  const cells = Math.ceil(gb / cellGB);
  const rows = Math.max(cells >= 12 ? 4 : 2, 2 * Math.round(Math.sqrt(cells / 2) / 2));
  const cols = Math.ceil(cells / rows);
  return { cols, rows, cellGB, count: cols * rows, cells };
}

export type Owner = string | null;

/** Hands out cells. Pods keep the ones they have, so nothing jumps when another pod starts or stops. */
export function allocate(previous: Owner[], pods: { id: string; cells: number }[], count: number): Owner[] {
  const left = new Map(pods.map((p) => [p.id, p.cells]));
  const owner: Owner[] = Array.from({ length: count }, (_, i) => {
    const id = previous[i] ?? null;
    const open = id === null ? 0 : (left.get(id) ?? 0);
    if (id === null || open === 0) return null;
    left.set(id, open - 1);
    return id;
  });
  let next = 0;
  for (const [id, open] of left) {
    for (let n = open; n > 0; n--) {
      while (next < count && owner[next] !== null) next++;
      if (next >= count) return owner;
      owner[next] = id;
    }
  }
  return owner;
}

/** The cells a waiting pod would take: free ones first, then those of the pods that stop for it. */
export function wanted(owner: Owner[], stopping: ReadonlySet<string>, cells: number): Set<number> {
  const free = owner.flatMap((id, i) => (id === null ? [i] : []));
  const freed = owner.flatMap((id, i) => (id !== null && stopping.has(id) ? [i] : []));
  return new Set([...free, ...freed].slice(0, cells));
}

/** There is room for five names. With more, the four largest stay and the others are counted. */
export function largest<T>(items: T[], size: (item: T) => number): { shown: T[]; rest: T[] } {
  if (items.length <= 5) return { shown: items, rest: [] };
  const top = new Set([...items].sort((a, b) => size(b) - size(a)).slice(0, 4));
  return { shown: items.filter((x) => top.has(x)), rest: items.filter((x) => !top.has(x)) };
}
