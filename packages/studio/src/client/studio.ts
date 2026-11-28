// The studio's clock and the decks it drives. The playhead `T` lives here; every embedded deck
// is a function of it. At 1× forward the decks play live (real frame pacing, real transitions)
// and are nudged at beat boundaries; any other rate, reverse, or a scrub seeks every frame.
import type { DeckCapabilities, DeckConfig } from "@lumen-deck/engine";
import { layout, locate, posKey, timeOf, timeOfTransition, type Layout, type Pos } from "./model";
import { store } from "./dom";
import { Thumbs } from "./thumbs";
import { DeckView, PRESETS, pageCaptured, preset, type StudioError } from "./view";

type Ev = "time" | "pos" | "layout" | "play" | "views" | "tweaks" | "error" | "reload" | "deck" | "version";

export interface StudioEnv {
  base: string;
  path: string;
  deck: string;
  /** Every deck of the studio (one unless `lumenDeck({ decks })`). */
  decks?: { id: string; url: string }[];
  project: string;
  /** Claude in the studio is on. */
  claude?: boolean;
  /** This person's role: the host (this machine), an editor or a viewer (from their invite link). */
  role?: "host" | "editor" | "viewer";
  /** The studio is shared (invite links). */
  share?: boolean;
  /** Agents work in their own git worktrees and are reviewed here. */
  agents?: boolean;
  /** Who may accept an agent's work. */
  accept?: "host" | "editors";
}

const FULL: DeckCapabilities = { seek: "exact", step: true, transitions: true, tweaks: true, pick: true, notes: true, export: "frame-exact", quality: true, capture: "canvas" };

export const SPEEDS = [0.25, 0.5, 1, 1.5, 2];
export const FRAME = 1 / 60;

export class Studio {
  config: DeckConfig | null = null;
  L: Layout | null = null;
  T = 0;
  playing = false;
  /** Shuttle multiplier (J/K/L), signed; the playback speed multiplies it. */
  shuttle = 1;
  speed = 1;
  loop = false;
  views: DeckView[] = [];
  readonly thumbs: Thumbs;
  presetId = "hd";
  multi: string[] = ["hd", "phone"];
  multiOn = false;
  readonly overrides: Record<string, number>;
  /** The deck shown (an id of `env.decks`). */
  deckId: string;
  /** null: the project as it is ("main"); else an agent job's worktree slug. */
  version: string | null = null;
  readonly errors: (StudioError & { count: number; at: number })[] = [];
  /** rAF intervals of the studio page itself (ms), for the display refresh estimate. */
  readonly rafTimes: number[] = [];
  private live = false;
  private liveKey = "";
  private dirty = true;
  private loopSpan: [number, number] | null = null;
  private last = performance.now();
  private lastKey = "";
  private listeners = new Map<Ev, Set<() => void>>();
  private tweakStore: ReturnType<typeof store<Record<string, number>>>;
  private settings: ReturnType<typeof store<{ speed?: number; deck?: string }>>;

  constructor(readonly env: StudioEnv) {
    this.tweakStore = store(`lumen-deck:${env.project}:tweaks`, {});
    this.settings = store(`lumen-deck:${env.project}:settings`, {});
    this.overrides = this.tweakStore.get();
    this.speed = this.settings.get().speed ?? 1;
    env.decks ??= [{ id: "main", url: env.deck }];
    const want = new URLSearchParams(location.hash.slice(1)).get("deck") ?? this.settings.get().deck;
    this.deckId = env.decks.some((d) => d.id === want) ? want! : env.decks[0].id;
    this.thumbs = new Thumbs(this.deckUrl(true));
    this.thumbs.prepare = (v) => this.applyTweaks(v);
    this.thumbs.shotUrl = (pos, w, h) => this.shotUrl(pos, w, h);
    this.thumbs.label = (pos) => {
      const sc = this.config?.scenes[pos.kind === "beat" ? pos.scene : pos.to];
      return sc ? sc.title : (this.config?.title ?? "");
    };
    document.body.append(this.thumbs.view.el);
    requestAnimationFrame(this.tick);
  }

  on(ev: Ev, fn: () => void) {
    let s = this.listeners.get(ev);
    if (!s) this.listeners.set(ev, (s = new Set()));
    s.add(fn);
  }

  off(ev: Ev, fn: () => void) {
    this.listeners.get(ev)?.delete(fn);
  }

  /** Resolves on the next `ev` (true) or after `ms` (false). */
  once(ev: Ev, ms: number): Promise<boolean> {
    return new Promise((resolve) => {
      const fn = () => {
        clearTimeout(t);
        this.off(ev, fn);
        resolve(true);
      };
      const t = setTimeout(() => (this.off(ev, fn), resolve(false)), ms);
      this.on(ev, fn);
    });
  }

  emit(ev: Ev) {
    for (const f of this.listeners.get(ev) ?? []) f();
  }

  /** The deck page of `version` (main, or an agent's preview), with the studio's query added to whatever it has. */
  deckUrl(headless = false, version = this.version) {
    const deck = this.env.decks!.find((d) => d.id === this.deckId) ?? this.env.decks![0];
    const path = version && deck.url.startsWith(this.env.base) ? `${this.env.path}/v/${version}/${deck.url.slice(this.env.base.length)}` : deck.url;
    const u = new URL(path, location.href);
    u.searchParams.set("studio", "");
    if (headless) u.searchParams.set("headless", "");
    return u.origin === location.origin ? u.pathname + u.search + u.hash : u.href;
  }

  /** What the deck can do (Studio Protocol capabilities; all of them for decks that don't say). */
  get caps(): DeckCapabilities {
    return { ...FULL, ...(this.primary?.deck?.capabilities ?? {}) };
  }

  /** The deck's own transition table, when it has one (engine decks). */
  get transitions() {
    const d = this.primary?.deck;
    return d?.transitionOf ? (i: number) => d.transitionOf!(i) : undefined;
  }

  get pageDeck() {
    return pageCaptured(this.primary?.deck);
  }

  /** A server-rendered shot of a page deck's frame (thumbnails, snapshots). */
  shotUrl(pos: import("./model").Pos, w: number, h: number, version = this.version): string {
    const cfg = this.config;
    const scene = pos.kind === "beat" ? pos.scene : pos.to;
    const q = new URLSearchParams({ deck: this.deckId, scene: cfg?.scenes[scene]?.id ?? String(scene), beat: String(pos.kind === "beat" ? pos.beat : 0), w: String(Math.round(w)), h: String(Math.round(h)) });
    if (pos.kind === "beat" && Number.isFinite(pos.t)) q.set("t", String(+pos.t.toFixed(3)));
    if (version) q.set("v", version);
    return `${this.env.path}/api/shot?${q}`;
  }

  /** Show another deck of the studio. */
  setDeck(id: string) {
    if (id === this.deckId || !this.env.decks!.some((d) => d.id === id)) return;
    this.deckId = id;
    this.settings.set({ ...this.settings.get(), deck: id });
    this.version = null;
    this.L = null;
    this.config = null;
    this.reloadViews();
    this.emit("deck");
  }

  /** Show the project ("main", null) or an agent's version of it, at the same moment. */
  setVersion(slug: string | null) {
    if (slug === this.version) return;
    this.version = slug;
    this.reloadViews();
    this.emit("version");
  }

  /**
   * The current moment in `version` (null: main), at the primary view's size: the shown view
   * when it is that version, else a hidden copy of the deck loaded just for this.
   */
  async captureVersion(version: string | null): Promise<HTMLCanvasElement> {
    const pv = this.primary;
    if (!pv?.deck || !this.L) throw new Error("the deck isn't ready");
    if (version === this.version) return pv.capture(false);
    const v = new DeckView(this.deckUrl(false, version), pv.preset, { hidden: true });
    v.shotUrl = (pos, w, h) => this.shotUrl(pos, w, h, version);
    document.body.append(v.el);
    try {
      await new Promise<void>((resolve, reject) => {
        const t = setTimeout(() => reject(new Error(`the ${version ?? "main"} version did not load`)), 30000);
        v.onReady = () => (clearTimeout(t), resolve());
        v.load();
      });
      this.applyTweaks(v);
      v.deck!.pause();
      v.apply(locate(this.L, this.T));
      return await v.capture(false);
    } finally {
      v.el.remove();
    }
  }

  private reloadViews() {
    for (const v of this.views) v.setUrl(this.deckUrl());
    this.thumbs.view.setUrl(this.deckUrl(true));
    this.thumbs.invalidate();
    this.live = false;
    this.dirty = true;
  }

  get primary(): DeckView | null {
    return this.views[0] ?? null;
  }

  get ready() {
    return !!this.L && !!this.primary?.deck;
  }

  get rate() {
    return this.shuttle * this.speed;
  }

  get pos(): Pos | null {
    return this.L ? locate(this.L, this.T) : null;
  }

  /** The scene shown (the incoming one during a transition) and its beat. */
  get current(): { scene: number; beat: number } {
    const p = this.pos;
    if (!p) return { scene: 0, beat: 0 };
    return p.kind === "beat" ? { scene: p.scene, beat: p.beat } : { scene: p.to, beat: 0 };
  }

  // ------------------------------------------------------------ views

  /** Rebuild the set of iframes for the current preset / multi-view selection. */
  setViews(ids: string[]) {
    const want = ids.map(preset);
    const keep = this.views.slice(0, want.length);
    for (const v of this.views.slice(want.length)) v.el.remove();
    want.forEach((p, i) => {
      if (keep[i]) keep[i].setPreset(p);
      else keep[i] = this.makeView(p);
    });
    this.views = keep;
    this.dirty = true;
    this.live = false;
    this.emit("views");
  }

  private makeView(p: (typeof PRESETS)[number]): DeckView {
    const v = new DeckView(this.deckUrl(), p);
    v.shotUrl = (pos, w, h) => this.shotUrl(pos, w, h);
    v.onReady = () => this.viewReady(v);
    v.onReload = () => {
      if (v === this.primary) {
        this.errors.length = 0;
        this.emit("error");
      }
    };
    v.onError = (e) => this.addError(e);
    v.load();
    return v;
  }

  private viewReady(v: DeckView) {
    const d = v.deck!;
    this.applyTweaks(v);
    d.pause();
    if (v === this.primary) {
      const prev = this.L && this.config ? this.anchor() : null;
      this.config = d.config;
      this.L = layout(d.config, this.transitions);
      if (prev) this.T = this.fromAnchor(prev);
      this.emit("layout");
      this.emit("tweaks");
      if (v.generation > 1) this.emit("reload");
    }
    if (this.thumbs.view.generation === 0) this.thumbs.view.load();
    this.live = false;
    this.dirty = true;
  }

  /** Position as (scene id, beat, seconds into it), stable across edits that change durations. */
  private anchor() {
    const p = locate(this.L!, this.T);
    if (p.kind === "transition") return { id: this.config!.scenes[p.to].id, beat: -1, t: p.p };
    const b = this.L!.scenes[p.scene].beats[p.beat];
    return { id: this.config!.scenes[p.scene].id, beat: p.beat, t: this.T - b.start - b.delay };
  }

  private fromAnchor(a: { id: string; beat: number; t: number }): number {
    const i = Math.max(0, this.config!.scenes.findIndex((s) => s.id === a.id));
    return a.beat < 0 ? timeOfTransition(this.L!, i, a.t) : timeOf(this.L!, i, a.beat, a.t);
  }

  // ------------------------------------------------------------ transport

  seek(T: number) {
    if (!this.L) return;
    if (this.playing) this.pause();
    this.T = Math.min(Math.max(0, T), this.L.total);
    this.dirty = true;
    this.emit("time");
  }

  play(shuttle = 1) {
    if (!this.L) return;
    if (shuttle > 0 && this.T >= this.L.total - 1e-3) this.T = 0;
    if (shuttle < 0 && this.T <= 1e-3) this.T = this.L.total;
    this.shuttle = shuttle;
    this.playing = true;
    this.live = false;
    this.last = performance.now();
    this.emit("play");
  }

  pause() {
    this.playing = false;
    if (this.live) for (const v of this.views) v.deck?.pause();
    this.live = false;
    this.dirty = true;
    this.emit("play");
  }

  toggle() {
    if (this.playing) this.pause();
    else this.play(1);
  }

  /** J/K/L: each press of J or L doubles the speed in its direction; K stops. */
  shuttleKey(k: "j" | "k" | "l") {
    if (k === "k") return this.pause();
    const dir = k === "l" ? 1 : -1;
    const next = this.playing && Math.sign(this.shuttle) === dir ? Math.min(8, Math.abs(this.shuttle) * 2) * dir : dir;
    this.play(next);
  }

  setSpeed(s: number) {
    this.speed = s;
    this.settings.set({ ...this.settings.get(), speed: s });
    this.live = false;
    this.emit("play");
  }

  setLoop(on: boolean) {
    this.loop = on;
    this.loopSpan = null;
    this.emit("play");
  }

  stepFrames(n: number) {
    this.seek(this.T + n * FRAME);
  }

  // ------------------------------------------------------------ tweaks

  setTweak(name: string, value: number) {
    const t = this.primary?.deck?.tweaks.list().find((x) => x.name === name);
    if (t && Math.abs(t.default - value) < 1e-9) delete this.overrides[name];
    else this.overrides[name] = value;
    this.tweakStore.set(this.overrides);
    for (const v of [...this.views, this.thumbs.view]) v.deck?.tweaks.set(name, value);
    this.dirty = true;
    clearTimeout(this.tweakTimer);
    this.tweakTimer = window.setTimeout(() => this.thumbs.invalidate(), 300);
    this.emit("tweaks");
  }
  private tweakTimer = 0;

  resetTweaks() {
    for (const t of this.primary?.deck?.tweaks.list() ?? []) this.setTweak(t.name, t.default);
  }

  private applyTweaks(v: DeckView) {
    const d = v.deck;
    if (!d) return;
    const known = new Set(d.tweaks.list().map((t) => t.name));
    for (const [name, value] of Object.entries(this.overrides)) if (known.has(name)) d.tweaks.set(name, value);
  }

  // ------------------------------------------------------------ errors

  private addError(e: StudioError) {
    const same = this.errors.find((x) => x.kind === e.kind && x.message === e.message && x.file === e.file && x.line === e.line && x.scene === e.scene);
    if (same) {
      same.count++;
      same.at = Date.now();
    } else this.errors.unshift({ ...e, count: 1, at: Date.now() });
    this.emit("error");
  }

  // ------------------------------------------------------------ clock

  private tick = (now: number) => {
    requestAnimationFrame(this.tick);
    const wall = now - this.last;
    this.last = now;
    this.rafTimes.push(wall);
    if (this.rafTimes.length > 240) this.rafTimes.shift();
    const L = this.L;
    if (!L || !this.primary?.deck) return;
    if (this.playing) {
      const dt = Math.min(wall / 1000, 0.1);
      let T = this.T + dt * this.rate;
      let wrapped = false;
      if (this.loop) {
        this.loopSpan ??= this.loopRange();
        const [a, b] = this.loopSpan;
        if (T > b) (T = a), (wrapped = true);
        else if (T < a) (T = b), (wrapped = true);
      }
      if (T >= L.total || T <= 0) {
        this.T = Math.min(Math.max(0, T), L.total);
        this.pause();
      } else {
        this.T = T;
        this.drive(wrapped);
      }
      this.emit("time");
    } else if (this.dirty) {
      this.dirty = false;
      this.applyAll(locate(L, this.T), true);
    }
    const key = posKey(locate(L, this.T));
    if (key !== this.lastKey) {
      this.lastKey = key;
      this.emit("pos");
    }
  };

  private loopRange(): [number, number] {
    const p = locate(this.L!, this.T);
    const s = this.L!.scenes[p.kind === "beat" ? p.scene : p.to];
    const b = s.beats[p.kind === "beat" ? p.beat : 0];
    return [b.start, b.start + b.delay + b.dur + Math.min(b.hold, 0.6)];
  }

  private drive(wrapped: boolean) {
    const pos = locate(this.L!, this.T);
    const key = posKey(pos);
    if (this.rate !== 1) {
      if (this.live) for (const v of this.views) v.deck?.pause();
      this.live = false;
      return this.applyAll(pos, true);
    }
    if (!this.live) {
      this.applyAll(pos, true);
      if (pos.kind === "beat") {
        for (const v of this.views) v.deck?.play();
        this.live = true;
        this.liveKey = key;
      }
      return;
    }
    if (key === this.liveKey) return;
    const from = this.liveKey;
    this.liveKey = key;
    if (!wrapped && this.successor(from) === key) {
      // A live transition finishes by itself and lands on the next scene's first beat.
      if (!from.startsWith("t")) for (const v of this.views) v.deck?.next();
      return;
    }
    this.applyAll(pos, pos.kind === "transition");
    if (pos.kind === "transition") this.live = false;
  }

  private successor(key: string): string {
    const L = this.L!;
    if (key.startsWith("t")) return `b${key.slice(1)}.0`;
    const [s, b] = key.slice(1).split(".").map(Number);
    if (b < L.scenes[s].beats.length - 1) return `b${s}.${b + 1}`;
    return s < L.scenes.length - 1 ? `t${s + 1}` : "";
  }

  private applyAll(pos: Pos, paused: boolean) {
    for (const v of this.views) {
      if (!v.deck) continue;
      if (paused) v.deck.pause();
      v.apply(pos);
    }
  }

  /** Whether decks are playing on their own clock (affects how frames are captured). */
  get isLive() {
    return this.live;
  }

  /** Bring a newly-shown view in line (used after layout changes). */
  resync() {
    this.live = false;
    this.dirty = true;
  }
}
