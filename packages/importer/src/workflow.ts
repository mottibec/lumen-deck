// The import → audit steps as the CLI and MCP run them: audit an IR, or import a deck first; trace
// live decks; write audit.json and audit.md next to the IR.
import { existsSync, statSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { Driver } from "@lumen-deck/driver";
import { audit, auditMarkdown, type Audit, type TraceSummary } from "./audit.ts";
import { IR_FILE, importDeck, readIr } from "./import.ts";
import type { DeckIR } from "./ir.ts";
import type { UpgradePlan } from "./plan.ts";
import { contactSheet, slideCaption, type SheetCell } from "./render.ts";

export interface AuditRun {
  audit: Audit;
  ir: DeckIR;
  irDir: string;
  json: string;
  md: string;
  sheet?: string;
}

const isIr = (t: string) => t.endsWith(".json") || (existsSync(t) && statSync(t).isDirectory() && existsSync(join(t, IR_FILE)));

/** Play a live deck with autoplay and summarise its frame times. */
export async function traceDeck(target: string, o: { secs?: number; adapter?: string } = {}): Promise<TraceSummary> {
  const d = await Driver.open(target, { size: "1920x1080", adapter: o.adapter });
  try {
    const r = await d.trace({ secs: o.secs ?? 8, autoplay: true });
    return { renderer: r.renderer, fps: r.stats.fps, median: r.stats.median, p95: r.stats.p95, max: r.stats.max, hitches: r.stats.hitches, ...(r.budget && { budget: r.budget }) };
  } finally {
    await d.close();
  }
}

/**
 * `target`: deck.ir.json (or its folder), or anything `importDeck` takes (imported into `out`
 * first). Live decks (HTML, custom engines) are also frame-traced unless `trace` is false.
 */
export async function runAudit(target: string, o: { out?: string; adapter?: string; trace?: boolean; traceSecs?: number } = {}): Promise<AuditRun> {
  let irPath: string;
  let sheet: string | undefined;
  if (isIr(target)) irPath = target;
  else {
    if (!o.out) throw new Error("auditing a deck (not an IR) imports it first: pass --out <dir>");
    const r = await importDeck(target, { out: o.out, adapter: o.adapter });
    irPath = r.file;
    sheet = r.sheet;
  }
  const { ir, dir } = await readIr(irPath);
  const live = ir.source.kind === "html" || ir.source.kind === "driver";
  const trace = live && o.trace !== false ? await traceDeck(ir.source.target, { secs: o.traceSecs, adapter: ir.source.adapter }) : undefined;
  const a = audit(ir, dir, trace);
  const outDir = resolve(o.out ?? dir);
  const json = join(outDir, "audit.json"), md = join(outDir, "audit.md");
  sheet ??= existsSync(join(dir, "reference", "sheet.png")) ? join(dir, "reference", "sheet.png") : undefined;
  await writeFile(json, `${JSON.stringify(a, null, 1)}\n`);
  await writeFile(md, auditMarkdown(a, dir, outDir, sheet));
  return { audit: a, ir, irDir: dir, json, md, sheet };
}

/**
 * Before → after: each scene of a ported deck (last beat, end of motion) next to the original
 * slides it carries.
 */
export async function compareSheet(irPath: string, deckTarget: string, plan: UpgradePlan, out: string, o: { size?: [number, number] } = {}): Promise<string> {
  const { ir, dir } = await readIr(irPath);
  const size = o.size ?? [1920, 1080];
  const d = await Driver.open(deckTarget, { size, adapter: "none" });
  const cells: SheetCell[] = [];
  try {
    const scenes = await d.scenes();
    for (const [i, s] of plan.scenes.entries()) {
      const scene = scenes[i];
      const slides = s.from.map((n) => ir.slides.find((x) => x.index === n)).filter((x) => !!x);
      const ref = slides[0]?.reference;
      cells.push({ img: ref ? join(dir, ref) : undefined, label: slides.map((x) => slideCaption(x!)).join(" + ") || "(new scene)", sub: "before" });
      cells.push({ img: scene ? await d.shot({ scene: scene.index, beat: scene.beats.length, size }) : undefined, label: `${scene?.id ?? s.id ?? "?"} · ${s.catalogId}`, sub: s.why ?? "after" });
    }
  } finally {
    await d.close();
  }
  await writeFile(out, await contactSheet(cells, { group: 2, cellW: 640, title: `${ir.title}: before → after` }));
  return out;
}
