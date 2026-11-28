import type { BrowserContext, Page } from "playwright";
import type { Tweak } from "@lumen-deck/engine";
import { capabilitiesOf, type Capabilities } from "@lumen-deck/protocol";
import { checkDeck, type CheckResult } from "@lumen-deck/protocol/check";
import { launch } from "./browser.ts";
import { open as openTarget, type Served } from "./target.ts";
import { beatLen, beatsBetween, frameStats, parseBeatRef, parseSize, playLength, route, sampleTimes, sceneIndex, sceneTimeToBeat, sheetLayout, type FrameStats, type Pos, type SceneInfo } from "./math.ts";

export type Size = [number, number] | string;

export interface OpenOptions {
  /** Viewport, default 1280×720. */
  size?: Size;
  /** Show the browser window. */
  headed?: boolean;
  /**
   * Open with `?headless` (no audio, no start card, quality 1). Default true; rehearsals turn it
   * off to see the deck exactly as presented.
   */
  headless?: boolean;
  /** Extra Chromium switches. */
  args?: string[];
  /** Let the page size follow the window (headed only). */
  freeViewport?: boolean;
  /** ms to wait for `window.ready`. */
  timeout?: number;
  /**
   * Adapter injected into the page for decks not built with the engine: "auto" (default for
   * files and URLs), "none" (default for projects), "reveal", "slidev", "impress", "virtual".
   */
  adapter?: string;
  /** Adapter options, e.g. `{ chapters: [0, 12.5, 30], duration: 40 }`. */
  adapterOptions?: Record<string, unknown>;
}

export interface DeckError {
  source: "deck" | "console" | "page" | "network";
  message: string;
  scene?: string;
  kind?: string;
  file?: string;
  line?: number;
  at: string;
}

export interface DeckInfo {
  title: string;
  url: string;
  renderer: string;
  size: [number, number];
  scenes: SceneInfo[];
  /** Current position; beat is 1-based. */
  position: { scene: string; index: number; beat: number; route: string };
  tweaks: Tweak[];
  errors: number;
  /** Who answers on window.deck ("engine", "reveal", "virtual-clock", …) and what it can do. */
  adapter: string;
  capabilities: Capabilities;
}

/** A scene by id or 1-based index, and a 1-based beat, as in routes. */
export interface At {
  scene?: string | number;
  beat?: number;
}

export interface ShotOptions extends At {
  /** Seconds of progress into the beat (after its delay). Default: the end of its motion. */
  t?: number;
  size?: Size;
  /** Render scale 0.25..1 (the output stays at `size`). Default 1. */
  quality?: number;
}

export interface TraceOptions extends At {
  secs?: number;
  size?: Size;
  /** Frame budget in ms to count against (8.3 = 120 Hz). Default: the deck's measured `refreshHz`. */
  budget?: number;
  /** Let beats and scenes advance on their own (autoplay) while tracing. */
  autoplay?: boolean;
  /** "auto" (the adaptive scale a presentation runs at, default) or a fixed scale. */
  quality?: number | "auto";
}

export interface TraceFrame {
  /** ms since the trace started. */
  at: number;
  /** rAF delta, ms. */
  dt: number;
  /** JS time spent in the deck's frame callback, ms. */
  js: number;
  scene: string;
  beat: number;
  /** Seconds since the beat began. */
  t: number;
}

export interface TraceResult {
  renderer: string;
  budget?: number;
  size: [number, number];
  secs: number;
  stats: FrameStats;
  js: { median: number; p95: number; max: number };
  slowest: TraceFrame[];
  frames: TraceFrame[];
}

export interface FramesOptions {
  /** `scene-beat` (1-based) or a bare scene; default the first beat. */
  from?: string;
  /** Inclusive; a bare scene means its last beat. Default the deck's last beat. */
  to?: string;
  fps?: number;
  size?: Size;
}

export interface FrameOut {
  index: number;
  png: Buffer;
  /** Scene id and 1-based beat being shown (the outgoing scene during a transition). */
  scene: string;
  beat: number;
  transition: boolean;
  /** Seconds of output so far. */
  time: number;
  /** Estimated total output seconds (transitions with unknown length count 1 s). */
  total: number;
}

const png = (dataUrl: string) => Buffer.from(dataUrl.slice(dataUrl.indexOf(",") + 1), "base64");

declare global {
  interface Window {
    __ds?: {
      capture(w: number, h: number): string;
      beatAt: number;
      exp?: { next(): { png: string; scene: string; beat: number; transition: boolean } | null };
    };
    __dsError?: (e: unknown) => void;
  }
}

/**
 * Runs in the page before its scripts: hooks `window.deck` as soon as the engine sets it. A
 * string, not a function, so the TS loader's `__name` helpers can't leak into the page; the
 * shim covers the functions passed to `evaluate`.
 */
const PAGE_INIT = `
globalThis.__name ??= (f) => f;
(() => {
  const ds = (window.__ds = {
    beatAt: performance.now(),
    // Drawing into a 2D canvas in the same task as the render reads the frame just drawn (no
    // preserveDrawingBuffer needed) and resamples a reduced-quality buffer to the full size.
    capture(w, h) {
      // Decks drawn (partly) in the DOM are screenshotted by the driver instead.
      const d = window.deck;
      if (!d.canvas || (d.protocol && d.capabilities.capture === "page")) return "";
      const o = document.createElement("canvas");
      o.width = w;
      o.height = h;
      o.getContext("2d").drawImage(window.deck.canvas, 0, 0, w, h);
      return o.toDataURL("image/png");
    },
  });
  let deck;
  Object.defineProperty(window, "deck", {
    configurable: true,
    get: () => deck,
    set(v) {
      deck = v;
      v.on("error", (e) => window.__dsError?.(e));
      v.on("beat", () => (ds.beatAt = performance.now()));
    },
  });
})();
`;

export class Driver {
  private errs: DeckError[] = [];
  private sceneCache: SceneInfo[] | null = null;
  private size: [number, number];
  private loads = 0;

  private constructor(
    readonly served: Served,
    private context: BrowserContext,
    public page: Page,
    private opts: OpenOptions,
  ) {
    this.size = parseSize(typeof opts.size === "string" ? opts.size : opts.size?.join("x"));
  }

  /** Open a URL, a built .html file, or a project directory (its Vite dev server is started). */
  static async open(target: string, opts: OpenOptions = {}): Promise<Driver> {
    const served = await openTarget(target, { adapter: opts.adapter, options: opts.adapterOptions });
    try {
      const browser = await launch({ headed: opts.headed, args: opts.args });
      const [w, h] = parseSize(typeof opts.size === "string" ? opts.size : opts.size?.join("x"));
      const context = await browser.newContext(opts.freeViewport ? { viewport: null } : { viewport: { width: w, height: h }, deviceScaleFactor: 1 });
      const d = new Driver(served, context, await context.newPage(), opts);
      await d.attach();
      await d.goto();
      return d;
    } catch (e) {
      await served.close();
      throw e;
    }
  }

  get url(): string {
    const u = new URL(this.served.url);
    if (this.opts.headless !== false) u.searchParams.set("headless", "");
    return u.href;
  }

  private async attach() {
    const p = this.page;
    const at = () => new Date().toISOString();
    await p.addInitScript(PAGE_INIT);
    await p.exposeFunction("__dsError", (e: Record<string, unknown>) => {
      this.errs.push({ source: "deck", at: at(), message: String(e?.message ?? e), scene: e?.scene as string, kind: e?.kind as string, file: e?.file as string, line: e?.line as number });
    });
    p.on("console", (m) => {
      const text = m.text();
      if (m.type() === "error" && !text.startsWith("[deck]") && !text.startsWith("Failed to load resource")) this.errs.push({ source: "console", message: text, at: at() });
    });
    p.on("response", (r) => {
      if (r.status() >= 400 && !r.url().endsWith("/favicon.ico")) this.errs.push({ source: "network", message: `${r.status()} ${r.url()}`, at: at() });
    });
    p.on("pageerror", (e) => this.errs.push({ source: "page", message: e.stack ?? e.message, at: at() }));
    // Vite full reloads (HMR, a restarted dev server) start a fresh deck: earlier errors are stale.
    p.on("request", (r) => {
      if (!r.isNavigationRequest() || r.frame() !== p.mainFrame()) return;
      this.sceneCache = null;
      if (this.loads++) this.errs = [];
    });
  }

  private async goto() {
    await this.page.goto(this.url, { waitUntil: "load" });
    await this.ready();
  }

  /** Wait for the deck (again, after a reload) to report ready. */
  async ready(): Promise<void> {
    if (this.page.isClosed()) {
      this.page = await this.context.newPage();
      await this.attach();
      await this.page.goto(this.url, { waitUntil: "load" });
    }
    await this.page.waitForFunction(() => window.ready === true && !!window.deck, null, { timeout: this.opts.timeout ?? 60000 }).catch(async (e) => {
      const errs = this.errs.slice(-5).map((x) => `  ${x.message.split("\n")[0]}`).join("\n");
      throw new Error(`deck not ready at ${this.page.url()}: ${(e as Error).message.split("\n")[0]}${errs ? `\n${errs}` : ""}`);
    });
  }

  async reload(): Promise<void> {
    this.errs = [];
    await this.page.reload({ waitUntil: "load" });
    await this.ready();
  }

  private async resize(size?: Size) {
    const [w, h] = size ? parseSize(typeof size === "string" ? size : size.join("x")) : this.size;
    if (w !== this.size[0] || h !== this.size[1]) {
      await this.page.setViewportSize({ width: w, height: h });
      this.size = [w, h];
    }
    return [w, h] as [number, number];
  }

  async scenes(): Promise<SceneInfo[]> {
    await this.ready();
    if (this.sceneCache) return this.sceneCache;
    this.sceneCache = await this.page.evaluate((hold) => {
      const cfg = window.deck!.config;
      return cfg.scenes.map((s, i) => {
        const spec = s.enterWith ?? "fade";
        const name = typeof spec === "string" ? spec : spec.name;
        const custom = cfg.transitions?.[name];
        return {
          index: i + 1,
          id: s.id,
          title: s.title,
          beats: s.beats.map((b) => ({ dur: b.dur, delay: b.delay ?? 0, hold: b.hold ?? hold })),
          notes: s.beats.map((_, j) => s.notes?.[j] ?? ""),
          enter: { name, dur: (typeof spec === "object" && spec.dur) || custom?.dur, linked: !!custom?.linked },
        };
      });
    }, 3);
    return this.sceneCache;
  }

  /** Resolve a scene (id or 1-based index; default the current one) and a 1-based beat (default last). */
  private async resolve(at: At): Promise<{ s: SceneInfo; pos: Pos }> {
    const scenes = await this.scenes();
    const cur = await this.page.evaluate(() => window.deck!.scene);
    const i = at.scene === undefined ? cur : sceneIndex(at.scene, scenes.map((s) => s.id));
    if (i < 0) throw new Error(`no scene "${at.scene}" (scenes: ${scenes.map((s) => s.id).join(", ")})`);
    const s = scenes[i];
    const beat = at.beat === undefined ? s.beats.length - 1 : at.beat - 1;
    if (!Number.isInteger(beat) || beat < 0 || beat >= s.beats.length) throw new Error(`${s.id} has beats 1..${s.beats.length}, not ${at.beat}`);
    return { s, pos: { scene: i, beat } };
  }

  async info(): Promise<DeckInfo> {
    const scenes = await this.scenes();
    const live = await this.page.evaluate(() => {
      const d = window.deck!;
      const c = (d.canvas as HTMLCanvasElement | null) ?? document.querySelector("canvas") ?? document.createElement("canvas");
      const gl = c.getContext("webgl2") ?? (c.getContext("webgl") as WebGL2RenderingContext | null);
      const ext = gl?.getExtension("WEBGL_debug_renderer_info");
      return {
        title: d.config.title,
        scene: d.scene,
        beat: d.beat,
        tweaks: d.tweaks.list(),
        renderer: gl ? String(gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER)) : "no WebGL",
        adapter: (d as { adapter?: string }).adapter ?? "engine",
        caps: { protocol: (d as { protocol?: 1 }).protocol, capabilities: (d as { capabilities?: Capabilities }).capabilities },
      };
    });
    const s = scenes[live.scene];
    return {
      title: live.title,
      url: this.page.url(),
      renderer: live.renderer,
      size: this.size,
      scenes,
      position: { scene: s.id, index: s.index, beat: live.beat + 1, route: route(s, live.beat) },
      tweaks: live.tweaks,
      errors: this.errs.length,
      adapter: live.adapter,
      capabilities: capabilitiesOf(live.caps),
    };
  }

  async renderer(): Promise<string> {
    return (await this.info()).renderer;
  }

  /** One frame, exactly at (scene, beat, t), paused. PNG at `size`. */
  async shot(o: ShotOptions = {}): Promise<Buffer> {
    const { s, pos } = await this.resolve(o);
    const [w, h] = await this.resize(o.size);
    const t = Math.min(o.t ?? Infinity, s.beats[pos.beat].dur);
    return this.grab(
      await this.page.evaluate(
        async ([scene, beat, t, w, h, q]) => {
          const d = window.deck!;
          d.pause();
          d.setQuality(q);
          d.go(scene, beat, t);
          await (d as { settled?(): Promise<void> }).settled?.();
          d.step(0);
          return window.__ds!.capture(w, h);
        },
        [pos.scene, pos.beat, t, w, h, o.quality ?? 1] as const,
      ),
    );
  }

  /** The PNG `capture` returned, or a screenshot for decks captured as a page. */
  private async grab(dataUrl: string): Promise<Buffer> {
    return dataUrl ? png(dataUrl) : this.page.screenshot({ type: "png", animations: "allow", caret: "initial" });
  }

  /** Run the Studio Protocol conformance checks against the open deck. */
  async check(): Promise<CheckResult> {
    await this.ready();
    return checkDeck(this.page);
  }

  /** The transition into scene `to` at progress p (0..1). */
  async transition(o: { to: string | number; p: number; size?: Size; quality?: number }): Promise<Buffer> {
    const { pos } = await this.resolve({ scene: o.to, beat: 1 });
    if (pos.scene < 1) throw new Error("the first scene has no transition into it");
    const [w, h] = await this.resize(o.size);
    return this.grab(
      await this.page.evaluate(
        async ([to, p, w, h, q]) => {
          const d = window.deck!;
          d.pause();
          d.setQuality(q);
          d.showTransition(to, p);
          await (d as { settled?(): Promise<void> }).settled?.();
          return window.__ds!.capture(w, h);
        },
        [pos.scene, Math.min(1, Math.max(0, o.p)), w, h, o.quality ?? 1] as const,
      ),
    );
  }

  /**
   * A contact sheet: `frames` moments evenly spread over one beat (or, without a beat, over the
   * whole scene), each labelled with its route. Rendered at `size`, laid out at `cell` width.
   */
  async sheet(o: At & { frames?: number; size?: Size; cell?: number; cols?: number } = {}): Promise<Buffer> {
    const n = Math.max(1, Math.min(48, o.frames ?? 6));
    const { s, pos } = await this.resolve({ scene: o.scene, beat: o.beat ?? 1 });
    const [w, h] = await this.resize(o.size);
    const moments =
      o.beat !== undefined
        ? sampleTimes(s.beats[pos.beat].dur, n).map((t) => ({ beat: pos.beat, t }))
        : sampleTimes(s.beats.reduce((a, b) => a + beatLen(b), 0), n).map((time) => sceneTimeToBeat(s.beats, time));
    const cellW = Math.min(w, o.cell ?? (w >= h ? 480 : 240));
    const cellH = Math.round((cellW * h) / w);
    const layout = sheetLayout(n, cellW, cellH, { cols: o.cols });
    const cells = moments.map((m, i) => ({ ...m, ...layout.cells[i], label: route(s, m.beat, m.t), img: "" }));
    if ((await this.info()).capabilities.capture === "page") {
      // DOM decks: screenshot each moment, then lay the shots out in the page.
      for (const c of cells) {
        await this.page.evaluate(
          async ([scene, beat, t]) => {
            const d = window.deck!;
            d.pause();
            d.go(scene, beat, t);
            await (d as { settled?(): Promise<void> }).settled?.();
            d.step(0);
          },
          [pos.scene, c.beat, c.t] as const,
        );
        c.img = `data:image/png;base64,${(await this.page.screenshot({ type: "png" })).toString("base64")}`;
      }
    }
    return png(
      await this.page.evaluate(
        async ({ scene, cells, W, H, title }) => {
          const d = window.deck!;
          d.pause();
          d.setQuality(1);
          const sheet = document.createElement("canvas");
          sheet.width = W;
          sheet.height = H;
          const g = sheet.getContext("2d")!;
          g.fillStyle = "#111318";
          g.fillRect(0, 0, W, H);
          g.font = "600 15px ui-monospace, Menlo, monospace";
          for (const c of cells) {
            let src: CanvasImageSource;
            if (c.img) {
              const im = new Image();
              im.src = c.img;
              await im.decode();
              src = im;
            } else {
              d.go(scene, c.beat, c.t);
              d.step(0);
              src = d.canvas;
            }
            g.drawImage(src, c.x, c.y, c.w, c.h);
            g.fillStyle = "#c9d1e0";
            g.fillText(c.label, c.x + 2, c.labelY);
          }
          g.fillStyle = "#6b7385";
          g.textAlign = "right";
          g.fillText(title, W - 14, H - 6);
          return sheet.toDataURL("image/png");
        },
        { scene: pos.scene, cells, W: layout.width, H: layout.height + 16, title: `${s.title} · ${w}×${h}` },
      ),
    );
  }

  /** Play live from (scene, beat) for `secs` and time every frame. */
  async trace(o: TraceOptions = {}): Promise<TraceResult> {
    const { pos } = await this.resolve({ scene: o.scene, beat: o.beat ?? 1 });
    const size = await this.resize(o.size);
    const secs = Math.max(0.5, Math.min(120, o.secs ?? 8));
    const frames = await this.page.evaluate(
      ([scene, beat, ms, quality, autoplay]) =>
        new Promise<TraceFrame[]>((done) => {
          const d = window.deck!, ds = window.__ds!;
          const raf = window.requestAnimationFrame;
          let js = 0;
          // The deck re-requests its loop every frame through the global, so wrapping it times
          // exactly the deck's own callback (update + render + GL submission, not GPU time).
          window.requestAnimationFrame = (cb) =>
            raf((now) => {
              const s = performance.now();
              cb(now);
              js = performance.now() - s;
            });
          d.setQuality(quality);
          d.go(scene, beat, 0);
          d.play();
          const toggle = () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "a" }));
          if (autoplay) toggle();
          const out: TraceFrame[] = [];
          let t0 = 0, last = 0;
          const tick = (now: number) => {
            if (!t0) t0 = last = now;
            else out.push({ at: now - t0, dt: now - last, js, scene: d.config.scenes[d.scene].id, beat: d.beat + 1, t: (now - ds.beatAt) / 1000 });
            last = now;
            if (now - t0 < ms) raf(tick);
            else {
              window.requestAnimationFrame = raf;
              if (autoplay) toggle();
              d.pause();
              done(out);
            }
          };
          // Let the seek settle (first frames after a jump re-upload and may compile) before timing.
          setTimeout(() => raf(tick), 400);
        }),
      [pos.scene, pos.beat, secs * 1000, o.quality ?? "auto", !!o.autoplay] as const,
    );
    const js = frameStats(frames.map((f) => f.js));
    // Default the budget to the refresh the deck measured on this display.
    const hz = o.budget === undefined ? await this.page.evaluate(() => window.deck!.refreshHz ?? 0).catch(() => 0) : 0;
    const budget = o.budget ?? (hz ? +(1000 / hz).toFixed(1) : undefined);
    return {
      renderer: await this.renderer(),
      budget,
      size,
      secs,
      stats: frameStats(frames.map((f) => f.dt), budget),
      js: { median: js.median, p95: js.p95, max: js.max },
      slowest: [...frames].sort((a, b) => b.dt - a.dt).slice(0, 10),
      frames,
    };
  }

  /**
   * Every frame of an autoplayed run at `fps`, stepped deterministically: beats advance after
   * delay + dur + hold, the last beat of a scene runs its transition into the next.
   */
  async *frames(o: FramesOptions = {}): AsyncGenerator<FrameOut> {
    const scenes = await this.scenes();
    const from = parseBeatRef(o.from ?? "1-1", scenes, "first");
    const last = scenes.length - 1;
    const to = o.to ? parseBeatRef(o.to, scenes, "last") : { scene: last, beat: scenes[last].beats.length - 1 };
    if (to.scene < from.scene || (to.scene === from.scene && to.beat < from.beat)) throw new Error("--to is before --from");
    const fps = o.fps ?? 60;
    const [w, h] = await this.resize(o.size);
    // The engine resolves transitions (built-in durations included) and owns the timing.
    const timed = await this.page.evaluate(() => {
      const d = window.deck!;
      return "transitionOf" in d && "position" in d ? d.config.scenes.map((_, i) => d.transitionOf(i)) : null;
    });
    // A linked transition plays the incoming scene's first seconds, so it adds no time.
    const total = playLength(timed ? scenes.map((s, i) => ({ ...s, enter: { ...s.enter, dur: timed[i]?.linked ? 0 : timed[i]?.dur } })) : scenes, from, to);
    await this.page.evaluate(
      ({ from, to, dt, w, h, scenes, engine }) => {
        const d = window.deck!, ds = window.__ds!;
        d.pause();
        d.setQuality(1);
        d.go(from.scene, from.beat, 0);
        let first = true, done = false;
        if (engine) {
          // step(dt, { autoplay }) advances beats after delay + dur + hold and runs transitions.
          ds.exp = {
            next() {
              if (done) return null;
              if (first) d.step(0);
              else {
                const p = d.position;
                if (p.due && p.scene === to.scene && p.beat === to.beat) {
                  done = true;
                  return null;
                }
                d.step(dt, { autoplay: true });
              }
              first = false;
              const p = d.position;
              return { png: ds.capture(w, h), scene: scenes[p.scene].id, beat: p.beat + 1, transition: !!p.transition };
            },
          };
          return;
        }
        // Other decks: derive the autoplay timing from the beat lengths.
        let elapsed = 0, transition = false;
        const off = d.on("scene", () => {
          if (!transition) return;
          transition = false;
          // A linked transition already played the incoming scene's first seconds.
          const s = scenes[d.scene];
          elapsed = s.enter.linked ? s.enter.dur ?? 0 : 0;
        });
        ds.exp = {
          next() {
            if (done) return null;
            if (!first) {
              const b = scenes[d.scene].beats[d.beat];
              if (!transition && elapsed >= b.delay + b.dur + b.hold - 1e-9) {
                if (d.scene === to.scene && d.beat === to.beat) {
                  done = true;
                  off();
                  return null;
                }
                transition = d.beat === scenes[d.scene].beats.length - 1;
                elapsed = 0;
                d.next();
              }
              d.step(dt);
              if (!transition) elapsed += dt;
            } else d.step(0);
            first = false;
            return { png: ds.capture(w, h), scene: scenes[d.scene].id, beat: d.beat + 1, transition };
          },
        };
      },
      { from, to, dt: 1 / fps, w, h, scenes, engine: !!timed },
    );
    for (let i = 0; ; i++) {
      const f = await this.page.evaluate(() => window.__ds!.exp!.next());
      if (!f) return;
      yield { index: i, png: await this.grab(f.png), scene: f.scene, beat: f.beat, transition: f.transition, time: i / fps, total };
    }
  }

  /** One still per beat, at the end of its motion, with its presenter note. */
  async *stills(o: { from?: string; to?: string; size?: Size } = {}): AsyncGenerator<{ scene: SceneInfo; beat: number; note: string; png: Buffer }> {
    const scenes = await this.scenes();
    const last = scenes.length - 1;
    const from = parseBeatRef(o.from ?? "1-1", scenes, "first");
    const to = o.to ? parseBeatRef(o.to, scenes, "last") : { scene: last, beat: scenes[last].beats.length - 1 };
    for (const p of beatsBetween(scenes, from, to)) {
      const s = scenes[p.scene];
      yield { scene: s, beat: p.beat + 1, note: s.notes[p.beat], png: await this.shot({ scene: s.index, beat: p.beat + 1, size: o.size }) };
    }
  }

  /** Evaluate a JS expression (or function body with `return`) in the page; returns its JSON value. */
  async evaluate<T = unknown>(expr: string): Promise<T> {
    await this.ready();
    return this.page.evaluate((src) => {
      let fn: () => unknown;
      try {
        fn = new Function(`return (${src});`) as () => unknown;
      } catch {
        fn = new Function(src) as () => unknown;
      }
      return Promise.resolve(fn()).then((v) => (v === undefined ? null : JSON.parse(JSON.stringify(v))));
    }, expr) as Promise<T>;
  }

  async tweaks(): Promise<Tweak[]> {
    await this.ready();
    return this.page.evaluate(() => window.deck!.tweaks.list());
  }

  async tweak(name: string, value: number): Promise<Tweak> {
    const list = await this.tweaks();
    const t = list.find((x) => x.name === name);
    if (!t) throw new Error(`no tweak "${name}" (tweaks: ${list.map((x) => x.name).join(", ") || "none"})`);
    await this.page.evaluate(([n, v]) => window.deck!.tweaks.set(n, v), [name, value] as const);
    return { ...t, value };
  }

  errors(): DeckError[] {
    return [...this.errs];
  }

  clearErrors(): void {
    this.errs = [];
  }

  async close(): Promise<void> {
    await this.context.close().catch(() => {});
    await this.served.close();
  }
}

export function formatTrace(r: TraceResult): string {
  const s = r.stats, f = (n: number) => n.toFixed(1);
  return [
    `GPU ${r.renderer} · ${r.size.join("x")} · ${r.secs}s`,
    `${s.frames} frames  ${f(s.fps)} fps  median ${f(s.median)}  p95 ${f(s.p95)}  p99 ${f(s.p99)}  max ${f(s.max)} ms  hitches ${s.hitches}${s.overBudget !== undefined && s.median < r.budget! ? `  over ${r.budget} ms: ${s.overBudget}` : ""}`,
    ...(r.budget && s.median >= r.budget * 0.9 ? [`(this browser paces at ${f(s.median)} ms, slower than the ${r.budget} ms budget: judge the JS time below, and confirm on the presenting screen)`] : []),
    `JS per frame: median ${f(r.js.median)}  p95 ${f(r.js.p95)}  max ${f(r.js.max)} ms`,
    `slowest: ${r.slowest.map((x) => `${f(x.dt)}ms (js ${f(x.js)}) ${x.scene}-${x.beat}@${x.t.toFixed(2)}s`).join(", ")}`,
  ].join("\n");
}
