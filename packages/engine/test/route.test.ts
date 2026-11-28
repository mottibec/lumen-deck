import { describe, expect, it } from "vitest";
import { formatRoute, parseRoute } from "../src/route";

const ids = ["intro", "orbit-3d", "scene-3", "end"];

describe("routes", () => {
  it("parses id, 1-based beat and seconds", () => {
    expect(parseRoute("#intro-2", ids)).toEqual({ scene: 0, beat: 1 });
    expect(parseRoute("#orbit-3d-3@1.25", ids)).toEqual({ scene: 1, beat: 2, t: 1.25 });
    expect(parseRoute("#end", ids)).toEqual({ scene: 3, beat: 0 });
  });

  it("prefers a whole-name id over a trailing beat number", () => {
    expect(parseRoute("#scene-3", ids)).toEqual({ scene: 2, beat: 0 });
    expect(parseRoute("#scene-3-2", ids)).toEqual({ scene: 2, beat: 1 });
  });

  it("accepts 1-based scene indices and rejects unknown ids", () => {
    expect(parseRoute("#2-1", ids)).toEqual({ scene: 1, beat: 0 });
    expect(parseRoute("#nope-1", ids)).toBeNull();
    expect(parseRoute("", ids)).toBeNull();
  });

  it("round-trips", () => {
    expect(formatRoute("orbit-3d", 2)).toBe("#orbit-3d-3");
    expect(formatRoute("intro", 0, 1.5)).toBe("#intro-1@1.5");
    expect(parseRoute(formatRoute("orbit-3d", 2, 0.5), ids)).toEqual({ scene: 1, beat: 2, t: 0.5 });
  });
});
