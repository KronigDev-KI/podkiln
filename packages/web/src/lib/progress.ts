import type { DownloadState } from '@podkiln/shared';
import type { ModelOverview } from './types.ts';

export type Progress = Record<
  string,
  { state: DownloadState; receivedBytes: number; totalBytes: number | null; bytesPerSec: number; at: number }
>;

/** Adds what the events told about downloads, unless the list was loaded later. */
export function withProgress(list: ModelOverview, listAt: number, progress: Progress): ModelOverview {
  if (!list.downloads.some((d) => (progress[d.id]?.at ?? 0) > listAt)) return list;
  return {
    ...list,
    downloads: list.downloads.map((d) => {
      const now = progress[d.id];
      if (!now || now.at <= listAt) return d;
      const { at: _, ...rest } = now;
      return { ...d, ...rest };
    }),
  };
}
