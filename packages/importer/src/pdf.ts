// PDF (Keynote, Google Slides, PowerPoint exports) → Deck IR with pdf.js in Node: text with
// positions grouped into lines and blocks per page (bullets and levels from glyphs and indents,
// bold from the font name), and every page rendered to PNG as the slide's reference.
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { DESIGN, type Block, type DeckIR, type Paragraph, type Slide, type TextBlock } from "./ir.ts";
import { detectKpis } from "./kpi.ts";
import { assignRoles } from "./roles.ts";

type PdfJs = typeof import("pdfjs-dist/legacy/build/pdf.mjs");

interface Item {
  str: string;
  x: number;
  /** Top of the glyph box, design units, y down. */
  y: number;
  w: number;
  size: number;
  bold: boolean;
}

interface Line {
  items: Item[];
  x: number;
  y: number;
  x1: number;
  size: number;
}

const BULLET = /^\s*([•●▪■◦○‣∙·–—-]|\d{1,2}[.)])\s+/;

let pdfjs: Promise<PdfJs> | null = null;
const load = () => (pdfjs ??= import("pdfjs-dist/legacy/build/pdf.mjs"));

function assetDir(): string {
  return dirname(createRequire(import.meta.url).resolve("pdfjs-dist/package.json"));
}

/** Items on one baseline, left to right, split where the gap says "another column". */
function lines(items: Item[]): Line[] {
  const sorted = [...items].sort((a, b) => a.y - b.y || a.x - b.x);
  const out: Line[] = [];
  for (const it of sorted) {
    const l = out.find((l) => Math.abs(l.y - it.y) < l.size * 0.35 && it.x >= l.x1 - l.size * 0.5 && it.x - l.x1 < l.size * 2.5);
    if (l) {
      l.items.push(it);
      l.x1 = Math.max(l.x1, it.x + it.w);
      l.size = Math.max(l.size, it.size);
    } else out.push({ items: [it], x: it.x, y: it.y, x1: it.x + it.w, size: it.size });
  }
  return out.sort((a, b) => a.y - b.y || a.x - b.x);
}

const lineText = (l: Line): string => {
  let s = "";
  let end = -Infinity;
  for (const it of l.items.sort((a, b) => a.x - b.x)) {
    if (s && it.x - end > it.size * 0.12 && !s.endsWith(" ") && !it.str.startsWith(" ")) s += " ";
    s += it.str;
    end = it.x + it.w;
  }
  return s.replace(/\s+/g, " ").trim();
};

/** Lines → blocks: same column, similar size, close together. */
function blocks(ls: Line[], n: number): TextBlock[] {
  const groups: Line[][] = [];
  for (const l of ls) {
    const g = groups.find((g) => {
      const last = g[g.length - 1];
      const gap = l.y - (last.y + last.size);
      const sameCol = Math.abs(l.x - g[0].x) < l.size * 3 || (l.x < last.x1 && l.x1 > g[0].x);
      const sameSize = l.size / last.size > 0.75 && l.size / last.size < 1.33;
      const sameWeight = last.items.every((it) => it.bold) === l.items.every((it) => it.bold);
      return sameCol && sameSize && sameWeight && gap > -l.size * 0.5 && gap < l.size * 1.1;
    });
    if (g) g.push(l);
    else groups.push([l]);
  }
  return groups.map((g, i) => {
    const x0 = Math.min(...g.map((l) => l.x));
    const paragraphs: Paragraph[] = [];
    for (const l of g) {
      const text = lineText(l);
      if (!text) continue;
      const m = BULLET.exec(text);
      const indent = l.x - x0;
      const prev = paragraphs[paragraphs.length - 1];
      const bold = l.items.every((it) => it.bold);
      const run = { text: m ? text.slice(m[0].length) : text, size: +l.size.toFixed(1), ...(bold && { bold: true }) };
      // A wrapped line continues the paragraph above it (no bullet, same indent as its text).
      if (!m && prev && prev.bullet && indent > l.size * 0.6) prev.runs.push({ ...run, text: ` ${run.text}` });
      else paragraphs.push({ runs: [run], level: m && indent > l.size * 0.8 ? 1 : 0, bullet: m ? (/\d/.test(m[1]) ? "1." : "•") : false });
    }
    const r = (v: number) => Math.round(v * 10) / 10;
    const x1 = Math.max(...g.map((l) => l.x1)), y0 = g[0].y, y1 = g[g.length - 1].y + g[g.length - 1].size * 1.2;
    return { kind: "text" as const, id: `s${n}-t${i + 1}`, role: "other" as const, paragraphs, box: { x: r(x0), y: r(y0), w: r(x1 - x0), h: r(y1 - y0) } };
  }).filter((b) => b.paragraphs.length);
}

export interface PdfImportOptions {
  /** Saves a page render; returns its path relative to the IR. */
  reference?: (n: number, png: Uint8Array) => string | Promise<string>;
  /** Width of the renders, px (default 1920). */
  width?: number;
}

export async function parsePdf(data: Uint8Array, target: string, o: PdfImportOptions = {}): Promise<DeckIR> {
  const { getDocument } = await load();
  const dir = assetDir();
  const doc = await getDocument({
    data: new Uint8Array(data),
    standardFontDataUrl: pathToFileURL(join(dir, "standard_fonts/")).href,
    cMapUrl: pathToFileURL(join(dir, "cmaps/")).href,
    cMapPacked: true,
    verbosity: 0,
  }).promise;
  const warnings: string[] = ["PDF: embedded images, charts and notes are not extracted; the reference render carries them"];
  const meta = await doc.getMetadata().catch(() => null);
  const slides: Slide[] = [];
  let size: { w: number; h: number } | undefined;
  for (let n = 1; n <= doc.numPages; n++) {
    const page = await doc.getPage(n);
    const vp = page.getViewport({ scale: 1 });
    size ??= { w: vp.width, h: vp.height };
    const s = Math.min(DESIGN.w / vp.width, DESIGN.h / vp.height);
    const ox = (DESIGN.w - vp.width * s) / 2, oy = (DESIGN.h - vp.height * s) / 2;
    let reference: string | undefined;
    if (o.reference) {
      // Render first: it loads the fonts, whose names then tell bold from regular.
      const scale = (o.width ?? 1920) / vp.width;
      const rv = page.getViewport({ scale });
      const factory = (doc as unknown as { canvasFactory: { create(w: number, h: number): { canvas: { toBuffer(t: string): Buffer }; context: unknown } } }).canvasFactory;
      const cc = factory.create(Math.round(rv.width), Math.round(rv.height));
      await page.render({ canvasContext: cc.context as CanvasRenderingContext2D, viewport: rv, canvas: cc.canvas as unknown as HTMLCanvasElement }).promise;
      reference = await o.reference(n, cc.canvas.toBuffer("image/png"));
    }
    const tc = await page.getTextContent();
    const fontName = (f: string): string => {
      try {
        return (page.commonObjs.has(f) ? (page.commonObjs.get(f) as { name?: string }).name : "") ?? "";
      } catch {
        return "";
      }
    };
    const items: Item[] = [];
    for (const raw of tc.items) {
      if (!("str" in raw) || !raw.str.trim()) continue;
      const [, , c, d, e, f] = raw.transform as number[];
      const fs = Math.hypot(c, d) || raw.height;
      items.push({
        str: raw.str,
        x: ox + e * s,
        y: oy + (vp.height - f - fs * 0.8) * s,
        w: raw.width * s,
        size: fs * s,
        bold: /bold|black|heavy|semibold/i.test(`${fontName(raw.fontName)} ${tc.styles[raw.fontName]?.fontFamily ?? ""}`),
      });
    }
    let bs: Block[] = blocks(lines(items), n);
    // Axis ticks and data labels of a drawn chart: many one-token blocks. Keep them as one block.
    const tokens = bs.filter((b) => b.kind === "text" && b.paragraphs.length === 1 && /^[\p{L}]{0,2}[\d.,%$€£]+[\p{L}%]{0,3}$/u.test(b.paragraphs[0].runs.map((r) => r.text).join("").trim()));
    if (tokens.length >= 5) {
      bs = bs.filter((b) => !tokens.includes(b));
      const box = tokens.map((b) => b.box!).reduce((a, b) => ({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.max(a.x + a.w, b.x + b.w) - Math.min(a.x, b.x), h: Math.max(a.y + a.h, b.y + b.h) - Math.min(a.y, b.y) }));
      const labels: TextBlock = { kind: "text", id: `s${n}-labels`, role: "other", box, paragraphs: [{ level: 0, bullet: false, runs: [{ text: tokens.map((b) => (b as TextBlock).paragraphs[0].runs.map((r) => r.text).join("")).join(" "), size: (tokens[0] as TextBlock).paragraphs[0].runs[0].size }] }] };
      bs.push(labels);
      warnings.push(`slide ${n}: looks like a chart (${tokens.length} numeric labels); its data is not recoverable from a PDF, only its labels`);
    }
    assignRoles(bs);
    for (const b of bs) if (b.kind === "text" && b.id.endsWith("-labels")) b.role = "other";
    const title = bs.find((b): b is TextBlock => b.kind === "text" && b.role === "title");
    slides.push({
      index: n,
      id: `slide-${n}`,
      ...(title && { title: title.paragraphs.map((p) => p.runs.map((r) => r.text).join("")).join(" ") }),
      blocks: bs,
      kpis: bs.flatMap((b) => (b.kind === "text" && b.role !== "title" && !b.id.endsWith("-labels") ? detectKpis(b.paragraphs.map((p) => p.runs.map((r) => r.text).join("")).join("\n"), b.id) : [])),
      ...(reference && { reference }),
    });
    page.cleanup();
  }
  const info = meta?.info as { Title?: string } | undefined;
  await doc.destroy();
  return {
    version: 1,
    title: info?.Title || slides[0]?.title || target.split("/").pop()!.replace(/\.pdf$/i, ""),
    source: { kind: "pdf", target, editable: true, ...(size && { size: { ...size, unit: "pt" } }) },
    design: { ...DESIGN },
    theme: { colors: {}, fonts: {} },
    slides,
    warnings,
  };
}

/** Render every page of a PDF to PNG (used for PPTX references through LibreOffice). */
export async function renderPdf(data: Uint8Array, width = 1920): Promise<Buffer[]> {
  const out: Buffer[] = [];
  await parsePdf(data, "render.pdf", { width, reference: (_, png) => (out.push(Buffer.from(png)), "") });
  return out;
}
