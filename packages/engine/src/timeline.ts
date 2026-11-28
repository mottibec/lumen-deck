// Beat progress for one scene. Each beat keeps its own clock `tau` (seconds, including its
// delay); progress is derived from it. The current beat plays in real time, earlier beats that
// were skipped catch up quickly, later beats rewind, so moving back and forth never snaps.
import type { Beat, Ease } from "./types";
import { clamp } from "./math";
import { ease as E } from "./ease";

export const CATCH_UP = 3;
export const REWIND = 2.4;
/** Autoplay linger after a beat completes, when the beat sets no `hold`. */
export const DEFAULT_HOLD = 3;

export interface Timeline {
  readonly beats: readonly Beat[];
  beat: number;
  /** Seconds into each beat, including its delay, capped at delay + dur. */
  readonly tau: Float64Array;
  /** Progress of each beat 0..1 (kept in sync with tau). */
  readonly p: number[];
  /** Seconds the current beat has been complete (for autoplay holds). */
  over: number;
  /** Seconds since the scene was entered. */
  t: number;
}

const len = (b: Beat) => (b.delay ?? 0) + Math.max(b.dur, 1e-6);

export function createTimeline(beats: readonly Beat[]): Timeline {
  return { beats, beat: 0, tau: new Float64Array(beats.length), p: beats.map(() => 0), over: 0, t: 0 };
}

export function progressOf(b: Beat, tau: number): number {
  return clamp((tau - (b.delay ?? 0)) / Math.max(b.dur, 1e-6));
}

function sync(tl: Timeline, i: number) {
  tl.p[i] = progressOf(tl.beats[i], tl.tau[i]);
}

export function advance(tl: Timeline, dt: number): void {
  tl.t += dt;
  const { beats, tau } = tl;
  for (let i = 0; i < beats.length; i++) {
    const b = beats[i], end = len(b), delay = b.delay ?? 0;
    if (i < tl.beat) {
      if (tau[i] < end) tau[i] = Math.min(end, Math.max(tau[i], delay) + dt * CATCH_UP);
    } else if (i > tl.beat) {
      if (tau[i] > 0) tau[i] = tau[i] - dt * REWIND <= delay ? 0 : tau[i] - dt * REWIND;
    } else {
      const next = tau[i] + dt;
      if (next >= end) {
        tl.over += next - end;
        tau[i] = end;
      } else tau[i] = next;
    }
    sync(tl, i);
  }
}

/** Move to `beat` without touching progress: the catch-up / rewind rates take it from there. */
export function setBeat(tl: Timeline, beat: number): void {
  tl.beat = clamp(Math.round(beat), 0, tl.beats.length - 1);
  tl.over = 0;
}

/** Exact state: earlier beats complete, `beat` at `t` seconds of progress, later beats at 0. */
export function seek(tl: Timeline, beat: number, t = 0): void {
  setBeat(tl, beat);
  let sceneT = 0;
  for (let i = 0; i < tl.beats.length; i++) {
    const b = tl.beats[i];
    if (i < tl.beat) {
      tl.tau[i] = len(b);
      sceneT += len(b);
    } else if (i === tl.beat) {
      tl.tau[i] = Math.min(len(b), (b.delay ?? 0) + Math.max(0, t));
      sceneT += tl.tau[i];
    } else tl.tau[i] = 0;
    sync(tl, i);
  }
  tl.t = sceneT;
}

/** All beats complete, sitting on the last (how a scene looks when you come back to it). */
export function fill(tl: Timeline): void {
  seek(tl, tl.beats.length - 1, Infinity);
}

/** Seconds into `beat` (p × dur), 0 before it starts. */
export function at(tl: Timeline, beat: number): number {
  const b = tl.beats[beat];
  return b ? tl.p[beat] * b.dur : 0;
}

/** Eased 0..1 over seconds [t0, t1] of `beat`. */
export function k(tl: Timeline, beat: number, t0: number, t1: number, e: Ease = E.inOutCubic): number {
  const x = at(tl, beat);
  if (t1 <= t0) return x >= t1 ? 1 : 0;
  return e(clamp((x - t0) / (t1 - t0)));
}

export function beatDone(tl: Timeline): boolean {
  return tl.p[tl.beat] >= 1;
}

/** Seconds into the current beat after its delay (0 during it), counting on through the hold. */
export function beatTime(tl: Timeline): number {
  const b = tl.beats[tl.beat];
  return Math.max(0, tl.tau[tl.beat] - (b.delay ?? 0)) + tl.over;
}

/** Autoplay moves on: the current beat is complete and its hold has passed. */
export function due(tl: Timeline): boolean {
  return beatDone(tl) && tl.over >= (tl.beats[tl.beat].hold ?? DEFAULT_HOLD) - 1e-9;
}
