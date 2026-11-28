// The studio's link to the dev server: reports its state (GET /__studio/api/state reads it),
// takes `go` commands relayed from POST /__studio/api/go, and hears about HMR updates. Also
// keeps the studio's URL hash in sync so a link reopens the same frame.
import { locate, timeOf, timeOfTransition } from "./model";
import type { Studio } from "./studio";
import { PRESETS } from "./view";

export interface GoCommand {
  seq?: number;
  /** Scene id or 0-based index. */
  scene?: string | number;
  beat?: number;
  t?: number;
  /** Absolute studio time, seconds. */
  T?: number;
  /** Show the transition into scene `to` at progress p (0..1). */
  transition?: { to: string | number; p: number };
  /** Viewport preset id (hd, laptop, projector, phone, ultrawide). */
  view?: string;
  /** Multi-view preset ids, or false to turn multi-view off. */
  multi?: string[] | false;
  play?: boolean;
}

export interface Hooks {
  setView(id: string): void;
  setMulti(ids: string[] | false): void;
}

export function studioState(s: Studio) {
  const L = s.L, cfg = s.config;
  if (!L || !cfg) return { ready: false };
  const p = locate(L, s.T);
  const { scene, beat } = s.current;
  const b = L.scenes[scene].beats[beat];
  const v = s.primary?.preset;
  return {
    ready: true,
    title: cfg.title,
    scene,
    sceneId: cfg.scenes[scene].id,
    sceneTitle: cfg.scenes[scene].title,
    beat,
    beats: cfg.scenes[scene].beats.length,
    t: p.kind === "beat" ? +p.t.toFixed(4) : 0,
    T: +s.T.toFixed(4),
    total: +L.total.toFixed(4),
    transition: p.kind === "transition" ? { to: p.to, toId: cfg.scenes[p.to].id, p: +p.p.toFixed(4) } : null,
    inHold: p.kind === "beat" && s.T > b.start + b.delay + b.dur,
    playing: s.playing,
    rate: s.rate,
    loop: s.loop,
    view: v ? { preset: v.id, w: v.w, h: v.h } : null,
    multi: s.multiOn ? s.views.map((x) => x.preset.id) : null,
    url: location.origin + location.pathname + formatHash(s),
  };
}

const sceneIndex = (s: Studio, x: string | number | undefined) => {
  if (x === undefined) return -1;
  if (typeof x === "number") return x;
  const i = s.config!.scenes.findIndex((sc) => sc.id === x);
  return i >= 0 ? i : Number.isInteger(Number(x)) ? Number(x) : -1;
};

/** Returns an error message when the command can't be applied. */
export function applyGo(s: Studio, hooks: Hooks, cmd: GoCommand): string | null {
  const L = s.L;
  if (!L) return "the deck is not ready";
  if (cmd.view) hooks.setView(cmd.view);
  if (cmd.multi !== undefined) hooks.setMulti(cmd.multi);
  let T: number | null = null;
  if (typeof cmd.T === "number") T = cmd.T;
  else if (cmd.transition) {
    const to = sceneIndex(s, cmd.transition.to);
    if (to < 1 || to >= L.scenes.length) return `no transition into scene ${JSON.stringify(cmd.transition.to)}`;
    T = timeOfTransition(L, to, cmd.transition.p);
  } else if (cmd.scene !== undefined) {
    const i = sceneIndex(s, cmd.scene);
    if (i < 0 || i >= L.scenes.length) return `no scene ${JSON.stringify(cmd.scene)}`;
    T = timeOf(L, i, cmd.beat ?? 0, cmd.t ?? 0);
  }
  if (T !== null) s.seek(T);
  if (cmd.play === true) s.play(1);
  else if (cmd.play === false) s.pause();
  return null;
}

/** `#<scene>-<beat 1-based>@<t>` or `#~<scene>@<p>` for a transition, then `&view=…&multi=…`. */
export function formatHash(s: Studio): string {
  const L = s.L, cfg = s.config;
  if (!L || !cfg) return location.hash;
  const p = locate(L, s.T);
  let route: string;
  if (p.kind === "transition") route = `~${cfg.scenes[p.to].id}@${+p.p.toFixed(3)}`;
  else {
    const b = L.scenes[p.scene].beats[p.beat];
    route = `${cfg.scenes[p.scene].id}-${p.beat + 1}@${+Math.max(0, s.T - b.start - b.delay).toFixed(3)}`;
  }
  const parts = [route, `view=${s.presetId}`];
  if (s.multiOn) parts.push(`multi=${s.multi.join(",")}`);
  if ((s.env.decks?.length ?? 1) > 1) parts.push(`deck=${s.deckId}`);
  return `#${parts.join("&")}`;
}

export interface HashState {
  route?: { scene: string; beat: number; t: number; transition: boolean };
  view?: string;
  multi?: string[];
}

export function parseHash(hash: string): HashState {
  const out: HashState = {};
  const parts = decodeURIComponent(hash.replace(/^#/, "")).split("&").filter(Boolean);
  for (const part of parts) {
    const eq = part.indexOf("=");
    if (eq > 0) {
      const k = part.slice(0, eq), v = part.slice(eq + 1);
      if (k === "view" && PRESETS.some((p) => p.id === v)) out.view = v;
      if (k === "multi") out.multi = v.split(",").filter((x) => PRESETS.some((p) => p.id === x)).slice(0, 4);
      continue;
    }
    const m = /^(~?)(.+?)(?:-(\d+))?(?:@([\d.]+))?$/.exec(part);
    if (m) out.route = { transition: m[1] === "~", scene: m[2], beat: m[3] ? Number(m[3]) - 1 : 0, t: m[4] ? Number(m[4]) : 0 };
  }
  return out;
}

export function routeTime(s: Studio, r: NonNullable<HashState["route"]>): number | null {
  const L = s.L;
  if (!L) return null;
  const i = sceneIndex(s, r.scene);
  if (i < 0 || i >= L.scenes.length) return null;
  return r.transition ? timeOfTransition(L, i, r.t) : timeOf(L, i, r.beat, r.t);
}

export function connect(s: Studio, hooks: Hooks, onPins: () => void, onMessage: (msg: { type: string }) => void = () => {}) {
  const api = `${s.env.path}/api`;
  let pending = false, last = "";
  const report = (ack?: number, error?: string | null) => {
    const state = studioState(s);
    const body = JSON.stringify({ state, ack, error: error ?? undefined });
    if (ack === undefined && body === last) return;
    last = body;
    void fetch(`${api}/state`, { method: "POST", headers: { "content-type": "application/json" }, body }).catch(() => {});
  };
  const soon = () => {
    if (pending) return;
    pending = true;
    setTimeout(() => {
      pending = false;
      report();
    }, 150);
  };
  for (const ev of ["time", "pos", "play", "views", "layout"] as const) s.on(ev, soon);

  const es = new EventSource(`${api}/events`);
  es.onopen = () => report(undefined);
  es.onmessage = (e) => {
    const msg = JSON.parse(e.data) as { type: string } & GoCommand;
    if (msg.type === "go") {
      const error = applyGo(s, hooks, msg);
      // Let the decks take the new position before answering.
      requestAnimationFrame(() => requestAnimationFrame(() => report(msg.seq, error)));
    } else if (msg.type === "hmr") setTimeout(() => s.thumbs.invalidate(), 600);
    else if (msg.type === "pins") onPins();
    else onMessage(msg);
  };
  return es;
}
