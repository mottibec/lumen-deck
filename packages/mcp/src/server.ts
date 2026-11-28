// MCP stdio server over @lumen-deck/driver: lets Claude open a deck, read its structure, look at
// any moment of it on the real GPU, measure it and tweak it.
import { existsSync, statSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { Driver, closeBrowsers, diff, formatCheck, formatTrace, parseRect, parseSize, type OpenOptions } from "@lumen-deck/driver";
import { registerCatalogTools } from "./catalog-tools.ts";
import { registerImporterTools } from "./importer-tools.ts";
import { registerStudioTools } from "./studio-tools.ts";

let deck: Driver | null = null;
let opened: { target: string; opts: OpenOptions } | null = null;

/** Nearest folder with a package.json at or above `p`. */
function projectOf(p: string): string {
  let d = existsSync(p) && statSync(p).isDirectory() ? p : dirname(p);
  for (; ; d = dirname(d)) {
    if (existsSync(join(d, "package.json"))) return d;
    if (dirname(d) === d) return process.cwd();
  }
}

const shotsDir = () => process.env.LUMEN_DECK_SHOTS ?? join(deck?.served.kind === "url" ? process.cwd() : projectOf(deck!.served.root), "shots");

async function open(target: string, opts: OpenOptions) {
  await deck?.close().catch(() => {});
  deck = null;
  deck = await Driver.open(target, opts);
  opened = { target, opts };
  return deck;
}

/** The open deck, opening the working directory's project on first use. */
async function current(): Promise<Driver> {
  if (deck) return deck;
  return open(process.cwd(), { size: "1280x720" });
}

async function save(name: string, png: Buffer): Promise<string> {
  const dir = shotsDir();
  await mkdir(dir, { recursive: true });
  const file = join(dir, name.replace(/[^\w@.#-]+/g, "_"));
  await writeFile(file, png);
  return file;
}

const rel = (f: string) => (relative(process.cwd(), f).startsWith("..") ? f : relative(process.cwd(), f) || f);
const text = (t: string) => ({ content: [{ type: "text" as const, text: t }] });
const image = (png: Buffer, caption: string) => ({
  content: [
    { type: "image" as const, data: png.toString("base64"), mimeType: "image/png" },
    { type: "text" as const, text: caption },
  ],
});
const fail = (e: unknown) => ({ content: [{ type: "text" as const, text: `error: ${e instanceof Error ? e.message : String(e)}` }], isError: true });
const tool = <A>(fn: (a: A) => Promise<{ content: ({ type: "text"; text: string } | { type: "image"; data: string; mimeType: string })[] }>) => async (a: A) => {
  try {
    return await fn(a);
  } catch (e) {
    return fail(e);
  }
};

const size = z.string().regex(/^\d+x\d+$/).optional().describe('Viewport "WxH". Default 1280x720; 1920x1080 for detail, 390x844 for a phone.');
const scene = z.union([z.string(), z.number().int()]).optional().describe("Scene id, or 1-based index. Default: the current scene.");
const beat = z.number().int().min(1).optional().describe("1-based beat, as in routes (#intro-2).");
const t = z.number().min(0).optional().describe("Seconds of progress into the beat. Default: the end of its motion.");

const server = new McpServer({ name: "lumen-deck", version: "0.1.0" });

server.registerTool(
  "deck_open",
  {
    description:
      "Open a deck in real-GPU Chromium. target: a project directory (its dev server is started), a static folder, a built .html file, or a URL. Default: the working directory. Decks not built with lumen-deck (reveal.js, Slidev, impress.js, any animated page) are driven through an injected adapter. Replaces any open deck. Returns its info, including the adapter and its capabilities.",
    inputSchema: {
      target: z.string().optional(),
      size,
      headed: z.boolean().optional().describe("Show the browser window."),
      adapter: z
        .enum(["auto", "none", "engine", "reveal", "slidev", "impress", "virtual"])
        .optional()
        .describe('How to drive a deck not built with lumen-deck. Default "auto" for files, folders and URLs, "none" for projects. "virtual" turns any animated page into a seekable timeline.'),
      chapters: z.array(z.number().min(0)).optional().describe("virtual adapter: chapter start times in seconds; each becomes a scene."),
      duration: z.number().positive().optional().describe("virtual adapter: timeline length in seconds."),
    },
  },
  tool(async (a: { target?: string; size?: string; headed?: boolean; adapter?: string; chapters?: number[]; duration?: number }) => {
    const target = a.target && !/^https?:/.test(a.target) ? resolve(a.target) : (a.target ?? process.cwd());
    const adapterOptions = a.chapters || a.duration ? { chapters: a.chapters, duration: a.duration } : undefined;
    const d = await open(target, { size: a.size ?? "1280x720", headed: a.headed, adapter: a.adapter, adapterOptions });
    const info = await d.info();
    const caps = Object.entries(info.capabilities).map(([k, v]) => `${k}=${v}`).join(" ");
    return text(`opened ${info.title} at ${info.url}\nadapter: ${info.adapter} (${caps})\nGPU: ${info.renderer}\n${outline(info.scenes)}\nshots go to ${rel(shotsDir())}`);
  }),
);

function outline(scenes: Awaited<ReturnType<Driver["scenes"]>>) {
  return scenes
    .map((s) => `${s.index}. ${s.id} "${s.title}" enter=${s.enter.name} beats: ${s.beats.map((b, i) => `${i + 1}[${b.delay ? `${b.delay}+` : ""}${b.dur}s hold ${b.hold}]`).join(" ")}`)
    .join("\n");
}

server.registerTool(
  "deck_info",
  {
    description: "Title, GPU renderer, current position, tweaks, error count, and every scene: id, title, beats (delay, dur, hold seconds), transition in, and presenter notes.",
    inputSchema: {},
  },
  tool(async () => {
    const info = await (await current()).info();
    return text(JSON.stringify(info, null, 1));
  }),
);

server.registerTool(
  "deck_check",
  {
    description: "Run the Studio Protocol conformance checks against the open deck (window.deck): structure, navigation, stepping, determinism. Use after deck_open on a deck driven by an adapter.",
    inputSchema: {},
  },
  tool(async () => text(formatCheck(await (await current()).check()))),
);

server.registerTool(
  "deck_shot",
  {
    description:
      "Render one exact moment (paused, deterministic) and return it as an image. Default: the current scene's last beat at the end of its motion. Also saved under shots/.",
    inputSchema: { scene, beat, t, size, quality: z.number().min(0.25).max(1).optional().describe("Render scale (the image stays at size). Default 1.") },
  },
  tool(async (a: { scene?: string | number; beat?: number; t?: number; size?: string; quality?: number }) => {
    const d = await current();
    const png = await d.shot(a);
    const p = (await d.info()).position;
    const [w, h] = parseSize(a.size);
    const file = await save(`${p.scene}-${p.beat}${a.t !== undefined ? `@${a.t}` : ""}-${w}x${h}.png`, png);
    return image(png, `${p.route}${a.t !== undefined ? `@${a.t}` : " (end of motion)"} · ${w}×${h} · ${rel(file)}${errorTail(d)}`);
  }),
);

server.registerTool(
  "deck_transition",
  {
    description: "Render the transition into scene `to` at progress p (0..1) as an image: use p=0, 0.5, 1 to check a cut's endpoints match.",
    inputSchema: { to: z.union([z.string(), z.number().int()]).describe("Incoming scene id or 1-based index."), p: z.number().min(0).max(1), size },
  },
  tool(async (a: { to: string | number; p: number; size?: string }) => {
    const d = await current();
    const png = await d.transition(a);
    const [w, h] = parseSize(a.size);
    const file = await save(`transition-${a.to}-p${Math.round(a.p * 100)}-${w}x${h}.png`, png);
    return image(png, `transition into ${a.to} at p=${a.p} · ${rel(file)}${errorTail(d)}`);
  }),
);

server.registerTool(
  "deck_sheet",
  {
    description: "Contact sheet: `frames` moments spread over one beat (or the whole scene if beat is omitted), labelled with routes. Good for judging motion at a glance.",
    inputSchema: { scene, beat, frames: z.number().int().min(2).max(24).optional().describe("Default 6."), size },
  },
  tool(async (a: { scene?: string | number; beat?: number; frames?: number; size?: string }) => {
    const d = await current();
    const png = await d.sheet(a);
    const p = (await d.info()).position;
    const file = await save(`sheet-${p.scene}${a.beat ? `-${a.beat}` : ""}.png`, png);
    return image(png, `sheet of ${p.scene}${a.beat ? ` beat ${a.beat}` : ""} · ${rel(file)}${errorTail(d)}`);
  }),
);

const shotSpec = z
  .object({ file: z.string().optional().describe("A PNG on disk instead of a render."), scene, beat, t })
  .describe("A PNG file, or a moment to render.");

server.registerTool(
  "deck_diff",
  {
    description:
      "Compare two images (rendered moments and/or PNG files) and report mean/max channel difference (0..255) and the fraction of changed pixels, optionally inside rect. E.g. a transition endpoint vs the scene's shot, or before/after a change.",
    inputSchema: { a: shotSpec, b: shotSpec, size, rect: z.string().optional().describe('"x,y,w,h" in pixels.') },
  },
  tool(async (a: { a: z.infer<typeof shotSpec>; b: z.infer<typeof shotSpec>; size?: string; rect?: string }) => {
    const get = async (s: z.infer<typeof shotSpec>) => (s.file ? readFile(resolve(s.file)) : (await current()).shot({ ...s, size: a.size }));
    const r = diff(await get(a.a), await get(a.b), a.rect ? parseRect(a.rect) : undefined);
    return text(`mean ${r.mean.toFixed(3)}  max ${r.max}  changed ${(r.changed * 100).toFixed(2)}% (> ${r.threshold})  over ${r.rect.w}x${r.rect.h}+${r.rect.x}+${r.rect.y}`);
  }),
);

server.registerTool(
  "deck_trace",
  {
    description:
      "Play live from (scene, beat) for secs and time every frame: rAF percentiles, hitches (frames > 1.5x median), JS ms per frame, and the slowest frames tagged with scene/beat/seconds. Headless Chromium paces at 60 Hz: judge work per frame against the budget.",
    inputSchema: {
      scene,
      beat,
      secs: z.number().min(1).max(60).optional().describe("Default 8."),
      size,
      autoplay: z.boolean().optional().describe("Advance beats and scenes on their own."),
      budget: z.number().optional().describe("ms per frame, default 8.3 (120 Hz)."),
    },
  },
  tool(async (a: { scene?: string | number; beat?: number; secs?: number; size?: string; autoplay?: boolean; budget?: number }) => {
    const r = await (await current()).trace({ ...a, budget: a.budget ?? 8.3 });
    return text(formatTrace(r));
  }),
);

server.registerTool(
  "deck_tweaks",
  { description: "List live tweak values (name, value, default, min, max, step) the scenes registered with ctx.tweak.", inputSchema: {} },
  tool(async () => text(JSON.stringify(await (await current()).tweaks(), null, 1))),
);

server.registerTool(
  "deck_set_tweak",
  {
    description: "Set a tweak value (takes effect next frame; reset by reload). Follow with deck_shot to see it. Write the value you settle on into the scene's code.",
    inputSchema: { name: z.string(), value: z.number() },
  },
  tool(async (a: { name: string; value: number }) => {
    const t = await (await current()).tweak(a.name, a.value);
    return text(`${t.name} = ${t.value} (default ${t.default}, range ${t.min}..${t.max})`);
  }),
);

server.registerTool(
  "deck_errors",
  {
    description: "Errors since the page last loaded: deck errors (shader compile with file:line, scene runtime), page errors, console errors, failed requests.",
    inputSchema: { clear: z.boolean().optional() },
  },
  tool(async (a: { clear?: boolean }) => {
    const d = await current();
    const errs = d.errors();
    if (a.clear) d.clearErrors();
    return text(errs.length ? errs.map((e) => `[${e.source}${e.kind ? `/${e.kind}` : ""}${e.scene ? ` ${e.scene}` : ""}] ${e.file ? `${e.file}${e.line ? `:${e.line}` : ""} ` : ""}${e.message}`).join("\n") : "no errors");
  }),
);

server.registerTool(
  "deck_reload",
  { description: "Reload the page (after edits Vite could not hot-apply, or to reset tweaks). Restarts the dev server if it died.", inputSchema: {} },
  tool(async () => {
    const d = await current();
    try {
      await d.reload();
    } catch {
      await open(opened!.target, opened!.opts);
    }
    const info = await deck!.info();
    return text(`reloaded ${info.title}: ${info.scenes.length} scenes, ${info.errors} error(s)`);
  }),
);

server.registerTool(
  "deck_eval",
  {
    description: "Escape hatch: evaluate a JS expression (or a function body with return) in the page and get its JSON value. `deck` is window.deck (go, pause, step, config, tweaks…).",
    inputSchema: { expr: z.string() },
  },
  tool(async (a: { expr: string }) => text(JSON.stringify(await (await current()).evaluate(a.expr), null, 1) ?? "null")),
);

function errorTail(d: Driver) {
  const n = d.errors().length;
  return n ? ` · ${n} error(s): call deck_errors` : "";
}

async function shutdown() {
  await deck?.close().catch(() => {});
  await closeBrowsers();
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
process.stdin.on("close", shutdown);

registerCatalogTools(server, () => deck);
registerImporterTools(server);
registerStudioTools(server, () => deck);

await server.connect(new StdioServerTransport());
