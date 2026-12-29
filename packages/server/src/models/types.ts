import type { RemoteFile, RemoteModel } from '@podkiln/shared';

/** Room that stays free, so logs and the database never run into a full disk. */
export const SPARE_BYTES = 2 * 1024 ** 3;

export type FoundModel = { path: string; name: string; sizeBytes: number };
export type FetchOptions = {
  signal: AbortSignal;
  /** For the hub only. */
  token?: string | null;
  /** Bytes of this file that are here so far. */
  onBytes?(received: number): void;
  onChecking?(): void;
};

/** Where model files come from and where they are kept. Paths are relative to the models folder. */
export interface ModelStore {
  /** Looks at an address and lists the models behind it. */
  inspect(address: string, token?: string | null): Promise<RemoteModel[]>;
  /** Continues a file that was started before. Does nothing when it is already complete. */
  fetch(path: string, file: RemoteFile, options: FetchOptions): Promise<void>;
  /** Removes what an unfinished download left behind, with `finished` also this one file itself. */
  discard(path: string, options?: { finished?: boolean }): Promise<void>;
  exists(path: string): Promise<boolean>;
  scan(): Promise<FoundModel[]>;
  /** Deletes a model with all its parts. */
  remove(path: string): Promise<void>;
  space(): Promise<{ freeBytes: number; totalBytes: number }>;
}
