import { describe, expect, it } from "vitest";
import { ease } from "../src/ease";
import { clamp, lerp, mulberry32, remap, smoothstep } from "../src/math";
import { fitDesign } from "../src/fit";
import { QualityController } from "../src/quality";

describe("ease", () => {
  it("maps 0→0 and 1→1, monotonic, symmetric in/out", () => {
    for (const [name, f] of Object.entries(ease)) {
      expect(f(0), name).toBeCloseTo(0, 9);
      expect(f(1), name).toBeCloseTo(1, 9);
      let prev = -1;
      for (let x = 0; x <= 1.0001; x += 0.01) {
        expect(f(x), name).toBeGreaterThanOrEqual(prev - 1e-12);
        prev = f(x);
      }
    }
    for (const n of ["Quad", "Cubic", "Quart", "Expo", "Sine"] as const) {
      expect(ease[`inOut${n}`](0.5)).toBeCloseTo(0.5, 9);
      expect(ease[`out${n}`](0.3)).toBeCloseTo(1 - ease[`in${n}`](0.7), 9);
    }
    expect(ease.smooth(0.25)).toBeCloseTo(smoothstep(0, 1, 0.25), 12);
  });
});

describe("math", () => {
  it("clamps, lerps, remaps", () => {
    expect(clamp(2)).toBe(1);
    expect(clamp(-1, -0.5, 3)).toBe(-0.5);
    expect(lerp(10, 20, 0.25)).toBe(12.5);
    expect(remap(5, 0, 10, 100, 200)).toBe(150);
    expect(remap(20, 0, 10, 100, 200)).toBe(200);
  });

  it("mulberry32 is deterministic and uniform-ish", () => {
    const a = mulberry32(42), b = mulberry32(42);
    const xs = Array.from({ length: 2000 }, () => a());
    expect(xs.slice(0, 5)).toEqual(Array.from({ length: 5 }, () => b()));
    expect(Math.min(...xs)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...xs)).toBeLessThan(1);
    expect(xs.reduce((s, x) => s + x, 0) / xs.length).toBeCloseTo(0.5, 1);
  });
});

describe("view fit", () => {
  it("contain-fits and extends the visible rect on the long side", () => {
    expect(fitDesign(1920, 1080, 1920, 1080)).toEqual({ x0: 0, y0: 0, x1: 1920, y1: 1080, scale: 1, aspect: 16 / 9 });
    const wide = fitDesign(1920, 1080, 2560, 1080);
    expect(wide.scale).toBe(1);
    expect([wide.x0, wide.x1, wide.y0, wide.y1]).toEqual([-320, 2240, 0, 1080]);
    const phone = fitDesign(1920, 1080, 390, 844);
    expect(phone.scale).toBeCloseTo(390 / 1920, 9);
    expect(phone.x0).toBeCloseTo(0, 9);
    expect(phone.x1).toBeCloseTo(1920, 9);
    expect(phone.y1 - phone.y0).toBeCloseTo(844 / (390 / 1920), 6);
    expect((phone.y0 + phone.y1) / 2).toBeCloseTo(540, 6);
  });
});

describe("quality", () => {
  const feed = (qc: QualityController, ms: number, secs: number) => {
    let changed = 0;
    for (let t = 0; t < secs * 1000; t += ms) changed += qc.sample(ms) ? 1 : 0;
    return changed;
  };

  // Quality is judged per half-second window.
  it("measures the refresh and steps down when frames miss it", () => {
    const qc = new QualityController();
    feed(qc, 1000 / 120, 2.6);
    expect(qc.vsync).toBeCloseTo(1000 / 120, 3);
    expect(qc.q).toBe(1);
    feed(qc, 1000 / 60, 0.55);
    expect(qc.q).toBe(0.85);
    feed(qc, 1000 / 60, 1.6);
    expect(qc.q).toBe(0.55);
  });

  it("recovers upward slowly", () => {
    const qc = new QualityController();
    feed(qc, 1000 / 60, 1.5);
    feed(qc, 1000 / 30, 0.55);
    expect(qc.q).toBe(0.85);
    feed(qc, 1000 / 60, 3);
    expect(qc.q).toBe(0.85);
    feed(qc, 1000 / 60, 4);
    expect(qc.q).toBe(1);
  });

  it("can be forced", () => {
    const qc = new QualityController();
    qc.set(0.7);
    feed(qc, 50, 3);
    expect(qc.q).toBe(0.7);
    qc.set("auto");
    expect(qc.q).toBe(1);
  });
});
