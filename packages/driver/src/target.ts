// What a deck can be opened from: a URL, a built .html file (its folder is served), or a project
// directory (its own Vite dev server is started, and stopped on close).
import { spawn, type ChildProcess } from "node:child_process";
import { createServer, type Server } from "node:http";
import { createServer as createNetServer } from "node:net";
import { existsSync, readFileSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { basename, dirname, extname, join, resolve, sep } from "node:path";
import { createDeckServer, readSidecar, type DeckSource } from "@lumen-deck/adapters/node";

/** Ports tools may take; `LUMEN_DECK_PORTS=5320-5330` narrows them. */
export const PORTS = (() => {
  const m = /^(\d+)-(\d+)$/.exec(process.env.LUMEN_DECK_PORTS ?? "");
  return m ? { from: Number(m[1]), to: Number(m[2]) } : { from: 5310, to: 5330 };
})();

export interface ServeOptions {
  /**
   * Adapter to inject ("auto", "none", "reveal", "virtual", …). Default: "auto" for files, static
   * folders and URLs; "none" for projects (their own dev server runs the lumen-deck engine).
   */
  adapter?: string;
  /** Adapter options (chapters, duration…); a sidecar next to the deck is read too. */
  options?: Record<string, unknown>;
}

export interface Served {
  /** Page URL, before the driver adds its own query parameters. */
  url: string;
  kind: "url" | "file" | "project";
  /** Project directory (for `project`), the file's folder (for `file`), else the cwd. */
  root: string;
  close(): Promise<void>;
}

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css",
  ".json": "application/json", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp",
  ".svg": "image/svg+xml", ".woff2": "font/woff2", ".woff": "font/woff", ".wasm": "application/wasm",
  ".mp3": "audio/mpeg", ".ogg": "audio/ogg", ".mp4": "video/mp4", ".glb": "model/gltf-binary", ".ktx2": "image/ktx2",
};

function portFree(port: number): Promise<boolean> {
  return new Promise((done) => {
    const s = createNetServer();
    s.once("error", () => done(false));
    s.listen(port, "127.0.0.1", () => s.close(() => done(true)));
  });
}

export async function freePort(from = PORTS.from, to = PORTS.to): Promise<number> {
  for (let p = from; p <= to; p++) if (await portFree(p)) return p;
  throw new Error(`no free port in ${from}-${to}`);
}

export async function open(target: string, o: ServeOptions = {}): Promise<Served> {
  const injecting = (kind: Served["kind"]) => (o.adapter ?? (kind === "project" ? "none" : "auto")) !== "none";
  if (/^https?:\/\//.test(target)) {
    if (!injecting("url")) return { url: target, kind: "url", root: process.cwd(), close: async () => {} };
    const u = new URL(target);
    return front({ upstream: u.origin }, u.pathname + u.search + u.hash, "url", process.cwd(), o);
  }
  const [file, suffix = ""] = target.split(/(?=[#?])/);
  const path = resolve(file);
  if (!existsSync(path)) throw new Error(`no such file or directory: ${file}`);
  const options = { ...(await readSidecar(path)), ...o.options };
  if (statSync(path).isDirectory()) {
    if (!isProject(path)) return front({ dir: path }, `/${suffix}`, "file", path, { ...o, options });
    const dev = await devServer(path, suffix);
    if (!injecting("project")) return dev;
    try {
      const fr = await front({ upstream: new URL(dev.url).origin }, `/${suffix}`, "project", path, { ...o, options });
      return { ...fr, close: () => fr.close().finally(() => dev.close()) };
    } catch (e) {
      await dev.close();
      throw e;
    }
  }
  if (!injecting("file")) return serveFile(path, suffix);
  return front({ dir: dirname(path) }, `/${encodeURIComponent(basename(path))}${suffix}`, "file", dirname(path), { ...o, options });
}

/** A folder whose deck needs its own dev server: it has vite, or a dev script. */
export function isProject(dir: string): boolean {
  const pkg = join(dir, "package.json");
  if (!existsSync(pkg)) return false;
  try {
    const p = JSON.parse(readFileSync(pkg, "utf8")) as { scripts?: Record<string, string>; dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
    return !!p.scripts?.dev || !!p.dependencies?.vite || !!p.devDependencies?.vite;
  } catch {
    return false;
  }
}

/** Our own server in front of the deck, injecting the adapter into its pages. */
async function front(source: DeckSource, page: string, kind: Served["kind"], root: string, o: ServeOptions): Promise<Served> {
  const deck = createDeckServer({ source, adapter: o.adapter ?? "auto", options: o.options });
  const srv: Server = createServer((req, res) => deck.handle(req, res));
  srv.on("upgrade", (req, socket, head) => deck.upgrade(req, socket, head));
  const port = await freePort();
  await new Promise<void>((done, fail) => srv.once("error", fail).listen(port, "127.0.0.1", done));
  return {
    url: `http://127.0.0.1:${port}${page}`,
    kind,
    root,
    close: () => new Promise((done) => (srv.closeAllConnections?.(), srv.close(() => done()))),
  };
}

async function serveFile(path: string, suffix: string): Promise<Served> {
  const root = dirname(path);
  const srv: Server = createServer(async (req, res) => {
    const rel = decodeURIComponent(new URL(req.url ?? "/", "http://x").pathname);
    const p = join(root, rel === "/" ? basename(path) : rel);
    if (!p.startsWith(root + sep) && p !== root) return void res.writeHead(403).end();
    const body = await readFile(p).catch(() => null);
    if (!body) return void res.writeHead(404).end();
    res.writeHead(200, { "content-type": TYPES[extname(p).toLowerCase()] ?? "application/octet-stream", "cache-control": "no-store" }).end(body);
  });
  const port = await freePort();
  await new Promise<void>((done, fail) => srv.once("error", fail).listen(port, "127.0.0.1", done));
  return {
    url: `http://127.0.0.1:${port}/${encodeURIComponent(basename(path))}${suffix}`,
    kind: "file",
    root,
    close: () => new Promise((done) => srv.close(() => done())),
  };
}

/** The project's own `vite` (walking up for hoisted workspaces). */
export function viteBin(dir: string): string {
  for (let d = dir; ; d = dirname(d)) {
    const bin = join(d, "node_modules", "vite", "bin", "vite.js");
    if (existsSync(bin)) return bin;
    if (dirname(d) === d) throw new Error(`vite not found for ${dir}: run npm install there`);
  }
}

async function devServer(dir: string, suffix: string): Promise<Served> {
  if (!existsSync(join(dir, "package.json"))) throw new Error(`${dir} is not a project (no package.json)`);
  const port = await freePort();
  let vite: string | null = null;
  try {
    vite = viteBin(dir);
  } catch {}
  // Not a Vite project: its own dev script, told the port the common ways (flag and $PORT).
  const [cmd, args] = vite
    ? [process.execPath, [vite, "--port", String(port), "--strictPort", "--host", "127.0.0.1", ...(await bypassLock(dir))]]
    : [process.platform === "win32" ? "npm.cmd" : "npm", ["run", "dev", "--", "--port", String(port)]];
  const child = spawn(cmd, args, {
    cwd: dir,
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, BROWSER: "none", FORCE_COLOR: "0", PORT: String(port) },
  });
  let log = "";
  child.stdout!.on("data", (d) => (log = (log + d).slice(-4000)));
  child.stderr!.on("data", (d) => (log = (log + d).slice(-4000)));
  const kill = () => child.kill("SIGTERM");
  process.once("exit", kill);
  const url = `http://127.0.0.1:${port}/`;
  try {
    await waitHttp(url, child, 30000);
  } catch (e) {
    kill();
    throw new Error(`${(e as Error).message}\n${log}`);
  }
  return {
    url: url + suffix,
    kind: "project",
    root: dir,
    close: () => stop(child).finally(() => process.off("exit", kill)),
  };
}

async function waitHttp(url: string, child: ChildProcess, ms: number) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (child.exitCode !== null) throw new Error(`the dev server exited with code ${child.exitCode}`);
    try {
      if ((await fetch(url)).ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`the dev server did not answer on ${url} within ${ms / 1000}s`);
}

function stop(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null) return Promise.resolve();
  return new Promise((done) => {
    const force = setTimeout(() => child.kill("SIGKILL"), 3000);
    child.once("exit", () => (clearTimeout(force), done()));
    child.kill("SIGTERM");
  });
}

/**
 * Vite ≥ 8 refuses a second dev server per project unless told otherwise; ours is a throwaway
 * inspection instance next to the user's own, so it bypasses the lock where the flag exists.
 */
async function bypassLock(dir: string): Promise<string[]> {
  try {
    const pkg = JSON.parse(await readFile(join(dirname(dirname(viteBin(dir))), "package.json"), "utf8")) as { version: string };
    return Number(pkg.version.split(".")[0]) >= 8 ? ["--bypass-lock"] : [];
  } catch {
    return [];
  }
}
