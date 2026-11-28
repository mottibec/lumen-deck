// impress.js: steps are scenes, `.substep`s are beats, `.notes` are notes. Navigation through
// `impress().goto(step, duration)`; the virtual clock holds the camera transition (a CSS
// transition on the root and canvas) at any point.
import type { Adapter, DeckConfig, DeckImpl } from "@lumen-deck/protocol";
import { defineAdapter, Unsupported } from "@lumen-deck/protocol";
import type { VirtualClock } from "./clock";
import { domPick, domPickRect, emitter, frameTimes, pageView, slug, until } from "./dom";
import type { AdapterOptions } from "./options";

interface ImpressApi {
  goto(el: HTMLElement | number | string, duration?: number): HTMLElement | false;
  next(): void;
  prev(): void;
}

const impress = () => (window as Window & { impress?: (id?: string) => ImpressApi }).impress;

export async function impressDeck(clock: VirtualClock, o: AdapterOptions): Promise<DeckImpl> {
  const root = await until(clock, () => document.querySelector<HTMLElement>("#impress.impress-enabled, body.impress-enabled #impress"), 15000);
  const make = impress();
  if (!root || !make) throw new Error("impress.js did not initialise");
  const api = make(root.id);
  const steps = [...root.querySelectorAll<HTMLElement>(".step")];
  const subs = steps.map((s) => [...s.querySelectorAll<HTMLElement>(".substep")]);
  const rootDur = Number(root.dataset.transitionDuration ?? 1000) / 1000;
  const hold = o.hold ?? 2;
  const ids = new Set<string>();
  const config: DeckConfig = {
    title: o.title ?? (document.title || "impress.js"),
    transitions: { impress: { dur: rootDur } },
    scenes: steps.map((s, i) => {
      const heading = s.querySelector("h1, h2, h3, h4, q, p")?.textContent?.trim();
      let id = s.id || slug(heading ?? "") || `step-${i + 1}`;
      if (ids.has(id)) id = `${id}-${i + 1}`;
      ids.add(id);
      const note = s.querySelector(".notes")?.textContent?.replace(/\s+/g, " ").trim();
      const beats = subs[i].length + 1;
      return {
        id,
        title: heading?.slice(0, 60) || `Step ${i + 1}`,
        beats: Array.from({ length: beats }, (_, b) => ({ dur: b === 0 ? 0.25 : 0.5, hold })),
        enterWith: { name: "impress", dur: s.dataset.transitionDuration ? Number(s.dataset.transitionDuration) / 1000 : rootDur },
        notes: note ? Array(beats).fill(note) : undefined,
      };
    }),
  };
  const ev = emitter();
  const times = frameTimes(clock);
  const index = (scene: number | string) => {
    const i = typeof scene === "number" ? scene : config.scenes.findIndex((s) => s.id === scene);
    if (i < 0 || i >= steps.length) throw new Error(`no scene ${JSON.stringify(scene)}`);
    return i;
  };
  const current = () => Math.max(0, steps.findIndex((s) => s.classList.contains("active")));
  const beatOf = () => subs[current()].filter((x) => x.classList.contains("substep-visible")).length;
  /** The substep plugin's state for `b` visible substeps, set directly. */
  const showSubs = (i: number, b: number) =>
    subs[i].forEach((x, k) => {
      x.classList.toggle("substep-visible", k < b);
      x.classList.toggle("substep-active", k === b - 1);
    });
  const land = (i: number, b: number) => {
    api.goto(steps[i], 0);
    clock.settle();
    showSubs(i, b);
    clock.settle();
  };
  let last = "0.0";
  const changed = () => {
    const key = `${current()}.${beatOf()}`;
    if (key === last) return;
    if (key.split(".")[0] !== last.split(".")[0]) ev.emit("scene", { scene: current() });
    last = key;
    ev.emit("beat", { scene: current(), beat: beatOf() });
  };
  root.addEventListener("impress:stepenter", changed);
  root.addEventListener("impress:substep:enter", changed);
  root.addEventListener("impress:substep:leave", changed);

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
    next: () => api.next(),
    prev: () => api.prev(),
    go(scene, beat = 0, t = 0) {
      const i = index(scene), b = Math.max(0, Math.min(beat, subs[i].length));
      clock.pause();
      land(i, Math.max(0, b - 1));
      if (b > 0) {
        clock.track();
        showSubs(i, b);
        clock.flush(false);
        clock.adoptNew(t * 1000);
      }
      changed();
    },
    showTransition(to, p) {
      const i = index(to);
      if (i === 0) throw new Unsupported("showTransition", "the first step has no transition into it");
      const dur = (config.scenes[i].enterWith as { dur: number }).dur;
      clock.pause();
      land(i - 1, subs[i - 1].length);
      clock.track();
      api.goto(steps[i], dur * 1000);
      clock.flush(false);
      clock.adoptNew(Math.min(Math.max(0, p), 0.999) * dur * 1000);
      changed();
    },
    pause: () => clock.pause(),
    play: () => clock.play(),
    step: (dt) => clock.step(dt),
    takeFrameTimes: times,
    pick: (x, y) => domPick(x, y, config.scenes[current()].id),
    pickRect: (x, y, w, h) => domPickRect(x, y, w, h, config.scenes[current()].id),
    on: ev.on,
  };
}

export const impressAdapter = (clock: VirtualClock, o: AdapterOptions): Adapter =>
  defineAdapter({ name: "impress", detect: () => !!impress() && !!document.querySelector("#impress .step"), install: () => impressDeck(clock, o) });
