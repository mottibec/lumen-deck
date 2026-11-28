// Automatic render scale. Frame times are rAF deltas, so a frame that misses vsync shows up as
// one or more whole refresh intervals; the refresh itself is measured, not assumed.
export const QUALITY_STEPS = [1, 0.85, 0.7, 0.55] as const;
export const RATES = [1000 / 240, 1000 / 165, 1000 / 144, 1000 / 120, 1000 / 90, 1000 / 75, 1000 / 60, 1000 / 50, 1000 / 30];
const WINDOW = 500;
/** Share of frames in a window that may miss a vsync before quality steps down. */
const MISS_DOWN = 0.2;
const MISS_GOOD = 0.03;

/**
 * The refresh interval (ms) of a display that showed `fps` frames per second: the slowest
 * standard rate at or above it (8% slack: frames bunch up after a stall). Frame counts, unlike rAF deltas, don't
 * jitter: deltas wander a millisecond or more around vsync, which makes a 120 Hz display look
 * like 144 Hz to a minimum or percentile, but no display shows more frames than it refreshes.
 */
export function intervalFor(fps: number): number {
  for (let i = RATES.length - 1; i >= 0; i--) if (1000 / RATES[i] >= fps / 1.08) return RATES[i];
  return RATES[0];
}

/** Frames per second over rAF deltas, leaving out stalls (a frame over 50 ms). */
export function fpsOf(deltas: ArrayLike<number>): number {
  let sum = 0, n = 0;
  for (let i = 0; i < deltas.length; i++) if (deltas[i] > 0 && deltas[i] < 50) (sum += deltas[i]), n++;
  return sum > 0 ? (1000 * n) / sum : 0;
}

export class QualityController {
  level = 0;
  forced: number | null = null;
  /** Measured refresh interval (ms). */
  vsync = 1000 / 60;
  private buf = new Float64Array(512);
  private n = 0;
  private acc = 0;
  private good = 0;
  /** Windows of good frames needed before stepping back up; doubles after a failed step up. */
  private patience = 12;
  private lastUp = -1;
  /** A faster refresh than `vsync`, and for how many windows running it has been seen. */
  private faster = 0;
  private fasterSeen = 0;

  get q(): number {
    return this.forced ?? QUALITY_STEPS[this.level];
  }

  get hz(): number {
    return Math.round(1000 / this.vsync);
  }

  /** Feed one rAF delta (ms). Returns true when the quality changed. */
  sample(dt: number): boolean {
    if (!(dt > 0) || dt > 250) return false;
    if (this.n < this.buf.length) this.buf[this.n++] = dt;
    this.acc += dt;
    if (this.acc < WINDOW) return false;
    this.measureVsync((this.n * 1000) / this.acc);
    const arr = this.buf.subarray(0, this.n).sort();
    const median = arr[arr.length >> 1];
    let missed = 0;
    for (const x of arr) if (x > this.vsync * 1.5) missed++;
    this.n = 0;
    this.acc = 0;
    if (this.forced !== null) return false;
    return this.judge(median, missed / arr.length);
  }

  /**
   * Raise the refresh once windows show more frames than it allows for two seconds running (a
   * burst of catch-up frames after a stall doesn't count). It is never lowered: slow frames are
   * the GPU's doing, not the display's.
   */
  private measureVsync(fps: number) {
    const r = intervalFor(fps);
    if (r >= this.vsync) return void (this.fasterSeen = 0);
    this.fasterSeen = r === this.faster ? this.fasterSeen + 1 : 1;
    this.faster = r;
    if (this.fasterSeen >= 2000 / WINDOW) this.vsync = r;
  }

  private judge(median: number, miss: number): boolean {
    if ((median > this.vsync * 1.25 || miss > MISS_DOWN) && this.level < QUALITY_STEPS.length - 1) {
      if (this.lastUp >= 0 && this.good < this.patience + 4) this.patience = Math.min(this.patience * 2, 240);
      this.level++;
      this.good = 0;
      this.lastUp = -1;
      return true;
    }
    if (median <= this.vsync * 1.1 && miss < MISS_GOOD) {
      this.good++;
      if (this.level > 0 && this.good >= this.patience) {
        this.level--;
        this.lastUp = this.good = 0;
        return true;
      }
    } else this.good = 0;
    return false;
  }

  set(q: number | "auto") {
    if (q === "auto") this.forced = null;
    else this.forced = Math.min(1, Math.max(0.25, q));
  }
}

/**
 * The refresh interval (ms) from `frames` idle rAF deltas: their median, snapped to the nearest
 * standard rate (idle frames don't miss, and their jitter is symmetric). 60 Hz if rAF stalls (a
 * hidden tab). A throttled browser (battery saver: 30 fps) reads as what it really delivers.
 */
export function probeRefresh(frames = 24, timeout = 800): Promise<number> {
  return new Promise((done) => {
    const d: number[] = [];
    let last = 0;
    const result = () => {
      const s = d.filter((x) => x > 0).sort((a, b) => a - b);
      if (s.length < 6) return 1000 / 60;
      const m = s[s.length >> 1];
      return RATES.reduce((a, b) => (Math.abs(b - m) < Math.abs(a - m) ? b : a));
    };
    const timer = setTimeout(() => done(result()), timeout);
    const tick = (now: number) => {
      if (last) d.push(now - last);
      last = now;
      if (d.length < frames) return void requestAnimationFrame(tick);
      clearTimeout(timer);
      done(result());
    };
    requestAnimationFrame(tick);
  });
}
