import { describe, expect, it } from "vitest";
import { beatsBetween, frameStats, parseBeatRef, parseSize, percentile, playLength, route, sampleTimes, sceneIndex, sceneTimeToBeat, sheetLayout, type SceneInfo } from "../src/math.ts";
import { diff, encodePng, parseRect, type Image } from "../src/png.ts";

const scene = (id: string, beats: [number, number?, number?][], enter: SceneInfo["enter"] = { name: "fade", linked: false }, index = 1): SceneInfo => ({
  index,
  id,
  title: id,
  beats: beats.map(([dur, delay = 0, hold = 3]) => ({ dur, delay, hold })),
  notes: beats.map(() => ""),
  enter,
});
const deck = [scene("intro", [[2, 0.5], [1], [1, 0, 4]]), scene("two-part", [[3], [2]], { name: "push", dur: 1.2, linked: true }, 2), scene("end", [[1]], { name: "fade", linked: false }, 3)];

describe("sizes and routes", () => {
  it("parses sizes", () => {
    expect(parseSize("1920x1080")).toEqual([1920, 1080]);
    expect(parseSize(undefined)).toEqual([1280, 720]);
    expect(parseSize("390×844")).toEqual([390, 844]);
    expect(() => parseSize("big")).toThrow();
  });
  it("resolves scenes by id or 1-based index", () => {
    const ids = deck.map((s) => s.id);
    expect(sceneIndex("two-part", ids)).toBe(1);
    expect(sceneIndex(3, ids)).toBe(2);
    expect(sceneIndex("1", ids)).toBe(0);
    expect(sceneIndex(0, ids)).toBe(-1);
    expect(sceneIndex("nope", ids)).toBe(-1);
  });
  it("parses scene-beat refs with dashed ids", () => {
    expect(parseBeatRef("intro-2", deck)).toEqual({ scene: 0, beat: 1 });
    expect(parseBeatRef("two-part", deck)).toEqual({ scene: 1, beat: 0 });
    expect(parseBeatRef("two-part", deck, "last")).toEqual({ scene: 1, beat: 1 });
    expect(parseBeatRef("two-part-2", deck)).toEqual({ scene: 1, beat: 1 });
    expect(parseBeatRef("#3-1@2", deck)).toEqual({ scene: 2, beat: 0 });
    expect(() => parseBeatRef("intro-9", deck)).toThrow(/3 beat/);
    expect(() => parseBeatRef("missing", deck)).toThrow(/no scene/);
  });
  it("formats routes like the engine", () => {
    expect(route(deck[1], 1)).toBe("#two-part-2");
    expect(route(deck[0], 0, 1.23456)).toBe("#intro-1@1.235");
  });
});

describe("beat math", () => {
  it("samples evenly with both ends", () => {
    expect(sampleTimes(2, 5)).toEqual([0, 0.5, 1, 1.5, 2]);
    expect(sampleTimes(2, 1)).toEqual([2]);
  });
  it("maps scene time to beat progress, skipping delays", () => {
    expect(sceneTimeToBeat(deck[0].beats, 0)).toEqual({ beat: 0, t: 0 });
    expect(sceneTimeToBeat(deck[0].beats, 1.5)).toEqual({ beat: 0, t: 1 });
    expect(sceneTimeToBeat(deck[0].beats, 2.5)).toEqual({ beat: 1, t: 0 });
    expect(sceneTimeToBeat(deck[0].beats, 99)).toEqual({ beat: 2, t: 1 });
  });
  it("lists beats across scenes", () => {
    expect(beatsBetween(deck, { scene: 0, beat: 2 }, { scene: 1, beat: 0 })).toEqual([{ scene: 0, beat: 2 }, { scene: 1, beat: 0 }]);
    expect(beatsBetween(deck, { scene: 0, beat: 0 }, { scene: 2, beat: 0 })).toHaveLength(6);
  });
  it("estimates play length with holds and transitions", () => {
    // intro: (2.5+3)+(1+3)+(1+4) = 14.5; two-part: 1.2 + (3+3)+(2+3) = 12.2
    expect(playLength(deck, { scene: 0, beat: 0 }, { scene: 1, beat: 1 })).toBeCloseTo(26.7);
    expect(playLength(deck, { scene: 2, beat: 0 }, { scene: 2, beat: 0 })).toBe(4);
  });
});

describe("frame stats", () => {
  it("interpolates percentiles", () => {
    expect(percentile([1, 2, 3, 4], 0.5)).toBe(2.5);
    expect(percentile([5], 0.99)).toBe(5);
    expect(percentile([], 0.5)).toBeNaN();
  });
  it("counts hitches against the median and the budget", () => {
    const s = frameStats([16.7, 16.6, 16.8, 16.7, 33.4, 16.7, 50], 20);
    expect(s.frames).toBe(7);
    expect(s.median).toBeCloseTo(16.7);
    expect(s.hitches).toBe(2);
    expect(s.overBudget).toBe(2);
    expect(s.max).toBe(50);
  });
});

describe("sheet layout", () => {
  it("lays out a grid with label bands", () => {
    const l = sheetLayout(6, 480, 270, { gap: 10, label: 20 });
    expect([l.cols, l.rows]).toEqual([3, 2]);
    expect(l.width).toBe(10 + 3 * 490);
    expect(l.height).toBe(10 + 2 * (270 + 20 + 10));
    expect(l.cells[4]).toMatchObject({ x: 500, y: 310 });
  });
  it("respects explicit columns and small counts", () => {
    expect(sheetLayout(5, 100, 100, { cols: 5 }).rows).toBe(1);
    expect(sheetLayout(1, 100, 56).cols).toBe(1);
  });
});

describe("diff", () => {
  const img = (w: number, h: number, f: (x: number, y: number) => number): Image => {
    const data = new Uint8Array(w * h * 4);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) data.set([f(x, y), f(x, y), f(x, y), 255], (y * w + x) * 4);
    return { width: w, height: h, data };
  };
  it("is zero for identical images, through PNG encoding", () => {
    const a = encodePng(img(8, 8, (x) => x * 10));
    expect(diff(a, a)).toMatchObject({ mean: 0, max: 0, changed: 0 });
  });
  it("measures mean, max and changed fraction, within a rect", () => {
    const a = img(4, 4, () => 0), b = img(4, 4, (x, y) => (x < 2 && y < 2 ? 100 : 0));
    const all = diff(a, b);
    expect(all.max).toBe(100);
    expect(all.mean).toBeCloseTo(25);
    expect(all.changed).toBeCloseTo(0.25);
    expect(diff(a, b, parseRect("2,2,2,2")).max).toBe(0);
    expect(diff(a, b, { x: 0, y: 0, w: 100, h: 1 }).rect).toEqual({ x: 0, y: 0, w: 4, h: 1 });
  });
  it("refuses different sizes", () => {
    expect(() => diff(img(2, 2, () => 0), img(3, 2, () => 0))).toThrow(/sizes differ/);
  });
});
