// Slidev: slides are scenes, clicks are beats, the slide's note is its note. Slidev exposes its
// navigation as `window.__slidev__.nav` on its dev server only (not in `slidev build` output),
// so this adapter works against `slidev` / `npm run dev`. Navigation is asynchronous (Vue
// router), so commands resolve through `settled()`.
import type { Adapter, DeckConfig, DeckImpl } from "@lumen-deck/protocol";
import { defineAdapter, Unsupported } from "@lumen-deck/protocol";
import type { VirtualClock } from "./clock";
import { domPick, domPickRect, emitter, frameTimes, pageView, slug, until } from "./dom";
import type { AdapterOptions } from "./options";

interface SlideRoute {
  no: number;
  meta?: { slide?: { title?: string; note?: string; frontmatter?: Record<string, unknown> }; __clicksContext?: { total?: number } };
}

/** `reactive()` unwraps the refs, so these are plain values on the global. */
interface SlidevNav {
  slides: SlideRoute[];
  total: number;
  currentSlideNo: number;
  clicks: number;
  clicksTotal: number;
  next(): Promise<void>;
  prev(): Promise<void>;
  go(no: number, clicks?: number, force?: boolean): Promise<void>;
}

const nav = () => (window as Window & { __slidev__?: { nav?: SlidevNav; configs?: { title?: string } } }).__slidev__;

export async function slidevDeck(clock: VirtualClock, o: AdapterOptions): Promise<DeckImpl> {
  const ctx = await until(clock, () => (nav()?.nav?.total ? nav() : null), 20000);
  if (!ctx?.nav) throw new Error("Slidev did not start (window.__slidev__ is only set by its dev server)");
  const n = ctx.nav;
  // Click counts are only known once a slide has rendered: visit each one.
  const clicks: number[] = [];
  for (let no = 1; no <= n.total; no++) {
    await n.go(no, 0, true);
    await until(clock, () => n.currentSlideNo === no || null, 3000);
    clock.flush();
    clicks.push(n.slides[no - 1]?.meta?.__clicksContext?.total ?? n.clicksTotal ?? 0);
  }
  await n.go(1, 0, true);
  clock.settle();
  const hold = o.hold ?? 2;
  const ids = new Set<string>();
  const config: DeckConfig = {
    title: o.title ?? ctx.configs?.title ?? document.title,
    transitions: { slide: { dur: 0.5 } },
    scenes: n.slides.slice(0, n.total).map((r, i) => {
      const title = r.meta?.slide?.title?.trim() || `Slide ${i + 1}`;
      let id = slug(title) || `slide-${i + 1}`;
      if (ids.has(id)) id = `${id}-${i + 1}`;
      ids.add(id);
      const beats = clicks[i] + 1;
      const note = r.meta?.slide?.note?.replace(/<[^>]+>/g, "").trim();
      return {
        id,
        title,
        beats: Array.from({ length: beats }, (_, b) => ({ dur: b === 0 ? 0.25 : 0.5, hold })),
        enterWith: { name: "slide", dur: 0.5 },
        notes: note ? Array(beats).fill(note) : undefined,
      };
    }),
  };
  const ev = emitter();
  const times = frameTimes(clock);
  let pending: Promise<void> = Promise.resolve();
  const index = (scene: number | string) => {
    const i = typeof scene === "number" ? scene : config.scenes.findIndex((s) => s.id === scene);
    if (i < 0 || i >= config.scenes.length) throw new Error(`no scene ${JSON.stringify(scene)}`);
    return i;
  };
  let last = "";
  const changed = () => {
    const key = `${n.currentSlideNo - 1}.${n.clicks}`;
    if (key === last) return;
    if (key.split(".")[0] !== last.split(".")[0]) ev.emit("scene", { scene: n.currentSlideNo - 1 });
    last = key;
    ev.emit("beat", { scene: n.currentSlideNo - 1, beat: n.clicks });
  };
  clock.onFrame.add(changed);
  const run = (fn: () => Promise<void>) => {
    pending = pending.then(fn).then(changed, (e) => console.error(e));
  };

  return {
    config,
    capabilities: { seek: "slide", step: true, transitions: true, tweaks: false, pick: true, notes: true, export: "frame-exact", quality: false, capture: "page" },
    get scene() {
      return n.currentSlideNo - 1;
    },
    get beat() {
      return n.clicks;
    },
    ready: true,
    get view() {
      return pageView();
    },
    next: () => run(() => n.next()),
    prev: () => run(() => n.prev()),
    go(scene, beat = 0, t = 0) {
      const i = index(scene);
      clock.pause();
      run(async () => {
        if (beat > 0) {
          await n.go(i + 1, beat - 1, true);
          clock.settle();
        }
        clock.track();
        await n.go(i + 1, beat, true);
        clock.flush(false);
        clock.adoptNew((beat > 0 ? t : 0) * 1000);
        if (beat === 0) clock.settle();
      });
    },
    showTransition(to, p) {
      const i = index(to);
      if (i === 0) throw new Unsupported("showTransition", "the first slide has no transition into it");
      clock.pause();
      run(async () => {
        await n.go(i, clicks[i - 1], true);
        clock.settle();
        clock.track();
        await n.go(i + 1, 0);
        clock.flush(false);
        clock.adoptNew(Math.min(Math.max(0, p), 0.999) * 500);
      });
    },
    settled: () => pending,
    pause: () => clock.pause(),
    play: () => clock.play(),
    step: (dt) => clock.step(dt),
    takeFrameTimes: times,
    pick: (x, y) => domPick(x, y, config.scenes[n.currentSlideNo - 1]?.id ?? ""),
    pickRect: (x, y, w, h) => domPickRect(x, y, w, h, config.scenes[n.currentSlideNo - 1]?.id ?? ""),
    on: ev.on,
  };
}

export const slidevAdapter = (clock: VirtualClock, o: AdapterOptions): Adapter =>
  defineAdapter({ name: "slidev", detect: () => !!nav()?.nav, install: () => slidevDeck(clock, o) });
