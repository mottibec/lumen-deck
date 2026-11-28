// `studio import <file|dir|url> --out <dir>`: pick the importer, write deck.ir.json, assets/ and
// reference/<n>.png (a render of every original slide), plus reference/sheet.png.
import { existsSync, statSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { extname, join, resolve } from "node:path";
import type { DeckIR } from "./ir.ts";
import { importLive } from "./live.ts";
import { parsePdf, renderPdf } from "./pdf.ts";
import { parsePptx } from "./pptx.ts";
import { contactSheet, officeToPdf, renderIr, slideCaption } from "./render.ts";

export const IR_FILE = "deck.ir.json";

export interface ImportOptions {
  out: string;
  /** Adapter for HTML decks and URLs (default auto). */
  adapter?: string;
  adapterOptions?: Record<string, unknown>;
  /** Skip the reference/sheet.png contact sheet. */
  noSheet?: boolean;
}

export interface ImportResult {
  ir: DeckIR;
  /** Absolute path of deck.ir.json. */
  file: string;
  sheet?: string;
}

/** What kind of source a target is, by extension or shape. */
export function sourceKind(target: string): "pptx" | "pdf" | "live" | "keynote" | "unknown" {
  if (/^https?:\/\//.test(target)) return "live";
  const ext = extname(target).toLowerCase();
  if (ext === ".pptx" || ext === ".ppsx" || ext === ".potx") return "pptx";
  if (ext === ".pdf") return "pdf";
  if (ext === ".key") return "keynote";
  if (ext === ".html" || ext === ".htm" || (existsSync(target) && statSync(target).isDirectory())) return "live";
  return "unknown";
}

export async function importDeck(target: string, o: ImportOptions): Promise<ImportResult> {
  const out = resolve(o.out);
  const kind = sourceKind(target);
  const abs = /^https?:/.test(target) ? target : resolve(target);
  if (kind === "keynote") throw new Error("Keynote files are packages only Keynote can read: export to PowerPoint (File › Export To › PowerPoint) or PDF, then import that");
  if (kind === "unknown") throw new Error(`don't know how to import ${target}: expected .pptx, .pdf, .html, a deck folder or a URL`);
  if (kind !== "live" && !existsSync(abs)) throw new Error(`no such file: ${target}`);
  await mkdir(join(out, "assets"), { recursive: true });
  await mkdir(join(out, "reference"), { recursive: true });
  const sink = async (name: string, data: Uint8Array) => {
    const rel = `assets/${name.replace(/[^\w.-]+/g, "_")}`;
    await writeFile(join(out, rel), data);
    return rel;
  };
  const reference = async (n: number, png: Uint8Array) => {
    const rel = `reference/${n}.png`;
    await writeFile(join(out, rel), png);
    return rel;
  };

  let ir: DeckIR;
  if (kind === "pptx") {
    ir = await parsePptx(await readFile(abs), sink, abs);
    const pdf = await officeToPdf(abs);
    const pages = pdf ? await renderPdf(pdf) : await renderIr(ir, out);
    if (!pdf) ir.warnings.push("LibreOffice not found: reference renders are approximations drawn from the IR");
    const shown = ir.slides;
    // LibreOffice skips hidden slides; pair renders with visible slides in order.
    let k = 0;
    for (const s of shown) {
      if (pdf && s.hidden) continue;
      const png = pages[pdf ? k++ : s.index - 1];
      if (png) s.reference = await reference(s.index, png);
    }
  } else if (kind === "pdf") {
    ir = await parsePdf(await readFile(abs), abs, { reference });
  } else {
    ir = await importLive(abs, { adapter: o.adapter, adapterOptions: o.adapterOptions, sink, reference });
  }

  const file = join(out, IR_FILE);
  await writeFile(file, `${JSON.stringify(ir, null, 1)}\n`);
  let sheet: string | undefined;
  if (!o.noSheet) {
    sheet = join(out, "reference", "sheet.png");
    const cols = ir.slides.length <= 4 ? ir.slides.length : ir.slides.length <= 9 ? 3 : 4;
    await writeFile(sheet, await contactSheet(ir.slides.map((s) => ({ img: s.reference && join(out, s.reference), label: slideCaption(s), sub: s.notes ? "notes ✓" : "no notes" })), { cols, cellW: 400, title: `${ir.title} · ${ir.slides.length} slides · ${ir.source.kind}` }));
  }
  return { ir, file, sheet };
}

export async function readIr(file: string): Promise<{ ir: DeckIR; dir: string; file: string }> {
  const f = existsSync(file) && statSync(file).isDirectory() ? join(file, IR_FILE) : file;
  if (!existsSync(f)) throw new Error(`no IR at ${file} (expected ${IR_FILE}; run studio import first)`);
  const ir = JSON.parse(await readFile(f, "utf8")) as DeckIR;
  if (ir.version !== 1) throw new Error(`${f}: unsupported IR version ${ir.version}`);
  return { ir, dir: resolve(f, ".."), file: resolve(f) };
}
