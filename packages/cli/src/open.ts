// `studio open <folder | file.html | URL>`: the studio for a deck that was not built with
// lumen-deck, without touching its project. One local server answers for both:
//   /__studio…        the studio (its Vite plugin, on a private Vite server in middleware mode)
//   /deck/…           the deck: static files, a proxied URL, or the project's own dev server,
//                     with the adapter injected into every page
//   anything else     also the deck, so its root-absolute URLs (/assets/x.js, /@vite/client) work
import { spawn } from "node:child_process";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { existsSync, statSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { createRequire } from "node:module";
import { createDeckServer, readSidecar, type DeckSource } from "@lumen-deck/adapters/node";
import { PORTS, freePort, isProject, serve, type Served } from "@lumen-deck/driver";

export interface OpenOptions {
  adapter?: string;
  port?: number;
  open?: boolean;
  /** Adapter options from flags (chapters, duration). */
  options?: Record<string, unknown>;
}

/** The studio's private Vite has this base, and the plugin serves the studio right at it. */
const UI = "/__studio/";
const MOUNT = "/deck";

export interface StudioServer {
  url: string;
  deckUrl: string;
  close(): Promise<void>;
}

export async function openStudio(target: string, o: OpenOptions = {}): Promise<StudioServer> {
  const isUrl = /^https?:\/\//.test(target);
  const local = isUrl ? null : resolve(target);
  if (local && !existsSync(local)) throw new Error(`no such file or directory: ${target}`);
  const options = { ...(local ? await readSidecar(local) : null), ...o.options };

  let source: DeckSource, page: string, dev: Served | null = null;
  if (isUrl) {
    const u = new URL(target);
    source = { upstream: u.origin };
    page = u.pathname + u.search;
  } else if (statSync(local!).isDirectory()) {
    if (isProject(local!)) {
      dev = await serve(local!, { adapter: "none" });
      source = { upstream: new URL(dev.url).origin };
    } else source = { dir: local! };
    page = "/";
  } else {
    source = { dir: dirname(local!) };
    page = `/${encodeURIComponent(basename(local!))}`;
  }
  const deck = createDeckServer({ source, adapter: o.adapter ?? "auto", options });

  const tmp = await mkdtemp(join(tmpdir(), "lumen-deck-open-"));
  const project = local ? (statSync(local).isDirectory() ? local : dirname(local)) : tmp;
  const { vite, plugin } = await studioVite(tmp, project, `${MOUNT}${page}`, local ? basename(project) : new URL(target).host);

  const studio = (req: IncomingMessage, res: ServerResponse, url: string) => {
    req.url = url;
    vite.middlewares(req, res, () => void res.writeHead(404).end());
  };
  const srv = createServer((req, res) => {
    const url = req.url ?? "/";
    const path = url.split("?")[0];
    if (path === UI.slice(0, -1) || path.startsWith(UI)) return studio(req, res, url);
    if (path === MOUNT || path.startsWith(`${MOUNT}/`)) return deck.handle(req, res, url.slice(MOUNT.length) || "/");
    deck.handle(req, res, url);
  });
  srv.on("upgrade", (req, socket, head) => {
    const url = req.url ?? "/";
    // The studio's own sockets (live collaboration) first.
    if (url.startsWith(UI) && plugin.api.upgrade(req, socket, head)) return;
    deck.upgrade(req, socket, head, url.startsWith(`${MOUNT}/`) ? url.slice(MOUNT.length) : url);
  });

  const port = o.port ?? (await freePort(5320, PORTS.to));
  await new Promise<void>((done, fail) => srv.once("error", fail).listen(port, "127.0.0.1", done));
  const base = `http://localhost:${port}`;
  const url = `${base}/__studio`;
  if (o.open !== false) openBrowser(url);
  return {
    url,
    deckUrl: `${base}${MOUNT}${page}`,
    async close() {
      srv.closeAllConnections();
      await new Promise<void>((done) => srv.close(() => done()));
      await vite.close();
      await dev?.close();
      await rm(tmp, { recursive: true, force: true });
    },
  };
}

/** The studio's Vite: middleware mode, rooted in a temp folder, HMR off (the studio has its own channel). */
async function studioVite(tmp: string, project: string, deck: string, name: string) {
  const req = createRequire(import.meta.url);
  const { createServer: createVite, searchForWorkspaceRoot } = (await import("vite")) as typeof import("vite");
  const { lumenDeck } = (await import("@lumen-deck/studio/vite")) as typeof import("@lumen-deck/studio/vite");
  const pluginDir = dirname(req.resolve("@lumen-deck/studio/vite"));
  const plugin = lumenDeck({ path: "/", deck, project: name, dataDir: join(project, ".studio") });
  const vite = await createVite({
    configFile: false,
    root: tmp,
    base: UI,
    cacheDir: join(tmp, ".vite"),
    appType: "custom",
    logLevel: "warn",
    clearScreen: false,
    server: { middlewareMode: true, hmr: false, fs: { allow: [searchForWorkspaceRoot(pluginDir), tmp] } },
    optimizeDeps: { entries: [join(pluginDir, "client", "main.ts")] },
    // Pins go next to the deck, as with `studio dev`.
    plugins: [plugin],
  });
  return { vite, plugin: plugin as typeof plugin & { api: { upgrade(req: IncomingMessage, socket: import("node:stream").Duplex, head: Buffer): boolean } } };
}

function openBrowser(url: string) {
  const [cmd, args] = process.platform === "darwin" ? ["open", [url]] : process.platform === "win32" ? ["cmd", ["/c", "start", "", url]] : ["xdg-open", [url]];
  spawn(cmd, args, { stdio: "ignore", detached: true }).on("error", () => console.error(`open ${url} in your browser`)).unref();
}
