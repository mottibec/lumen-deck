import { describe, expect, it } from "vitest";
import { advance, at, CATCH_UP, createTimeline, fill, k, REWIND, seek, setBeat } from "../src/timeline";
import { ease } from "../src/ease";

const beats = [{ dur: 2 }, { dur: 1, delay: 0.5 }, { dur: 4 }];
const run = (tl: ReturnType<typeof createTimeline>, secs: number, step = 1 / 120) => {
  for (let t = 0; t < secs - 1e-9; t += step) advance(tl, step);
};

describe("timeline", () => {
  it("advances the current beat in real time and leaves later beats at 0", () => {
    const tl = createTimeline(beats);
    run(tl, 1);
    expect(tl.p[0]).toBeCloseTo(0.5, 5);
    expect(tl.p[1]).toBe(0);
    expect(tl.t).toBeCloseTo(1, 5);
  });

  it("waits for the beat's delay", () => {
    const tl = createTimeline(beats);
    setBeat(tl, 1);
    run(tl, 0.5);
    expect(tl.p[1]).toBeCloseTo(0, 5);
    run(tl, 0.25);
    expect(tl.p[1]).toBeCloseTo(0.25, 5);
  });

  it("catches up skipped beats at 3x", () => {
    const tl = createTimeline(beats);
    setBeat(tl, 1);
    run(tl, 0.25);
    expect(tl.p[0]).toBeCloseTo((0.25 * CATCH_UP) / 2, 5);
    run(tl, 1);
    expect(tl.p[0]).toBe(1);
  });

  it("rewinds later beats at 2.4x when going back", () => {
    const tl = createTimeline(beats);
    seek(tl, 2, 4);
    setBeat(tl, 1);
    run(tl, 0.5);
    expect(tl.p[2]).toBeCloseTo((4 - 0.5 * REWIND) / 4, 5);
    expect(tl.p[1]).toBe(1);
  });

  it("seeks exactly", () => {
    const tl = createTimeline(beats);
    seek(tl, 1, 0.25);
    expect(tl.p).toEqual([1, 0.25, 0]);
    expect(tl.beat).toBe(1);
    expect(tl.t).toBeCloseTo(2 + 0.5 + 0.25, 9);
    expect(at(tl, 1)).toBeCloseTo(0.25, 9);
    fill(tl);
    expect(tl.p).toEqual([1, 1, 1]);
    expect(tl.beat).toBe(2);
  });

  it("tracks time held after a beat completes", () => {
    const tl = createTimeline([{ dur: 1 }]);
    run(tl, 1.5);
    expect(tl.over).toBeCloseTo(0.5, 5);
  });
});

describe("k()", () => {
  it("is an eased window over seconds of a beat", () => {
    const tl = createTimeline([{ dur: 4 }]);
    seek(tl, 0, 1);
    expect(k(tl, 0, 1, 3)).toBe(0);
    seek(tl, 0, 2);
    expect(k(tl, 0, 1, 3)).toBeCloseTo(0.5, 9);
    expect(k(tl, 0, 1, 3, ease.linear)).toBeCloseTo(0.5, 9);
    seek(tl, 0, 1.5);
    expect(k(tl, 0, 1, 3)).toBeCloseTo(ease.inOutCubic(0.25), 9);
    expect(k(tl, 0, 1, 3, ease.linear)).toBeCloseTo(0.25, 9);
    seek(tl, 0, 4);
    expect(k(tl, 0, 1, 3)).toBe(1);
  });

  it("is 0 for beats not reached and handles empty windows", () => {
    const tl = createTimeline(beats);
    expect(k(tl, 2, 0, 1)).toBe(0);
    expect(k(tl, 0, 1, 1)).toBe(0);
    seek(tl, 1, 0);
    expect(k(tl, 0, 1, 1)).toBe(1);
  });
});
