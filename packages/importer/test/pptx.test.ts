import { describe, expect, it } from "vitest";
import { PNG } from "pngjs";
import PptxGenJS from "pptxgenjs";
import { imageSize, parsePptx, resolveTarget } from "../src/pptx.ts";
import { parseXml, textOf } from "../src/xml.ts";
import { detectKpis } from "../src/kpi.ts";
import type { ChartBlock, ImageBlock, TableBlock, TextBlock } from "../src/ir.ts";

function png(w: number, h: number): Buffer {
  const p = new PNG({ width: w, height: h });
  p.data.fill(200);
  return PNG.sync.write(p);
}

/** A 16:9 deck (13.333 × 7.5 in): 1 in = 144 design units, 1 pt = 2 design px. */
async function fixture() {
  const pptx = new PptxGenJS();
  pptx.layout = "LAYOUT_WIDE";
  let s = pptx.addSlide();
  s.addText("Quarterly Review", { x: 1, y: 0.5, w: 8, h: 1, fontSize: 40, bold: true, color: "1F3B5C" });
  s.addText(
    [
      { text: "Revenue grew 42% year on year", options: { bullet: true } },
      { text: "Measured on booked deals", options: { bullet: true, indentLevel: 1, fontSize: 14 } },
    ],
    { x: 1, y: 2, w: 10, h: 3, fontSize: 20 },
  );
  s.addNotes("Say the number slowly.");
  s = pptx.addSlide();
  s.addText("Revenue", { x: 0.5, y: 0.3, w: 6, h: 1, fontSize: 32 });
  s.addChart(pptx.ChartType.bar, [{ name: "Revenue", labels: ["Q1", "Q2", "Q3"], values: [10, 20, 35] }], { x: 1, y: 1.5, w: 8, h: 5, barDir: "col" });
  s.addImage({ data: `data:image/png;base64,${png(64, 32).toString("base64")}`, x: 9.5, y: 1.5, w: 3, h: 1.5 });
  s.addTable([[{ text: "Plan" }, { text: "Price" }], [{ text: "Pro" }, { text: "$49" }]], { x: 1, y: 6.6, w: 6 });
  const data = (await pptx.write({ outputType: "nodebuffer" })) as Buffer;
  const assets = new Map<string, Uint8Array>();
  const ir = await parsePptx(data, (name, bytes) => (assets.set(name, bytes), `assets/${name}`), "fixture.pptx");
  return { ir, assets };
}

describe("parsePptx", async () => {
  const { ir, assets } = await fixture();
  const [s1, s2] = ir.slides;

  it("keeps slide order, titles and notes", () => {
    expect(ir.slides).toHaveLength(2);
    expect(s1.title).toBe("Quarterly Review");
    expect(s2.title).toBe("Revenue");
    expect(s1.notes).toBe("Say the number slowly.");
    expect(s2.notes).toBeUndefined();
  });

  it("maps positions and font sizes to 1920×1080 design units", () => {
    const title = s1.blocks.find((b) => b.kind === "text" && b.role === "title") as TextBlock;
    expect(title.box).toEqual({ x: 144, y: 72, w: 1152, h: 144 });
    expect(title.paragraphs[0].runs[0]).toMatchObject({ text: "Quarterly Review", size: 80, bold: true, color: "#1f3b5c" });
    const body = s1.blocks.find((b) => b.kind === "text" && b.role === "body") as TextBlock;
    expect(body.paragraphs.map((p) => [p.level, !!p.bullet, p.runs[0].size])).toEqual([[0, true, 40], [1, true, 28]]);
  });

  it("reads chart data from the chart part", () => {
    const chart = s2.blocks.find((b) => b.kind === "chart") as ChartBlock;
    expect(chart.chartType).toBe("column");
    expect(chart.categories).toEqual(["Q1", "Q2", "Q3"]);
    expect(chart.series).toEqual([{ name: "Revenue", values: [10, 20, 35] }]);
    expect(chart.box).toEqual({ x: 144, y: 216, w: 1152, h: 720 });
  });

  it("extracts media with its pixel size", () => {
    const img = s2.blocks.find((b) => b.kind === "image") as ImageBlock;
    expect(img.src).toMatch(/^assets\/s2-.+\.png$/);
    expect(img.px).toEqual({ w: 64, h: 32 });
    expect(img.box).toEqual({ x: 1368, y: 216, w: 432, h: 216 });
    expect(assets.get(img.src.slice(7))?.length).toBeGreaterThan(50);
  });

  it("reads simple tables", () => {
    expect((s2.blocks.find((b) => b.kind === "table") as TableBlock).rows).toEqual([["Plan", "Price"], ["Pro", "$49"]]);
  });

  it("finds hero numbers in body text, not in titles", () => {
    expect(s1.kpis.map((k) => [k.raw, k.score])).toEqual([["42%", 1]]);
  });

  it("reads the theme", () => {
    expect(ir.theme.colors.accent1).toMatch(/^#[0-9a-f]{6}$/);
    expect(ir.source).toMatchObject({ kind: "pptx", editable: true, size: { w: 12192000, h: 6858000, unit: "emu" } });
  });
});

describe("helpers", () => {
  it("parses XML with entities, CDATA and self-closing tags", () => {
    const x = parseXml(`<?xml version="1.0"?><a:p x="1 &amp; 2"><a:t>A &lt;b&gt; &#x2022;</a:t><a:br/><a:t><![CDATA[<raw>]]></a:t></a:p>`);
    expect(x.name).toBe("a:p");
    expect(x.attrs.x).toBe("1 & 2");
    expect(x.children.map((c) => c.name)).toEqual(["a:t", "a:br", "a:t"]);
    expect(textOf(x)).toBe("A <b> •<raw>");
  });

  it("resolves relationship targets", () => {
    expect(resolveTarget("ppt/slides/slide1.xml", "../media/image1.png")).toBe("ppt/media/image1.png");
    expect(resolveTarget("ppt/slides/slide1.xml", "/ppt/charts/chart1.xml")).toBe("ppt/charts/chart1.xml");
  });

  it("reads PNG sizes", () => {
    expect(imageSize(png(7, 5))).toEqual({ w: 7, h: 5 });
  });

  it("scores numbers: percentages and money high, years and quarters ignored", () => {
    const k = detectKpis("In 2025 Q4 revenue hit $1.2M, up 3x; churn fell 18%. We serve 14 ports.", "b");
    expect(k.map((x) => [x.raw, x.value, x.score])).toEqual([
      ["$1.2M", 1_200_000, 1],
      ["3x", 3, 0.95],
      ["18%", 18, 1],
      ["14 ports", 14, 0.55],
    ]);
  });
});
