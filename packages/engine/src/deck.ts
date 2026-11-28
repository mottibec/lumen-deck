import * as THREE from "three";
import type { Ctx, DeckCapabilities, DeckConfig, DeckHandle, Frame, PickItem, Position, RenderAudioOptions, RenderedAudio, Scene, SceneInstance, SourceLoc, StepOptions, TextOptions, TextRun, Transition, TransitionArgs, TransitionSpec, Tweak } from "./types";
import { GfxImpl, passHeader } from "./gfx";
import { ViewImpl } from "./view";
import { OverlayImpl } from "./overlay";
import { CanvasMeasurer, TextBlockImpl } from "./text";
import { loadFonts } from "./fonts";
import { Audio, renderSchedule, type AmbienceEvent, type SfxEvent } from "./audio";
import { probeRefresh, QualityController } from "./quality";
import { Ui } from "./ui";
import { builtinTransitions } from "./transitions";
import { advance, at, beatDone, beatTime, createTimeline, due, fill, k, seek, setBeat, type Timeline } from "./timeline";
import { formatRoute, parseRoute } from "./route";
import { parseShaderError } from "./errors";
import { callerSource, TRACK } from "./source";
import { contains, intersects, overlayItems } from "./pick";

interface Runner {
  scene: Scene;
  inst: SceneInstance | null;
  tl: Timeline;
  frame: Frame;
  error: string | null;
  /** Next update is a seek: not live. */
  seeking: boolean;
  /** Dev builds: the scene file (where `create` first called ctx.text/overlay), for 3D picks. */
  file?: SourceLoc;
}

interface ActiveTransition {
  /** Earlier (A) and later (B) scene indices; `back` plays it from B to A. */
  a: number;
  b: number;
  back: boolean;
  name: string;
  /** Seconds into the transition: its clock (`TransitionArgs.time`, uTime). */
  t: number;
  dur: number;
  linked: boolean;
  inst: ReturnType<Transition["create"]>;
  started: boolean;
  /** Non-linked transitions render both frames once. */
  stale: boolean;
  /** Held by showTransition: never finishes on its own. */
  held: boolean;
}

type Listener = (info: unknown) => void;

/** What an audio pass collects: sound calls at deck time `t` (seconds stepped so far). */
interface Recording {
  t: number;
  sfx: SfxEvent[];
  amb: AmbienceEvent[];
  levels: Map<string, number>;
}

const FINAL = `uniform sampler2D tSrc;\nuniform float uBlack;\nvoid main() { o = vec4(texture(tSrc, vUv).rgb * (1. - uBlack), 1.); }`;

export class Deck implements DeckHandle {
  readonly protocol = 1 as const;
  readonly adapter = "engine";
  readonly capabilities: DeckCapabilities = {
    seek: "exact", step: true, transitions: true, tweaks: true, pick: true, notes: true, export: "frame-exact", quality: true, capture: "canvas",
  };
  readonly canvas: HTMLCanvasElement;
  readonly tweaks = {
    list: (): Tweak[] => [...this.tweakMap.values()].map((t) => ({ ...t })),
    set: (name: string, value: number): void => {
      const t = this.tweakMap.get(name);
      if (t) t.value = value;
      this.dirty = true;
    },
  };
  private gfx: GfxImpl;
  readonly view: ViewImpl;
  private ctx: Ctx;
  private audio: Audio;
  private qc = new QualityController();
  private ui: Ui | null = null;
  private runners: Runner[] = [];
  private transitions = new Map<string, ReturnType<Transition["create"]>>();
  private cur = 0;
  private tr: ActiveTransition | null = null;
  private paused = false;
  private holding = true;
  /** Inside `step()`: sounds are not played live. */
  private stepping = false;
  /** An audio pass is running: sounds are recorded, frames are not rendered. */
  private rec: Recording | null = null;
  private last = 0;
  private dirty = true;
  private black = 0;
  private blackTarget = 0;
  private autoplay = false;
  private listeners = new Map<string, Set<Listener>>();
  private _ready = false;
  private times = new Float32Array(2048);
  private nTimes = 0;
  private tweakMap = new Map<string, Tweak>();
  private rtMain!: THREE.WebGLRenderTarget;
  private rtAlt!: THREE.WebGLRenderTarget;
  private rtTrans!: THREE.WebGLRenderTarget;
  private finalPass!: ReturnType<GfxImpl["pass"]>;
  private errOverlay!: OverlayImpl;
  private errText!: TextBlockImpl;
  private rendering: Runner | null = null;
  private errShown = "";
  /** Written as-is into the display-referred frame, so no sRGB decode. */
  private errBg = new THREE.Color().setRGB(0.04, 0.008, 0.016, THREE.LinearSRGBColorSpace);
  private headless: boolean;
  private pointer = { x: 0, y: 0, down: false };
  private scratch = new THREE.Vector3();
  private rect = { x: 0, y: 0, w: 0, h: 0 };
  private cssW = 1;
  private cssH = 1;
  /** Dev builds: overlays each scene drew in its last render, for picking. */
  private drawn = new Map<Runner, Set<OverlayImpl>>();
  private creating: Runner | null = null;
  /** Text and overlays made before ready, pre-rastered and compiled by warm(). */
  private bootTexts: TextBlockImpl[] = [];
  private bootOverlays: OverlayImpl[] = [];

  constructor(readonly config: DeckConfig, private host: HTMLElement) {
    const params = new URLSearchParams(location.search);
    this.headless = params.has("headless");
    const forced = params.get("quality");
    if (forced) this.qc.set(Number(forced));
    else if (this.headless) this.qc.set(1);
    this.audio = new Audio(!this.headless);

    this.setupHost();
    this.canvas = document.createElement("canvas");
    this.canvas.style.cssText = "display:block;width:100%;height:100%;touch-action:none;outline:none";
    this.canvas.tabIndex = 0;
    host.append(this.canvas);
    this.gfx = new GfxImpl(this.canvas);
    this.gfx.renderer.debug.onShaderError = (gl, program, vs, fs) => this.shaderError(gl, program, vs, fs);
    const d = config.design ?? { w: 1920, h: 1080 };
    this.view = new ViewImpl(d.w, d.h);
    this.measureHost();
    this.ctx = this.makeCtx();
    void this.boot(params);
  }

  // ------------------------------------------------------------ handle

  get scene() { return this.cur; }
  get beat() { return this.runners[this.cur]?.tl.beat ?? 0; }
  get ready() { return this._ready; }
  get quality() { return this.qc.q; }
  get refreshHz() { return this.qc.hz; }

  get position(): Position {
    const r = this.runners[this.cur];
    const tr = this.tr;
    if (!r) return { scene: 0, beat: 0, t: 0, beatOver: false, due: false, transition: null };
    return {
      scene: this.cur,
      beat: r.tl.beat,
      t: beatTime(r.tl),
      beatOver: beatDone(r.tl),
      due: !tr && due(r.tl),
      transition: tr && {
        from: tr.back ? tr.b : tr.a,
        to: tr.back ? tr.a : tr.b,
        p: Math.min(1, tr.t / tr.dur),
        name: tr.name,
        dur: tr.dur,
        linked: tr.linked,
      },
    };
  }

  transitionOf(scene: number | string): TransitionSpec | null {
    const i = this.index(scene);
    if (i < 0) return null;
    const { name, dur, linked } = this.transitionFor(this.runners[i].scene);
    return { name, dur, linked };
  }

  on(event: "beat" | "scene" | "ready" | "error", fn: Listener): () => void {
    let set = this.listeners.get(event);
    if (!set) this.listeners.set(event, (set = new Set()));
    set.add(fn);
    return () => set!.delete(fn);
  }

  private emit(event: string, info: unknown) {
    for (const fn of this.listeners.get(event) ?? []) {
      try {
        fn(info);
      } catch (e) {
        console.error(e);
      }
    }
  }

  next(): void {
    if (this.tr) return this.finishTransition();
    const r = this.runners[this.cur];
    if (!r) return;
    if (r.tl.beat < r.tl.beats.length - 1) {
      setBeat(r.tl, r.tl.beat + 1);
      r.frame.dir = 1;
      this.beatChanged();
    } else if (this.cur < this.runners.length - 1) this.startTransition(this.cur + 1, false);
    else this.autoplay = false;
  }

  prev(): void {
    if (this.tr) return this.finishTransition();
    const r = this.runners[this.cur];
    if (!r) return;
    if (r.tl.beat > 0) {
      setBeat(r.tl, r.tl.beat - 1);
      r.frame.dir = -1;
      this.beatChanged();
    } else if (this.cur > 0) this.startTransition(this.cur - 1, true);
  }

  go(scene: number | string, beat = 0, t = 0): void {
    const i = this.index(scene);
    if (i < 0) return;
    this.tr = null;
    const prev = this.cur;
    const old = this.runners[prev];
    if (i !== prev && old) this.safe(old, () => old.inst?.exit?.(old.frame));
    const r = this.runners[i];
    seek(r.tl, Math.min(Math.max(0, beat), r.tl.beats.length - 1), t);
    // A jump arrives forwards whatever came before, so the same (scene, beat, t) is the same frame.
    r.frame.dir = 1;
    r.seeking = true;
    this.cur = i;
    this.enter(r, 1, 0);
    this.dirty = true;
    if (i !== prev) this.emit("scene", { scene: i, id: r.scene.id, title: r.scene.title });
    this.beatChanged();
  }

  pause(): void {
    this.paused = true;
  }

  play(): void {
    this.paused = false;
    this.holding = false;
    this.last = performance.now();
  }

  step(dt: number, opts: StepOptions = {}): void {
    this.paused = true;
    this.holding = false;
    this.stepping = true;
    try {
      const auto = !!opts.autoplay;
      const r = this.runners[this.cur];
      if (auto && !this.tr && r && due(r.tl)) this.next();
      this.frame(Math.max(0, dt), auto);
    } finally {
      this.stepping = false;
    }
  }

  showTransition(to: number | string, p: number): void {
    const b = this.index(to);
    if (b < 1) return;
    this.pause();
    const A = this.runners[b - 1], B = this.runners[b];
    const spec = this.transitionFor(B.scene);
    fill(A.tl);
    seek(B.tl, 0, 0);
    if (spec.linked) advance(B.tl, p * spec.dur);
    A.seeking = B.seeking = true;
    this.enter(A, 1, p);
    this.enter(B, p, 0);
    this.cur = b - 1;
    this.tr = { a: b - 1, b, back: false, name: spec.name, t: p * spec.dur, dur: spec.dur, linked: spec.linked, inst: spec.inst, started: false, stale: true, held: true };
    this.frame(0, false);
  }

  setQuality(q: number | "auto"): void {
    this.qc.set(q);
    this.applySize();
  }

  pick(x: number, y: number): PickItem[] {
    if (!TRACK) return [];
    return this.picks((b) => contains(b, x, y), (r) => r.inst?.pick?.(x, y, r.frame) ?? []);
  }

  pickRect(x: number, y: number, w: number, h: number): PickItem[] {
    if (!TRACK) return [];
    const rect = { x, y, w, h };
    // Scenes pick by point: sample the rect on a grid.
    const grid = (r: Runner) => {
      const out = [];
      for (let i = 0; i < 5; i++) for (let j = 0; j < 5; j++) out.push(...(r.inst?.pick?.(x + (w * (i + 0.5)) / 5, y + (h * (j + 0.5)) / 5, r.frame) ?? []));
      return out;
    };
    return this.picks((b) => intersects(b, rect), grid);
  }

  private picks(hit: (b: PickItem["box"]) => boolean, scene3D: (r: Runner) => ReturnType<NonNullable<SceneInstance["pick"]>>): PickItem[] {
    const shown = this.tr ? [this.runners[this.tr.b], this.runners[this.tr.a]] : [this.runners[this.cur]];
    const out: PickItem[] = [];
    for (const r of shown) {
      if (!r || r.error) continue;
      const id = r.scene.id;
      for (const o of [...(this.drawn.get(r) ?? [])].reverse()) out.push(...overlayItems(o.scene, id).filter((it) => hit(it.box)));
      const seen = new Set<string>();
      this.safe(r, () => {
        for (const p of scene3D(r)) {
          if (seen.has(p.label)) continue;
          seen.add(p.label);
          out.push({ kind: "3d", label: p.label, box: p.box, source: p.source ?? r.file, data: p.data, scene: id });
        }
      });
    }
    return out;
  }

  takeFrameTimes(): number[] {
    const out = Array.from(this.times.subarray(0, this.nTimes));
    this.nTimes = 0;
    return out;
  }

  async renderAudio(o: RenderAudioOptions = {}): Promise<RenderedAudio> {
    const fps = o.fps ?? 60;
    const from = this.rangeEnd(o.from, "first"), to = this.rangeEnd(o.to, "last");
    const back = this.position, wasPaused = this.paused;
    const rec: Recording = { t: 0, sfx: [], amb: [], levels: new Map() };
    this.pause();
    this.go(from.scene, from.beat, 0);
    // Entered, not jumped to: the first beat's sound plays, as for a presenter starting here.
    this.runners[from.scene].seeking = false;
    this.rec = rec;
    let frames = 1;
    try {
      this.step(0, { autoplay: true });
      for (const cap = fps * 3600; frames < cap; frames++) {
        const p = this.position;
        if (p.due && p.scene === to.scene && p.beat === to.beat) break;
        this.step(1 / fps, { autoplay: true });
      }
    } finally {
      this.rec = null;
    }
    this.go(back.scene, back.beat, back.t);
    if (!wasPaused) this.play();
    const duration = frames / fps;
    const buf = await renderSchedule(rec.sfx, rec.amb, duration, o.sampleRate ?? 48000);
    return { sampleRate: buf.sampleRate, duration, channels: Array.from({ length: buf.numberOfChannels }, (_, i) => buf.getChannelData(i)) };
  }

  private rangeEnd(at: RenderAudioOptions["from"], end: "first" | "last"): { scene: number; beat: number } {
    const scene = at ? this.index(at.scene) : end === "first" ? 0 : this.runners.length - 1;
    if (scene < 0) throw new Error(`no scene "${at?.scene}"`);
    const n = this.runners[scene].tl.beats.length;
    const beat = at?.beat ?? (end === "first" ? 0 : n - 1);
    if (!Number.isInteger(beat) || beat < 0 || beat >= n) throw new Error(`scene ${scene} has beats 0..${n - 1}, not ${beat}`);
    return { scene, beat };
  }

  // ------------------------------------------------------------ boot

  private setupHost() {
    const bg = this.config.background ?? "#000";
    const host = this.host;
    if (host === document.body) {
      document.documentElement.style.cssText += `;height:100%;background:${bg}`;
      host.style.cssText += ";margin:0;height:100%;overflow:hidden";
    }
    host.style.background = bg;
    if (getComputedStyle(host).position === "static") host.style.position = "relative";
  }

  private makeCtx(): Ctx {
    const measurer = new CanvasMeasurer();
    const view = this.view;
    return {
      THREE,
      gfx: this.gfx,
      view,
      brand: this.config.brand ?? {},
      headless: this.headless,
      text: (text: string | TextRun[], opts?: TextOptions) => {
        const t = new TextBlockImpl(measurer, view, text, opts);
        if (!this._ready) this.bootTexts.push(t);
        return t;
      },
      overlay: () => {
        const o = new OverlayImpl(this.gfx, view);
        if (!this._ready) this.bootOverlays.push(o);
        if (TRACK) {
          const src = this.creating && !this.creating.file ? callerSource() : undefined;
          if (src) this.creating!.file = { file: src.file, line: 0, col: 0 };
          o.onRender = () => {
            const r = this.rendering;
            if (!r) return;
            let set = this.drawn.get(r);
            if (!set) this.drawn.set(r, (set = new Set()));
            set.add(o);
          };
        }
        return o;
      },
      sfx: (name, opts = {}) => {
        if (this.rec) this.rec.sfx.push({ t: this.rec.t, name, opts: { ...opts } });
        else if (!this.stepping) this.audio.sfx(name, opts);
      },
      ambience: (name, level) => {
        const rec = this.rec;
        if (!rec) return this.audio.ambience(name, level);
        level = Math.max(0, Math.min(1, level));
        if (Math.abs((rec.levels.get(name) ?? 0) - level) < 1e-3) return;
        rec.levels.set(name, level);
        rec.amb.push({ t: rec.t, name, level });
      },
      asset: (url) => (/^(data|blob|https?):/.test(url) ? url : new URL(url, document.baseURI).href),
      tweak: (name, value, min = Math.min(0, value * 2), max = value === 0 ? 1 : Math.max(0, value * 2), step = (max - min) / 100) => {
        let t = this.tweakMap.get(name);
        if (!t) this.tweakMap.set(name, (t = { name, value, default: value, min, max, step }));
        return t;
      },
      rectOf: (points, camera) => {
        let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
        for (const p of points) {
          const v = this.scratch.copy(p).project(camera);
          const [x, y] = view.fromClip(v.x, v.y);
          x0 = Math.min(x0, x); x1 = Math.max(x1, x);
          y0 = Math.min(y0, y); y1 = Math.max(y1, y);
        }
        const r = this.rect;
        r.x = x0; r.y = y0; r.w = x1 - x0; r.h = y1 - y0;
        return r;
      },
    };
  }

  private async boot(params: URLSearchParams) {
    (window as Window).ready = false;
    this.rtMain = this.gfx.target();
    this.rtAlt = this.gfx.target();
    this.rtTrans = this.gfx.target();
    this.finalPass = this.gfx.pass(FINAL, { tSrc: null, uBlack: 0 }, { name: "engine/final" });
    // Measured while fonts load (an idle main thread), before anything heavy renders.
    const refresh = this.headless ? null : probeRefresh();
    await loadFonts(this.config.fonts);
    // The AudioContext constructor blocks for ~100 ms: pay it here, not on the first key press.
    this.audio.prepare();

    this.errOverlay = new OverlayImpl(this.gfx, this.view);
    this.errText = new TextBlockImpl(new CanvasMeasurer(), this.view, "", { font: "mono", size: 30, color: "#ffd9d9", maxWidth: 1500, leading: 1.4, x: 210, y: 300 });
    this.errOverlay.add(this.errCard(), this.errText);

    for (const [name, t] of Object.entries({ ...builtinTransitions, ...this.config.transitions })) this.transitions.set(name, t.create(this.ctx));
    for (const scene of this.config.scenes) this.runners.push(this.makeRunner(scene));
    await Promise.all(this.runners.map((r) => (r.inst?.init ? Promise.resolve().then(() => r.inst!.init!()).catch((e) => this.fail(r, e)) : null)));
    this.warm();
    if (refresh) this.qc.vsync = await refresh;

    // The studio (`?studio`) drives the deck itself: no presenter UI, keys or start card.
    this.ui = this.headless || params.has("studio") ? null : new Ui(this.host, this.config, (e) => this.onKey(e), (i) => this.go(i, 0));
    this.bindInput();
    new ResizeObserver(() => this.applySize()).observe(this.host);
    addEventListener("hashchange", () => this.fromHash());
    if (!this.fromHash()) this.go(0, 0);

    const webdriver = navigator.webdriver && !params.has("start");
    const card = this.ui && (this.config.start ?? "click") === "click" && !webdriver;
    this._ready = true;
    (window as Window).ready = true;
    this.emit("ready", { scenes: this.runners.length });
    this.last = performance.now();
    requestAnimationFrame(this.loop);
    if (card) {
      await this.ui!.startCard();
      this.audio.unlock();
    }
    this.holding = false;
    this.last = performance.now();
  }

  private makeRunner(scene: Scene): Runner {
    const tl = createTimeline(scene.beats);
    const frame: Frame = {
      t: 0, dt: 0, beat: 0, n: scene.beats.length, p: tl.p,
      k: (beat, t0, t1, e) => k(tl, beat, t0, t1, e),
      at: (beat) => at(tl, beat),
      enter: 1, exit: 0, dir: 1, live: false, q: 1, view: this.view, pointer: this.pointer,
    };
    const r: Runner = { scene, inst: null, tl, frame, error: null, seeking: true };
    try {
      this.creating = r;
      r.inst = scene.create(this.ctx);
    } catch (e) {
      this.fail(r, e);
    } finally {
      this.creating = null;
    }
    return r;
  }

  /**
   * Before ready, so no first use hitches later: render every scene at its start and end state
   * (compiling its programs, rastering and uploading its text), compile and upload what neither
   * state shows, and render every transition.
   */
  private warm() {
    for (const r of this.runners) {
      for (const filled of [false, true]) {
        if (filled) fill(r.tl);
        else seek(r.tl, 0, 0);
        this.update(r, 0, 1, 0);
        this.renderScene(r, this.rtMain);
      }
    }
    const renderer = this.gfx.renderer;
    for (const t of this.bootTexts) t.prewarm(renderer);
    for (const o of this.bootOverlays) {
      // compile() skips hidden objects: show everything for it.
      const hidden: THREE.Object3D[] = [];
      o.scene.traverse((c) => {
        if (!c.visible) hidden.push(c);
        c.visible = true;
      });
      renderer.compile(o.scene, this.view.cam);
      for (const c of hidden) c.visible = false;
    }
    this.bootTexts = [];
    this.bootOverlays = [];
    const a = this.runners[0]?.inst;
    if (a) {
      const args: TransitionArgs = { A: this.rtMain, B: this.rtAlt, p: 0.5, out: this.rtTrans, a, b: a, time: 0 };
      for (const t of this.transitions.values()) {
        try {
          t.render(args);
        } catch {
          /* transitions that need start() compile on first use */
        }
      }
    }
  }

  private fromHash(): boolean {
    const route = parseRoute(location.hash, this.config.scenes.map((s) => s.id));
    if (!route) return false;
    this.go(route.scene, route.beat, route.t ?? 0);
    if (route.t !== undefined) this.setHash(true);
    return true;
  }

  private setHash(force = false) {
    const r = this.runners[this.cur];
    if (!r) return;
    const h = formatRoute(r.scene.id, r.tl.beat);
    if (force || location.hash !== h) history.replaceState(null, "", h);
  }

  // ------------------------------------------------------------ scenes and transitions

  private index(s: number | string): number {
    const i = typeof s === "number" ? s : this.config.scenes.findIndex((x) => x.id === s);
    return Number.isInteger(i) && i >= 0 && i < this.runners.length ? i : -1;
  }

  private transitionFor(scene: Scene): TransitionSpec & { inst: ReturnType<Transition["create"]> } {
    const spec = scene.enterWith ?? "fade";
    let name = typeof spec === "string" ? spec : spec.name;
    if (!this.config.transitions?.[name] && !builtinTransitions[name]) name = "fade";
    const def = this.config.transitions?.[name] ?? builtinTransitions[name];
    const inst = this.transitions.get(name) ?? this.transitions.get("fade")!;
    return { name, inst, dur: (typeof spec === "object" && spec.dur) || def.dur, linked: !!def.linked };
  }

  private enter(r: Runner, enter: number, exit: number) {
    r.frame.enter = enter;
    r.frame.exit = exit;
    this.syncFrame(r, 0);
    this.safe(r, () => r.inst?.enter?.(r.frame));
  }

  private startTransition(to: number, back: boolean) {
    const from = this.cur;
    const target = this.runners[to];
    if (back) fill(target.tl);
    else seek(target.tl, 0, 0);
    target.frame.dir = back ? -1 : 1;
    target.seeking = true;
    const later = back ? from : to;
    const spec = this.transitionFor(this.runners[later].scene);
    this.enter(target, back ? 1 : 0, back ? 1 : 0);
    const dur = back ? spec.dur * 0.6 : spec.dur;
    this.tr = { a: back ? to : from, b: later, back, name: spec.name, t: 0, dur, linked: spec.linked, inst: spec.inst, started: false, stale: true, held: false };
    this.dirty = true;
  }

  private finishTransition() {
    const tr = this.tr;
    if (!tr) return;
    this.tr = null;
    const leaving = this.runners[tr.back ? tr.b : tr.a];
    this.safe(leaving, () => leaving.inst?.exit?.(leaving.frame));
    this.cur = tr.back ? tr.a : tr.b;
    const r = this.runners[this.cur];
    r.frame.enter = 1;
    r.frame.exit = 0;
    this.dirty = true;
    this.emit("scene", { scene: this.cur, id: r.scene.id, title: r.scene.title });
    this.beatChanged();
  }

  private beatChanged() {
    const r = this.runners[this.cur];
    this.setHash();
    this.emit("beat", { scene: this.cur, beat: r.tl.beat, id: r.scene.id });
    this.ui?.set({ scene: this.cur, beat: r.tl.beat, title: r.scene.title, n: r.tl.beats.length, note: r.scene.notes?.[r.tl.beat] ?? "", next: this.nextLabel() });
    this.dirty = true;
  }

  private nextLabel(): string {
    const r = this.runners[this.cur];
    const b = r.tl.beat + 1;
    if (b < r.tl.beats.length) return `beat ${b + 1}/${r.tl.beats.length} — ${firstLine(r.scene.notes?.[b])}`;
    const n = this.runners[this.cur + 1];
    return n ? `${this.cur + 2}. ${n.scene.title} — ${firstLine(n.scene.notes?.[0])}` : "";
  }

  // ------------------------------------------------------------ frame loop

  private loop = (now: number) => {
    requestAnimationFrame(this.loop);
    const wall = now - this.last;
    this.last = now;
    const realDt = Math.min(wall / 1000, 0.1);
    if (this.blackTarget !== this.black) {
      this.black += Math.sign(this.blackTarget - this.black) * Math.min(Math.abs(this.blackTarget - this.black), realDt * 3);
      this.dirty = true;
    }
    if (this.paused) {
      if (this.dirty) this.frame(0, false);
      return;
    }
    if (this.times.length > this.nTimes) this.times[this.nTimes++] = wall;
    if (this.qc.sample(wall)) this.applySize();
    this.frame(this.holding ? 0 : realDt, !this.holding);
    const r = this.runners[this.cur];
    if (this.autoplay && !this.holding && !this.tr && r && due(r.tl)) this.next();
  };

  private frame(dt: number, live: boolean) {
    this.dirty = false;
    if (this.rec) this.rec.t += dt;
    const tr = this.tr;
    if (tr) {
      if (!tr.held) tr.t += dt;
      const lin = Math.min(1, tr.t / tr.dur);
      const p = tr.back ? 1 - lin : lin;
      const A = this.runners[tr.a], B = this.runners[tr.b];
      const run = tr.linked;
      if (run || tr.stale) {
        this.update(A, run ? dt : 0, 1, p, live);
        this.renderScene(A, this.rtAlt);
      }
      const args: TransitionArgs = { A: this.rtAlt, B: this.rtMain, p, out: this.rtTrans, a: A.inst ?? NOOP, b: B.inst ?? NOOP, time: tr.t };
      if (!tr.started) {
        tr.started = true;
        try {
          tr.inst.start?.(args);
        } catch (e) {
          this.fail(B, e);
        }
      }
      if (run || tr.stale) {
        this.update(B, run ? dt : 0, p, 0, live);
        this.renderScene(B, this.rtMain);
      }
      tr.stale = false;
      if (!this.rec) {
        this.gfx.time = tr.t;
        try {
          tr.inst.render(args);
        } catch (e) {
          this.fail(B, e);
          this.gfx.copy(this.rtMain, this.rtTrans);
        }
        this.present(this.rtTrans);
      }
      if (!tr.held && lin >= 1) this.finishTransition();
      return;
    }
    const r = this.runners[this.cur];
    if (!r) return;
    this.update(r, dt, 1, 0, live);
    this.renderScene(r, this.rtMain);
    this.present(this.rtMain);
  }

  private syncFrame(r: Runner, dt: number) {
    const f = r.frame, tl = r.tl;
    f.t = tl.t;
    f.dt = dt;
    f.beat = tl.beat;
    f.q = this.gfx.q;
  }

  private update(r: Runner, dt: number, enter: number, exit: number, live = false) {
    if (dt > 0) advance(r.tl, dt);
    r.frame.enter = enter;
    r.frame.exit = exit;
    r.frame.live = live && !r.seeking;
    r.seeking = false;
    this.syncFrame(r, dt);
    if (!r.error) this.safe(r, () => r.inst?.update(r.frame));
  }

  private renderScene(r: Runner, out: THREE.WebGLRenderTarget) {
    if (this.rec) return;
    // Shader time is the scene's own clock, so a moment renders the same however it was reached.
    this.gfx.time = r.tl.t;
    this.rendering = r;
    if (TRACK) this.drawn.get(r)?.clear();
    if (!r.error && r.inst) this.safe(r, () => r.inst!.render(out, r.frame));
    this.rendering = null;
    if (r.error) this.errorCard(r, out);
  }

  private present(src: THREE.WebGLRenderTarget) {
    if (this.rec) return;
    this.finalPass.u.tSrc.value = src.texture;
    this.finalPass.u.uBlack.value = this.black * this.black * (3 - 2 * this.black);
    this.finalPass.render(null);
  }

  // ------------------------------------------------------------ errors

  private safe(r: Runner, fn: () => void) {
    try {
      fn();
    } catch (e) {
      this.fail(r, e);
    }
  }

  private fail(r: Runner, e: unknown) {
    const message = e instanceof Error ? e.message : String(e);
    if (r.error) return;
    r.error = message;
    console.error(`[deck] scene "${r.scene.id}":`, e);
    this.emit("error", { kind: "runtime", scene: r.scene.id, message, stack: e instanceof Error ? e.stack : undefined });
    this.dirty = true;
  }

  private shaderError(gl: WebGLRenderingContext, program: WebGLProgram, vs: WebGLShader, fs: WebGLShader) {
    const info = parseShaderError(gl, program, vs, fs);
    const r = this.rendering;
    console.error(`[deck] shader error in ${info.file}${info.line ? `:${info.line}` : ""}: ${info.message}\n${info.excerpt}`);
    this.emit("error", { kind: "shader", scene: r?.scene.id, ...info });
    if (r && !r.error) {
      r.error = `${info.file}${info.line ? `:${info.line}` : ""}\n${info.message}`;
      this.dirty = true;
    }
  }

  private errCard(): THREE.Mesh {
    const m = new THREE.Mesh(
      new THREE.PlaneGeometry(1600, 560),
      new THREE.RawShaderMaterial({
        glslVersion: THREE.GLSL3,
        vertexShader: `precision highp float;\nin vec3 position;\nin vec2 uv;\nuniform mat4 modelViewMatrix, projectionMatrix;\nout vec2 vUv;\nvoid main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }`,
        fragmentShader: `${passHeader("engine/error-card")}void main() {
  vec2 p = (vUv - .5) * vec2(1600., 560.);
  vec2 q = abs(p) - vec2(800., 280.) + 28.;
  float d = length(max(q, 0.)) + min(max(q.x, q.y), 0.) - 28.;
  float a = 1. - smoothstep(-1., 1., d);
  float rim = 1. - smoothstep(0., 2., abs(d + 2.));
  float bar = step(p.x, -790.) * a;
  o = vec4(mix(vec3(.16, .03, .04), vec3(.95, .25, .28), max(rim, bar)), 1.) * a;
}`,
        transparent: true,
        premultipliedAlpha: true,
      }),
    );
    m.position.set(960, 540, 0);
    return m;
  }

  private errorCard(r: Runner, out: THREE.WebGLRenderTarget) {
    const key = `${r.scene.id}\n${r.error}`;
    if (this.errShown !== key) {
      this.errShown = key;
      this.errText.set([{ t: `${r.scene.title} (${r.scene.id}) failed\n`, color: "#ff8a8f", weight: 700, size: 34 }, { t: r.error ?? "" }]);
    }
    const gl = this.gfx.renderer;
    gl.setRenderTarget(out);
    gl.setClearColor(this.errBg, 1);
    gl.clear(true, true, false);
    this.errOverlay.render(out);
  }

  // ------------------------------------------------------------ input and sizing

  private measureHost() {
    const rect = this.host.getBoundingClientRect();
    this.cssW = Math.max(1, rect.width || innerWidth);
    this.cssH = Math.max(1, rect.height || innerHeight);
    const dpr = Math.min(devicePixelRatio || 1, 2);
    this.view.update(this.cssW, this.cssH, dpr);
    this.gfx.resize(this.cssW, this.cssH, dpr, this.qc.q);
  }

  private applySize() {
    this.measureHost();
    for (const r of this.runners) this.safe(r, () => r.inst?.resize?.());
    if (this.tr) this.tr.stale = true;
    this.dirty = true;
  }

  private toDesign(e: PointerEvent) {
    const b = this.canvas.getBoundingClientRect();
    this.pointer.x = this.view.x0 + (e.clientX - b.left) / this.view.scale;
    this.pointer.y = this.view.y0 + (e.clientY - b.top) / this.view.scale;
  }

  private bindInput() {
    const unlock = () => this.audio.unlock();
    addEventListener("pointerdown", unlock, { capture: true });
    addEventListener("keydown", (e) => {
      if (!e.metaKey && !e.ctrlKey && !e.altKey) unlock();
      this.onKey(e);
    });
    const c = this.canvas;
    const send = (kind: "down" | "move" | "up", e: PointerEvent) => {
      this.toDesign(e);
      const r = this.runners[this.cur];
      if (!r || this.tr) return false;
      let used = false;
      this.safe(r, () => (used = !!r.inst?.pointer?.(kind, this.pointer.x, this.pointer.y, r.frame)));
      return used;
    };
    c.addEventListener("pointerdown", (e) => {
      this.pointer.down = true;
      if (e.button !== 0) return;
      if (this.ui?.overlayOpen) return this.ui.closeAll();
      if (!send("down", e)) this.next();
    });
    c.addEventListener("pointermove", (e) => void send("move", e));
    c.addEventListener("pointerup", (e) => {
      this.pointer.down = false;
      send("up", e);
    });
  }

  private onKey(e: KeyboardEvent) {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const t = e.target as HTMLElement | null;
    if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
    const ui = this.ui;
    const k = e.key;
    let handled = true;
    switch (k) {
      case "ArrowRight": case " ": case "PageDown": case "Enter": this.next(); break;
      case "ArrowLeft": case "PageUp": case "Backspace": this.prev(); break;
      case "Home": this.go(0, 0); break;
      case "End": {
        const last = this.runners.length - 1;
        this.go(last, this.runners[last].tl.beats.length - 1, Infinity);
        break;
      }
      case "f":
        if (document.fullscreenElement) void document.exitFullscreen();
        else void document.documentElement.requestFullscreen?.();
        break;
      case "a":
        this.autoplay = !this.autoplay;
        if (this.autoplay) this.runners[this.cur].tl.over = 0;
        ui?.toast(this.autoplay ? "Autoplay on" : "Autoplay off");
        break;
      case "m":
        this.audio.setMuted(!this.audio.muted);
        ui?.toast(this.audio.muted ? "Muted" : "Sound on");
        break;
      case "n": ui?.toggleNotes(); break;
      case "p": ui?.openPresenter(); break;
      case "o": ui?.toggleOverview(); break;
      case "b": case ".": this.blackTarget = this.blackTarget > 0 ? 0 : 1; break;
      case "?": ui?.toggleHelp(); break;
      case "Escape": ui?.closeAll(); break;
      default: handled = false;
    }
    if (handled) e.preventDefault();
  }
}

const NOOP: SceneInstance = { update() {}, render() {} };
const firstLine = (s?: string) => (s ?? "").split("\n")[0].slice(0, 90);

