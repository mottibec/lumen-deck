// Pure helpers: sizes, beat and route math, frame statistics, contact-sheet layout.

export interface BeatInfo {
  dur: number;
  delay: number;
  /** Autoplay linger after the beat completes (engine default 3). */
  hold: number;
}

export interface SceneInfo {
  /** 1-based, as in routes. */
  index: number;
  id: string;
  title: string;
  beats: BeatInfo[];
  notes: string[];
  enter: { name: string; dur?: number; linked: boolean };
}

/** A position in the deck. `scene` is 0-based here; `beat` is 0-based. */
export interface Pos {
  scene: number;
  beat: number;
}

export const DEFAULT_HOLD = 3;

export function parseSize(s: string | undefined, fallback = "1280x720"): [number, number] {
  const m = /^(\d+)\s*[x×]\s*(\d+)$/i.exec((s ?? fallback).trim());
  if (!m) throw new Error(`bad size "${s}": use WxH, e.g. 1920x1080`);
  const w = Number(m[1]), h = Number(m[2]);
  if (w < 16 || h < 16 || w > 7680 || h > 4320) throw new Error(`size ${w}x${h} out of range`);
  return [w, h];
}

/** Seconds a beat runs before its hold (delay + dur). */
export const beatLen = (b: BeatInfo) => b.delay + Math.max(b.dur, 0);

/** A scene by id or 1-based index (number or numeric string). Returns 0-based, or -1. */
export function sceneIndex(ref: string | number, ids: readonly string[]): number {
  if (typeof ref === "number") return Number.isInteger(ref) && ref >= 1 && ref <= ids.length ? ref - 1 : -1;
  const i = ids.indexOf(ref);
  if (i >= 0) return i;
  const n = Number(ref);
  return Number.isInteger(n) && n >= 1 && n <= ids.length ? n - 1 : -1;
}

/**
 * `<scene>-<beat>` with a 1-based beat, like routes (`orbit-2`, `2-1`), or a bare scene (its
 * first or last beat). Scene ids may contain dashes, so a whole-id match wins.
 */
export function parseBeatRef(ref: string, scenes: readonly SceneInfo[], bare: "first" | "last" = "first"): Pos {
  const ids = scenes.map((s) => s.id);
  const s = ref.replace(/^#/, "").replace(/@.*$/, "").trim();
  let scene = ids.indexOf(s), beat = -1;
  if (scene < 0) {
    const m = /^(.*)-(\d+)$/.exec(s);
    if (m && sceneIndex(m[1], ids) >= 0) {
      scene = sceneIndex(m[1], ids);
      beat = Number(m[2]) - 1;
    } else scene = sceneIndex(s, ids);
  }
  if (scene < 0) throw new Error(`no scene "${ref}" (scenes: ${ids.join(", ")})`);
  const n = scenes[scene].beats.length;
  if (beat < 0) beat = bare === "first" ? 0 : n - 1;
  if (beat >= n) throw new Error(`${ids[scene]} has ${n} beat(s); "${ref}" asks for beat ${beat + 1}`);
  return { scene, beat };
}

export const route = (s: SceneInfo, beat: number, t?: number) => `#${s.id}-${beat + 1}${t !== undefined ? `@${+t.toFixed(3)}` : ""}`;

/** `n` evenly spaced times over [0, len], both ends included. */
export function sampleTimes(len: number, n: number): number[] {
  if (n <= 1) return [len];
  return Array.from({ length: n }, (_, i) => (len * i) / (n - 1));
}

/** A time on the scene's whole timeline (beats back to back, no holds) → beat and seconds of progress into it. */
export function sceneTimeToBeat(beats: readonly BeatInfo[], time: number): { beat: number; t: number } {
  let start = 0;
  for (let i = 0; i < beats.length; i++) {
    const len = beatLen(beats[i]);
    if (time < start + len || i === beats.length - 1) return { beat: i, t: Math.min(Math.max(0, time - start - beats[i].delay), beats[i].dur) };
    start += len;
  }
  return { beat: 0, t: 0 };
}

/** Beats from `from` to `to` inclusive, in deck order. */
export function beatsBetween(scenes: readonly SceneInfo[], from: Pos, to: Pos): Pos[] {
  const out: Pos[] = [];
  for (let s = from.scene; s <= to.scene; s++)
    for (let b = s === from.scene ? from.beat : 0; b < (s === to.scene ? to.beat + 1 : scenes[s].beats.length); b++) out.push({ scene: s, beat: b });
  return out;
}

/** Seconds an autoplayed export from `from` to `to` takes: beats with holds, plus transitions (estimated where unknown). */
export function playLength(scenes: readonly SceneInfo[], from: Pos, to: Pos, transitionDur = 1): number {
  let secs = 0;
  for (const p of beatsBetween(scenes, from, to)) {
    const b = scenes[p.scene].beats[p.beat];
    secs += beatLen(b) + b.hold;
    if (p.beat === 0 && p.scene > from.scene) secs += scenes[p.scene].enter.dur ?? transitionDur;
  }
  return secs;
}

export function percentile(sorted: readonly number[], q: number): number {
  if (!sorted.length) return NaN;
  const i = (sorted.length - 1) * Math.min(1, Math.max(0, q));
  const lo = Math.floor(i), hi = Math.ceil(i);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (i - lo);
}

export interface FrameStats {
  frames: number;
  mean: number;
  median: number;
  p95: number;
  p99: number;
  max: number;
  fps: number;
  /** Frames longer than 1.5× the median (each one is at least one missed vsync). */
  hitches: number;
  /** Frames that missed a `budget`-ms vsync (over 1.25× it, absorbing timer jitter), when one is given. */
  overBudget?: number;
}

export function frameStats(dts: readonly number[], budget?: number): FrameStats {
  const s = [...dts].sort((a, b) => a - b);
  const median = percentile(s, 0.5);
  const sum = s.reduce((a, b) => a + b, 0);
  const stats: FrameStats = {
    frames: s.length,
    mean: s.length ? sum / s.length : NaN,
    median,
    p95: percentile(s, 0.95),
    p99: percentile(s, 0.99),
    max: s.length ? s[s.length - 1] : NaN,
    fps: sum > 0 ? (1000 * s.length) / sum : 0,
    hitches: s.filter((x) => x > median * 1.5).length,
  };
  if (budget !== undefined) stats.overBudget = s.filter((x) => x > budget * 1.25).length;
  return stats;
}

export interface SheetLayout {
  cols: number;
  rows: number;
  width: number;
  height: number;
  cells: { x: number; y: number; w: number; h: number; labelY: number }[];
}

/** A grid of `n` cells of `cellW`×`cellH`, each with a label band underneath. */
export function sheetLayout(n: number, cellW: number, cellH: number, opts: { cols?: number; gap?: number; label?: number } = {}): SheetLayout {
  const cols = Math.max(1, Math.min(n, opts.cols ?? Math.ceil(Math.sqrt(n * (cellH / cellW) * (16 / 9)))));
  const rows = Math.max(1, Math.ceil(n / cols));
  const gap = opts.gap ?? 12, label = opts.label ?? 28;
  const cells = Array.from({ length: n }, (_, i) => {
    const x = gap + (i % cols) * (cellW + gap);
    const y = gap + Math.floor(i / cols) * (cellH + label + gap);
    return { x, y, w: cellW, h: cellH, labelY: y + cellH + label * 0.72 };
  });
  return { cols, rows, width: gap + cols * (cellW + gap), height: gap + rows * (cellH + label + gap), cells };
}
