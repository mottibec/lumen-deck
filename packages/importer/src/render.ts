// Pictures of slides: PowerPoint through LibreOffice (→ PDF → pdf.js), an IR drawn as HTML when
// LibreOffice is missing, and contact sheets composed in Chromium.
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, extname, join } from "node:path";
import { promisify } from "node:util";
import { launch } from "@lumen-deck/driver";
import { DESIGN, plainText, type DeckIR } from "./ir.ts";

const run = promisify(execFile);

const SOFFICE = ["soffice", "libreoffice", "/Applications/LibreOffice.app/Contents/MacOS/soffice", "/opt/homebrew/bin/soffice", "/usr/bin/soffice"];

export async function findOffice(): Promise<string | null> {
  for (const c of SOFFICE) {
    if (c.startsWith("/") ? existsSync(c) : await run("which", [c]).then(() => true, () => false)) return c;
  }
  return null;
}

/** Convert an Office file to PDF with LibreOffice (headless); null when it isn't installed. */
export async function officeToPdf(file: string): Promise<Uint8Array | null> {
  const bin = await findOffice();
  if (!bin) return null;
  const dir = await mkdtemp(join(tmpdir(), "ds-office-"));
  try {
    // A private profile, so a running LibreOffice doesn't swallow the conversion.
    await run(bin, [`-env:UserInstallation=file://${dir}/profile`, "--headless", "--convert-to", "pdf", "--outdir", dir, file], { timeout: 180_000 });
    const pdf = join(dir, `${basename(file, extname(file))}.pdf`);
    return existsSync(pdf) ? new Uint8Array(await readFile(pdf)) : null;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Approximate renders of an IR's slides from its boxes and styles (when no renderer is available). */
export async function renderIr(ir: DeckIR, irDir: string): Promise<Buffer[]> {
  const browser = await launch();
  const page = await browser.newPage({ viewport: { width: DESIGN.w, height: DESIGN.h } });
  const out: Buffer[] = [];
  try {
    for (const s of ir.slides) {
      const els: string[] = [];
      for (const b of s.blocks) {
        if (!b.box) continue;
        const pos = `left:${b.box.x}px;top:${b.box.y}px;width:${b.box.w}px;height:${b.box.h}px`;
        if (b.kind === "text")
          els.push(`<div style="${pos}">${b.paragraphs.map((p) => `<p style="margin:0 0 .3em ${p.level * 1.5 + (p.bullet ? 1.2 : 0)}em;text-indent:${p.bullet ? -1.2 : 0}em;text-align:${p.align ?? "left"}">${p.bullet ? `${esc(p.bullet)}&nbsp;` : ""}${p.runs.map((r) => `<span style="font-size:${r.size ?? 36}px;color:${r.color ?? "#000"};font-weight:${r.bold ? 700 : 400};font-style:${r.italic ? "italic" : "normal"}">${esc(r.text)}</span>`).join("")}</p>`).join("")}</div>`);
        else if (b.kind === "image") els.push(`<img style="${pos};object-fit:contain" src="data:image/png;base64,${(await readFile(join(irDir, b.src))).toString("base64")}">`);
        else if (b.kind === "chart") {
          const v = b.series[0]?.values.map((x) => x ?? 0) ?? [];
          const max = Math.max(1, ...v);
          els.push(`<div style="${pos};display:flex;align-items:flex-end;gap:4%;padding:2%;box-sizing:border-box;border-left:2px solid #888;border-bottom:2px solid #888">${v.map((x, i) => `<div style="flex:1;height:${(x / max) * 100}%;background:#4472c4;position:relative"><span style="position:absolute;bottom:-1.6em;width:100%;text-align:center;font-size:24px">${esc(b.categories[i] ?? "")}</span></div>`).join("")}</div>`);
        } else if (b.kind === "table") els.push(`<table style="${pos};border-collapse:collapse;font-size:28px">${b.rows.map((r) => `<tr>${r.map((c) => `<td style="border:1px solid #999;padding:6px">${esc(c)}</td>`).join("")}</tr>`).join("")}</table>`);
      }
      await page.setContent(`<html><body style="margin:0;width:${DESIGN.w}px;height:${DESIGN.h}px;position:relative;overflow:hidden;background:${s.background?.color ?? "#fff"};font-family:Arial,Helvetica,sans-serif">${els.map((e) => e.replace(/^<(\w+) style="/, '<$1 style="position:absolute;')).join("")}</body></html>`);
      out.push(await page.screenshot({ type: "png" }));
    }
  } finally {
    await page.close();
  }
  return out;
}

export interface SheetCell {
  /** PNG file or bytes; missing draws an empty cell. */
  img?: string | Uint8Array;
  label: string;
  sub?: string;
}

/**
 * A grid of images with labels, rendered in Chromium. `group` > 1 lays cells out in fixed groups
 * per row with an arrow between them (before → after).
 */
export async function contactSheet(cells: SheetCell[], o: { cols?: number; cellW?: number; title?: string; group?: number } = {}): Promise<Buffer> {
  const cols = o.cols ?? 4, cellW = o.cellW ?? 480, cellH = Math.round((cellW * 9) / 16);
  const imgs = await Promise.all(cells.map(async (c) => (c.img ? `data:image/png;base64,${Buffer.from(typeof c.img === "string" ? await readFile(c.img) : c.img).toString("base64")}` : "")));
  const cell = (c: SheetCell, i: number) =>
    `<figure><div class="im">${imgs[i] ? `<img src="${imgs[i]}">` : `<span>—</span>`}</div><figcaption><b>${esc(c.label)}</b>${c.sub ? `<br><i>${esc(c.sub)}</i>` : ""}</figcaption></figure>`;
  const group = o.group ?? 1;
  const rows: string[] = [];
  for (let i = 0; i < cells.length; i += group * (group > 1 ? 1 : cols)) {
    const n = group > 1 ? group : cols;
    rows.push(`<div class="row">${cells.slice(i, i + n).map((c, k) => (group > 1 && k ? `<div class="arrow">→</div>` : "") + cell(c, i + k)).join("")}</div>`);
  }
  const width = group > 1 ? group * cellW + (group - 1) * 64 + 48 : cols * (cellW + 16) + 32;
  const html = `<html><head><style>
body{margin:0;padding:20px 24px;background:#0d0f14;color:#dfe5f0;font:15px/1.35 -apple-system,Helvetica,Arial,sans-serif;width:${width}px}
h1{font-size:20px;margin:0 0 14px;font-weight:600}
.row{display:flex;gap:16px;align-items:flex-start;margin-bottom:14px}
figure{margin:0;width:${cellW}px}
.im{width:${cellW}px;height:${cellH}px;background:#1a1d25;border-radius:6px;overflow:hidden;display:flex;align-items:center;justify-content:center;box-shadow:0 0 0 1px #2a2f3a}
.im img{max-width:100%;max-height:100%;display:block}
figcaption{margin-top:6px;color:#c3cad8;font-size:14px}figcaption i{color:#8a93a6;font-style:normal}
.arrow{width:32px;align-self:center;font-size:34px;color:#7aa2ff;text-align:center;margin-top:-24px}
</style></head><body>${o.title ? `<h1>${esc(o.title)}</h1>` : ""}${rows.join("")}</body></html>`;
  const browser = await launch();
  const page = await browser.newPage({ viewport: { width, height: 400 }, deviceScaleFactor: 1 });
  try {
    await page.setContent(html, { waitUntil: "load" });
    return await page.screenshot({ type: "png", fullPage: true });
  } finally {
    await page.close();
  }
}

/** One-line description of a slide for sheet captions. */
export function slideCaption(s: DeckIR["slides"][number]): string {
  const first = s.blocks.find((b) => b.kind === "text");
  return `${s.index}. ${s.title ?? (first?.kind === "text" ? plainText(first.paragraphs[0]) : "(untitled)")}`;
}
