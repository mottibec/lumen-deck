import { describe, expect, it } from "vitest";
import { PNG } from "pngjs";
import { audit, auditMarkdown, contrastRatio, layoutOf, measureContrast } from "../src/audit.ts";
import { DESIGN, type DeckIR, type Paragraph, type Slide, type TextBlock } from "../src/ir.ts";
import { detectKpis } from "../src/kpi.ts";
import { coverage, parsePlan, planActions, planAssets, planMarkdown, rewriteAssets } from "../src/plan.ts";

const para = (text: string, o: Partial<Paragraph> & { size?: number; color?: string } = {}): Paragraph => ({
  runs: [{ text, size: o.size ?? 40, ...(o.color && { color: o.color }) }],
  level: o.level ?? 0,
  bullet: o.bullet ?? false,
});
const text = (id: string, role: TextBlock["role"], paragraphs: Paragraph[], y = 300): TextBlock => ({ kind: "text", id, role, paragraphs, box: { x: 100, y, w: 1600, h: 400 } });

function slide(index: number, title: string, body: string[], o: Partial<Slide> = {}): Slide {
  const blocks = [text(`s${index}-1`, "title", [para(title, { size: 64 })], 60), ...(body.length ? [text(`s${index}-2`, "body", body.map((b) => para(b, { bullet: "•" })))] : [])];
  return { index, id: `slide-${index}`, title, blocks, kpis: body.flatMap((b) => detectKpis(b, `s${index}-2`)), background: { color: "#ffffff" }, ...o };
}

const ir: DeckIR = {
  version: 1,
  title: "Acme review",
  source: { kind: "pptx", target: "acme.pptx", editable: true },
  design: { ...DESIGN },
  theme: { colors: {}, fonts: {} },
  warnings: [],
  slides: [
    slide(1, "Acme", [], { notes: "Hello." }),
    slide(2, "The problem", ["Teams waste 30% of their week on manual reports", "Data arrives late", "Nobody trusts the numbers"], { notes: "Pain first." }),
    slide(3, "Results", ["Customers cut reporting time by 64%", "Faster decisions", "Happier analysts"]),
    slide(4, "Roadmap", ["Next: live alerts", "Then: mobile", "Join the beta"], { notes: "The ask." }),
    {
      index: 5,
      id: "slide-5",
      title: "Revenue",
      blocks: [text("s5-1", "title", [para("Revenue", { size: 64 })], 60), { kind: "chart", id: "s5-2", chartType: "column", categories: ["Q1", "Q2"], series: [{ name: "R", values: [10, 25] }] }, text("s5-3", "caption", [para("Source: finance", { size: 24, color: "#aaaaaa" })], 1000)],
      kpis: [],
      background: { color: "#ffffff" },
      notes: "Up and to the right.",
    },
  ],
};

describe("audit", () => {
  const a = audit(ir);
  const s = (n: number) => a.slides.find((x) => x.index === n)!;

  it("counts words, bullets and small text", () => {
    expect(s(2).bullets).toEqual({ count: 3, maxDepth: 1 });
    expect(s(2).words).toBe(18);
    expect(s(2).flags).toContain("18 words on screen (> 12)");
    expect(s(5).smallText).toEqual([{ blockId: "s5-3", size: 24, text: "Source: finance" }]);
  });

  it("flags hero numbers buried in text and charts with data", () => {
    expect(a.deck.heroNumbers.map((k) => [k.slide, k.raw])).toEqual([[2, "30%"], [3, "64%"]]);
    expect(s(3).flags).toContain("hero number buried in text: 64%");
    expect(s(5).charts).toEqual([{ id: "s5-2", type: "column", points: 2, series: 1 }]);
  });

  it("finds repeated layouts and missing notes", () => {
    expect(s(2).sameLayout).toEqual([2, 3, 4]);
    expect(s(3).flags).toContain("same layout as 2 other slides");
    expect(s(3).missingNotes).toBe(true);
    expect(a.deck.notesCoverage).toBe(0.8);
  });

  it("reads the story arc from keywords, leaving the opening title out", () => {
    expect(a.deck.arc.sequence).toEqual(["-", "problem", "proof", "payoff", "proof"]);
    expect(a.deck.arc.problemBeforeProof).toBe(true);
    expect(a.deck.transitions).toEqual({ "none (cut)": 4 });
  });

  it("uses style colours for contrast without renders", () => {
    expect(s(5).contrast).toMatchObject({ blockId: "s5-3", from: "styles" });
    expect(s(5).contrast!.ratio).toBeCloseTo(2.32, 1);
    expect(a.deck.lowContrastSlides).toEqual([5]);
  });

  it("measures contrast on a render", () => {
    const p = new PNG({ width: 192, height: 108 });
    for (let i = 0; i < p.data.length; i += 4) p.data.set([255, 255, 255, 255], i);
    // Grey "ink" strokes inside the box.
    for (let y = 20; y < 30; y++) for (let x = 20; x < 80; x += 3) p.data.set([119, 119, 119, 255], (y * 192 + x) * 4);
    expect(measureContrast(p, { x: 100, y: 100, w: 1000, h: 400 })).toBeCloseTo(contrastRatio(1, 0.184), 1);
    expect(measureContrast(p, { x: 1200, y: 600, w: 400, h: 300 })).toBeUndefined();
  });

  it("writes markdown with thumbnails relative to its folder", () => {
    const md = auditMarkdown(audit({ ...ir, slides: [{ ...ir.slides[0], reference: "reference/1.png" }] }), "/w/ir", "/w");
    expect(md).toContain('<img src="ir/reference/1.png"');
    expect(layoutOf(ir.slides[1])).toBe(layoutOf(ir.slides[2]));
  });
});

const plan = parsePlan({
  title: "Acme",
  post: "cinematic",
  scenes: [
    { from: [1], catalogId: "kineticTitle", id: "title", options: { headline: "Acme" } },
    { from: [2], catalogId: "bigNumber", options: { value: 30, unit: "%", caption: "of the week lost to manual reports" }, transition: "inkWipe", notes: ["Pain first.", "Data arrives late and nobody trusts the numbers."] },
    { from: [5], catalogId: "slideScene", options: { headline: "Revenue", chart: { labels: ["Q1", "Q2"], values: [10, 25] }, caption: "Source: finance", image: { src: "assets/s5-shot.png" } }, transition: { name: "lightLeak", dur: 1.4 }, post: "neon" },
  ],
  dropped: [{ slide: 4, why: "Roadmap moves to the follow-up email." }],
});

describe("plan", () => {
  it("maps scenes to catalog actions in order", () => {
    expect(planActions(plan, ir)).toEqual([
      { id: "deck.addScene", input: { catalogId: "kineticTitle", id: "title", options: { headline: "Acme", notes: ["Hello."] } } },
      { id: "deck.addScene", input: { catalogId: "bigNumber", id: "big-number-2", options: { value: 30, unit: "%", caption: "of the week lost to manual reports", notes: ["Pain first.", "Data arrives late and nobody trusts the numbers."] } } },
      { id: "deck.setTransition", input: { sceneId: "big-number-2", transition: "inkWipe" } },
      { id: "deck.addScene", input: { catalogId: "slideScene", id: "slide-3", options: { headline: "Revenue", chart: { labels: ["Q1", "Q2"], values: [10, 25] }, caption: "Source: finance", image: { src: "import/s5-shot.png" }, notes: ["Up and to the right."] } } },
      { id: "deck.setTransition", input: { sceneId: "slide-3", transition: "lightLeak", dur: 1.4 } },
      { id: "deck.applyPost", input: { sceneId: "slide-3", preset: "neon" } },
      { id: "deck.applyPost", input: { sceneId: "all", preset: "cinematic" } },
    ]);
  });

  it("rewrites and lists imported assets", () => {
    expect(planAssets(plan)).toEqual(["assets/s5-shot.png"]);
    expect(rewriteAssets({ a: ["assets/x.png", "https://assets/x"] })).toEqual({ a: ["import/x.png", "https://assets/x"] });
  });

  it("reports what the plan does not carry", () => {
    const c = coverage(plan, ir);
    expect(c.unplanned).toEqual([3]);
    // The caption paraphrases the bullet too loosely to count as carried.
    expect(c.missing).toEqual([{ slide: 2, text: "The problem" }, { slide: 2, text: "Teams waste 30% of their week on manual reports" }]);
    expect(c.words).toBeGreaterThan(0.6);
    const md = planMarkdown(plan, ir);
    expect(md).toContain("| 2. The problem | **bigNumber**");
    expect(md).toContain("slides not in the plan: 3");
    expect(md).toContain("slide 4: Roadmap moves to the follow-up email.");
  });

  it("catches lost chart values and duplicate ids", () => {
    const lossy = parsePlan({ ...plan, scenes: [{ from: [5], catalogId: "bigNumber", options: { value: 25, caption: "Revenue Q1 Q2 Source: finance" } }] });
    expect(coverage(lossy, ir).missing).toEqual([{ slide: 5, text: "chart value 10" }]);
    expect(() => planActions(parsePlan({ title: "x", scenes: [{ catalogId: "a", id: "s" }, { catalogId: "b", id: "s" }] }), ir)).toThrow(/used twice/);
    expect(() => parsePlan({ title: "x", scenes: [] })).toThrow(/scenes/);
  });
});
