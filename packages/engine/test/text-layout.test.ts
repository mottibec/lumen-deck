import { describe, expect, it } from "vitest";
import { layoutText, resolveAlign, strongDir, type Measurer } from "../src/text-layout";

// Every character is 0.5em wide, spaces too; ascent .8em, descent .2em.
const m: Measurer = {
  width: (t, s, tracking) => [...t].length * s.size * (0.5 + tracking),
  metrics: (s) => ({ ascent: s.size * 0.8, descent: s.size * 0.2 }),
};
const words = (L: ReturnType<typeof layoutText>, line = 0) => L.lines[line].visual.map((w) => w.pieces.map((p) => p.text).join(""));

describe("text layout", () => {
  it("wraps greedily at maxWidth", () => {
    const L = layoutText("aaaa bbbb cccc dddd", { size: 10, maxWidth: 80 }, m);
    expect(L.lines.length).toBe(2);
    expect(words(L, 0)).toEqual(["aaaa", "bbbb", "cccc"]);
    expect(L.lines[0].w).toBe(70);
    expect(L.w).toBe(70);
    expect(L.h).toBeCloseTo(2 * 10 * 1.15, 9);
  });

  it("honours explicit newlines, including blank lines", () => {
    const L = layoutText("one\n\ntwo", { size: 10 }, m);
    expect(L.lines.map((l) => l.words.length)).toEqual([1, 0, 1]);
  });

  it("detects direction and lays RTL words right to left", () => {
    expect(strongDir("123 שלום")).toBe("rtl");
    expect(strongDir("hello")).toBe("ltr");
    const L = layoutText("אחד שתיים שלוש", { size: 10, dir: "auto" }, m);
    expect(L.dir).toBe("rtl");
    expect(words(L)).toEqual(["שלוש", "שתיים", "אחד"]);
    expect(L.lines[0].visual[2].x).toBeGreaterThan(L.lines[0].visual[0].x);
  });

  it("keeps embedded LTR runs in order inside RTL text", () => {
    const L = layoutText("אנחנו Claude Code היום", { size: 10 }, m);
    expect(words(L)).toEqual(["היום", "Claude", "Code", "אנחנו"]);
    const E = layoutText("the word שלום עולם here", { size: 10 }, m);
    expect(words(E)).toEqual(["the", "word", "עולם", "שלום", "here"]);
  });

  it("wraps RTL text in logical order", () => {
    const L = layoutText("אאאא בבבב גגגג דדדד", { size: 10, maxWidth: 80 }, m);
    expect(L.lines[0].words.map((w) => w.index)).toEqual([0, 1, 2]);
    expect(words(L, 1)).toEqual(["דדדד"]);
  });

  it("aligns start/end by direction and offsets the box", () => {
    expect(resolveAlign("start", "rtl")).toBe("right");
    expect(resolveAlign("end", "ltr")).toBe("right");
    const L = layoutText("אחד\nשתיים", { size: 10 }, m);
    expect(L.ox).toBe(-L.w);
    expect(L.lines[0].x).toBe(L.w - L.lines[0].w);
    const C = layoutText("ab\nabcd", { size: 10, align: "center", valign: "middle" }, m);
    expect(C.ox).toBe(-10);
    expect(C.lines[0].x).toBe(5);
    expect(C.oy).toBeCloseTo(-C.h / 2, 9);
    const B = layoutText("ab", { size: 10, valign: "baseline", leading: 1 }, m);
    expect(B.oy).toBeCloseTo(-8, 9);
  });

  it("mixes runs within a word and line, sizing the line by its largest run", () => {
    const L = layoutText([{ t: "big", size: 20, weight: 800 }, { t: "small rest", size: 10 }], { size: 10 }, m);
    expect(words(L)).toEqual(["bigsmall", "rest"]);
    const w = L.lines[0].visual[0];
    expect(w.pieces.map((p) => [p.x, p.w])).toEqual([[0, 30], [30, 25]]);
    expect(L.lines[0].h).toBeCloseTo(23, 9);
  });

  it("applies tracking", () => {
    const L = layoutText("abcd", { size: 10, tracking: 0.1 }, m);
    expect(L.w).toBeCloseTo(24, 9);
  });
});
