import { describe, expect, it } from "vitest";
import { advance, beatTime, createTimeline, DEFAULT_HOLD, due, seek, setBeat } from "../src/timeline";
import { mulberry32 } from "../src/math";
import { fpsOf, intervalFor, QualityController } from "../src/quality";

/** rAF deltas around `base` ms with ±1.2 ms of timer jitter. */
const jitter = (base: number, n: number, seed = 3) => {
  const r = mulberry32(seed);
  return Array.from({ length: n }, () => base + (r() - 0.5) * 2.4);
};

const beats = [{ dur: 2, delay: 0.2 }, { dur: 1.6 }, { dur: 1.4, hold: 4 }];

describe("position and autoplay timing", () => {
  it("reports seconds into the beat after its delay, through the hold", () => {
    const tl = createTimeline(beats);
    advance(tl, 0.1);
    expect(beatTime(tl)).toBe(0);
    advance(tl, 0.6);
    expect(beatTime(tl)).toBeCloseTo(0.5, 9);
    advance(tl, 2);
    expect(beatTime(tl)).toBeCloseTo(2.5, 9);
  });

  it("is due after delay + dur + hold (default hold 3), not before", () => {
    const tl = createTimeline(beats);
    const dt = 1 / 60;
    let steps = 0;
    while (!due(tl)) {
      advance(tl, dt);
      steps++;
    }
    expect(steps).toBe(Math.round((0.2 + 2 + DEFAULT_HOLD) * 60));
    setBeat(tl, 2);
    advance(tl, 1.4 + 3.9);
    expect(due(tl)).toBe(false);
    advance(tl, 0.1);
    expect(due(tl)).toBe(true);
  });

  it("an autoplayed run moves beats on exactly at their boundaries", () => {
    const tl = createTimeline(beats);
    const dt = 1 / 60, changes: number[] = [];
    for (let i = 1; i < 60 * 20 && !(tl.beat === 2 && due(tl)); i++) {
      if (due(tl)) {
        setBeat(tl, tl.beat + 1);
        changes.push(i);
      }
      advance(tl, dt);
    }
    // The step that finds a beat due advances first, then plays dt of the next one.
    expect(changes).toEqual([Math.round(5.2 * 60) + 1, Math.round(9.8 * 60) + 1]);
  });
});

describe("determinism rule: shader time is the scene clock", () => {
  it("a seek sets the clock the same however the scene was played before", () => {
    const fresh = createTimeline(beats);
    seek(fresh, 1, 0.7);
    const played = createTimeline(beats);
    const rnd = mulberry32(1);
    for (let i = 0; i < 400; i++) {
      advance(played, rnd() / 30);
      if (i === 150) setBeat(played, 2);
    }
    seek(played, 1, 0.7);
    expect(played.t).toBe(fresh.t);
    expect(played.t).toBeCloseTo(0.2 + 2 + 0.7, 12);
    expect([...played.tau]).toEqual([...fresh.tau]);
    expect(played.p).toEqual(fresh.p);
  });
});

describe("refresh measurement and adaptive quality", () => {

  it("finds 120 Hz under timer jitter (the minimum or a low percentile would say 144)", () => {
    expect(Math.round(1000 / intervalFor(fpsOf(jitter(8.333, 120))))).toBe(120);
  });

  it("finds each standard rate from a full-speed frame count", () => {
    for (const hz of [60, 90, 120, 144, 165, 240]) expect(Math.round(1000 / intervalFor(fpsOf(jitter(1000 / hz, 200, hz))))).toBe(hz);
  });

  it("steps quality down when every other frame misses vsync, though the median looks fine", () => {
    const qc = new QualityController();
    qc.vsync = 1000 / 120;
    let changed = false;
    // Alternating 8.3 / 16.7 ms: median ≈ 8.3–12.5, but half the frames miss.
    for (let i = 0; i < 70 && !changed; i++) changed = qc.sample(i % 2 ? 16.67 : 8.33);
    expect(changed).toBe(true);
    expect(qc.q).toBeLessThan(1);
  });

  it("keeps 120 Hz steady frames at full quality and never re-measures them as 144 Hz", () => {
    const qc = new QualityController();
    qc.vsync = 1000 / 120;
    for (const d of jitter(8.333, 1200, 9)) expect(qc.sample(d)).toBe(false);
    expect(qc.q).toBe(1);
    expect(qc.hz).toBe(120);
  });
});

describe("refresh measured from noisy rAF", () => {
  it("does not raise 120 Hz to 144 Hz on a burst of catch-up frames after a stall", () => {
    const qc = new QualityController();
    qc.vsync = 1000 / 120;
    for (const d of [65, ...Array.from({ length: 133 }, () => 1000 / 133)]) qc.sample(d);
    expect(qc.hz).toBe(120);
  });

  it("raises 60 Hz (the fallback) to 120 Hz once frames keep coming faster", () => {
    const qc = new QualityController();
    for (const d of jitter(8.333, 360, 5)) qc.sample(d);
    expect(qc.hz).toBe(120);
  });
});
