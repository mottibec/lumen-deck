// The generic adapter: any animated page becomes one "timeline" scene (or one scene per chapter)
// on the virtual clock. go() maps to absolute time since the clock took over.
import type { Adapter, DeckConfig, DeckImpl } from "@lumen-deck/protocol";
import { defineAdapter } from "@lumen-deck/protocol";
import type { VirtualClock } from "./clock";
import { domPick, domPickRect, emitter, frameTimes, mainCanvas, pageView, slug } from "./dom";
import { chaptersOf, type AdapterOptions } from "./options";

const REPLAY_KEY = "lumen-deck:replay";

/** Longest finite CSS/Web animation on the page, seconds. */
function animationSpan(): number {
  let end = 0;
  for (const a of document.getAnimations()) {
    const e = a.effect?.getComputedTiming().endTime;
    if (typeof e === "number" && Number.isFinite(e)) end = Math.max(end, e / 1000);
  }
  return end;
}

export function virtualDeck(clock: VirtualClock, o: AdapterOptions): DeckImpl {
  const chapters = chaptersOf(o);
  const last = chapters[chapters.length - 1].t;
  const duration = Math.max(o.duration ?? (chapters.length > 1 ? last + 10 : Math.max(20, Math.ceil(animationSpan()))), last + 0.5);
  const single = chapters.length === 1;
  const config: DeckConfig = {
    title: o.title ?? (document.title || location.pathname.split("/").pop() || "page"),
    transitions: { cut: { dur: 0 } },
    scenes: chapters.map((c, i) => {
      const end = i < chapters.length - 1 ? chapters[i + 1].t : duration;
      const title = c.title ?? (single ? "Timeline" : `Chapter ${i + 1}`);
      return {
        id: (single && !c.title ? "timeline" : slug(title)) || `ch${i + 1}`,
        title,
        beats: [{ dur: +(end - c.t).toFixed(6), hold: 0 }],
        enterWith: { name: "cut", dur: 0 },
        notes: c.note ? [c.note] : undefined,
      };
    }),
  };
  const ids = new Set<string>();
  for (const [i, s] of config.scenes.entries()) {
    if (ids.has(s.id)) s.id = `${s.id}-${i + 1}`;
    ids.add(s.id);
  }
  const origin = clock.claimedAt;
  const ev = emitter();
  const times = frameTimes(clock);
  const fps = o.ffps ?? 60;
  const sceneAt = (sec: number) => {
    let i = 0;
    for (let k = 0; k < chapters.length; k++) if (sec >= chapters[k].t - 1e-9) i = k;
    return i;
  };
  const elapsed = () => (clock.now() - origin) / 1000;
  let shown = sceneAt(elapsed());
  const changed = () => {
    const s = sceneAt(elapsed());
    if (s === shown) return;
    shown = s;
    ev.emit("scene", { scene: s });
    ev.emit("beat", { scene: s, beat: 0 });
  };
  clock.onFrame.add(changed);

  const to = (sec: number) => {
    const ms = origin + Math.min(Math.max(0, sec), duration) * 1000;
    if (ms < clock.now() - 0.5 && o.seek === "replay") {
      sessionStorage.setItem(REPLAY_KEY, JSON.stringify({ href: location.href, sec }));
      location.reload();
      return;
    }
    clock.seek(ms, fps);
    changed();
  };
  const replay = pendingReplay();
  if (replay !== null) clock.seek(origin + replay * 1000, fps);
  const index = (scene: number | string) => (typeof scene === "number" ? scene : config.scenes.findIndex((s) => s.id === scene));

  return {
    config,
    capabilities: {
      seek: "exact", step: true, transitions: false, tweaks: false, pick: true,
      notes: chapters.some((c) => c.note), export: "frame-exact", quality: false, capture: "page",
    },
    get scene() {
      return sceneAt(elapsed());
    },
    beat: 0,
    ready: true,
    get canvas() {
      return mainCanvas();
    },
    get view() {
      return pageView();
    },
    next() {
      const i = sceneAt(elapsed());
      if (i < chapters.length - 1) to(chapters[i + 1].t);
    },
    prev() {
      to(chapters[Math.max(0, sceneAt(elapsed()) - 1)].t);
    },
    go(scene, _beat = 0, t = 0) {
      const i = index(scene);
      if (i < 0 || i >= chapters.length) throw new Error(`no scene ${JSON.stringify(scene)}`);
      to(chapters[i].t + Math.max(0, t));
    },
    pause: () => clock.pause(),
    play: () => clock.play(),
    step: (dt) => {
      clock.step(dt);
      changed();
    },
    takeFrameTimes: times,
    pick: (x, y) => domPick(x, y, config.scenes[sceneAt(elapsed())].id),
    pickRect: (x, y, w, h) => domPickRect(x, y, w, h, config.scenes[sceneAt(elapsed())].id),
    on: ev.on,
  };
}

/** A replayed backward seek, saved before the reload: where to run up to once loaded. */
export function pendingReplay(): number | null {
  try {
    const raw = sessionStorage.getItem(REPLAY_KEY);
    if (!raw) return null;
    sessionStorage.removeItem(REPLAY_KEY);
    const r = JSON.parse(raw) as { href: string; sec: number };
    return r.href === location.href ? r.sec : null;
  } catch {
    return null;
  }
}

export const virtualAdapter = (clock: VirtualClock, o: AdapterOptions): Adapter =>
  defineAdapter({ name: "virtual-clock", detect: () => true, install: () => virtualDeck(clock, o) });
