import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { sdfDims, signedDistance, sizedSvg, squaredDistance, svgAspect } from "../src/parts/logo-sdf";
import { flight, shot, shotPosition } from "../src/parts/camera";
import { counterSlots, drum } from "../src/parts/counter";
import { jobStart, jobsStarted } from "../src/scenes/work-storm";
import { smoothSeries } from "../src/scenes/big-number";
import { catalog, create } from "../src/catalog";

describe("logoSdf sizing", () => {
  it("reads the aspect from viewBox, then width/height, else 1", () => {
    expect(svgAspect(`<svg viewBox="0 0 200 100"></svg>`)).toBe(2);
    expect(svgAspect(`<svg viewBox="10,10,50,100" width="9" height="9"></svg>`)).toBe(0.5);
    expect(svgAspect(`<svg width="300" height="150"></svg>`)).toBe(2);
    expect(svgAspect(`<svg></svg>`)).toBe(1);
  });
  it("pads the raster by the distance range on every side", () => {
    const d = sdfDims(2, 384, 0.25);
    expect(d).toEqual({ w: 768 + 192, h: 384 + 192, logoW: 768, logoH: 384, margin: 96 });
  });
  it("forces explicit pixel size and keeps a viewBox", () => {
    const s = sizedSvg(`<svg width="10" height="20"><path/></svg>`, 300, 150);
    expect(s).toMatch(/^<svg width="300" height="150" preserveAspectRatio="none" xmlns=.* viewBox="0 0 300 150"/);
    expect(s).not.toContain(`width="10"`);
  });
});

describe("distance transform", () => {
  it("is exact Euclidean distance to the nearest seed", () => {
    const w = 9, h = 7;
    const seed = new Array(w * h).fill(false);
    seed[3 * w + 4] = true;
    const d = squaredDistance(seed, w, h);
    expect(d[3 * w + 4]).toBe(0);
    expect(d[0]).toBe(16 + 9);
    expect(d[6 * w + 8]).toBe(16 + 9);
  });
  it("is negative inside, positive outside, zero-crossing at the edge", () => {
    const w = 21, h = 21, cov = new Array(w * h).fill(0);
    for (let y = 5; y < 16; y++) for (let x = 5; x < 16; x++) cov[y * w + x] = 1;
    const sd = signedDistance(cov, w, h);
    expect(sd[10 * w + 10]).toBeCloseTo(-5.5);
    expect(sd[10 * w + 0]).toBeCloseTo(4.5);
    expect(Math.sign(sd[10 * w + 5])).toBe(-1);
    expect(Math.sign(sd[10 * w + 4])).toBe(1);
  });
});

describe("flight", () => {
  const a = shot([0, 0, 0], 100, 0, 0.2), b = shot([5, 1, 0], 1, Math.PI * 1.9, 0.6);
  const fly = flight(a, b);
  const s = shot([0, 0, 0], 1);
  it("starts and ends exactly on the shots", () => {
    fly(0, s);
    expect(s.dist).toBeCloseTo(100);
    expect(s.target.distanceTo(a.target)).toBeCloseTo(0);
    fly(1, s);
    expect(s.dist).toBeCloseTo(1);
    expect(s.target.distanceTo(b.target)).toBeCloseTo(0);
    expect(s.pitch).toBeCloseTo(0.6);
  });
  it("takes yaw the short way round", () => {
    fly(1, s);
    expect(s.yaw).toBeCloseTo(-0.1 * Math.PI);
  });
  it("zooms at an even rate in log space with no velocity steps", () => {
    const n = 400, logs: number[] = [];
    for (let i = 0; i <= n; i++) logs.push(Math.log(fly(i / n, s).dist));
    for (let i = 1; i <= n; i++) expect(logs[i]).toBeLessThanOrEqual(logs[i - 1] + 1e-12);
    for (let i = 2; i <= n; i++) expect(Math.abs(logs[i] - 2 * logs[i - 1] + logs[i - 2])).toBeLessThan(0.002);
  });
  it("places the camera from a shot", () => {
    const p = shotPosition(shot([1, 2, 3], 2, 0, 0), new THREE.Vector3());
    expect(p.toArray()).toEqual([1, 2, 5]);
  });
});

describe("counter", () => {
  it("lays out digits with grouping and decimals", () => {
    expect(counterSlots(1284).kind.join("")).toBe("dgddd");
    expect(counterSlots(31.5, 1).kind.join("")).toBe("ddpd");
    expect(counterSlots(31.5, 1).power).toEqual([2, 1, 1, 0]);
  });
  it("rolls higher drums only around their carry", () => {
    expect(drum(1234.5, 0, 0)).toBe(1234.5);
    expect(drum(1234.5, 1, 0)).toBe(123);
    expect(drum(1239.5, 1, 0)).toBeGreaterThan(123);
    expect(drum(1240, 1, 0)).toBeCloseTo(124);
  });
});

describe("work storm timing", () => {
  it("jobsStarted inverts jobStart", () => {
    const n = 500;
    for (const i of [0, 1, 10, 250, 499]) expect(jobsStarted(jobStart(i, n, 2, 5), n, 2, 5)).toBeCloseTo(i + 1, 6);
    expect(jobsStarted(0, n, 2, 5)).toBe(0);
    expect(jobsStarted(99, n, 2, 5)).toBe(n);
  });
});

describe("sparkline", () => {
  it("resamples through the data, normalised", () => {
    const s = smoothSeries([0, 10, 5, 20], 31);
    expect(s).toHaveLength(31);
    expect(s[0]).toBeCloseTo(0);
    expect(s[30]).toBeCloseTo(1);
    expect(s[10]).toBeCloseTo(0.5);
  });
});

describe("catalog", () => {
  it("has unique ids, a description and tags for every entry", () => {
    const ids = catalog.map((m) => m.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const m of catalog) {
      expect(m.description.length, m.id).toBeGreaterThan(10);
      expect(m.tags.length, m.id).toBeGreaterThan(0);
    }
    for (const k of ["scene", "transition", "post", "part"]) expect(catalog.some((m) => m.kind === k), k).toBe(true);
  });
  it("creates scenes, transitions and post presets from data", () => {
    const sc = create("bigNumber", { id: "n", value: 5 }) as { id: string; beats: unknown[] };
    expect(sc.id).toBe("n");
    expect(sc.beats.length).toBe(2);
    expect((create("inkWipe") as { dur: number }).dur).toBeGreaterThan(0);
    expect((create("post.neon", { bloom: 2 }) as { bloom: number }).bloom).toBe(2);
    expect(() => create("GlassCard")).toThrow();
    expect(() => create("nope")).toThrow();
  });
});
