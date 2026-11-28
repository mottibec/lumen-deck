import { spawn } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import { Driver, closeBrowsers, diff, formatTrace, parseRect, parseSize, viteBin, type SceneInfo } from "@lumen-deck/driver";
import { num, parseArgs, sceneRef, str, type Args } from "./args.ts";
import { scaffold } from "./new.ts";
import { exportPdf, exportStills, exportVideo } from "./export.ts";
import { rehearse } from "./rehearse.ts";
import { doctor } from "./doctor.ts";
import { openStudio } from "./open.ts";
import { CATALOG_HELP, catalogCommands } from "./catalog.ts";
import { IMPORTER_HELP, importerCommands } from "./importer.ts";
import { formatCheck } from "@lumen-deck/driver";

const HELP = `studio — build, verify and deliver lumen-deck presentations

  studio new <dir> [--title "My talk"]          scaffold a deck (Vite + TS + engine + studio)
  studio dev [--share [--tunnel]] [-- <vite args>]
                                                dev server, opens the studio at /__studio; --share invites
                                                teammates (LAN links, --tunnel adds a Cloudflare link)
  studio open <folder | file.html | URL> [--adapter auto|reveal|slidev|impress|virtual|none]
              [--port 5320] [--no-open] [--chapters 0,12.5,30] [--duration 40]
                                                the studio for any deck (reveal.js, Slidev, impress.js,
                                                a custom WebGL page…) without changing its project
  studio check [target] [--adapter x]           Studio Protocol conformance of the deck on window.deck
  studio build [--entry page.html]              single-file build into dist/
  studio shoot [target] [--scene id --beat n --t s] [--size WxH] [--quality q] [--out f.png]
                                                one PNG; without --scene, every scene's last beat
  studio sheet [target] --scene id [--beat n] [--frames 6] [--size WxH] [--out f.png]
  studio trace [target] [--scene id --beat n] [--secs 8] [--size WxH] [--autoplay] [--budget ms] [--json]
  studio diff a.png b.png [--rect x,y,w,h]
  studio export [target] [--video out.mp4] [--stills dir/] [--pdf out.pdf]
                [--fps 60] [--size 1920x1080] [--from scene-beat] [--to scene-beat] [--audio]
  studio rehearse <built.html> [--size 1920x1080] [--secs n] [--budget ms (default: the display's refresh)]
  studio doctor
${CATALOG_HELP}
${IMPORTER_HELP}

target: a project folder (default ".", starts its dev server), a built .html file, a static folder,
or a URL. Decks not built with lumen-deck get an adapter injected (--adapter, default auto).
Beats are 1-based, as in routes (#intro-2@1.5). --headed shows the browser.`;

const rel = (p: string) => (relative(process.cwd(), p).startsWith("..") ? p : relative(process.cwd(), p) || p);

async function withDeck<T>(a: Args, fn: (d: Driver) => Promise<T>, size?: string): Promise<T> {
  const target = a.pos[1] ?? ".";
  const d = await Driver.open(/^https?:/.test(target) ? target : resolve(target), {
    size: size ?? str(a, "size") ?? "1280x720",
    headed: a.flags.headed === true,
    adapter: str(a, "adapter"),
    adapterOptions: adapterFlags(a),
  });
  try {
    const out = await fn(d);
    const errs = d.errors();
    if (errs.length) {
      console.error(`\n${errs.length} error(s) in the page:`);
      for (const e of errs.slice(0, 10)) console.error(`  [${e.source}${e.scene ? ` ${e.scene}` : ""}] ${e.message.split("\n")[0]}`);
      process.exitCode = 1;
    }
    return out;
  } finally {
    await d.close();
    await closeBrowsers();
  }
}

/** --chapters 0,12.5:Build,30 and --duration 40, for the virtual clock. */
function adapterFlags(a: Args): Record<string, unknown> | undefined {
  const o: Record<string, unknown> = {};
  const ch = str(a, "chapters");
  if (ch) o.chapters = ch.split(",").map((x) => {
    const [t, ...title] = x.split(":");
    return title.length ? { t: Number(t), title: title.join(":") } : Number(t);
  });
  if (num(a, "duration") !== undefined) o.duration = num(a, "duration");
  return Object.keys(o).length ? o : undefined;
}

async function write(file: string, data: Uint8Array) {
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, data);
  console.log(rel(file));
}

function runVite(args: string[], cwd = process.cwd(), env?: Record<string, string>): Promise<number> {
  return new Promise((done) => {
    const child = spawn(process.execPath, [viteBin(cwd), ...args], { cwd, stdio: "inherit", env: env ? { ...process.env, ...env } : process.env });
    child.on("close", (c) => done(c ?? 1));
  });
}

const commands: Record<string, (a: Args) => Promise<void>> = {
  async new(a) {
    const dir = a.pos[1];
    if (!dir) throw new Error("usage: studio new <dir> [--title ...]");
    const { dir: out, deps } = await scaffold(dir, { title: str(a, "title") });
    console.log(`created ${rel(out)}  (engine ${deps.engine})\n\n  cd ${rel(out)}\n  npm install\n  npx playwright install chromium\n  npm run dev`);
  },

  async dev(a) {
    // The studio plugin reads these: listen on the LAN behind invite links, optionally tunnelled.
    const env = a.flags.share || a.flags.tunnel ? { LUMEN_DECK_SHARE: "1", ...(a.flags.tunnel ? { LUMEN_DECK_TUNNEL: "1" } : {}) } : undefined;
    process.exitCode = await runVite(["--open", "/__studio", ...a.rest], process.cwd(), env);
  },

  async open(a) {
    const target = a.pos[1];
    if (!target) throw new Error("usage: studio open <folder | file.html | URL> [--adapter x] [--port 5320] [--no-open]");
    const s = await openStudio(target, { adapter: str(a, "adapter"), port: num(a, "port"), open: a.flags["no-open"] !== true, options: adapterFlags(a) });
    console.log(`studio  ${s.url}\ndeck    ${s.deckUrl}\n\nCtrl+C to stop`);
    await new Promise<void>((done) => {
      for (const sig of ["SIGINT", "SIGTERM"] as const) process.once(sig, () => done());
    });
    await s.close();
  },

  async check(a) {
    await withDeck(a, async (d) => {
      const r = await d.check();
      console.log(formatCheck(r));
      if (!r.ok) process.exitCode = 1;
    });
  },

  async build(a) {
    const entry = str(a, "entry");
    if (!entry) {
      process.exitCode = await runVite(["build", ...a.rest]);
      return;
    }
    // vite's CLI has no entry flag: build through its API with the page as the rollup input.
    const req = createRequire(join(process.cwd(), "package.json"));
    const vite = (await import(pathToFileURL(req.resolve("vite")).href)) as typeof import("vite");
    await vite.build({ root: process.cwd(), build: { rollupOptions: { input: resolve(entry) } } });
  },

  async shoot(a) {
    const [w, h] = parseSize(str(a, "size"));
    await withDeck(a, async (d) => {
      const scene = sceneRef(a);
      const shots: { scene: string | number; beat?: number }[] = scene !== undefined ? [{ scene, beat: num(a, "beat") }] : (await d.scenes()).map((s: SceneInfo) => ({ scene: s.id }));
      for (const s of shots) {
        const png = await d.shot({ ...s, t: num(a, "t"), size: [w, h], quality: num(a, "quality") });
        const pos = (await d.info()).position;
        const t = num(a, "t");
        const o = str(a, "out");
        const out = o?.endsWith(".png") && shots.length === 1 ? resolve(o) : join(resolve(o ?? "shots"), `${pos.scene}-${pos.beat}${t !== undefined ? `@${t}` : ""}-${w}x${h}.png`);
        await write(out, png);
      }
    });
  },

  async sheet(a) {
    await withDeck(a, async (d) => {
      const png = await d.sheet({ scene: sceneRef(a), beat: num(a, "beat"), frames: num(a, "frames"), cols: num(a, "cols") });
      const pos = (await d.info()).position;
      await write(resolve(str(a, "out") ?? `shots/sheet-${pos.scene}${num(a, "beat") ? `-${num(a, "beat")}` : ""}.png`), png);
    });
  },

  async trace(a) {
    await withDeck(a, async (d) => {
      const r = await d.trace({ scene: sceneRef(a), beat: num(a, "beat"), secs: num(a, "secs"), autoplay: a.flags.autoplay === true, budget: num(a, "budget") });
      if (a.flags.json) console.log(JSON.stringify({ ...r, frames: undefined }, null, 1));
      else console.log(formatTrace(r));
    });
  },

  async diff(a) {
    const [fa, fb] = a.pos.slice(1);
    if (!fa || !fb) throw new Error("usage: studio diff a.png b.png [--rect x,y,w,h]");
    const r = diff(await readFile(fa), await readFile(fb), str(a, "rect") ? parseRect(str(a, "rect")!) : undefined);
    console.log(`mean ${r.mean.toFixed(3)}  max ${r.max}  changed ${(r.changed * 100).toFixed(2)}% (> ${r.threshold})  over ${r.rect.w}x${r.rect.h}+${r.rect.x}+${r.rect.y}`);
  },

  async export(a) {
    const video = str(a, "video"), stills = str(a, "stills"), pdf = str(a, "pdf");
    if (!video && !stills && !pdf) throw new Error("export what? --video out.mp4, --stills dir/, --pdf out.pdf");
    if (a.flags.audio && !video) throw new Error("--audio goes with --video");
    const size = str(a, "size") ?? "1920x1080";
    const range = { from: str(a, "from"), to: str(a, "to") };
    await withDeck(
      a,
      async (d) => {
        if (video) {
          const fps = num(a, "fps") ?? 60;
          const t0 = Date.now();
          const r = await exportVideo(d, resolve(video), { fps, size, ...range, audio: a.flags.audio === true });
          const snd = r.audio ? `, audio ${r.audio.secs.toFixed(2)} s (rms ${r.audio.rms.toFixed(3)})` : "";
          console.log(`${rel(resolve(video))}  ${r.frames} frames, ${r.secs.toFixed(2)} s at ${fps} fps, ${size}${snd}  (${((Date.now() - t0) / 1000).toFixed(1)} s)`);
        }
        if (stills) {
          const files = await exportStills(d, resolve(stills), { size, ...range });
          console.log(`${rel(resolve(stills))}/  ${files.length} stills`);
        }
        if (pdf) {
          const pages = await exportPdf(d, resolve(pdf), { size, ...range });
          console.log(`${rel(resolve(pdf))}  ${pages} pages`);
        }
      },
      size,
    );
  },

  async rehearse(a) {
    const target = a.pos[1];
    if (!target) throw new Error("usage: studio rehearse <built.html>");
    if (!/^https?:/.test(target) && (!existsSync(target) || !statSync(target).isFile())) console.error("! rehearsing from source: build first for the real thing (studio build)");
    await rehearse(/^https?:/.test(target) ? target : resolve(target), { size: str(a, "size"), secs: num(a, "secs"), budget: num(a, "budget") });
    await closeBrowsers();
  },

  async doctor() {
    if (!(await doctor())) process.exitCode = 1;
  },

  ...catalogCommands,
  ...importerCommands,
};

export async function main(argv: string[]): Promise<void> {
  const a = parseArgs(argv);
  const cmd = a.pos[0];
  if (!cmd || a.flags.help || cmd === "help") return void console.log(HELP);
  const run = commands[cmd];
  if (!run) {
    console.error(`unknown command "${cmd}"\n\n${HELP}`);
    process.exitCode = 2;
    return;
  }
  try {
    await run(a);
  } catch (e) {
    console.error(`error: ${e instanceof Error ? e.message : String(e)}`);
    await closeBrowsers();
    process.exitCode = 1;
  }
}
