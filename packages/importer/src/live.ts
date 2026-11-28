// Decks the driver can open → Deck IR. HTML decks driven by a DOM adapter (reveal.js, impress.js,
// Slidev) are walked slide by slide: text with styles and emphasis, lists with levels, images
// (downloaded), tables, fragments as builds, notes and a screenshot. Anything else (a custom
// WebGL engine, a lumen-deck deck, the virtual clock) gives renders, notes and timing only.
import { Driver, type SceneInfo } from "@lumen-deck/driver";
import { DESIGN, type Block, type DeckIR, type Slide, type TextBlock } from "./ir.ts";
import { detectKpis } from "./kpi.ts";
import type { AssetSink } from "./pptx.ts";

const DOM_ADAPTERS = new Set(["reveal", "impress", "slidev"]);

export interface LiveImportOptions {
  adapter?: string;
  adapterOptions?: Record<string, unknown>;
  sink: AssetSink;
  reference: (n: number, png: Uint8Array) => string | Promise<string>;
  headed?: boolean;
}

/** What the page reports for one slide (design units: the viewport is 1920×1080). */
interface DomSlide {
  blocks: (Omit<TextBlock, "id"> | { kind: "image"; url: string; alt?: string; box: TextBlock["box"]; px?: { w: number; h: number } } | { kind: "table"; rows: string[][]; box: TextBlock["box"] })[];
  /** Fragment build order by block index. */
  builds: { block: number; order: number; effect?: string }[];
  background?: string;
}

/** Runs in the page: the current slide's content. Self-contained (serialised by Playwright). */
function extractSlide(adapter: string): DomSlide | null {
  const w = window as unknown as { Reveal?: { getCurrentSlide(): HTMLElement } };
  const slide: HTMLElement | null =
    adapter === "reveal" ? (w.Reveal?.getCurrentSlide() ?? null)
    : adapter === "impress" ? document.querySelector<HTMLElement>(".step.active")
    : document.querySelector<HTMLElement>(".slidev-page:not([style*='display: none']) .slidev-layout, #slide-content");
  if (!slide) return null;
  const hex = (c: string) => {
    const m = c.match(/[\d.]+/g);
    if (!m || (m.length > 3 && Number(m[3]) === 0)) return undefined;
    return `#${m.slice(0, 3).map((v) => Math.round(Number(v)).toString(16).padStart(2, "0")).join("")}`;
  };
  const scale = slide.getBoundingClientRect().width / (slide.offsetWidth || 1) || 1;
  const box = (el: Element) => {
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
  };
  const visible = (el: Element) => {
    const s = getComputedStyle(el);
    return s.display !== "none" && s.visibility !== "hidden" && !el.closest("aside.notes, .notes, script, style");
  };
  const runsOf = (el: Element) => {
    const runs: { text: string; bold?: boolean; italic?: boolean; underline?: boolean; color?: string; size?: number; link?: string }[] = [];
    const walk = (n: Node) => {
      if (n.nodeType === Node.TEXT_NODE) {
        const text = (n.textContent ?? "").replace(/\s+/g, " ");
        if (!text.trim() && !runs.length) return;
        const p = n.parentElement!;
        const s = getComputedStyle(p);
        const run: (typeof runs)[number] = { text, size: Math.round(parseFloat(s.fontSize) * scale * 10) / 10 };
        if (Number(s.fontWeight) >= 600) run.bold = true;
        if (s.fontStyle === "italic") run.italic = true;
        if (s.textDecorationLine.includes("underline")) run.underline = true;
        const c = hex(s.color);
        if (c) run.color = c;
        const a = p.closest("a");
        if (a?.getAttribute("href")) run.link = a.getAttribute("href")!;
        const last = runs[runs.length - 1];
        if (last && last.bold === run.bold && last.italic === run.italic && last.color === run.color && last.size === run.size && last.link === run.link) last.text += text;
        else runs.push(run);
      } else if (n.nodeType === Node.ELEMENT_NODE && visible(n as Element) && !/^(UL|OL|TABLE|IMG)$/.test((n as Element).tagName)) n.childNodes.forEach(walk);
      else if ((n as Element).tagName === "BR") runs.push({ text: "\n" });
    };
    el.childNodes.forEach(walk);
    if (runs.length) {
      runs[0].text = runs[0].text.trimStart();
      runs[runs.length - 1].text = runs[runs.length - 1].text.trimEnd();
    }
    return runs.filter((r) => r.text);
  };
  const out: DomSlide = { blocks: [], builds: [] };
  const fragOf = (el: Element, i: number) => {
    const f = el.closest(".fragment");
    if (f && slide.contains(f)) out.builds.push({ block: i, order: Number((f as HTMLElement).dataset.fragmentIndex ?? 0) + 1, effect: [...f.classList].filter((c) => c !== "fragment" && c !== "visible" && c !== "current-fragment").join(" ") || "fade-in" });
  };
  let titled = false;
  const visit = (el: Element) => {
    if (!visible(el)) return;
    const tag = el.tagName;
    if (/^H[1-6]$/.test(tag) || tag === "P" || tag === "BLOCKQUOTE" || tag === "FIGCAPTION" || tag === "PRE") {
      const runs = runsOf(el);
      if (!runs.length) return;
      const role = /^H[12]$/.test(tag) && !titled ? "title" : /^H/.test(tag) ? "heading" : tag === "FIGCAPTION" ? "caption" : "body";
      if (role === "title") titled = true;
      out.blocks.push({ kind: "text", role, paragraphs: [{ runs, level: 0, bullet: false }], box: box(el) });
      fragOf(el, out.blocks.length - 1);
      el.querySelectorAll("img").forEach(visit);
      return;
    }
    if (tag === "UL" || tag === "OL") {
      const paragraphs: TextBlock["paragraphs"] = [];
      const items = (list: Element, level: number) => {
        for (const li of list.children) {
          if (li.tagName !== "LI" || !visible(li)) continue;
          const runs = runsOf(li);
          if (runs.length) paragraphs.push({ runs, level, bullet: list.tagName === "OL" ? "1." : "•" });
          for (const sub of li.querySelectorAll(":scope > ul, :scope > ol")) items(sub, level + 1);
        }
      };
      items(el, 0);
      if (!paragraphs.length) return;
      out.blocks.push({ kind: "text", role: "body", paragraphs, box: box(el) });
      el.querySelectorAll(":scope > li").forEach((li) => fragOf(li, out.blocks.length - 1));
      return;
    }
    if (tag === "IMG") {
      const img = el as HTMLImageElement;
      if (img.currentSrc) out.blocks.push({ kind: "image", url: img.currentSrc, ...(img.alt && { alt: img.alt }), box: box(el), ...(img.naturalWidth && { px: { w: img.naturalWidth, h: img.naturalHeight } }) });
      return;
    }
    if (tag === "TABLE") {
      const rows = [...(el as HTMLTableElement).rows].map((r) => [...r.cells].map((c) => (c.textContent ?? "").replace(/\s+/g, " ").trim()));
      out.blocks.push({ kind: "table", rows, box: box(el) });
      return;
    }
    for (const c of el.children) visit(c);
  };
  for (const c of slide.children) visit(c);
  const bg = slide.getAttribute("data-background-color") ?? hex(getComputedStyle(document.querySelector(".reveal") ?? document.body).backgroundColor);
  if (bg) out.background = bg;
  return out;
}

const fileName = (url: string, i: number) => {
  const base = new URL(url).pathname.split("/").pop() || `image-${i}`;
  return /\.\w{2,4}$/.test(base) ? base : `${base}.png`;
};

export async function importLive(target: string, o: LiveImportOptions): Promise<DeckIR> {
  const d = await Driver.open(target, { size: [DESIGN.w, DESIGN.h], adapter: o.adapter, adapterOptions: o.adapterOptions, headed: o.headed });
  const warnings: string[] = [];
  try {
    const info = await d.info();
    const dom = DOM_ADAPTERS.has(info.adapter);
    if (!dom) warnings.push(`adapter "${info.adapter}": renders, notes and timing only (no editable text)`);
    const slides: Slide[] = [];
    for (const s of info.scenes as SceneInfo[]) {
      const n = s.index;
      const png = await d.shot({ scene: n, beat: s.beats.length, size: [DESIGN.w, DESIGN.h] });
      const reference = await o.reference(n, png);
      const blocks: Block[] = [];
      let builds: Slide["builds"];
      let background: Slide["background"];
      if (dom) {
        const ex = await d.page.evaluate(extractSlide, info.adapter);
        if (!ex) warnings.push(`slide ${n}: no slide element found`);
        for (const [i, b] of (ex?.blocks ?? []).entries()) {
          const id = `s${n}-e${i + 1}`;
          if (b.kind === "image") {
            const res = await d.page.request.get(b.url).catch(() => null);
            if (!res?.ok()) {
              warnings.push(`slide ${n}: could not download ${b.url}`);
              continue;
            }
            const src = await o.sink(`s${n}-${fileName(b.url, i)}`, await res.body());
            blocks.push({ kind: "image", id, src, box: b.box, ...(b.alt && { alt: b.alt }), ...(b.px && { px: b.px }) });
          } else blocks.push({ ...b, id } as Block);
        }
        if (ex?.builds.length) builds = ex.builds.map((b) => ({ blockId: `s${n}-e${b.block + 1}`, order: b.order, effect: b.effect }));
        if (ex?.background) background = { color: ex.background };
      }
      const title = blocks.find((b): b is TextBlock => b.kind === "text" && b.role === "title");
      const notes = [...new Set(s.notes.filter(Boolean))].join("\n");
      slides.push({
        index: n,
        id: s.id || `slide-${n}`,
        title: title ? title.paragraphs.map((p) => p.runs.map((r) => r.text).join("")).join(" ") : s.title,
        blocks,
        ...(notes && { notes }),
        reference,
        ...(s.enter.name && n > 1 && { transition: { type: s.enter.name, ...(s.enter.dur && { dur: s.enter.dur }) } }),
        ...(builds && { builds }),
        ...(background && { background }),
        timing: { beats: s.beats.map((b) => ({ dur: b.dur, hold: b.hold })) },
        kpis: blocks.flatMap((b) => (b.kind === "text" && b.role !== "title" ? detectKpis(b.paragraphs.map((p) => p.runs.map((r) => r.text).join("")).join("\n"), b.id) : [])),
      });
    }
    for (const e of d.errors().slice(0, 5)) warnings.push(`page error: ${e.message.split("\n")[0]}`);
    return {
      version: 1,
      title: info.title,
      source: { kind: dom ? "html" : "driver", target, adapter: info.adapter, editable: dom, size: { w: DESIGN.w, h: DESIGN.h, unit: "css px (viewport)" } },
      design: { ...DESIGN },
      theme: { colors: {}, fonts: {} },
      slides,
      warnings,
    };
  } finally {
    await d.close();
  }
}
