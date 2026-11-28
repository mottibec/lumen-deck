// One embedded deck: a same-origin iframe of the deck page with `?studio`, driven through its
// `window.deck`. Reloads (Vite HMR) are detected and reported so the studio can restore state.
import type { DeckCapabilities, DeckHandle, TransitionSpec } from "@lumen-deck/engine";
import { h } from "./dom";
import type { Pos } from "./model";

export interface Preset {
  id: string;
  label: string;
  w: number;
  h: number;
}

export const PRESETS: Preset[] = [
  { id: "hd", label: "16:9", w: 1920, h: 1080 },
  { id: "laptop", label: "16:10", w: 1440, h: 900 },
  { id: "projector", label: "4:3", w: 1024, h: 768 },
  { id: "phone", label: "Phone", w: 390, h: 844 },
  { id: "ultrawide", label: "21:9", w: 2520, h: 1080 },
];
export const preset = (id: string) => PRESETS.find((p) => p.id === id) ?? PRESETS[0];

export interface StudioError {
  kind: "shader" | "runtime" | "build";
  scene?: string;
  file?: string;
  line?: number;
  stage?: string;
  message: string;
  excerpt?: string;
  stack?: string;
}

interface StudioHook {
  errors: StudioError[];
  listeners: Set<(e: StudioError) => void>;
}

/**
 * `window.deck` as the studio uses it: any Studio Protocol deck. Engine-only extras (quality,
 * refreshHz, transitionOf) and adapter differences (no canvas, page capture, async settling)
 * are optional and feature-detected.
 */
export type Handle = Omit<DeckHandle, "canvas" | "capabilities" | "quality" | "refreshHz" | "transitionOf" | "position" | "renderAudio"> & {
  readonly canvas: HTMLCanvasElement | null;
  readonly capabilities?: Partial<DeckCapabilities>;
  readonly quality?: number;
  readonly refreshHz?: number;
  transitionOf?(scene: number | string): TransitionSpec | null;
  settled?(): Promise<void>;
};

/** The deck's picture is the page (DOM), so its pixels can't be read from a canvas. */
export const pageCaptured = (d: Handle | null | undefined) => !!d && (!d.canvas || d.capabilities?.capture === "page");

type StudioWindow = Window & { deck?: Handle; __studio?: StudioHook };

export class DeckView {
  readonly el: HTMLElement;
  readonly frame: HTMLIFrameElement;
  readonly hit: HTMLElement;
  readonly marks: HTMLElement;
  readonly label: HTMLElement;
  deck: Handle | null = null;
  /** The last position applied, for captures of page decks. */
  pos: Pos | null = null;
  /** URL of a server-side shot of `pos` for decks captured as a page (set by the studio). */
  shotUrl: ((pos: Pos, w: number, h: number) => string) | null = null;
  /** Bumped on every (re)load. */
  generation = 0;
  onReady: (v: DeckView) => void = () => {};
  onError: (e: StudioError, v: DeckView) => void = () => {};
  onReload: (v: DeckView) => void = () => {};
  private poll = 0;

  constructor(public url: string, public preset: Preset, opts: { hidden?: boolean } = {}) {
    this.frame = h("iframe", { class: "deck", title: "deck", allow: "autoplay; fullscreen" });
    this.hit = h("div", { class: "hit" });
    this.marks = h("div", { class: "marks" });
    this.label = h("div", { class: "vlabel" });
    this.el = opts.hidden
      ? h("div", { class: "offscreen" }, this.frame)
      : h("div", { class: "view" }, h("div", { class: "vbox" }, this.frame, this.marks, this.hit), this.label);
    this.frame.addEventListener("load", () => this.loaded());
    this.setPreset(preset);
  }

  get win(): StudioWindow | null {
    return this.frame.contentWindow as StudioWindow | null;
  }

  load() {
    this.frame.src = this.url;
  }

  /** Point the view at another deck page (another deck, or an agent's version) and load it. */
  setUrl(url: string) {
    if (url === this.url && this.generation) return;
    this.url = url;
    this.deck = null;
    // The old document's readiness poll must not hand back its deck while the new one loads.
    clearInterval(this.poll);
    this.load();
  }

  setPreset(p: Preset) {
    this.preset = p;
    this.frame.style.width = `${p.w}px`;
    this.frame.style.height = `${p.h}px`;
    this.label.textContent = `${p.label}  ${p.w}×${p.h}`;
  }

  /** Display size on screen; the iframe keeps its real pixel size and is scaled. */
  fit(scale: number) {
    const box = this.el.querySelector<HTMLElement>(".vbox");
    if (!box) return;
    box.style.width = `${this.preset.w * scale}px`;
    box.style.height = `${this.preset.h * scale}px`;
    this.frame.style.transform = `scale(${scale})`;
  }

  apply(pos: Pos) {
    const d = this.deck;
    if (!d) return;
    this.pos = pos;
    // Decks without transitions (capabilities) show the incoming scene instead.
    if (pos.kind === "transition") d.capabilities?.transitions === false ? d.go(pos.to, 0, 0) : d.showTransition(pos.to, pos.p);
    else d.go(pos.scene, pos.beat, pos.t);
  }

  /** A copy of the current frame. Paused decks are rendered on the spot; playing ones on their next frame. */
  async capture(live: boolean): Promise<HTMLCanvasElement> {
    const d = this.deck, w = this.win;
    if (!d || !w) throw new Error("deck not ready");
    if (pageCaptured(d)) return this.pageShot();
    const canvas = d.canvas!;
    const copy = () => {
      const c = document.createElement("canvas");
      c.width = canvas.width;
      c.height = canvas.height;
      c.getContext("2d")!.drawImage(canvas, 0, 0);
      return c;
    };
    if (!live) {
      await d.settled?.();
      // The drawing buffer is not preserved, so read it in the same task that rendered it.
      d.step(0);
      return copy();
    }
    return new Promise((r) => w.requestAnimationFrame(() => r(copy())));
  }

  /** A page deck's frame, rendered by the dev server (the studio can't read DOM pixels). */
  private async pageShot(): Promise<HTMLCanvasElement> {
    const c = Object.assign(document.createElement("canvas"), { width: this.preset.w, height: this.preset.h });
    const url = this.pos && this.shotUrl?.(this.pos, this.preset.w, this.preset.h);
    if (url) {
      try {
        const img = await loadImage(url);
        c.getContext("2d")!.drawImage(img, 0, 0, c.width, c.height);
        return c;
      } catch {
        /* no driver on the server: fall back to a placeholder */
      }
    }
    placeholder(c, this.deck?.config.title ?? "deck", "this deck is captured as a page");
    return c;
  }

  /** Render quality factor: the deck's own when it reports one, else the drawing buffer against the CSS size (the engine caps DPR at 2). */
  quality(): number | null {
    const d = this.deck;
    if (!d || pageCaptured(d)) return null;
    if (typeof d.quality === "number") return d.quality;
    const c = d.canvas;
    if (!c || !c.clientWidth) return 1;
    return c.width / (c.clientWidth * Math.min(devicePixelRatio || 1, 2));
  }

  private loaded() {
    if (!this.frame.src || this.win?.location.href === "about:blank") return;
    const gen = ++this.generation;
    this.deck = null;
    if (gen > 1) this.onReload(this);
    const w = this.win;
    if (!w) return;
    const hook = w.__studio;
    if (hook) {
      for (const e of hook.errors) this.onError(e, this);
      hook.listeners.add((e) => this.onError(e, this));
    }
    clearInterval(this.poll);
    let overlay: Element | null = null;
    this.poll = window.setInterval(() => {
      if (gen !== this.generation) return clearInterval(this.poll);
      // Vite shows build errors (syntax, failed imports) as an overlay inside the deck's page.
      const o = w.document.querySelector("vite-error-overlay");
      if (o && o !== overlay) {
        const sr = o.shadowRoot;
        const text = (sel: string) => sr?.querySelector(sel)?.textContent?.trim() || undefined;
        this.onError({ kind: "build", message: text(".message-body") ?? "build error", file: text(".file"), excerpt: text(".frame"), stack: text(".stack") }, this);
      }
      overlay = o;
      const d = w.deck;
      if (!this.deck && d?.ready) {
        this.deck = d;
        if (!hook) d.on("error", (e) => this.onError(e as StudioError, this));
        this.onReady(this);
      }
    }, 100);
  }
}

export function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`could not load ${url}`));
    img.src = url;
  });
}

/** A titled card where a frame can't be shown. */
export function placeholder(c: HTMLCanvasElement, title: string, sub = "") {
  const g = c.getContext("2d")!;
  g.fillStyle = "#151924";
  g.fillRect(0, 0, c.width, c.height);
  g.fillStyle = "#cfd6e4";
  g.textAlign = "center";
  g.font = `600 ${Math.round(c.height / 9)}px system-ui, sans-serif`;
  g.fillText(title.slice(0, 40), c.width / 2, c.height / 2, c.width * 0.9);
  if (sub) {
    g.fillStyle = "#7d879b";
    g.font = `${Math.round(c.height / 16)}px system-ui, sans-serif`;
    g.fillText(sub, c.width / 2, c.height / 2 + c.height / 8, c.width * 0.9);
  }
}
