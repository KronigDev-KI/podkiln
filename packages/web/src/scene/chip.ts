import {
  ACESFilmicToneMapping,
  BufferGeometry,
  Color,
  DirectionalLight,
  Float32BufferAttribute,
  Fog,
  Group,
  HalfFloatType,
  InstancedBufferAttribute,
  InstancedMesh,
  LineBasicMaterial,
  LineSegments,
  Matrix4,
  Mesh,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  PerspectiveCamera,
  PlaneGeometry,
  PMREMGenerator,
  Raycaster,
  Scene,
  Vector2,
  Vector3,
  WebGLRenderer,
  WebGLRenderTarget,
} from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import type { Grid, Owner } from '../lib/cells.ts';

export type ChipPod = {
  cells: number;
  color: string;
  busy: number;
  progress: number;
  name: string;
  text: string;
  named: boolean;
};
export type ChipView = {
  owner: Owner[];
  /** Cells at the end that pods never get. */
  reserved: number;
  leaving: ReadonlySet<string>;
  /** Cells the waiting pod would take. */
  want: ReadonlySet<number>;
  selected: string | null;
  pods: Record<string, ChipPod>;
};

const KEYS = ['y', 'lvl', 'busy', 'mark', 'res'] as const;
type Levels = Record<(typeof KEYS)[number], number>;
type Cell = Levels & { x: number; z: number; color: Color; toColor: Color; to: Levels };
type Tag = { el: HTMLButtonElement; name: HTMLElement; text: HTMLElement; at: Vector3; width: number };

const BG = 0x0b0c0e;
/** The board is laid out for this many cells; other sizes are scaled to fit it. */
const COLS = 16;
const ROWS = 8;
const HX = (COLS + 1.5) / 2;
const HZ = (ROWS + 1.5) / 2;
const calm = matchMedia('(prefers-reduced-motion: reduce)');
const damp = (a: number, b: number, k: number, dt: number) => a + (b - a) * (1 - Math.exp(-k * dt));

/** The unified memory as an object. Draws only while something moves and somebody can see it. */
export class Chip {
  readonly #host: HTMLElement;
  readonly #onPick: (podId: string) => void;
  readonly #renderer: WebGLRenderer;
  readonly #scene = new Scene();
  readonly #camera = new PerspectiveCamera(24, 1, 0.1, 80);
  readonly #composer: EffectComposer;
  readonly #mesh: InstancedMesh;
  readonly #aCol: InstancedBufferAttribute;
  readonly #aSt: InstancedBufferAttribute;
  readonly #cells: Cell[];
  readonly #scale: number;
  readonly #tagBox = document.createElement('div');
  readonly #tags = new Map<string, Tag>();
  readonly #time = { value: 0 };
  readonly #off = new AbortController();
  readonly #resizes: ResizeObserver;
  readonly #sight: IntersectionObserver;
  readonly #pointer = { x: 0, y: 0, toX: 0, toY: 0 };
  #view: ChipView | null = null;
  #hover: string | null = null;
  #visible = true;
  #frame = 0;
  #last = 0;
  #width = 0;
  #height = 0;

  constructor(host: HTMLElement, grid: Grid, onPick: (podId: string) => void) {
    this.#host = host;
    this.#onPick = onPick;
    this.#scale = Math.min(COLS / grid.cols, ROWS / grid.rows);
    this.#tagBox.className = 'tags';
    const renderer = new WebGLRenderer({ antialias: true, powerPreference: 'low-power' });
    this.#renderer = renderer;
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    renderer.setClearColor(BG);
    renderer.toneMapping = ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.05;
    renderer.domElement.setAttribute('aria-hidden', 'true');
    host.append(renderer.domElement, this.#tagBox);

    const scene = this.#scene;
    scene.fog = new Fog(BG, 21, 34);
    const environment = new PMREMGenerator(renderer);
    scene.environment = environment.fromScene(new RoomEnvironment(), 0.03).texture;
    environment.dispose();
    scene.environmentIntensity = 0.3;
    const key = new DirectionalLight(0xdfe8ff, 1.6);
    key.position.set(-7, 9, -8);
    const rim = new DirectionalLight(0xffffff, 0.7);
    rim.position.set(9, 5, 6);
    scene.add(key, rim);

    const count = grid.cells;
    const geometry = new RoundedBoxGeometry(0.965, 0.5, 0.965, 3, 0.035);
    this.#aCol = new InstancedBufferAttribute(new Float32Array(count * 3), 3);
    this.#aSt = new InstancedBufferAttribute(new Float32Array(count * 4), 4);
    geometry.setAttribute('aCol', this.#aCol);
    geometry.setAttribute('aSt', this.#aSt);
    this.#mesh = new InstancedMesh(geometry, this.#material(), count);
    this.#mesh.frustumCulled = false;
    const chip = new Group();
    chip.scale.setScalar(this.#scale);
    chip.add(this.#mesh);
    scene.add(chip);
    const off = (): Levels => ({ y: 0, lvl: 0, busy: 0, mark: 0, res: 0 });
    this.#cells = Array.from({ length: count }, (_, i) => ({
      ...off(),
      x: Math.floor(i / grid.rows) - (grid.cols - 1) / 2,
      z: (i % grid.rows) - (grid.rows - 1) / 2,
      color: new Color(0x222222),
      toColor: new Color(0x222222),
      to: off(),
    }));
    this.#addBoard();

    this.#composer = new EffectComposer(renderer, new WebGLRenderTarget(1, 1, { type: HalfFloatType, samples: 4 }));
    this.#composer.addPass(new RenderPass(scene, this.#camera));
    this.#composer.addPass(new UnrealBloomPass(new Vector2(1, 1), 0.34, 0.7, 0.5));
    this.#composer.addPass(new OutputPass());

    this.#resizes = new ResizeObserver(() => this.#resize());
    this.#resizes.observe(host);
    this.#sight = new IntersectionObserver(([entry]) => {
      this.#visible = entry?.isIntersecting ?? true;
      this.#wake();
    });
    this.#sight.observe(host);
    this.#listen();
    this.#resize();
  }

  #material(): MeshPhysicalMaterial {
    const material = new MeshPhysicalMaterial({
      color: 0x15171b,
      metalness: 0.75,
      roughness: 0.38,
      clearcoat: 0.6,
      clearcoatRoughness: 0.25,
    });
    material.onBeforeCompile = (sh) => {
      sh.uniforms.uT = this.#time;
      sh.vertexShader = sh.vertexShader
        .replace(
          '#include <common>',
          '#include <common>\nattribute vec3 aCol; attribute vec4 aSt; varying vec3 vCol; varying vec4 vSt; varying vec3 vP; varying vec3 vN0; varying vec2 vCell;',
        )
        .replace(
          '#include <begin_vertex>',
          '#include <begin_vertex>\nvCol = aCol; vSt = aSt; vP = position; vN0 = normal; vCell = vec2(instanceMatrix[3].x, instanceMatrix[3].z);',
        );
      sh.fragmentShader = sh.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
uniform float uT; varying vec3 vCol; varying vec4 vSt; varying vec3 vP; varying vec3 vN0; varying vec2 vCell;
float rr(vec2 p, vec2 b, float r) { vec2 q = abs(p) - b + r; return length(max(q, 0.)) + min(max(q.x, q.y), 0.) - r; }
float h2(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }`,
        )
        .replace(
          '#include <emissivemap_fragment>',
          `#include <emissivemap_fragment>
{
  float lvl = vSt.x, busy = vSt.y, mark = vSt.z, res = vSt.w;
  float top = smoothstep(.6, .95, vN0.y);
  float d = rr(vP.xz, vec2(.437), .02); float aa = fwidth(d);
  float inside = 1. - smoothstep(-aa, aa, d);
  float edge = 1. - smoothstep(.012, .012 + aa * 1.5, abs(d + .012));
  vec2 uv = (vP.xz + .437) / .874; float px = fwidth(uv.x) + fwidth(uv.y);
  vec2 q = uv * vec2(4., 8.); q.x += step(.5, h2(vec2(floor(q.y), vCell.x + vCell.y * 3.))) * .5; vec2 bi = floor(q), bf = fract(q);
  float cellv = h2(bi + vCell * 7.3); vec2 bw = smoothstep(vec2(0.), vec2(px * 5.), bf) * smoothstep(vec2(0.), vec2(px * 5.), 1. - bf);
  float lines = mix(.5, step(.5, fract(uv.x * 32.)), 1. - smoothstep(.012, .03, px)); float bus = 1. - smoothstep(.012, .012 + px, abs(uv.y - .5));
  float dots = bw.x * bw.y * (.25 + .75 * cellv) * (.72 + .28 * lines) + bus * .9;
  float wave = pow(.5 + .5 * sin(vCell.x * .75 + vCell.y * .5 - uT * 2.6), 5.);
  float flick = .5 + .5 * sin(uT * 3.1 + vCell.x * 12.9 + vCell.y * 78.2);
  float fall = .55 + .45 * smoothstep(.36, -.36, vP.z);
  float body = (.06 + busy * (.05 + .34 * wave + .03 * flick)) * lvl;
  vec3 c = vCol * inside * (body * fall + dots * lvl * (.24 + busy * (.4 + 1.15 * wave)));
  c += vCol * edge * lvl * (.3 + busy * .5);
  c += vec3(.9, .94, 1.) * edge * mark * (.55 + .45 * sin(uT * 3.2 - vCell.x * .5));
  float hatch = smoothstep(.42, .5, abs(fract((vP.x + vP.z) * 7.) - .5));
  c += vec3(.16, .17, .19) * inside * hatch * res + vec3(.12) * edge * res;
  c += vec3(.05, .055, .064) * (edge + inside * dots * .55) * (1. - lvl) * (1. - res);
  totalEmissiveRadiance += c * top;
  float side = (1. - top) * smoothstep(-.25, .25, vP.y);
  totalEmissiveRadiance += vCol * side * side * lvl * (.05 + busy * (.12 + .3 * wave));
}`,
        );
    };
    return material;
  }

  /** The package, the ground and traces leaving in matched groups like on a real board. */
  #addBoard(): void {
    const board = new Mesh(
      new RoundedBoxGeometry(2 * HX, 0.5, 2 * HZ, 4, 0.2),
      new MeshPhysicalMaterial({
        color: 0x0e1013,
        metalness: 0.85,
        roughness: 0.34,
        clearcoat: 0.4,
        clearcoatRoughness: 0.3,
      }),
    );
    board.position.y = -0.56;
    const floor = new Mesh(
      new PlaneGeometry(120, 80),
      new MeshStandardMaterial({ color: 0x08090b, roughness: 0.9, metalness: 0.1 }),
    );
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -0.82;

    const at: number[] = [];
    const line = (x1: number, z1: number, x2: number, z2: number) => at.push(x1, -0.8, z1, x2, -0.8, z2);
    for (const side of [-1, 1]) {
      for (let i = 0; i < 26; i++) {
        const off = Math.abs(i - 12.5);
        const z = -HZ + 0.5 + i * ((2 * HZ - 1) / 25);
        const dz = Math.sign(z) * (1.2 + off * 0.096);
        const x1 = side * (HX + 0.8 + (13 - off) * 0.14);
        const x2 = x1 + side * Math.abs(dz);
        line(side * HX, z, x1, z);
        line(x1, z, x2, z + dz);
        line(x2, z + dz, side * 40, z + dz);
      }
      for (let i = 0; i < 44; i++) {
        const x = -HX + 0.5 + i * ((2 * HX - 1) / 43);
        line(x, side * HZ, x, side * (HZ + 30));
      }
    }
    const traces = new BufferGeometry();
    traces.setAttribute('position', new Float32BufferAttribute(at, 3));
    this.#scene.add(board, floor, new LineSegments(traces, new LineBasicMaterial({ color: 0x24282f })));
  }

  #listen(): void {
    const canvas = this.#renderer.domElement;
    const { signal } = this.#off;
    const ray = new Raycaster();
    const podAt = (e: MouseEvent) => {
      const box = canvas.getBoundingClientRect();
      const p = new Vector2(((e.clientX - box.left) / box.width) * 2 - 1, 1 - ((e.clientY - box.top) / box.height) * 2);
      ray.setFromCamera(p, this.#camera);
      const cell = ray.intersectObject(this.#mesh)[0]?.instanceId;
      return { p, id: cell === undefined ? null : (this.#view?.owner[cell] ?? null) };
    };
    const hover = (id: string | null) => {
      if (this.#hover === id) return;
      this.#hover = id;
      canvas.style.cursor = id ? 'pointer' : '';
      this.#aim();
    };
    document.addEventListener('visibilitychange', () => this.#wake(), { signal });
    calm.addEventListener('change', () => this.#wake(), { signal });
    canvas.addEventListener(
      'pointermove',
      (e) => {
        if (e.pointerType !== 'mouse') return;
        const { p, id } = podAt(e);
        if (!calm.matches) Object.assign(this.#pointer, { toX: p.x, toY: p.y });
        hover(id);
        this.#wake();
      },
      { signal },
    );
    canvas.addEventListener(
      'pointerleave',
      () => {
        Object.assign(this.#pointer, { toX: 0, toY: 0 });
        hover(null);
        this.#wake();
      },
      { signal },
    );
    canvas.addEventListener(
      'click',
      (e) => {
        const { id } = podAt(e);
        if (id) this.#onPick(id);
      },
      { signal },
    );
  }

  update(view: ChipView): void {
    this.#view = view;
    for (const [id, tag] of this.#tags) {
      if (view.pods[id]) continue;
      tag.el.remove();
      this.#tags.delete(id);
    }
    this.#aim();
  }

  /** Sets where every cell should go; the frames bring it there. */
  #aim(): void {
    const v = this.#view;
    if (!v) return;
    const focus = (this.#hover && v.pods[this.#hover] ? this.#hover : null) ?? v.selected;
    const nth = new Map<string, number>();
    const count = this.#cells.length;
    this.#cells.forEach((c, i) => {
      const id = v.owner[i] ?? null;
      const pod = id === null ? undefined : v.pods[id];
      c.to = { y: 0, lvl: 0, busy: 0, mark: v.want.has(i) ? 1 : 0, res: i >= count - v.reserved ? 1 : 0 };
      if (!pod || id === null) return;
      const k = nth.get(id) ?? 0;
      nth.set(id, k + 1);
      const leaving = v.leaving.has(id);
      c.toColor.set(pod.color);
      if (k / pod.cells < pod.progress) {
        c.to.lvl = leaving ? 0.25 : focus && focus !== id ? 0.45 : 1;
        c.to.busy = leaving ? 0 : pod.busy;
        c.to.y = leaving ? 0.04 : focus === id ? 0.22 : 0.1;
        if (c.lvl < 0.02) c.color.copy(c.toColor);
      } else {
        c.to.mark = 1;
      }
    });
    for (const [id, pod] of Object.entries(v.pods)) this.#label(id, pod, v.leaving.has(id), focus === id);
    this.#wake();
  }

  #label(id: string, pod: ChipPod, leaving: boolean, on: boolean): void {
    let tag = this.#tags.get(id);
    if (!tag) {
      const el = document.createElement('button');
      const [name, text] = [document.createElement('b'), document.createElement('span')];
      el.type = 'button';
      // The list next to the scene offers the same to keyboards and screen readers.
      el.tabIndex = -1;
      el.addEventListener('click', () => this.#onPick(id));
      el.append(name, text);
      this.#tagBox.append(el);
      tag = { el, name, text, at: new Vector3(), width: 0 };
      this.#tags.set(id, tag);
    }
    tag.el.className = `tag${leaving ? ' leaving' : ''}${on ? ' on' : ''}`;
    tag.el.style.setProperty('--c', pod.color);
    if (tag.name.textContent !== pod.name || tag.text.textContent !== pod.text) {
      tag.name.textContent = pod.name;
      tag.text.textContent = pod.text;
      tag.width = 0;
    }
    const mine = this.#cells.filter((_, i) => this.#view?.owner[i] === id);
    tag.el.hidden = mine.length === 0 || !(pod.named || on || leaving);
    if (mine.length === 0) return;
    const x = mine.reduce((sum, c) => sum + c.x, 0) / mine.length;
    tag.at.set(x, 0.5, Math.min(...mine.map((c) => c.z)) - 0.35).multiplyScalar(this.#scale);
  }

  #resize(): void {
    const { clientWidth: w, clientHeight: h } = this.#host;
    if (!w || !h) return;
    this.#width = w;
    this.#height = h;
    this.#renderer.setSize(w, h);
    this.#composer.setPixelRatio(this.#renderer.getPixelRatio());
    this.#composer.setSize(w, h);
    this.#camera.aspect = w / h;
    this.#wake();
  }

  #place(): void {
    const [w, h, camera] = [this.#width, this.#height, this.#camera];
    const wide = w > 760;
    const far = wide ? Math.max(25.5, 57 / camera.aspect) : Math.max(24, 47 / camera.aspect);
    const up = 0.72 - this.#pointer.y * 0.035;
    const around = (wide ? -0.3 : -0.16) + this.#pointer.x * 0.05;
    if (this.#scene.fog instanceof Fog) Object.assign(this.#scene.fog, { near: far, far: far + 15 });
    camera.position.set(
      Math.sin(around) * Math.cos(up) * far,
      Math.sin(up) * far,
      Math.cos(around) * Math.cos(up) * far,
    );
    camera.lookAt(0, -0.2, 0);
    // Leaves room for the numbers on the left.
    camera.setViewOffset(w, h, wide ? -w * 0.13 : 0, wide ? -h * 0.035 : 0, w, h);
    camera.updateMatrixWorld();
  }

  #wake(): void {
    if (this.#frame || this.#off.signal.aborted || document.hidden || !this.#visible || !this.#view) return;
    this.#last = performance.now();
    this.#frame = requestAnimationFrame((t) => this.#draw(t));
  }

  #draw(now: number): void {
    this.#frame = 0;
    const still = calm.matches;
    const dt = still ? 10 : Math.min(0.05, Math.max(0, now - this.#last) / 1000);
    this.#last = now;
    if (!still) this.#time.value += dt;

    let moving = false;
    const matrix = new Matrix4();
    this.#cells.forEach((c, i) => {
      for (const k of KEYS) {
        const next = damp(c[k], c.to[k], k === 'y' ? 9 : 7, dt);
        const there = Math.abs(next - c.to[k]) < 0.002;
        c[k] = there ? c.to[k] : next;
        if (!there) moving = true;
      }
      c.color.lerp(c.toColor, 1 - Math.exp(-8 * dt));
      if (c.busy > 0.05 || c.mark > 0.05) moving = true;
      this.#mesh.setMatrixAt(i, matrix.makeTranslation(c.x, c.y, c.z));
      this.#aCol.setXYZ(i, c.color.r, c.color.g, c.color.b);
      this.#aSt.setXYZW(i, c.lvl, c.busy, c.mark, c.res);
    });
    this.#mesh.instanceMatrix.needsUpdate = true;
    this.#aCol.needsUpdate = true;
    this.#aSt.needsUpdate = true;
    this.#mesh.computeBoundingSphere();

    const p = this.#pointer;
    p.x = damp(p.x, p.toX, 3, dt);
    p.y = damp(p.y, p.toY, 3, dt);
    if (Math.abs(p.x - p.toX) + Math.abs(p.y - p.toY) > 0.002) moving = true;
    this.#place();
    this.#placeTags();
    this.#composer.render();
    if (moving && !still) this.#frame = requestAnimationFrame((t) => this.#draw(t));
    if (document.hidden || !this.#visible) this.#sleep();
  }

  #sleep(): void {
    cancelAnimationFrame(this.#frame);
    this.#frame = 0;
  }

  /** Keeps labels above their pod and out of each other's way. */
  #placeTags(): void {
    const placed: { x: number; y: number; w: number }[] = [];
    const tags = [...this.#tags.values()]
      .filter((tag) => !tag.el.hidden)
      .map((tag) => {
        const p = tag.at.clone().project(this.#camera);
        tag.width ||= tag.el.offsetWidth;
        return { tag, x: ((p.x + 1) / 2) * this.#width, y: ((1 - p.y) / 2) * this.#height - 6, w: tag.width };
      })
      .sort((a, b) => a.x - b.x);
    for (const t of tags) {
      const half = t.w / 2 + 6;
      t.x = Math.max(half, Math.min(this.#width - half, t.x));
      for (const b of placed) if (Math.abs(t.x - b.x) < (t.w + b.w) / 2 + 8 && Math.abs(t.y - b.y) < 32) t.y = b.y - 32;
      placed.push(t);
      t.tag.el.style.transform = `translate(${t.x.toFixed(1)}px,${t.y.toFixed(1)}px) translate(-50%,-100%)`;
    }
  }

  destroy(): void {
    this.#off.abort();
    this.#sleep();
    this.#resizes.disconnect();
    this.#sight.disconnect();
    this.#scene.traverse((o) => {
      if (!(o instanceof Mesh || o instanceof LineSegments)) return;
      o.geometry.dispose();
      o.material.dispose();
    });
    this.#scene.environment?.dispose();
    this.#composer.dispose();
    this.#renderer.dispose();
    this.#renderer.forceContextLoss();
    this.#host.replaceChildren();
  }
}
