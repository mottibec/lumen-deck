// Template: a Studio Protocol adapter for your own presentation engine. Copy this next to your
// engine (or into a private package), fill in the TODOs, and either
//   - call `expose()` from your app's entry in dev builds, or
//   - load it as a script before your engine (see docs/protocol.md, "Shipping an adapter").
// Everything here talks to YOUR engine's runner; lumen-deck only ever sees `window.deck`.
import { complete, defineAdapter, Unsupported, type Beat, type DeckConfig, type DeckImpl } from "@lumen-deck/protocol";

// TODO: the shape of your engine's runner. Replace with its real type.
interface MyRunner {
  slides: { id: string; title: string; steps: { seconds: number }[]; transition?: { name: string; seconds: number }; notes?: string[] }[];
  current: { slide: number; step: number };
  /** Your engine's clock: ideally one that can be stopped and advanced by hand. */
  clock: { stop(): void; start(): void; advance(seconds: number): void; set(slide: number, step: number, seconds: number): void };
  render(): void;
  canvas: HTMLCanvasElement;
  goTo(slide: number, step: number): void;
  next(): void;
  prev(): void;
  on(event: "step" | "slide", fn: () => void): void;
}

declare global {
  interface Window {
    // TODO: however your engine can be reached from the page.
    myEngine?: MyRunner;
  }
}

function toConfig(r: MyRunner): DeckConfig {
  const transitions: NonNullable<DeckConfig["transitions"]> = {};
  return {
    title: document.title,
    transitions,
    scenes: r.slides.map((s) => {
      if (s.transition) transitions[s.transition.name] ??= { dur: s.transition.seconds };
      return {
        id: s.id,
        title: s.title,
        // TODO: map your steps to beats. `hold` is how long autoplay lingers after the motion.
        beats: s.steps.map((st): Beat => ({ dur: st.seconds, hold: 2 })),
        enterWith: s.transition ? { name: s.transition.name, dur: s.transition.seconds } : undefined,
        notes: s.notes,
      };
    }),
  };
}

function wrap(r: MyRunner): DeckImpl {
  const config = toConfig(r);
  const listeners = new Map<string, Set<(i: unknown) => void>>();
  const emit = (ev: string, info: unknown) => listeners.get(ev)?.forEach((f) => f(info));
  r.on("step", () => emit("beat", r.current));
  r.on("slide", () => emit("scene", r.current));
  const index = (scene: number | string) => (typeof scene === "number" ? scene : config.scenes.findIndex((s) => s.id === scene));

  return {
    config,
    // TODO: say honestly what your engine can do. Tools adapt to this.
    capabilities: { seek: "exact", step: true, transitions: false, tweaks: false, pick: false, notes: true, export: "frame-exact", quality: false, capture: "canvas" },
    get scene() {
      return r.current.slide;
    },
    get beat() {
      return r.current.step;
    },
    ready: true,
    canvas: r.canvas,
    next: () => r.next(),
    prev: () => r.prev(),
    go(scene, beat = 0, t = 0) {
      // TODO: the key requirement: put the engine at exactly (scene, beat, t) and draw it.
      r.clock.set(index(scene), beat, t);
      r.render();
    },
    pause: () => r.clock.stop(),
    play: () => r.clock.start(),
    step(dt) {
      // TODO: advance exactly dt seconds and render synchronously (tools read the canvas in the
      // same task, so a WebGL canvas doesn't need preserveDrawingBuffer).
      r.clock.stop();
      r.clock.advance(dt);
      r.render();
    },
    showTransition() {
      // TODO: render the transition into `to` at progress p, if your engine can; else keep this.
      throw new Unsupported("showTransition");
    },
    on(ev, fn) {
      let s = listeners.get(ev);
      if (!s) listeners.set(ev, (s = new Set()));
      s.add(fn);
      return () => void s.delete(fn);
    },
    // Optional: view (design space), pick / pickRect, tweaks, setQuality, takeFrameTimes.
  };
}

/** For the injected bundle's adapter list (see docs/protocol.md). */
export const myEngineAdapter = defineAdapter({
  name: "my-engine",
  detect: () => !!window.myEngine,
  install: () => wrap(window.myEngine!),
});

/** Or from your own dev entry: put the handle on window.deck yourself. */
export function expose(r: MyRunner = window.myEngine!) {
  (window as Window & { deck?: unknown; ready?: boolean }).deck = complete(wrap(r), "my-engine");
  (window as Window & { ready?: boolean }).ready = true;
}
