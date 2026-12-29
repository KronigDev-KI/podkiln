import { setTimeout as sleep } from 'node:timers/promises';
import { guessFolder, modelName, PodkilnError, type RemoteFile, type RemoteModel } from '@podkiln/shared';
import type { FetchOptions, FoundModel, ModelStore } from './types.ts';

const GB = 1024 ** 3;
const TOTAL = 1900 * GB;

const OFFER = [
  ['Cinder-8B-Q4_K_M.gguf', 4.9],
  ['Cinder-8B-Q8_0.gguf', 8.5],
  ['Cinder-70B-Q4_K_M.gguf', 42.5],
  ['mmproj-Cinder-8B-f16.gguf', 0.8],
] as const;

/** Models that exist only as names. Touches neither disk nor network. */
export class DemoStore implements ModelStore {
  readonly #files: Map<string, number>;
  readonly #parts = new Map<string, number>();
  readonly #speed: number;

  constructor({
    files = {
      'text/Cinder-70B-Q4_K_M.gguf': 42.5 * GB,
      'text/Ember-24B-Q5_K_M.gguf': 16.8 * GB,
      'text/Coder-32B-Q5_K_M.gguf': 23.3 * GB,
      'text/Coder-8B-Q4_K_M.gguf': 4.9 * GB,
      'checkpoints/Atelier-XL.safetensors': 6.9 * GB,
      'vae/Atelier-VAE.safetensors': 0.3 * GB,
      'loras/Watercolour.safetensors': 0.2 * GB,
    } as Record<string, number>,
    bytesPerSec = 0.25 * GB,
  } = {}) {
    this.#files = new Map(Object.entries(files));
    this.#speed = bytesPerSec;
  }

  async inspect(address: string): Promise<RemoteModel[]> {
    if (!/^[\w.-]+\/[\w.-]+$/.test(address) && !URL.canParse(address))
      throw new PodkilnError('not_a_model', 'This is not a web address');
    return OFFER.map(([name, gb]) => {
      const sizeBytes = Math.round(gb * GB);
      const url = `https://models.example/${name}`;
      return {
        name: modelName(name),
        folder: guessFolder(name),
        sizeBytes,
        files: [{ url, name, sizeBytes, sha256: null }],
      };
    });
  }

  async fetch(path: string, file: RemoteFile, { signal, onBytes }: FetchOptions): Promise<void> {
    const size = file.sizeBytes ?? GB;
    let have = this.#files.get(path) ?? this.#parts.get(path) ?? 0;
    while (have < size) {
      signal.throwIfAborted();
      if (Number.isFinite(this.#speed)) await sleep(250, undefined, { signal });
      have = Math.min(size, have + this.#speed / 4);
      this.#parts.set(path, have);
      onBytes?.(have);
    }
    this.#parts.delete(path);
    this.#files.set(path, size);
  }

  async discard(path: string, { finished = false } = {}): Promise<void> {
    this.#parts.delete(path);
    if (finished) this.#files.delete(path);
  }
  async exists(path: string): Promise<boolean> {
    return this.#files.has(path);
  }
  async scan(): Promise<FoundModel[]> {
    return [...this.#files].map(([path, sizeBytes]) => ({
      path,
      name: modelName(path),
      sizeBytes: Math.round(sizeBytes),
    }));
  }
  async remove(path: string): Promise<void> {
    this.#files.delete(path);
  }
  async space() {
    const used = [...this.#files.values(), ...this.#parts.values()].reduce((sum, n) => sum + n, 0);
    return { freeBytes: Math.round(TOTAL * 0.6 - used), totalBytes: TOTAL };
  }
}
