// reveal.js: every slide (horizontal and vertical) is a scene, its fragment steps are beats, the
// slide's notes are its notes. Navigation goes through Reveal's own API; the virtual clock holds
// the CSS transitions (slides, fragments, auto-animate) at any point so mid-transition frames
// are exact. Needs the global `Reveal` (the dist script, or `window.Reveal = deck` for ESM).
import type { Adapter, DeckConfig, DeckImpl } from "@lumen-deck/protocol";
import { defineAdapter, Unsupported } from "@lumen-deck/protocol";
import type { VirtualClock } from "./clock";
import { domPick, domPickRect, emitter, frameTimes, pageView, slug, until } from "./dom";
import type { AdapterOptions } from "./options";

interface RevealApi {
  isReady(): boolean;
  getSlides(): HTMLElement[];
  getIndices(slide?: HTMLElement): { h: number; v: number; f?: number };
  getCurrentSlide(): HTMLElement;
  getSlideNotes?(slide?: HTMLElement): string | null;
  getConfig(): Record<string, unknown>;
  getRevealElement?(): HTMLElement;
  slide(h: number, v?: number, f?: number): void;
  next(): void;
  prev(): void;
  on(ev: string, fn: (e: unknown) => void): void;
}

const reveal = () => (window as Window & { Reveal?: RevealApi }).Reveal;

const SPEED: Record<string, number> = { default: 0.8, fast: 0.4, slow: 1.2 };

const text = (html: string) => {
  const d = document.createElement("div");
  d.innerHTML = html;
  return (d.textContent ?? "").replace(/\s+/g, " ").trim();
};

/** Distinct fragment indices of a slide, in order: fragment step k shows index steps[k]. */
function fragmentSteps(slide: HTMLElement): number[] {
  const own = [...slide.querySelectorAll<HTMLElement>(".fragment:not(.disabled)")].filter((f) => f.closest("section") === slide);
  return [...new Set(own.map((f) => Number(f.dataset.fragmentIndex ?? 0)))].sort((a, b) => a - b);
}

function seconds(v: string | undefined, fallback: number) {
  const n = Number(v);
  return v !== undefined && Number.isFinite(n) && n >= 0 ? n : fallback;
}

export async function revealDeck(clock: VirtualClock, o: AdapterOptions): Promise<DeckImpl> {
  const R = await until(clock, () => (reveal()?.isReady?.() ? reveal() : null), 15000);
  if (!R) throw new Error("reveal.js did not become ready");
  const cfg = R.getConfig();
  const root = R.getRevealElement?.() ?? document.querySelector<HTMLElement>(".reveal")!;
  const slides = R.getSlides();
  const steps = slides.map(fragmentSteps);
  const frag = document.querySelector<HTMLElement>(".reveal .slides section .fragment");
  const fragDur = frag ? Math.max(0.2, ...getComputedStyle(frag).transitionDuration.split(",").map((x) => parseFloat(x) * (x.includes("ms") ? 0.001 : 1))) : 0.2;
  const hold = o.hold ?? 2;
  const defaultTransition = String(cfg.transition ?? "slide");
  const autoAnimate = (a: HTMLElement, b: HTMLElement) => a.hasAttribute("data-auto-animate") && b.hasAttribute("data-auto-animate") && cfg.autoAnimate !== false;

  /** Real durations, measured by playing each change once: [transition into slide, beat 1, beat 2…]. */
  const measured = slides.map(() => [] as number[]);
  const measure = () => {
    clock.pause();
    const start = R.getIndices();
    const run = (i: number, f: number) => {
      clock.track();
      const { h, v } = R.getIndices(slides[i]);
      R.slide(h, v, f);
      clock.flush(false);
      clock.flush(false);
      const span = clock.pendingSpan();
      clock.settle();
      return span;
    };
    slides.forEach((_, i) => {
      if (i > 0) {
        const { h, v } = R.getIndices(slides[i - 1]);
        R.slide(h, v, steps[i - 1].length ? steps[i - 1][steps[i - 1].length - 1] : -1);
        clock.settle();
        measured[i][0] = run(i, -1);
      } else run(0, -1);
      steps[i].forEach((f, k) => (measured[i][k + 1] = run(i, f)));
    });
    R.slide(start.h, start.v, start.f);
    clock.settle();
    clock.play();
  };
  measure();

  const transitions: NonNullable<DeckConfig["transitions"]> = {};
  const ids = new Set<string>();
  const config: DeckConfig = {
    title: o.title ?? (document.title || "reveal.js deck"),
    transitions,
    scenes: slides.map((s, i) => {
      const { h, v } = R.getIndices(s);
      const heading = s.querySelector("h1, h2, h3, h4")?.textContent?.trim();
      let id = s.id || slug(heading ?? "") || `slide-${h + 1}${v ? `-${v + 1}` : ""}`;
      if (ids.has(id)) id = `${id}-${i + 1}`;
      ids.add(id);
      let name = s.dataset.transition ?? defaultTransition;
      let dur = name === "none" ? 0 : (SPEED[s.dataset.transitionSpeed ?? String(cfg.transitionSpeed ?? "default")] ?? 0.8);
      if (i > 0 && autoAnimate(slides[i - 1], s)) {
        name = "auto-animate";
        dur = seconds(s.dataset.autoAnimateDuration, Number(cfg.autoAnimateDuration) || 1);
      }
      if (i > 0 && name !== "none" && measured[i][0] > 0) dur = +measured[i][0].toFixed(3);
      transitions[name] ??= { dur };
      const note = text(R.getSlideNotes?.(s) ?? "");
      const beats = steps[i].length + 1;
      return {
        id,
        title: heading || `Slide ${h + 1}${v ? `.${v + 1}` : ""}`,
        beats: Array.from({ length: beats }, (_, b) => ({ dur: b === 0 ? 0.25 : +(measured[i][b] || fragDur).toFixed(3), hold })),
        enterWith: { name, dur },
        notes: note ? Array(beats).fill(note) : undefined,
      };
    }),
  };

  const ev = emitter();
  const times = frameTimes(clock);
  const index = (scene: number | string) => {
    const i = typeof scene === "number" ? scene : config.scenes.findIndex((s) => s.id === scene);
    if (i < 0 || i >= slides.length) throw new Error(`no scene ${JSON.stringify(scene)}`);
    return i;
  };
  const current = () => Math.max(0, slides.indexOf(R.getCurrentSlide()));
  const beatOf = () => {
    const f = R.getIndices().f;
    if (f === undefined || f < 0) return 0;
    return steps[current()].indexOf(f) + 1;
  };
  /** Reveal fragment index for beat b of slide i (-1: none shown). */
  const fragAt = (i: number, b: number) => (b <= 0 ? -1 : steps[i][Math.min(b, steps[i].length) - 1]);
  /** Show slide i at beat b with every transition finished. */
  const land = (i: number, b: number) => {
    const { h, v } = R.getIndices(slides[i]);
    R.slide(h, v, fragAt(i, b));
    clock.settle();
    clock.settle();
  };
  /** Change to slide i, beat b and hold the transitions that change starts `elapsed` s in. */
  const move = (i: number, b: number, elapsed: number) => {
    clock.track();
    const { h, v } = R.getIndices(slides[i]);
    R.slide(h, v, fragAt(i, b));
    // Reveal finishes some of its work in rAF / zero timeouts (auto-animate): run them first.
    clock.flush(false);
    clock.flush(false);
    clock.adoptNew(elapsed * 1000);
  };

  let last = `${current()}.${beatOf()}`;
  const changed = () => {
    const s = current(), b = beatOf(), key = `${s}.${b}`;
    if (key === last) return;
    const sceneChanged = Number(last.split(".")[0]) !== s;
    last = key;
    if (sceneChanged) ev.emit("scene", { scene: s });
    ev.emit("beat", { scene: s, beat: b });
  };
  for (const e of ["slidechanged", "fragmentshown", "fragmenthidden"]) R.on(e, changed);

  return {
    config,
    capabilities: { seek: "slide", step: true, transitions: true, tweaks: false, pick: true, notes: true, export: "frame-exact", quality: false, capture: "page" },
    get scene() {
      return current();
    },
    get beat() {
      return beatOf();
    },
    ready: true,
    get view() {
      return pageView();
    },
    next: () => R.next(),
    prev: () => R.prev(),
    go(scene, beat = 0, t = 0) {
      const i = index(scene);
      const b = Math.max(0, Math.min(beat, steps[i].length));
      clock.pause();
      if (b === 0) land(i, 0);
      else {
        land(i, b - 1);
        move(i, b, t);
      }
      changed();
    },
    showTransition(to, p) {
      const i = index(to);
      if (i === 0) throw new Unsupported("showTransition", "the first slide has no transition into it");
      const dur = (config.scenes[i].enterWith as { dur: number }).dur;
      clock.pause();
      land(i - 1, steps[i - 1].length);
      move(i, 0, Math.min(Math.max(0, p), 0.999) * dur);
      changed();
    },
    pause: () => clock.pause(),
    play: () => clock.play(),
    step: (dt) => clock.step(dt),
    takeFrameTimes: times,
    pick: (x, y) => domPick(x, y, config.scenes[current()].id, root),
    pickRect: (x, y, w, h) => domPickRect(x, y, w, h, config.scenes[current()].id, root),
    on: ev.on,
  };
}

export const detectReveal = () => !!reveal()?.getSlides || !!document.querySelector(".reveal > .slides");

export const revealAdapter = (clock: VirtualClock, o: AdapterOptions): Adapter =>
  defineAdapter({ name: "reveal", detect: () => !!reveal()?.slide && detectReveal(), install: () => revealDeck(clock, o) });
