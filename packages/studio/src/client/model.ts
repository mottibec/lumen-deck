// The deck laid out on one time axis, as autoplay would play it: each beat takes delay + dur and
// then lingers for its hold; a transition follows the last beat of a scene. Linked transitions
// run while the incoming scene already plays, so the scene starts where the transition starts.
import type { DeckConfig, Scene, TransitionSpec } from "@lumen-deck/engine";

export interface BeatSpan {
  scene: number;
  beat: number;
  start: number;
  delay: number;
  dur: number;
  hold: number;
  /** start + delay + dur + hold. */
  end: number;
}

export interface SceneSpan {
  index: number;
  id: string;
  title: string;
  start: number;
  end: number;
  beats: BeatSpan[];
  /** The drawn block: from the incoming transition's start to the outgoing one's end. */
  blockStart: number;
  blockEnd: number;
}

export interface TransitionSpan {
  /** Index of the incoming scene. */
  to: number;
  name: string;
  linked: boolean;
  start: number;
  end: number;
}

export interface Layout {
  scenes: SceneSpan[];
  transitions: TransitionSpan[];
  total: number;
}

export type Pos =
  | { kind: "beat"; scene: number; beat: number; /** Seconds of progress (after the delay), 0..dur. */ t: number }
  | { kind: "transition"; to: number; p: number };

export const DEFAULT_HOLD = 3;

/** What the deck says about its transitions (`deck.transitionOf`, when the deck has it). */
export type TransitionSource = ((scene: number) => TransitionSpec | null) | undefined;

/** Fallback when the deck can't say: the config's overrides, else a 0.8 s fade (the engine's default). */
const DEFAULT_TRANSITION = { dur: 0.8, linked: false };

export function transitionOf(scene: Scene, config: DeckConfig, index?: number, fromDeck?: TransitionSource): TransitionSpec {
  const own = index !== undefined ? fromDeck?.(index) : null;
  if (own) return own;
  const spec = scene.enterWith ?? "fade";
  const name = typeof spec === "string" ? spec : spec.name;
  const def = config.transitions?.[name] ?? DEFAULT_TRANSITION;
  return { name, dur: (typeof spec === "object" && spec.dur) || def.dur, linked: !!def.linked };
}

export function layout(config: DeckConfig, fromDeck?: TransitionSource): Layout {
  const scenes: SceneSpan[] = [];
  const transitions: TransitionSpan[] = [];
  let at = 0;
  config.scenes.forEach((s, index) => {
    if (index > 0) {
      const tr = transitionOf(s, config, index, fromDeck);
      transitions.push({ to: index, name: tr.name, linked: tr.linked, start: at, end: at + tr.dur });
      if (!tr.linked) at += tr.dur;
    }
    const start = at;
    const beats = s.beats.map((b, beat) => {
      const span: BeatSpan = { scene: index, beat, start: at, delay: b.delay ?? 0, dur: b.dur, hold: b.hold ?? DEFAULT_HOLD, end: 0 };
      at += span.delay + span.dur + span.hold;
      span.end = at;
      return span;
    });
    scenes.push({ index, id: s.id, title: s.title, start, end: at, beats, blockStart: start, blockEnd: at });
  });
  for (const tr of transitions) {
    scenes[tr.to].blockStart = tr.start;
    scenes[tr.to - 1].blockEnd = tr.end;
  }
  // A linked transition can outlast the incoming scene's content; keep the axis long enough.
  const total = Math.max(at, ...transitions.map((t) => t.end));
  return { scenes, transitions, total };
}

export function locate(L: Layout, T: number): Pos {
  const time = Math.min(Math.max(0, T), L.total);
  for (const tr of L.transitions) if (time >= tr.start && time < tr.end) return { kind: "transition", to: tr.to, p: (time - tr.start) / (tr.end - tr.start) };
  let sc = L.scenes[0];
  for (const s of L.scenes) if (time >= s.start) sc = s;
  let b = sc.beats[0];
  for (const x of sc.beats) if (time >= x.start) b = x;
  return { kind: "beat", scene: sc.index, beat: b.beat, t: Math.min(Math.max(0, time - b.start - b.delay), b.dur) };
}

/** Time on the axis of (scene, beat, t); t past the beat's duration lands in its hold. */
export function timeOf(L: Layout, scene: number, beat: number, t = 0): number {
  const s = L.scenes[Math.min(Math.max(0, scene), L.scenes.length - 1)];
  const b = s.beats[Math.min(Math.max(0, beat), s.beats.length - 1)];
  return b.start + b.delay + Math.min(Math.max(0, t), b.dur + b.hold);
}

export function timeOfTransition(L: Layout, to: number, p: number): number {
  const tr = L.transitions.find((x) => x.to === to);
  return tr ? tr.start + (tr.end - tr.start) * Math.min(Math.max(0, p), 0.999) : 0;
}

export const posKey = (p: Pos) => (p.kind === "beat" ? `b${p.scene}.${p.beat}` : `t${p.to}`);

export function beatAt(L: Layout, T: number): BeatSpan {
  const p = locate(L, T);
  if (p.kind === "beat") return L.scenes[p.scene].beats[p.beat];
  return L.scenes[p.to].beats[0];
}

/** Starts of every beat (after its delay), for ←/→. */
export function beatStarts(L: Layout): number[] {
  return L.scenes.flatMap((s) => s.beats.map((b) => b.start));
}
