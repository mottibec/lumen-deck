// Thumbnails and hover previews, rendered on demand by a hidden headless deck so the decks the
// user is looking at never move. Results are cached until the deck reloads or a tweak changes.
import type { Pos } from "./model";
import { DeckView, pageCaptured, placeholder, type Preset } from "./view";

interface Job {
  key: string;
  pos: Pos;
  done: Array<(url: string) => void>;
}

const SIZE: Preset = { id: "thumb", label: "thumb", w: 384, h: 216 };

export class Thumbs {
  readonly view: DeckView;
  private cache = new Map<string, string>();
  private queue: Job[] = [];
  private hover: Job | null = null;
  private busy = false;
  private out = Object.assign(document.createElement("canvas"), { width: 256, height: 144 });
  onInvalidate: () => void = () => {};
  /** Applied to the hidden deck whenever it (re)loads. */
  prepare: (v: DeckView) => void = () => {};
  /** A page deck's frame from the dev server (their DOM pixels can't be read here). */
  shotUrl: ((pos: Pos, w: number, h: number) => string) | null = null;
  /** Title for placeholders. */
  label: (pos: Pos) => string = () => "";

  constructor(url: string) {
    this.view = new DeckView(url, SIZE, { hidden: true });
    this.view.onReady = (v) => {
      this.prepare(v);
      v.deck!.pause();
      this.invalidate();
    };
  }

  get(key: string, pos: Pos, done: (url: string) => void) {
    const hit = this.cache.get(key);
    if (hit) return done(hit);
    const queued = this.queue.find((j) => j.key === key);
    if (queued) queued.done.push(done);
    else this.queue.push({ key, pos, done: [done] });
    this.pump();
  }

  /** Only the latest hover request is kept. */
  preview(pos: Pos, done: (url: string) => void) {
    this.hover = { key: "", pos, done: [done] };
    this.pump();
  }

  invalidate() {
    this.cache.clear();
    this.queue = [];
    this.onInvalidate();
  }

  private pump() {
    if (this.busy) return;
    this.busy = true;
    requestAnimationFrame(() => void this.run());
  }

  private async run() {
    const d = this.view.deck;
    const job = this.hover ?? this.queue.shift();
    if (job === this.hover) this.hover = null;
    if (!d || !job) {
      this.busy = false;
      return;
    }
    let url: string;
    if (pageCaptured(d)) {
      // Page decks: the dev server shoots the beat (at the end of its motion; one picture per beat).
      const pos: Pos = job.pos.kind === "beat" ? { ...job.pos, t: Infinity } : { kind: "beat", scene: job.pos.to, beat: 0, t: Infinity };
      url = this.shotUrl?.(pos, this.out.width * 2, this.out.height * 2) ?? this.blank(job.pos);
    } else {
      this.view.apply(job.pos);
      await d.settled?.();
      d.step(0);
      const g = this.out.getContext("2d")!;
      g.drawImage(d.canvas!, 0, 0, this.out.width, this.out.height);
      url = this.out.toDataURL("image/jpeg", 0.82);
    }
    if (job.key) this.cache.set(job.key, url);
    for (const f of job.done) f(url);
    this.busy = false;
    if (this.hover || this.queue.length) this.pump();
  }

  /** A titled placeholder thumbnail. */
  blank(pos: Pos): string {
    const c = Object.assign(document.createElement("canvas"), { width: this.out.width, height: this.out.height });
    placeholder(c, this.label(pos));
    return c.toDataURL("image/png");
  }
}
