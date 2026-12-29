import type { PodkilnEvent } from '@podkiln/shared';

export class EventBus {
  readonly #listeners = new Set<(e: PodkilnEvent) => void>();

  subscribe(listener: (e: PodkilnEvent) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  emit(e: PodkilnEvent): void {
    for (const listener of this.#listeners) listener(e);
  }
}
