// Virtual time for any page. Installed before the page's own scripts, it replaces
// requestAnimationFrame, timers, performance.now and Date, and drives CSS/Web Animations and media
// elements from the same clock. Until `claim()` everything passes straight through; once claimed,
// time flows with the real clock while playing ("follow"), and stands still when paused so
// `step(dt)` can advance it exactly. `release()` hands everything back (for native decks).

type Fn = (...args: unknown[]) => void;

interface Timer {
  id: number;
  due: number;
  fn: Fn | string;
  args: unknown[];
  every: number | null;
}

/** The parts of `window` the clock replaces. Tests pass a fake. */
export interface Scope {
  requestAnimationFrame(cb: FrameRequestCallback): number;
  cancelAnimationFrame(id: number): void;
  setTimeout(fn: Fn | string, ms?: number, ...args: unknown[]): number;
  clearTimeout(id?: number): void;
  setInterval(fn: Fn | string, ms?: number, ...args: unknown[]): number;
  clearInterval(id?: number): void;
  performance: { now(): number };
  Date: DateConstructor;
  document?: Pick<Document, "getAnimations" | "querySelectorAll">;
}

const FIRST_ID = 1_000_000;

export class VirtualClock {
  /** Virtual ms, on the same axis as the page's original performance.now(). */
  private v = 0;
  /** Real ms at which `v` was last anchored (while playing). */
  private r = 0;
  private _claimed = false;
  /** Virtual time at the claim: where adapters put t = 0. */
  claimedAt = 0;
  private _playing = true;
  private installed = false;
  private nextId = FIRST_ID;
  private raf = new Map<number, FrameRequestCallback>();
  private timers = new Map<number, Timer>();
  /** Intervals created before the claim, by their real id, so they can be moved over. */
  private early = new Map<number, Omit<Timer, "id" | "due">>();
  /** Real ids of what `release()` handed back, by the virtual id the page holds. */
  private handed = new Map<number, { kind: "raf" | "timeout" | "interval"; real: number }>();
  private anims = new WeakMap<Animation, number>();
  private media = new WeakMap<HTMLMediaElement, { start: number; wasPlaying: boolean }>();
  private orig!: Omit<Scope, "document" | "performance"> & { now(): number; dateNow(): number };
  private dateOffset = 0;
  private wake = 0;
  private pumping = false;
  /** Callbacks after every virtual frame (adapters use it to emit scene/beat changes). */
  readonly onFrame = new Set<(now: number) => void>();
  /** While false, newly seen animations are not adopted into the clock (see `adoptNew`). */
  private adopting = true;

  constructor(private w: Scope) {}

  get claimed() {
    return this._claimed;
  }

  get playing() {
    return this._playing;
  }

  /** The browser's own timer and clock, for waiting on real time. */
  get real() {
    this.install();
    return { setTimeout: this.orig.setTimeout, now: this.orig.now };
  }

  /** Virtual now, ms. */
  now(): number {
    if (!this._claimed) return this.orig.now();
    return this._playing ? this.v + (this.orig.now() - this.r) : this.v;
  }

  install(): this {
    if (this.installed) return this;
    this.installed = true;
    const w = this.w, perf = w.performance;
    const realNow = perf.now.bind(perf);
    const RealDate = w.Date;
    this.orig = {
      requestAnimationFrame: w.requestAnimationFrame.bind(w),
      cancelAnimationFrame: w.cancelAnimationFrame.bind(w),
      setTimeout: w.setTimeout.bind(w) as Scope["setTimeout"],
      clearTimeout: w.clearTimeout.bind(w),
      setInterval: w.setInterval.bind(w) as Scope["setInterval"],
      clearInterval: w.clearInterval.bind(w),
      Date: RealDate,
      now: realNow,
      dateNow: RealDate.now.bind(RealDate),
    };
    this.dateOffset = RealDate.now() - realNow();
    const self = this;

    w.requestAnimationFrame = (cb) => {
      if (!self._claimed) return self.orig.requestAnimationFrame(cb);
      const id = self.nextId++;
      self.raf.set(id, cb);
      return id;
    };
    w.cancelAnimationFrame = (id) => {
      if (self.raf.delete(id)) return;
      const h = self.handed.get(id);
      self.orig.cancelAnimationFrame(h?.kind === "raf" ? h.real : id);
    };
    w.setTimeout = (fn, ms = 0, ...args) => {
      if (!self._claimed) return self.orig.setTimeout(fn, ms, ...args);
      return self.add(fn, ms, args, null);
    };
    w.setInterval = (fn, ms = 0, ...args) => {
      if (!self._claimed) {
        const id = self.orig.setInterval(fn, ms, ...args);
        self.early.set(id, { fn, args, every: Math.max(1, ms) });
        return id;
      }
      return self.add(fn, ms, args, Math.max(1, ms));
    };
    const clear = (id?: number) => {
      if (id === undefined) return;
      if (self.timers.delete(id)) return;
      self.early.delete(id);
      const h = self.handed.get(id);
      const real = h && h.kind !== "raf" ? h.real : id;
      self.orig.clearTimeout(real);
      self.orig.clearInterval(real);
    };
    w.clearTimeout = clear;
    w.clearInterval = clear;
    Object.defineProperty(perf, "now", { configurable: true, writable: true, value: () => self.now() });

    function VDate(this: unknown, ...a: unknown[]) {
      const d = a.length ? new (RealDate as unknown as new (...x: unknown[]) => Date)(...a) : new RealDate(self.dateNow());
      return new.target ? d : d.toString();
    }
    VDate.prototype = RealDate.prototype;
    VDate.now = () => self.dateNow();
    VDate.parse = RealDate.parse;
    VDate.UTC = RealDate.UTC;
    w.Date = VDate as unknown as DateConstructor;
    return this;
  }

  dateNow(): number {
    return Math.floor(this.dateOffset + this.now());
  }

  /** Take over time. From here on rAF and timers run on the virtual clock (playing, at real pace). */
  claim(): this {
    if (this._claimed) return this;
    this.install();
    this.v = this.orig.now();
    this.r = this.v;
    this.claimedAt = this.v;
    this._claimed = true;
    this._playing = true;
    for (const [real, t] of this.early) {
      this.orig.clearInterval(real);
      this.timers.set(real, { id: real, due: this.v + t.every!, ...t });
    }
    this.early.clear();
    this.pump();
    this.schedule();
    return this;
  }

  /** Give time back to the browser: pending callbacks and timers move to the real ones. */
  release(): void {
    if (!this.installed) return;
    const w = this.w, o = this.orig;
    if (this._claimed) {
      const now = this.now();
      for (const [id, cb] of this.raf) this.handed.set(id, { kind: "raf", real: o.requestAnimationFrame(cb) });
      for (const t of this.timers.values()) {
        const run = typeof t.fn === "string" ? t.fn : () => (t.fn as Fn)(...t.args);
        const delay = Math.max(0, t.due - now);
        if (t.every === null) this.handed.set(t.id, { kind: "timeout", real: o.setTimeout(run, delay) });
        else {
          // First run at the remaining delay, then at the interval.
          const slot = { kind: "interval" as const, real: 0 };
          slot.real = o.setTimeout(() => {
            slot.real = o.setInterval(run, t.every!);
            if (typeof run === "function") run();
          }, delay);
          this.handed.set(t.id, slot);
        }
      }
      this.raf.clear();
      this.timers.clear();
    }
    this._claimed = false;
    w.requestAnimationFrame = (cb) => o.requestAnimationFrame(cb);
    w.setTimeout = o.setTimeout;
    w.setInterval = o.setInterval;
    w.Date = o.Date;
    Object.defineProperty(w.performance, "now", { configurable: true, writable: true, value: o.now });
    for (const a of this.animations()) if (this.anims.has(a)) a.play();
    // cancel/clear stay wrapped: the page may still hold virtual ids.
  }

  play(): void {
    if (!this._claimed || this._playing) return;
    this.r = this.orig.now();
    this._playing = true;
    for (const el of this.mediaEls()) {
      const m = this.media.get(el);
      if (m?.wasPlaying) void el.play().catch(() => {});
    }
    this.schedule();
  }

  pause(): void {
    if (!this._claimed || !this._playing) return;
    this.v = this.now();
    this._playing = false;
    this.syncAll();
  }

  /** Paused: advance exactly `dt` seconds, firing due timers in order, then render one frame. */
  step(dt: number): void {
    this.pause();
    this.advance(this.v + Math.max(0, dt) * 1000);
    this.frame();
  }

  /**
   * Paused: move to virtual time `ms`. Forward moves run every frame in between at `fps` (so
   * pages that integrate per-frame deltas arrive in the same state as when playing), backward
   * moves jump: exact for pages that are a function of time, approximate for stateful ones.
   */
  seek(ms: number, fps = 60): void {
    this.pause();
    if (ms > this.v && fps > 0) {
      const dt = 1000 / fps;
      while (this.v + dt < ms - 1e-6) {
        this.advance(this.v + dt);
        this.frame(false);
      }
    }
    if (ms < this.v) {
      // Keep pending timers at the same distance from "now".
      for (const t of this.timers.values()) t.due += ms - this.v;
      this.v = ms;
    } else this.advance(ms);
    this.frame();
  }

  /** Run what is due right now without moving time: zero-delay timers and one frame of rAF. */
  flush(adopt = true): void {
    const was = this.adopting;
    this.adopting = adopt;
    try {
      this.advance(this.v);
      this.frame();
    } finally {
      this.adopting = was;
    }
  }

  /** Finish every finite animation now (their end state stays). Infinite ones keep following time. */
  settle(): void {
    this.flush(false);
    for (const a of this.animations()) {
      const end = a.effect?.getComputedTiming().endTime;
      if (typeof end === "number" && Number.isFinite(end)) {
        a.pause();
        a.currentTime = end;
        this.anims.delete(a);
      }
    }
  }

  /** Animations the clock hasn't seen yet are treated as having started `elapsed` ms ago. */
  adoptNew(elapsedMs: number): void {
    for (const a of this.animations()) {
      if (this.anims.has(a)) continue;
      this.anims.set(a, this.v - elapsedMs);
      a.pause();
    }
    this.syncAll();
  }

  /** Seconds until the last animation the clock hasn't seen yet ends (0 if none or infinite). */
  pendingSpan(): number {
    let end = 0;
    for (const a of this.animations()) {
      if (this.anims.has(a)) continue;
      const e = a.effect?.getComputedTiming().endTime;
      if (typeof e === "number" && Number.isFinite(e)) end = Math.max(end, e);
    }
    return end / 1000;
  }

  /** Mark every current animation as known, so `adoptNew` only picks up later ones. */
  track(): void {
    for (const a of this.animations()) if (!this.anims.has(a)) this.anims.set(a, this.now() - (Number(a.currentTime) || 0));
  }

  // ------------------------------------------------------------ internals

  private add(fn: Fn | string, ms: number, args: unknown[], every: number | null): number {
    const id = this.nextId++;
    const delay = Math.max(0, Number(ms) || 0);
    this.timers.set(id, { id, due: this.now() + delay, fn, args, every });
    this.schedule();
    return id;
  }

  private call(fn: Fn | string, args: unknown[]) {
    try {
      if (typeof fn === "string") (0, eval)(fn);
      else fn(...args);
    } catch (e) {
      this.report(e);
    }
  }

  private report(e: unknown) {
    // Surface like an uncaught error would, without unwinding the clock.
    this.orig.setTimeout(() => {
      throw e;
    }, 0);
  }

  /** Fire timers due up to `until`, in due order, each seeing its own due time as "now". */
  private advance(until: number) {
    const playing = this._playing;
    for (let guard = 0; guard < 100000; guard++) {
      let next: Timer | null = null;
      for (const t of this.timers.values()) if (t.due <= until && (!next || t.due < next.due || (t.due === next.due && t.id < next.id))) next = t;
      if (!next) break;
      if (!playing) this.v = Math.max(this.v, next.due);
      if (next.every === null) this.timers.delete(next.id);
      else next.due += next.every;
      this.call(next.fn, next.args);
    }
    if (!playing) this.v = Math.max(this.v, until);
  }

  private frame(sync = true) {
    const now = this.now();
    const cbs = [...this.raf.values()];
    this.raf.clear();
    for (const cb of cbs) {
      try {
        cb(now);
      } catch (e) {
        this.report(e);
      }
    }
    if (sync) this.syncAll();
    for (const f of this.onFrame) f(now);
  }

  /** Real-time pump while claimed: every display frame runs a virtual frame (when playing). */
  private pump() {
    if (this.pumping) return;
    this.pumping = true;
    const loop = () => {
      if (!this._claimed) return void (this.pumping = false);
      this.orig.requestAnimationFrame(loop);
      if (!this._playing) return;
      this.advance(this.now());
      this.frame();
    };
    this.orig.requestAnimationFrame(loop);
  }

  /** A real wake-up for the next due timer: zero-delay ones fire even while paused. */
  private schedule() {
    if (!this._claimed) return;
    let due = Infinity;
    for (const t of this.timers.values()) due = Math.min(due, t.due);
    if (due === Infinity) return;
    const now = this.now();
    if (!this._playing && due > now) return;
    this.orig.clearTimeout(this.wake);
    this.wake = this.orig.setTimeout(() => {
      this.advance(this.now());
      this.schedule();
    }, Math.max(0, due - now));
  }

  private animations(): Animation[] {
    try {
      return this.w.document?.getAnimations?.() ?? [];
    } catch {
      return [];
    }
  }

  private mediaEls(): HTMLMediaElement[] {
    return this.w.document ? [...this.w.document.querySelectorAll<HTMLMediaElement>("video, audio")] : [];
  }

  /** Put every animation and media element at the clock's time. */
  private syncAll() {
    if (!this._claimed) return;
    const now = this.now();
    for (const a of this.animations()) {
      let start = this.anims.get(a);
      if (start === undefined) {
        if (!this.adopting) continue;
        start = now - (Number(a.currentTime) || 0) / (a.playbackRate || 1);
        this.anims.set(a, start);
      }
      if (a.playState !== "paused") a.pause();
      a.currentTime = (now - start) * (a.playbackRate || 1);
    }
    for (const el of this.mediaEls()) {
      let m = this.media.get(el);
      if (!m) this.media.set(el, (m = { start: now - el.currentTime * 1000, wasPlaying: !el.paused || el.autoplay }));
      if (this._playing) continue;
      if (!el.paused) {
        m.wasPlaying = true;
        el.pause();
      }
      let t = (now - m.start) / 1000;
      if (el.loop && el.duration > 0) t %= el.duration;
      if (Math.abs(el.currentTime - t) > 1 / 240) el.currentTime = Math.max(0, t);
    }
  }
}
