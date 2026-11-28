// `studio import|audit|port|compare`: bring an existing presentation in as a Deck IR, audit it,
// and port it to a lumen-deck deck from an approved upgrade plan (@lumen-deck/importer).
import { readFile } from "node:fs/promises";
import { relative, resolve } from "node:path";
import { closeBrowsers, parseSize } from "@lumen-deck/driver";
import { compareSheet, importDeck, parsePlan, planMarkdown, port, readIr, runAudit } from "@lumen-deck/importer";
import { str, type Args } from "./args.ts";
import { scaffold } from "./new.ts";

export const IMPORTER_HELP = `
  studio import <file.pptx | file.pdf | deck.html | folder | URL> --out <dir> [--adapter x]
                                                a Deck IR: deck.ir.json, assets/, reference/<n>.png
  studio audit <deck.ir.json | dir | deck> [--out dir] [--no-trace]
                                                audit.json + audit.md (decks are imported first)
  studio port <deck.ir.json> --plan upgrade-plan.json --out <dir> [--install]
                                                build a lumen-deck deck from an approved plan
  studio compare <deck.ir.json> <ported deck> --plan upgrade-plan.json [--out before-after.png]`;

const rel = (p: string) => (relative(process.cwd(), p).startsWith("..") ? p : relative(process.cwd(), p) || p);

function need(v: string | undefined, usage: string): string {
  if (!v) throw new Error(`usage: ${usage}`);
  return v;
}

const commands: Record<string, (a: Args) => Promise<void>> = {
  async import(a) {
    const usage = "studio import <file|dir|url> --out <dir> [--adapter x]";
    const r = await importDeck(need(a.pos[1], usage), { out: need(str(a, "out"), usage), adapter: str(a, "adapter") });
    if (a.flags.json) return void console.log(JSON.stringify({ file: r.file, sheet: r.sheet, slides: r.ir.slides.length, warnings: r.ir.warnings }));
    const blocks = r.ir.slides.reduce((n, s) => n + s.blocks.length, 0);
    console.log(`${rel(r.file)}  ${r.ir.slides.length} slides, ${blocks} blocks (${r.ir.source.kind}${r.ir.source.adapter ? `, ${r.ir.source.adapter}` : ""}), notes on ${r.ir.slides.filter((s) => s.notes).length}`);
    if (r.sheet) console.log(rel(r.sheet));
    for (const w of r.ir.warnings) console.log(`warning: ${w}`);
  },

  async audit(a) {
    const r = await runAudit(need(a.pos[1], "studio audit <deck.ir.json | dir | deck> [--out dir]"), { out: str(a, "out"), adapter: str(a, "adapter"), trace: a.flags["no-trace"] !== true });
    if (a.flags.json) return void console.log(JSON.stringify(r.audit, null, 1));
    for (const s of r.audit.summary) console.log(`- ${s}`);
    console.log(`\n${rel(r.md)}\n${rel(r.json)}`);
  },

  async port(a) {
    const usage = "studio port <deck.ir.json> --plan upgrade-plan.json --out <dir> [--install]";
    const r = await port(need(a.pos[1], usage), resolve(need(str(a, "plan"), usage)), { out: need(str(a, "out"), usage), scaffold, install: a.flags.install === true, log: (l) => console.log(l) });
    console.log(`\n${rel(r.dir)}: ${r.scenes.length} scenes (${r.scenes.join(", ")})`);
    for (const n of r.notes) console.log(`note: ${n}`);
    console.log(`coverage: ${Math.round(r.coverage.words * 100)}% of the original words${r.coverage.unplanned.length ? `; slides not in the plan: ${r.coverage.unplanned.join(", ")}` : ""}`);
    for (const m of r.coverage.missing) console.log(`  not carried (slide ${m.slide}): ${m.text}`);
    if (!a.flags.install) console.log(`\n  cd ${rel(r.dir)}\n  npm install\n  npm run dev`);
  },

  async compare(a) {
    const usage = "studio compare <deck.ir.json> <ported deck> --plan upgrade-plan.json [--out before-after.png] [--size 1920x1080]";
    const irPath = need(a.pos[1], usage);
    const plan = parsePlan(JSON.parse(await readFile(need(str(a, "plan"), usage), "utf8")));
    const out = await compareSheet(irPath, resolve(need(a.pos[2], usage)), plan, resolve(str(a, "out") ?? "before-after.png"), { size: parseSize(str(a, "size") ?? "1920x1080") });
    console.log(rel(out));
  },

  /** `studio plan-md <deck.ir.json> <upgrade-plan.json>`: regenerate the human view of a plan. */
  async "plan-md"(a) {
    const usage = "studio plan-md <deck.ir.json> <upgrade-plan.json>";
    const { ir } = await readIr(need(a.pos[1], usage));
    console.log(planMarkdown(parsePlan(JSON.parse(await readFile(need(a.pos[2], usage), "utf8"))), ir));
  },
};

/** Importing, auditing and comparing open Chromium: close it however the command ends. */
export const importerCommands: Record<string, (a: Args) => Promise<void>> = Object.fromEntries(
  Object.entries(commands).map(([k, fn]) => [k, (a: Args) => fn(a).finally(() => closeBrowsers())]),
);
