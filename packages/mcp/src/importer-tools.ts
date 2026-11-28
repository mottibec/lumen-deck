// Import, audit and port tools: bring an existing presentation in as a Deck IR, read it slide by
// slide with its reference render, audit it, and build a lumen-deck deck from an upgrade plan.
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { importDeck, port, readIr, runAudit } from "@lumen-deck/importer";

type Content = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };

const png = async (file: string): Promise<Content> => ({ type: "image", data: (await readFile(file)).toString("base64"), mimeType: "image/png" });

const wrap = <A>(fn: (a: A) => Promise<Content[]>) => async (a: A) => {
  try {
    return { content: await fn(a) };
  } catch (e) {
    return { content: [{ type: "text" as const, text: `error: ${e instanceof Error ? e.message : String(e)}` }], isError: true };
  }
};

export function registerImporterTools(server: McpServer): void {
  server.registerTool(
    "deck_import",
    {
      description:
        "Import an existing presentation into a Deck IR: a .pptx (text boxes with positions and styles, pictures, charts with data, tables, notes, theme), a .pdf (Keynote/Google Slides exports: positioned text), an HTML deck (reveal.js, impress.js, Slidev: DOM text, images, fragments, notes), or any deck the driver can open (renders, notes and timing). Writes <out>/deck.ir.json, assets/ and reference/<n>.png. Returns a summary and the contact sheet of the original slides. Next: deck_audit, ir_slide, then write the upgrade plan (lumen-deck:upgrade skill).",
      inputSchema: {
        target: z.string().describe("File (.pptx, .pdf, .html), deck folder or URL."),
        out: z.string().describe("Folder for the IR, assets and reference renders."),
        adapter: z.enum(["auto", "reveal", "slidev", "impress", "virtual", "engine"]).optional().describe("For HTML decks and URLs."),
      },
    },
    wrap(async (a: { target: string; out: string; adapter?: string }) => {
      const r = await importDeck(/^https?:/.test(a.target) ? a.target : resolve(a.target), { out: resolve(a.out), adapter: a.adapter });
      const lines = [
        `${r.file}: "${r.ir.title}", ${r.ir.slides.length} slides (${r.ir.source.kind}${r.ir.source.editable ? "" : ", renders only"})`,
        ...r.ir.slides.map((s) => `${s.index}. ${s.title ?? "(untitled)"} · ${s.blocks.map((b) => b.kind).join(", ") || "no blocks"}${s.notes ? " · notes" : ""}${s.kpis.length ? ` · numbers: ${s.kpis.map((k) => k.raw).join(", ")}` : ""}`),
        ...r.ir.warnings.map((w) => `warning: ${w}`),
      ];
      return [...(r.sheet ? [await png(r.sheet)] : []), { type: "text", text: lines.join("\n") }];
    }),
  );

  server.registerTool(
    "deck_audit",
    {
      description:
        "Audit an imported deck (deck.ir.json or its folder; or a deck, imported first into `out`): per slide word count, bullets, text below 40 px, contrast measured on the render, density, repeated layouts, hero-number candidates, charts, missing notes, story-arc signals; deck pacing, transitions, and a frame trace for live decks. Writes audit.json and audit.md; returns the findings and the contact sheet of the reference slides.",
      inputSchema: {
        target: z.string().describe("deck.ir.json, its folder, or a deck to import first."),
        out: z.string().optional().describe("Where to write (and import to, for a deck). Default: next to the IR."),
        trace: z.boolean().optional().describe("Frame-trace live decks (default true)."),
      },
    },
    wrap(async (a: { target: string; out?: string; trace?: boolean }) => {
      const r = await runAudit(resolve(a.target), { out: a.out && resolve(a.out), trace: a.trace });
      const per = r.audit.slides.map((s) => `${s.index}. ${s.title ?? ""}: ${s.words} words${s.flags.length ? ` · ${s.flags.join("; ")}` : ""}`);
      return [...(r.sheet ? [await png(r.sheet)] : []), { type: "text", text: [...r.audit.summary.map((s) => `- ${s}`), "", ...per, "", `${r.md}\n${r.json}`].join("\n") }];
    }),
  );

  server.registerTool(
    "ir_slide",
    {
      description: "One slide of an imported deck: its IR (blocks with text runs, boxes in 1920×1080 design units, images, chart data, tables, notes, builds, number candidates) and its reference render. Read every slide you plan to upgrade.",
      inputSchema: { ir: z.string().describe("deck.ir.json or its folder."), slide: z.number().int().min(1).describe("1-based slide index.") },
    },
    wrap(async (a: { ir: string; slide: number }) => {
      const { ir, dir } = await readIr(resolve(a.ir));
      const s = ir.slides.find((x) => x.index === a.slide);
      if (!s) throw new Error(`no slide ${a.slide} (the deck has ${ir.slides.length})`);
      return [...(s.reference ? [await png(join(dir, s.reference))] : []), { type: "text", text: JSON.stringify(s, null, 1) }];
    }),
  );

  server.registerTool(
    "deck_port",
    {
      description:
        "Build a new lumen-deck deck from an approved upgrade plan (upgrade-plan.json; see the lumen-deck:upgrade skill): scaffolds the starter, adds each planned scene through the catalog actions with its options, transitions and post grade, copies imported assets to public/import/, carries speaker notes. Returns the steps and a coverage check (what from the original is not carried). Then npm install, build, and verify.",
      inputSchema: {
        ir: z.string().describe("deck.ir.json or its folder."),
        plan: z.string().describe("upgrade-plan.json."),
        out: z.string().describe("New deck folder (must not exist or be empty)."),
        install: z.boolean().optional().describe("Run npm install afterwards."),
      },
    },
    wrap(async (a: { ir: string; plan: string; out: string; install?: boolean }) => {
      const r = await port(resolve(a.ir), resolve(a.plan), { out: resolve(a.out), install: a.install });
      const cov = r.coverage;
      return [
        {
          type: "text",
          text: [
            `${r.dir}: ${r.scenes.length} scenes (${r.scenes.join(", ")})`,
            ...r.steps.map((s) => `${s.action}: ${s.summary}`),
            ...r.notes.map((n) => `note: ${n}`),
            `coverage: ${Math.round(cov.words * 100)}% of original words${cov.unplanned.length ? `; not in plan: slides ${cov.unplanned.join(", ")}` : ""}`,
            ...cov.missing.map((m) => `not carried (slide ${m.slide}): ${m.text}`),
          ].join("\n"),
        },
      ];
    }),
  );
}
