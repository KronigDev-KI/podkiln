/** Who is using which pod, and since when nobody has. */
export class Activity {
  readonly #now: () => number;
  readonly #open = new Map<string, number>();
  readonly #last = new Map<string, number>();

  constructor(now: () => number) {
    this.#now = now;
  }

  /** Marks a request as open; call the returned function once when it ends. */
  begin(podId: string): () => void {
    this.#open.set(podId, this.inFlight(podId) + 1);
    let ended = false;
    return () => {
      if (ended) return;
      ended = true;
      this.#open.set(podId, this.inFlight(podId) - 1);
      this.touch(podId);
    };
  }

  touch(podId: string): void {
    this.#last.set(podId, this.#now());
  }

  /** "I am done with it": counts as idle for any limit from now on. */
  release(podId: string): void {
    this.#last.set(podId, Number.NEGATIVE_INFINITY);
  }

  inFlight(podId: string): number {
    return this.#open.get(podId) ?? 0;
  }

  idleSec(podId: string): number {
    if (this.inFlight(podId) > 0) return 0;
    return (this.#now() - (this.#last.get(podId) ?? Number.NEGATIVE_INFINITY)) / 1000;
  }
}
