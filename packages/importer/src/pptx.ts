// PowerPoint (.pptx) → Deck IR, straight from the OOXML zip: slide order, text boxes and
// placeholders (positions and styles inherited from layout and master), pictures (media
// extracted), charts (cached series data), tables, notes, backgrounds, transitions, builds and
// the theme's colours and fonts.
import JSZip from "jszip";
import { posix } from "node:path";
import { DESIGN, plainText, type Block, type Box, type ChartBlock, type DeckIR, type Paragraph, type Run, type Slide, type TextBlock, type TextRole, type Theme } from "./ir.ts";
import { detectKpis } from "./kpi.ts";
import { assignRoles } from "./roles.ts";
import { child, children, find, first, parseXml, path, type XNode } from "./xml.ts";

/** Saves an extracted file; returns its path relative to the IR. */
export type AssetSink = (name: string, data: Uint8Array) => string | Promise<string>;

interface Part {
  path: string;
  xml: XNode;
  rels: Map<string, { type: string; target: string }>;
}

const EMU_PER_PT = 12700;
const num = (v: string | undefined) => (v === undefined ? undefined : Number(v));

class Package {
  private cache = new Map<string, Promise<Part | null>>();
  constructor(readonly zip: JSZip) {}

  async part(p: string): Promise<Part | null> {
    let c = this.cache.get(p);
    if (!c) {
      c = (async () => {
        const f = this.zip.file(p);
        if (!f) return null;
        const xml = parseXml(await f.async("string"));
        const relsFile = this.zip.file(posix.join(posix.dirname(p), "_rels", `${posix.basename(p)}.rels`));
        const rels = new Map<string, { type: string; target: string }>();
        if (relsFile)
          for (const r of children(parseXml(await relsFile.async("string")), "Relationship")) {
            if (r.attrs.TargetMode === "External") continue;
            rels.set(r.attrs.Id, { type: r.attrs.Type.split("/").pop()!, target: resolveTarget(p, r.attrs.Target) });
          }
        return { path: p, xml, rels };
      })();
      this.cache.set(p, c);
    }
    return c;
  }

  /** The first related part of a type ("slideLayout", "notesSlide", "theme"…). */
  related(from: Part, type: string): Promise<Part | null> {
    for (const r of from.rels.values()) if (r.type === type) return this.part(r.target);
    return Promise.resolve(null);
  }

  bytes(p: string): Promise<Uint8Array> | null {
    return this.zip.file(p)?.async("uint8array") ?? null;
  }
}

/** Relationship targets are relative to the source part's folder, or absolute from the package root. */
export const resolveTarget = (from: string, target: string): string =>
  target.startsWith("/") ? target.slice(1) : posix.normalize(posix.join(posix.dirname(from), target));

// ---------------------------------------------------------------- geometry

type Xf = (x: number, y: number) => [number, number];

interface Geo {
  /** EMU → design units. */
  s: number;
  ox: number;
  oy: number;
}

function xfrmBox(x: XNode | undefined, xf: Xf, g: Geo): Box | undefined {
  const off = child(x, "a:off"), ext = child(x, "a:ext");
  if (!off || !ext) return undefined;
  const [x0, y0] = xf(Number(off.attrs.x), Number(off.attrs.y));
  const [x1, y1] = xf(Number(off.attrs.x) + Number(ext.attrs.cx), Number(off.attrs.y) + Number(ext.attrs.cy));
  const r = (v: number) => Math.round(v * 10) / 10;
  return { x: r(g.ox + x0 * g.s), y: r(g.oy + y0 * g.s), w: r((x1 - x0) * g.s), h: r((y1 - y0) * g.s) };
}

/** Child coordinates of a group → its parent's. */
function groupXf(grpSpPr: XNode | undefined, outer: Xf): Xf {
  const x = child(grpSpPr, "a:xfrm");
  const off = child(x, "a:off"), ext = child(x, "a:ext"), cOff = child(x, "a:chOff"), cExt = child(x, "a:chExt");
  if (!off || !ext || !cOff || !cExt) return outer;
  const sx = Number(ext.attrs.cx) / (Number(cExt.attrs.cx) || 1), sy = Number(ext.attrs.cy) / (Number(cExt.attrs.cy) || 1);
  return (px, py) => outer(Number(off.attrs.x) + (px - Number(cOff.attrs.x)) * sx, Number(off.attrs.y) + (py - Number(cOff.attrs.y)) * sy);
}

// ---------------------------------------------------------------- colours and styles

const SCHEME_ALIAS: Record<string, string> = { tx1: "dk1", bg1: "lt1", tx2: "dk2", bg2: "lt2" };

function colorOf(fillParent: XNode | undefined, theme: Theme): string | undefined {
  const fill = child(fillParent, "a:solidFill") ?? (fillParent?.name === "a:solidFill" ? fillParent : undefined);
  const c = child(fill, "a:srgbClr", "a:schemeClr", "a:sysClr", "a:prstClr");
  if (!c) return undefined;
  if (c.name === "a:srgbClr") return `#${c.attrs.val.toLowerCase()}`;
  if (c.name === "a:sysClr") return c.attrs.lastClr ? `#${c.attrs.lastClr.toLowerCase()}` : undefined;
  if (c.name === "a:schemeClr") return theme.colors[SCHEME_ALIAS[c.attrs.val] ?? c.attrs.val];
  return undefined;
}

function parseTheme(xml: XNode | undefined): Theme {
  const colors: Record<string, string> = {};
  const scheme = first(xml, "a:clrScheme");
  for (const c of scheme?.children ?? []) {
    const v = child(c, "a:srgbClr")?.attrs.val ?? child(c, "a:sysClr")?.attrs.lastClr;
    if (v) colors[c.name.replace(/^a:/, "")] = `#${v.toLowerCase()}`;
  }
  const fonts = first(xml, "a:fontScheme");
  return { colors, fonts: { heading: path(fonts, "a:majorFont", "a:latin")?.attrs.typeface, body: path(fonts, "a:minorFont", "a:latin")?.attrs.typeface } };
}

/** List-style nodes from the shape out to the master (each holds a:lvl1pPr … a:lvl9pPr). */
type Chain = XNode[];

function lvl<T>(chain: Chain, level: number, pick: (pPr: XNode) => T | undefined): T | undefined {
  for (const ls of chain) {
    const p = child(ls, `a:lvl${level + 1}pPr`);
    const v = p && pick(p);
    if (v !== undefined) return v;
  }
  return undefined;
}

function phOf(sp: XNode): { type: string; idx?: string } | undefined {
  const ph = first(child(sp, "p:nvSpPr", "p:nvPicPr", "p:nvGraphicFramePr"), "p:ph");
  return ph ? { type: ph.attrs.type ?? "body", idx: ph.attrs.idx } : undefined;
}

const TITLE_PH = new Set(["title", "ctrTitle"]);

function findPh(tree: XNode | undefined, ph: { type: string; idx?: string }): XNode | undefined {
  const sps = find(tree, "p:sp");
  const same = (t: string) => t === ph.type || (TITLE_PH.has(t) && TITLE_PH.has(ph.type));
  return (
    (ph.idx !== undefined ? sps.find((s) => phOf(s)?.idx === ph.idx) : undefined) ??
    sps.find((s) => same(phOf(s)?.type ?? "")) ??
    (ph.type === "subTitle" || ph.type === "obj" ? sps.find((s) => phOf(s)?.type === "body") : undefined)
  );
}

const ROLE_OF_PH: Record<string, TextRole> = { title: "title", ctrTitle: "title", subTitle: "subtitle", body: "body", obj: "body" };

// ---------------------------------------------------------------- text

interface TextCtx {
  chain: Chain;
  theme: Theme;
  g: Geo;
  /** Placeholder bodies get bullets from the master unless they say otherwise. */
  defaultBullets: boolean;
}

const ptToDesign = (hundredths: number, g: Geo) => +(((hundredths / 100) * EMU_PER_PT * g.s).toFixed(1));

function paragraphs(txBody: XNode | undefined, c: TextCtx): Paragraph[] {
  const out: Paragraph[] = [];
  for (const p of children(txBody, "a:p")) {
    const pPr = child(p, "a:pPr");
    const level = Number(pPr?.attrs.lvl ?? 0);
    const bulletOf = (pp: XNode): string | false | undefined =>
      child(pp, "a:buNone") ? false : child(pp, "a:buAutoNum") ? "1." : child(pp, "a:buChar") ? (child(pp, "a:buChar")!.attrs.char ?? "•") : undefined;
    const bullet = (pPr && bulletOf(pPr)) ?? lvl(c.chain, level, bulletOf) ?? (c.defaultBullets ? "•" : false);
    const algn = pPr?.attrs.algn ?? lvl(c.chain, level, (pp) => pp.attrs.algn);
    const runs: Run[] = [];
    for (const r of p.children) {
      if (r.name === "a:br") {
        runs.push({ text: "\n" });
        continue;
      }
      if (r.name !== "a:r" && r.name !== "a:fld") continue;
      const rPr = child(r, "a:rPr");
      const text = child(r, "a:t")?.text ?? "";
      if (!text) continue;
      const sz = num(rPr?.attrs.sz) ?? lvl(c.chain, level, (pp) => num(child(pp, "a:defRPr")?.attrs.sz)) ?? 1800;
      const bold = rPr?.attrs.b === "1" || (rPr?.attrs.b === undefined && lvl(c.chain, level, (pp) => child(pp, "a:defRPr")?.attrs.b) === "1");
      const color = colorOf(rPr, c.theme) ?? lvl(c.chain, level, (pp) => colorOf(child(pp, "a:defRPr"), c.theme)) ?? c.theme.colors.dk1;
      const font = child(rPr, "a:latin")?.attrs.typeface;
      const run: Run = { text, size: ptToDesign(sz, c.g) };
      if (bold) run.bold = true;
      if (rPr?.attrs.i === "1") run.italic = true;
      if (rPr?.attrs.u && rPr.attrs.u !== "none") run.underline = true;
      if (color) run.color = color;
      if (font && !font.startsWith("+")) run.font = font;
      runs.push(run);
    }
    if (!runs.some((r) => r.text.trim())) continue;
    const para: Paragraph = { runs, level, bullet };
    if (algn) para.align = ({ l: "left", ctr: "center", r: "right", just: "justify" } as const)[algn as "l"] ?? "left";
    out.push(para);
  }
  return out;
}

// ---------------------------------------------------------------- charts and tables

const CHART_TYPES: Record<string, ChartBlock["chartType"]> = {
  "c:barChart": "bar", "c:bar3DChart": "bar", "c:lineChart": "line", "c:line3DChart": "line", "c:areaChart": "area", "c:area3DChart": "area",
  "c:pieChart": "pie", "c:pie3DChart": "pie", "c:doughnutChart": "doughnut", "c:scatterChart": "scatter",
};

function cache(ref: XNode | undefined): string[] {
  const c = child(ref, "c:strRef", "c:numRef", "c:strLit", "c:numLit", "c:multiLvlStrRef");
  const store = child(c, "c:strCache", "c:numCache") ?? child(child(c, "c:multiLvlStrCache"), "c:lvl") ?? c;
  const pts = children(store, "c:pt");
  const out: string[] = [];
  for (const pt of pts) out[Number(pt.attrs.idx)] = child(pt, "c:v")?.text ?? "";
  return Array.from(out, (v) => v ?? "");
}

export function parseChart(xml: XNode): Omit<ChartBlock, "id" | "box" | "kind"> {
  const plot = first(xml, "c:plotArea");
  const typed = plot?.children.find((c) => c.name in CHART_TYPES || /^c:\w+Chart$/.test(c.name));
  let chartType = typed ? (CHART_TYPES[typed.name] ?? "other") : "other";
  if (chartType === "bar" && child(typed, "c:barDir")?.attrs.val === "col") chartType = "column";
  const sers = children(typed, "c:ser");
  const categories = sers.length ? cache(child(sers[0], "c:cat", "c:xVal")) : [];
  const series = sers.map((s, i) => ({
    name: cache(child(s, "c:tx"))[0] ?? child(child(s, "c:tx"), "c:v")?.text ?? `Series ${i + 1}`,
    values: cache(child(s, "c:val", "c:yVal")).map((v) => (v === "" ? null : Number(v))),
  }));
  const title = find(child(first(xml, "c:chart"), "c:title"), "a:t").map((t) => t.text).join("") || undefined;
  return { chartType, ...(title && { title }), categories, series };
}

const tableRows = (tbl: XNode): string[][] =>
  children(tbl, "a:tr").map((tr) => children(tr, "a:tc").map((tc) => find(tc, "a:p").map((p) => find(p, "a:t").map((t) => t.text).join("")).join("\n").trim()));

// ---------------------------------------------------------------- media

/** Pixel size from a PNG or JPEG header. */
export function imageSize(b: Uint8Array): { w: number; h: number } | undefined {
  if (b[0] === 0x89 && b[1] === 0x50) return { w: (b[16] << 24) | (b[17] << 16) | (b[18] << 8) | b[19], h: (b[20] << 24) | (b[21] << 16) | (b[22] << 8) | b[23] };
  if (b[0] === 0xff && b[1] === 0xd8) {
    for (let i = 2; i < b.length - 9; ) {
      if (b[i] !== 0xff) return undefined;
      const m = b[i + 1], len = (b[i + 2] << 8) | b[i + 3];
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { h: (b[i + 5] << 8) | b[i + 6], w: (b[i + 7] << 8) | b[i + 8] };
      i += 2 + len;
    }
  }
  return undefined;
}

// ---------------------------------------------------------------- slides

interface SlideEnv {
  pkg: Package;
  part: Part;
  layout: Part | null;
  master: Part | null;
  theme: Theme;
  g: Geo;
  n: number;
  sink: AssetSink;
  warnings: string[];
}

async function shapes(tree: XNode, env: SlideEnv, xf: Xf, out: Block[]): Promise<void> {
  for (const el of tree.children) {
    if (el.name === "p:grpSp") {
      await shapes(el, env, groupXf(child(el, "p:grpSpPr"), xf), out);
    } else if (el.name === "p:sp") {
      const txBody = child(el, "p:txBody");
      if (!txBody) continue;
      const ph = phOf(el);
      const lph = ph ? findPh(path(env.layout?.xml, "p:sldLayout", "p:cSld", "p:spTree"), ph) : undefined;
      const mph = ph ? findPh(path(env.master?.xml, "p:sldMaster", "p:cSld", "p:spTree"), ph) : undefined;
      const txStyles = path(env.master?.xml, "p:sldMaster", "p:txStyles");
      const masterStyle = child(txStyles, !ph ? "p:otherStyle" : TITLE_PH.has(ph.type) ? "p:titleStyle" : ph.type === "body" || ph.type === "obj" || ph.type === "subTitle" ? "p:bodyStyle" : "p:otherStyle");
      const chain = [child(txBody, "a:lstStyle"), path(lph, "p:txBody", "a:lstStyle"), path(mph, "p:txBody", "a:lstStyle"), masterStyle].filter((x): x is XNode => !!x);
      const xfrm = path(el, "p:spPr", "a:xfrm") ?? path(lph, "p:spPr", "a:xfrm") ?? path(mph, "p:spPr", "a:xfrm");
      const paras = paragraphs(txBody, { chain, theme: env.theme, g: env.g, defaultBullets: false });
      if (!paras.length) continue;
      const id = child(child(el, "p:nvSpPr"), "p:cNvPr")?.attrs.id ?? String(out.length + 1);
      const block: TextBlock = { kind: "text", id: `s${env.n}-${id}`, role: ph ? (ROLE_OF_PH[ph.type] ?? "other") : "other", paragraphs: paras };
      const box = xfrmBox(xfrm, xf, env.g);
      if (box) block.box = box;
      out.push(block);
    } else if (el.name === "p:pic") {
      const embed = first(child(el, "p:blipFill"), "a:blip")?.attrs["r:embed"];
      const rel = embed ? env.part.rels.get(embed) : undefined;
      const bytes = rel ? env.pkg.bytes(rel.target) : null;
      if (!rel || !bytes) {
        env.warnings.push(`slide ${env.n}: picture without embedded media (linked images are not imported)`);
        continue;
      }
      const data = await bytes;
      const nv = child(child(el, "p:nvPicPr"), "p:cNvPr");
      const src = await env.sink(`s${env.n}-${posix.basename(rel.target)}`, data);
      const box = xfrmBox(path(el, "p:spPr", "a:xfrm"), xf, env.g);
      const px = imageSize(data);
      out.push({ kind: "image", id: `s${env.n}-${nv?.attrs.id ?? out.length + 1}`, src, ...(box && { box }), ...(nv?.attrs.descr && !/^[\w-]+\.\w{3,4}$/.test(nv.attrs.descr) && { alt: nv.attrs.descr }), ...(px && { px }) });
    } else if (el.name === "p:graphicFrame") {
      const data = path(el, "a:graphic", "a:graphicData");
      const id = `s${env.n}-${child(child(el, "p:nvGraphicFramePr"), "p:cNvPr")?.attrs.id ?? out.length + 1}`;
      const box = xfrmBox(child(el, "p:xfrm"), xf, env.g);
      const chartRef = first(data, "c:chart")?.attrs["r:id"];
      const tbl = child(data, "a:tbl");
      if (chartRef) {
        const rel = env.part.rels.get(chartRef);
        const chart = rel && (await env.pkg.part(rel.target));
        if (chart) out.push({ kind: "chart", id, ...(box && { box }), ...parseChart(chart.xml) });
        else env.warnings.push(`slide ${env.n}: chart part missing`);
      } else if (tbl) out.push({ kind: "table", id, ...(box && { box }), rows: tableRows(tbl) });
      else env.warnings.push(`slide ${env.n}: unsupported graphic (${data?.attrs.uri ?? "unknown"})`);
    }
  }
}

function background(env: SlideEnv): { color?: string; ref?: string } | undefined {
  for (const [p, root] of [[env.part, "p:sld"], [env.layout, "p:sldLayout"], [env.master, "p:sldMaster"]] as const) {
    const bg = path(p?.xml, root, "p:cSld", "p:bg");
    if (!bg) continue;
    const bgPr = child(bg, "p:bgPr");
    if (bgPr) {
      const color = colorOf(bgPr, env.theme);
      const blip = first(child(bgPr, "a:blipFill"), "a:blip")?.attrs["r:embed"];
      return { ...(color && { color }), ...(blip && p!.rels.get(blip) && { ref: p!.rels.get(blip)!.target }) };
    }
    const bgRef = child(bg, "p:bgRef");
    if (bgRef) return { color: colorOf({ name: "a:solidFill", attrs: {}, children: bgRef.children, text: "" }, env.theme) };
  }
  return { color: env.theme.colors.lt1 };
}

function transitionOf(sld: XNode): { type: string; dur?: number; advanceAfter?: number } | undefined {
  const t = find(sld, "p:transition")[0];
  if (!t) return undefined;
  const kind = t.children.find((c) => !c.name.endsWith("sndAc") && !c.name.endsWith("extLst"))?.name.replace(/^\w+:/, "") ?? "cut";
  const dur = t.attrs["p14:dur"] ? Number(t.attrs["p14:dur"]) / 1000 : ({ fast: 0.5, med: 0.75, slow: 1 } as Record<string, number>)[t.attrs.spd ?? ""];
  return { type: kind, ...(dur !== undefined && { dur }), ...(t.attrs.advTm && { advanceAfter: Number(t.attrs.advTm) / 1000 }) };
}

function buildsOf(sld: XNode, n: number): Slide["builds"] {
  const timing = child(sld, "p:timing");
  if (!timing) return undefined;
  const seen = new Map<string, string | undefined>();
  for (const ctn of find(timing, "p:cTn")) {
    const cls = ctn.attrs.presetClass;
    if (!cls) continue;
    for (const tgt of find(ctn, "p:spTgt")) if (!seen.has(tgt.attrs.spid)) seen.set(tgt.attrs.spid, `${cls}${ctn.attrs.presetID ? `:${ctn.attrs.presetID}` : ""}`);
  }
  return seen.size ? [...seen].map(([spid, effect], i) => ({ blockId: `s${n}-${spid}`, order: i + 1, ...(effect && { effect }) })) : undefined;
}

async function notesOf(pkg: Package, part: Part): Promise<string | undefined> {
  const notes = await pkg.related(part, "notesSlide");
  if (!notes) return undefined;
  const body = find(notes.xml, "p:sp").find((s) => phOf(s)?.type === "body");
  const text = children(child(body, "p:txBody"), "a:p")
    .map((p) => find(p, "a:t").map((t) => t.text).join(""))
    .join("\n")
    .trim();
  return text || undefined;
}

export async function parsePptx(data: Uint8Array | ArrayBuffer, sink: AssetSink, target = "deck.pptx"): Promise<DeckIR> {
  const pkg = new Package(await JSZip.loadAsync(data));
  const pres = await pkg.part("ppt/presentation.xml");
  if (!pres) throw new Error(`${target}: not a PowerPoint file (no ppt/presentation.xml)`);
  const warnings: string[] = [];
  const sz = first(pres.xml, "p:sldSz");
  const cx = Number(sz?.attrs.cx ?? 12192000), cy = Number(sz?.attrs.cy ?? 6858000);
  const s = Math.min(DESIGN.w / cx, DESIGN.h / cy);
  const g: Geo = { s, ox: (DESIGN.w - cx * s) / 2, oy: (DESIGN.h - cy * s) / 2 };
  const theme = parseTheme((await pkg.related(pres, "theme"))?.xml);
  const core = pkg.zip.file("docProps/core.xml");
  const docTitle = core ? first(parseXml(await core.async("string")), "dc:title")?.text.trim() : undefined;

  const slides: Slide[] = [];
  const ids = children(first(pres.xml, "p:sldIdLst"), "p:sldId");
  for (const [i, sid] of ids.entries()) {
    const rel = pres.rels.get(sid.attrs["r:id"]);
    const part = rel && (await pkg.part(rel.target));
    if (!part) {
      warnings.push(`slide ${i + 1}: part missing`);
      continue;
    }
    const n = slides.length + 1;
    const layout = await pkg.related(part, "slideLayout");
    const master = layout && (await pkg.related(layout, "slideMaster"));
    const env: SlideEnv = { pkg, part, layout, master, theme, g, n, sink, warnings };
    const sld = part.xml;
    const blocks: Block[] = [];
    const tree = path(sld, "p:cSld", "p:spTree");
    if (tree) await shapes(tree, env, (x, y) => [x, y], blocks);
    assignRoles(blocks);
    const bg = background(env);
    let bgImage: string | undefined;
    if (bg?.ref) {
      const bytes = await pkg.bytes(bg.ref);
      if (bytes) bgImage = await sink(`s${n}-bg-${posix.basename(bg.ref)}`, bytes);
    }
    const tr = transitionOf(sld);
    const title = blocks.find((b): b is TextBlock => b.kind === "text" && b.role === "title");
    const slide: Slide = {
      index: n,
      id: `slide-${n}`,
      ...(title && { title: title.paragraphs.map(plainText).join(" ").replace(/\s+/g, " ").trim() }),
      blocks,
      kpis: blocks.flatMap((b) => (b.kind === "text" && b.role !== "title" ? detectKpis(b.paragraphs.map(plainText).join("\n"), b.id) : [])),
      background: { ...(bg?.color && { color: bg.color }), ...(bgImage && { image: bgImage }) },
    };
    const notes = await notesOf(pkg, part);
    if (notes) slide.notes = notes;
    if (tr) {
      const { advanceAfter, ...t } = tr;
      if (t.type !== "cut" || t.dur) slide.transition = t;
      if (advanceAfter !== undefined) slide.timing = { advanceAfter };
    }
    const builds = buildsOf(sld, n);
    if (builds) slide.builds = builds;
    const layoutName = path(layout?.xml, "p:sldLayout", "p:cSld")?.attrs.name;
    if (layoutName) slide.layout = layoutName;
    if (part.xml.attrs.show === "0") slide.hidden = true;
    slides.push(slide);
  }
  const title = docTitle || slides[0]?.title || posix.basename(target).replace(/\.pptx$/i, "");
  return {
    version: 1,
    title,
    source: { kind: "pptx", target, editable: true, size: { w: cx, h: cy, unit: "emu" } },
    design: { ...DESIGN },
    theme,
    slides,
    warnings,
  };
}
