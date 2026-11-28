import { describe, expect, it } from "vitest";
import { capabilitiesOf, complete, defineAdapter, FULL, isUnsupported, PROTOCOL, Unsupported, type DeckImpl } from "../src/index";

const impl = (): DeckImpl & { at: number } => ({
  at: 0,
  config: { title: "t", scenes: [{ id: "a", title: "A", beats: [{ dur: 1 }] }] },
  capabilities: { seek: "slide", notes: true },
  get scene() {
    return this.at;
  },
  beat: 0,
  ready: true,
  next() {
    this.at++;
  },
  prev() {},
  go() {},
  pause() {},
  play() {},
});

describe("complete", () => {
  it("fills protocol fields, capabilities and safe defaults", () => {
    const d = complete(impl(), "test");
    expect(d.protocol).toBe(PROTOCOL);
    expect(d.adapter).toBe("test");
    expect(d.capabilities).toMatchObject({ seek: "slide", notes: true, step: false, transitions: false, export: "none", capture: "page" });
    expect(d.pick(0, 0)).toEqual([]);
    expect(d.takeFrameTimes()).toEqual([]);
    expect(d.tweaks.list()).toEqual([]);
    expect(d.canvas).toBeNull();
    expect(() => d.setQuality(1)).not.toThrow();
  });

  it("throws typed Unsupported for missing commands", () => {
    const d = complete(impl());
    expect(() => d.showTransition(0, 0.5)).toThrow(Unsupported);
    try {
      d.step(0);
    } catch (e) {
      expect(isUnsupported(e)).toBe(true);
      expect((e as Unsupported).feature).toBe("step");
    }
  });

  it("keeps the implementation's getters live", () => {
    const d = complete(impl());
    d.next();
    d.next();
    expect(d.scene).toBe(2);
  });

  it("gives working events", () => {
    const d = complete(impl());
    let n = 0;
    const off = d.on("beat", () => n++);
    expect(typeof off).toBe("function");
  });

  it("defineAdapter installs a completed handle", async () => {
    const a = defineAdapter({ name: "x", detect: () => true, install: impl });
    const d = await a.install();
    expect(d.adapter).toBe("x");
    expect(d.protocol).toBe(1);
  });
});

describe("capabilitiesOf", () => {
  it("treats decks without protocol fields as full engine decks", () => {
    expect(capabilitiesOf({})).toEqual(FULL);
    expect(capabilitiesOf(complete(impl())).seek).toBe("slide");
  });
});
