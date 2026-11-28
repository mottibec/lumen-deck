import { afterEach, describe, expect, it } from "vitest";
import { adapterName, nativeDeck } from "../src/select";
import { chaptersOf, parseChapters, readOptions } from "../src/options";
import { detectReveal, revealAdapter } from "../src/reveal";
import { impressAdapter } from "../src/impress";
import { slidevAdapter } from "../src/slidev";
import type { VirtualClock } from "../src/clock";

const g = globalThis as Record<string, unknown>;
const clock = {} as VirtualClock;
/** Minimal window/document for detection: `selectors` lists what querySelector finds. */
function page(win: Record<string, unknown>, selectors: string[] = []) {
  g.window = win;
  g.document = { querySelector: (s: string) => (selectors.includes(s) ? {} : null) };
}
afterEach(() => {
  delete g.window;
  delete g.document;
});

describe("adapter names", () => {
  it("resolves aliases and rejects unknown ones", () => {
    expect(adapterName(undefined)).toBe("auto");
    expect(adapterName("reveal.js")).toBe("reveal");
    expect(adapterName("virtual-clock")).toBe("virtual");
    expect(adapterName("native")).toBe("engine");
    expect(adapterName("none")).toBe("none");
    expect(() => adapterName("powerpoint")).toThrow(/unknown adapter/);
  });
});

describe("detection", () => {
  it("native: a deck on window.deck that isn't an adapter's", () => {
    const deck = { go() {}, config: { scenes: [] } };
    expect(nativeDeck({ deck })).toBe(true);
    expect(nativeDeck({ deck: { ...deck, adapter: "engine" } })).toBe(true);
    expect(nativeDeck({ deck: { ...deck, adapter: "reveal" } })).toBe(false);
    expect(nativeDeck({})).toBe(false);
    expect(nativeDeck({ deck: { go() {} } })).toBe(false);
  });

  it("reveal: needs the global API and the slides element", () => {
    page({ Reveal: { slide() {}, getSlides() {} } }, [".reveal > .slides"]);
    expect(revealAdapter(clock, {}).detect()).toBe(true);
    page({}, [".reveal > .slides"]);
    expect(detectReveal()).toBe(true);
    expect(revealAdapter(clock, {}).detect()).toBe(false);
    page({ Reveal: { slide() {} } }, []);
    expect(revealAdapter(clock, {}).detect()).toBe(false);
  });

  it("impress: the factory and at least one step", () => {
    page({ impress() {} }, ["#impress .step"]);
    expect(impressAdapter(clock, {}).detect()).toBe(true);
    page({ impress() {} }, []);
    expect(impressAdapter(clock, {}).detect()).toBe(false);
  });

  it("slidev: the dev-mode context", () => {
    page({ __slidev__: { nav: { total: 3 } } });
    expect(slidevAdapter(clock, {}).detect()).toBe(true);
    page({});
    expect(slidevAdapter(clock, {}).detect()).toBe(false);
  });
});

describe("options", () => {
  it("query overrides injected options", () => {
    const o = readOptions("?adapter=virtual&chapters=0,12.5:Build,30&duration=40&seek=replay&ffps=30", { adapter: "reveal", duration: 10, title: "T" });
    expect(o).toMatchObject({ adapter: "virtual", duration: 40, seek: "replay", ffps: 30, title: "T" });
    expect(o.chapters).toEqual([{ t: 0, title: undefined }, { t: 12.5, title: "Build" }, { t: 30, title: undefined }]);
  });

  it("chapters are sorted, deduplicated and start at 0", () => {
    expect(chaptersOf({ chapters: [30, 5, { t: 5, title: "dup" }, -1] }).map((c) => c.t)).toEqual([0, 5, 30]);
    expect(chaptersOf({})).toEqual([{ t: 0 }]);
    expect(parseChapters("a,1,,2")).toEqual([{ t: 1, title: undefined }, { t: 2, title: undefined }]);
  });
});
