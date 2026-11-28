// Helpers shared by adapters of DOM-rendered decks: events, the page as a design space, picking.
import type { DeckEvent, PickItem, View } from "@lumen-deck/protocol";
import type { VirtualClock } from "./clock";

export function emitter() {
  const map = new Map<DeckEvent, Set<(info: unknown) => void>>();
  return {
    on(ev: DeckEvent, fn: (info: unknown) => void) {
      let s = map.get(ev);
      if (!s) map.set(ev, (s = new Set()));
      s.add(fn);
      return () => void s.delete(fn);
    },
    emit(ev: DeckEvent, info?: unknown) {
      for (const f of map.get(ev) ?? []) {
        try {
          f(info);
        } catch (e) {
          console.error(e);
        }
      }
    },
  };
}

/** The viewport as the design space: CSS pixels, y down. */
export function pageView(): View {
  const w = innerWidth || 1, h = innerHeight || 1;
  return { x0: 0, y0: 0, x1: w, y1: h, w, h, aspect: w / h, ppu: devicePixelRatio || 1 };
}

/** The canvas that covers most of the viewport, if any. */
export function mainCanvas(): HTMLCanvasElement | null {
  let best: HTMLCanvasElement | null = null, area = 0;
  for (const c of document.querySelectorAll("canvas")) {
    const r = c.getBoundingClientRect();
    const a = Math.max(0, Math.min(r.right, innerWidth) - Math.max(r.left, 0)) * Math.max(0, Math.min(r.bottom, innerHeight) - Math.max(r.top, 0));
    if (a > area) (best = c), (area = a);
  }
  return best;
}

/** Frame times (ms) between virtual frames while the clock plays in real time. */
export function frameTimes(clock: VirtualClock) {
  let last = 0;
  let times: number[] = [];
  clock.onFrame.add(() => {
    const now = performance.now();
    if (clock.playing && last) times.push(now - last);
    last = clock.playing ? now : 0;
    if (times.length > 2048) times = times.slice(-1024);
  });
  return () => {
    const t = times;
    times = [];
    return t;
  };
}

const IGNORE = new Set(["HTML", "BODY", "HEAD", "SCRIPT", "STYLE"]);

function ownText(el: Element): string {
  let t = "";
  for (const n of el.childNodes) if (n.nodeType === Node.TEXT_NODE) t += n.textContent;
  return t.replace(/\s+/g, " ").trim();
}

function describe(el: Element, scene: string): PickItem {
  const r = el.getBoundingClientRect();
  const text = ownText(el) || (el as HTMLElement).innerText?.replace(/\s+/g, " ").trim() || "";
  const tag = el.tagName.toLowerCase();
  const name = `${tag}${el.id ? `#${el.id}` : ""}${el.classList.length ? `.${[...el.classList].slice(0, 2).join(".")}` : ""}`;
  return {
    kind: tag === "canvas" ? "mesh" : "text",
    label: text ? text.slice(0, 80) : name,
    box: { x: r.left, y: r.top, w: r.width, h: r.height },
    scene,
    text: text || undefined,
    data: { selector: name },
  };
}

/** What is drawn at a viewport point, topmost first. */
export function domPick(x: number, y: number, scene: string, root: ParentNode = document): PickItem[] {
  const els = (document.elementsFromPoint(x, y) ?? []).filter((e) => !IGNORE.has(e.tagName) && (root === document || (root as Node).contains(e)));
  return els.map((e) => describe(e, scene));
}

/** Visible elements with their own text, or canvases, whose box meets the rect. */
export function domPickRect(x: number, y: number, w: number, h: number, scene: string, root: ParentNode = document): PickItem[] {
  const out: PickItem[] = [];
  for (const el of root.querySelectorAll("*")) {
    if (IGNORE.has(el.tagName) || (el.tagName !== "CANVAS" && !ownText(el))) continue;
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height || r.right < x || r.left > x + w || r.bottom < y || r.top > y + h) continue;
    const s = getComputedStyle(el);
    if (s.visibility === "hidden" || s.display === "none" || Number(s.opacity) === 0) continue;
    out.push(describe(el, scene));
  }
  return out;
}

export const slug = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[^\w]+/g, "-").replace(/^-|-$/g, "").slice(0, 40);

/** Wait for a condition, polling on real time (the virtual clock may be paused). */
export function until<T>(clock: VirtualClock, fn: () => T | null | undefined | false, ms: number, every = 50): Promise<T | null> {
  const { setTimeout: later, now } = clock.real;
  const end = now() + ms;
  return new Promise((done) => {
    const tick = () => {
      let v: T | null | undefined | false = null;
      try {
        v = fn();
      } catch {}
      if (v) return done(v);
      if (now() > end) return done(null);
      later(tick, every);
    };
    tick();
  });
}
