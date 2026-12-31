import type { Readable } from 'node:stream';
import { type BuildInput, type BuildState, listedImage, PodkilnError, type TemplateSpec } from '@podkiln/shared';
import type { Db } from '../db/client.ts';
import { pods, templates } from '../db/schema.ts';
import type { EventBus } from '../events.ts';
import type { Runtime } from '../runtime/types.ts';
import type { RegistryService } from './registries.ts';
import { specOf } from './templates.ts';

/** Finished builds that stay in the list, and lines kept of each. They are gone after a restart. */
const KEEP = 10;
const MAX_LINES = 5000;
const MAX_LINE = 4000;

type Build = {
  id: string;
  image: string;
  source: string | null;
  state: BuildState;
  error: string | null;
  startedAt: Date;
  endedAt: Date | null;
  lines: string[];
  /** How many lines were dropped from the front. */
  dropped: number;
  /** Resolves with the next line or the end. */
  news: PromiseWithResolvers<void>;
  abort: AbortController;
};

const view = ({ id, image, source, state, error, startedAt, endedAt }: Build) => ({
  id,
  image,
  source,
  state,
  error,
  startedAt,
  endedAt,
});
/** An address can carry a token for a private repository, and the log may repeat it. */
const loginIn = (url: string) => /^https?:\/\/([^/@]*@)/.exec(url)?.[1] ?? '';
const imagesIn = (spec: TemplateSpec) => [spec.image, ...spec.sidecars.map((c) => c.image)].map(listedImage);

/** The images on this machine: from registries, from files, or built here. */
export class ImageService {
  readonly #db: Db;
  readonly #runtime: Runtime;
  readonly #registries: RegistryService;
  readonly #events: EventBus;
  readonly #builds: Build[] = [];

  constructor(d: { db: Db; runtime: Runtime; registries: RegistryService; events: EventBus }) {
    this.#db = d.db;
    this.#runtime = d.runtime;
    this.#registries = d.registries;
    this.#events = d.events;
  }

  async overview() {
    const [images, uses] = await Promise.all([this.#runtime.images(), this.#uses()]);
    return {
      images: images
        .flatMap(({ id, tags, sizeBytes, createdAt }) =>
          tags.map((name) => {
            const { pods = [], templates = [] } = uses.get(listedImage(name)) ?? {};
            return { id, name, sizeBytes, createdAt, pods, templates };
          }),
        )
        .sort((a, b) => a.name.localeCompare(b.name)),
      builds: this.#builds.map(view),
    };
  }

  async remove(image: string): Promise<void> {
    const { pods = [], templates = [] } = (await this.#uses()).get(listedImage(image)) ?? {};
    const user = pods[0] ?? templates[0];
    if (user) throw new PodkilnError('image_in_use', `"${user.name}" uses this image`, { image });
    // By its id, an image would be gone although somebody uses one of its names.
    const known = (await this.#runtime.images()).some((i) => i.tags.some((t) => listedImage(t) === listedImage(image)));
    if (!known) throw new PodkilnError('image_not_found', 'No such image', { image });
    await this.#runtime.removeImage(image);
    this.#changed();
  }

  async import(archive: Readable): Promise<{ images: string[] }> {
    const images = await this.#runtime.importImages(archive);
    this.#changed();
    return { images };
  }

  /** Begins a build from a Git address or an archive, and answers once everything the client sends has arrived. */
  async build({ image, dockerfile }: BuildInput, from: string | Readable) {
    const archive = typeof from === 'string' ? null : from;
    const login = typeof from === 'string' ? loginIn(from) : '';
    const clean = (text: string) => (login ? text.replaceAll(login, '') : text);
    const build: Build = {
      id: crypto.randomUUID(),
      image,
      source: typeof from === 'string' ? clean(from) : null,
      state: 'running',
      error: null,
      startedAt: new Date(),
      endedAt: null,
      lines: [],
      dropped: 0,
      news: Promise.withResolvers(),
      abort: new AbortController(),
    };
    const auths = await this.#registries.auths();
    this.#builds.unshift(build);
    this.#forgetOld();
    const done = this.#runtime
      .build({ image, dockerfile, from, auths }, (line) => this.#line(build, clean(line)), build.abort.signal)
      .then(
        () => this.#end(build, 'done'),
        (e: Error) => this.#end(build, build.abort.signal.aborted ? 'cancelled' : 'failed', clean(e.message)),
      )
      // A build that ends early must not leave the client sending into the void.
      .finally(() => archive?.resume());
    this.#changed();
    if (archive) {
      const sent = new Promise<void>((resolve) => {
        archive.once('end', resolve).once('close', resolve);
        // A client that leaves halfway sent only a part of the files.
        archive.once('error', (e) => build.abort.abort(e)).once('error', () => resolve());
      });
      await Promise.race([sent, done]);
    }
    return view(build);
  }

  /** Stops a running build, or takes a finished one off the list. */
  cancel(id: string): void {
    const build = this.find(id);
    if (build.state === 'running') build.abort.abort();
    else {
      this.#builds.splice(this.#builds.indexOf(build), 1);
      this.#changed();
    }
  }

  /** What was written so far and everything that follows, until the build ends. */
  async *log(id: string, signal: AbortSignal): AsyncGenerator<string> {
    const build = this.find(id);
    const gone = Promise.withResolvers<void>();
    signal.addEventListener('abort', () => gone.resolve(), { once: true });
    for (let next = 0; !signal.aborted; ) {
      const { news } = build;
      // Counted before the reader gets them, because more can arrive while it is busy.
      const lines = build.lines.slice(Math.max(0, next - build.dropped));
      next = build.dropped + build.lines.length;
      yield* lines;
      if (build.news !== news) continue;
      if (build.state !== 'running') return;
      await Promise.race([news.promise, gone.promise]);
    }
  }

  async close(): Promise<void> {
    for (const build of this.#builds) if (build.state === 'running') build.abort.abort();
  }

  find(id: string): Build {
    const build = this.#builds.find((b) => b.id === id);
    if (!build) throw new PodkilnError('build_not_found', 'No such build', { id });
    return build;
  }

  #line(build: Build, line: string): void {
    build.lines.push(line.slice(0, MAX_LINE));
    if (build.lines.length > MAX_LINES) {
      build.lines.shift();
      build.dropped++;
    }
    this.#wake(build);
  }

  #end(build: Build, state: BuildState, error?: string): void {
    build.state = state;
    build.error = state === 'failed' ? (error ?? '') : null;
    build.endedAt = new Date();
    if (build.error) this.#line(build, build.error);
    else this.#wake(build);
    this.#changed();
  }

  #wake(build: Build): void {
    const { news } = build;
    build.news = Promise.withResolvers();
    news.resolve();
  }

  #forgetOld(): void {
    const over = this.#builds.filter((b) => b.state !== 'running').slice(KEEP);
    for (const b of over) this.#builds.splice(this.#builds.indexOf(b), 1);
  }

  #changed(): void {
    this.#events.emit({ type: 'images' });
  }

  /** Pods and templates by the images they name. */
  async #uses() {
    type User = { id: string; name: string };
    const out = new Map<string, { pods: User[]; templates: User[] }>();
    const note = (kind: 'pods' | 'templates', { id, name }: User, spec: TemplateSpec) => {
      for (const image of new Set(imagesIn(spec))) {
        const entry = out.get(image) ?? { pods: [], templates: [] };
        entry[kind].push({ id, name });
        out.set(image, entry);
      }
    };
    const [podRows, templateRows] = await Promise.all([
      this.#db.select().from(pods),
      this.#db.select().from(templates),
    ]);
    for (const p of podRows) note('pods', p, specOf((p.spec as { template: unknown }).template));
    for (const t of templateRows) note('templates', t, specOf(t.spec));
    return out;
  }
}
