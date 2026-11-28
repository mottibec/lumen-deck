// The studio's Vite plugin (dev server only): serves the studio page under one URL prefix (base +
// `path`), a hook script injected into the deck when it runs inside the studio (`?studio`), the
// control relay, source lookup for picked items, the Claude panel's API and agents board, the
// collaboration websocket (Yjs: comment threads and presence) and, when sharing, the access check
// in front of every request. In a worktree's preview server (worker mode) it only injects the hook.
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Duplex } from "node:stream";
import type { Socket } from "node:net";
import type { Plugin, ViteDevServer } from "vite";
import type { McpServerConfig } from "@anthropic-ai/claude-agent-sdk";
import { WebSocketServer } from "ws";
import QRCode from "qrcode";
import { resolveLoc, type Loc, type RawMap } from "./server/sourcemap.ts";
import { JobStore } from "./server/claude/store.ts";
import { AgentRunner } from "./server/claude/runner.ts";
import type { Approval, ClaudeRequest } from "./server/claude/types.ts";
import { Access, ROLES, lanAddresses, refuse, type Role } from "./server/share.ts";
import { hasCloudflared, startTunnel, type Tunnel } from "./server/tunnel.ts";
import { Hub, type Pin } from "./server/collab.ts";
import { Agents, type AgentsOptions } from "./server/agents.ts";
import { WORKER_ENV, Workers } from "./server/workers.ts";
import { repoOf } from "./server/git.ts";
import { Shots } from "./server/shots.ts";

export type { Pin, Reply } from "./server/collab.ts";
export type { Role } from "./server/share.ts";
export type { AgentsOptions } from "./server/agents.ts";

export interface LumenDeckOptions {
  /** URL path of the studio under Vite's base (default "/__studio"). */
  path?: string;
  /** URL of the deck page: relative to the base, or used as is when it starts with "/" or "http" (default: the index page). */
  deck?: string;
  /** Several decks in one studio, by id, e.g. `{ main: "index.html", launch: "launch.html" }` (overrides `deck`). */
  decks?: Record<string, string>;
  /** Folder for studio data such as pins.json: relative to the project root, or absolute (default ".studio"). */
  dataDir?: string;
  /** Key for per-project browser storage (default: the project folder's name). */
  project?: string;
  /** Claude in the studio (dev server only). `false` turns it off. */
  claude?: false | ClaudeOptions;
  /**
   * Share the studio with teammates: listen on the LAN, require an invite link (room token) for
   * every request, and print editor and viewer links. `tunnel` also opens a Cloudflare quick
   * tunnel for remote people (needs `cloudflared`). Default: off, or `studio dev --share [--tunnel]`.
   */
  share?: boolean | ShareOptions;
  /** Branch-per-agent jobs in git worktrees (on when the project is a git repo). `false`: every job edits the project directly. */
  agents?: false | AgentsOptions;
}

export interface ShareOptions {
  tunnel?: boolean;
  /** Fixed tokens instead of new random ones per run (tests). */
  tokens?: { editor: string; viewer: string };
}

export interface ClaudeOptions {
  /** Default true. */
  enabled?: boolean;
  /** Model id; default: the user's Claude Code default. */
  model?: string;
  /** lumen-deck Claude Code plugin folder whose skills to load (default: found next to the studio, if any). */
  plugin?: string | false;
  /** The verification MCP server (default: lumen-deck-mcp from the project's dependencies). */
  mcp?: McpServerConfig;
}

const CLIENT = fileURLToPath(new URL("./client/", import.meta.url));
const PKG = fileURLToPath(new URL("../", import.meta.url));
const CLIENT_DEPS = ["yjs", "y-protocols/sync", "y-protocols/awareness", "lib0/encoding", "lib0/decoding"];

function mcpServer(root: string, studioUrl: string): McpServerConfig {
  const env = { LUMEN_DECK_SHOTS: join(root, ".studio", "claude", "shots"), LUMEN_DECK_URL: studioUrl };
  for (const from of [root, PKG]) {
    try {
      const bin = createRequire(join(from, "package.json")).resolve("@lumen-deck/mcp/bin/lumen-deck-mcp.js");
      return { type: "stdio", command: process.execPath, args: [bin], env };
    } catch {
      /* try the next place */
    }
  }
  return { type: "stdio", command: "npx", args: ["--no-install", "lumen-deck-mcp"], env };
}

/** The engine package folder as the project resolves it (outside the project in a monorepo). */
function engineDir(root: string): string | undefined {
  for (const from of [root, PKG]) {
    try {
      return dirname(createRequire(join(from, "package.json")).resolve("@lumen-deck/engine/package.json"));
    } catch {
      /* try the next place */
    }
  }
  return undefined;
}

function pluginDir(): string | undefined {
  const dir = join(PKG, "..", "..", "plugin");
  return existsSync(join(dir, ".claude-plugin", "plugin.json")) ? dir : undefined;
}

/** Runs in the deck's page before its modules: collects errors from the first moment on. */
const HOOK = `(() => {
  const s = (window.__studio = { errors: [], listeners: new Set() });
  const push = (e) => { s.errors.push(e); for (const f of s.listeners) f(e); };
  let deck;
  Object.defineProperty(window, "deck", { configurable: true, get: () => deck, set(v) { deck = v; v && v.on && v.on("error", push); } });
  addEventListener("error", (e) => push({ kind: "runtime", message: e.message, stack: e.error && e.error.stack, file: e.filename, line: e.lineno }));
  addEventListener("unhandledrejection", (e) => push({ kind: "runtime", message: String((e.reason && e.reason.message) || e.reason), stack: e.reason && e.reason.stack }));
})();`;

/** The studio's mark (the top bar's gradient square), as a data URL. */
const FAVICON = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#7aa2ff"/><stop offset=".55" stop-color="#ff9a5c"/><stop offset="1" stop-color="#7aa2ff"/></linearGradient></defs><rect x="3" y="3" width="26" height="26" rx="8" fill="url(#g)"/><path d="M12 10.5v11l9-5.5z" fill="#0b0c10"/></svg>')}`;

const resolvable = (dep: string, from: string) => {
  try {
    createRequire(join(from, "package.json")).resolve(dep);
    return true;
  } catch {
    return false;
  }
};
const envFlag = (k: string) => !!process.env[k] && process.env[k] !== "0";
const verbatim = (d: string) => /^(\/|https?:)/.test(d);

function injectHook(): Plugin["transformIndexHtml"] {
  return (html, ctx) => {
    const q = ctx.originalUrl?.split("?")[1]?.split("#")[0];
    if (!q || !new URLSearchParams(q).has("studio")) return html;
    return [{ tag: "script", children: HOOK, injectTo: "head-prepend" }];
  };
}

/** The studio's one URL prefix: Vite's base + `path`, without a trailing slash. */
export function studioPrefix(base: string, path: string): string {
  return (base + path.replace(/^\//, "")).replace(/\/+/g, "/").replace(/(.)\/$/, "$1");
}

/** In an agent's worktree: the preview server. Hook only, plus source lookup for picking. */
function workerPlugin(opts: LumenDeckOptions): Plugin {
  const path = opts.path ?? "/__studio";
  let root = process.cwd(), base = "/";
  let server: ViteDevServer | null = null;
  return {
    name: "lumen-deck",
    apply: "serve",
    // The worktree itself lives under the host's `.studio/`: ignore only this tree's own data folder.
    config: (user) => {
      const data = join(resolve(user.root ?? process.cwd()), opts.dataDir ?? ".studio");
      return { server: { open: false, watch: { ignored: [`${data}/**`] } }, cacheDir: join(data, "vite") };
    },
    configResolved(c) {
      root = c.root;
      base = c.base;
    },
    transformIndexHtml: injectHook(),
    configureServer(s) {
      server = s;
      const at = `${studioPrefix(base, path)}/api/source`;
      s.middlewares.use(async (req, res, next) => {
        if ((req.url ?? "").split("?")[0] !== at || req.method !== "POST") return next();
        const mapOf = async (file: string): Promise<RawMap | null> => {
          const r = await server?.transformRequest(file);
          return r?.map && "mappings" in r.map && r.map.mappings ? (r.map as RawMap) : null;
        };
        const { locs } = (await readBody(req)) as { locs?: Loc[] };
        json(res, 200, await Promise.all((locs ?? []).slice(0, 200).map((l) => resolveLoc({ ...l, file: l.file.startsWith(base) ? `/${l.file.slice(base.length)}` : l.file }, root, mapOf))));
      });
    },
  };
}

export function lumenDeck(opts: LumenDeckOptions = {}): Plugin {
  if (envFlag(WORKER_ENV)) return workerPlugin(opts);
  const path = opts.path ?? "/__studio";
  const dataDir = opts.dataDir ?? ".studio";
  const shareOpt: ShareOptions | null = opts.share ? (opts.share === true ? {} : opts.share) : envFlag("LUMEN_DECK_SHARE") ? {} : null;
  const tunnelOn = !!shareOpt && (shareOpt.tunnel ?? envFlag("LUMEN_DECK_TUNNEL"));
  const agentsOpt: AgentsOptions | null = opts.agents === false ? null : (opts.agents ?? {});
  const claudeOpts = opts.claude === false ? null : (opts.claude ?? {});
  const claudeOn = !!claudeOpts && claudeOpts.enabled !== false;
  let root = process.cwd();
  let base = "/";
  let prefix = path;
  let port = 5173;
  /** Studio pages connected to the events stream, with their role. */
  const clients = new Map<ServerResponse, Role>();
  let state: Record<string, unknown> | null = null;
  let stateAt = 0;
  let seq = 0;
  const waiting = new Map<number, (reply: { state: unknown; error?: string }) => void>();
  let server: ViteDevServer | null = null;
  let access: Access | null = null;
  let hub: Hub | null = null;
  let tunnel: Tunnel | null = null;
  let tunnelNote = "";
  let store: JobStore | null = null;
  let runner: AgentRunner | null = null;
  let agents: Agents | null = null;
  let workers: Workers | null = null;
  let repo: { top: string; rel: string } | null | undefined;
  let shots: Shots | null = null;
  /** Websocket upgrades the studio answers (false: not ours). Hosts without an HTTP server of Vite's call it through `api.upgrade`. */
  let upgrade: (req: IncomingMessage, socket: Duplex, head: Buffer) => boolean = () => false;

  const decks = () => Object.entries(opts.decks ?? { main: opts.deck ?? "" }).map(([id, d]) => ({ id, url: verbatim(d) ? d : base + d.replace(/^\//, ""), file: verbatim(d) ? "" : d.replace(/^\//, "") }));
  const hostClients = () => [...clients].filter(([, r]) => r === "host").map(([c]) => c);
  const broadcast = (msg: unknown, to: Iterable<ServerResponse> = clients.keys()) => {
    for (const c of to) c.write(`data: ${JSON.stringify(msg)}\n\n`);
  };
  const origin = () => `http://localhost:${port}`;

  const claude = () => {
    if (!runner) {
      const engine = engineDir(root);
      store = new JobStore(join(resolve(root, dataDir), "claude"));
      runner = new AgentRunner({
        store,
        emit: (m) => broadcast(m),
        // Approvals go to the host only.
        canAsk: () => hostClients().length > 0,
        model: claudeOpts!.model,
        mcp: claudeOpts!.mcp ?? mcpServer(root, origin() + prefix),
        plugin: claudeOpts!.plugin === false ? undefined : (claudeOpts!.plugin ?? pluginDir()),
        readRoots: engine ? [engine] : [],
        notes: engine ? `The engine contract is ${join(engine, "src", "types.ts")}.` : undefined,
        max: agentsOpt?.max,
      });
    }
    return { store: store!, runner };
  };
  const ensureAgents = async () => {
    if (repo === undefined) repo = agentsOpt && claudeOn ? await repoOf(root) : null;
    if (!repo || agents) return agents;
    const { store, runner } = claude();
    workers = new Workers({
      ports: agentsOpt!.ports ?? [port + 1, port + 10],
      prefix: `${prefix}/v/`,
      pinned: (slug) => runner.running().some((id) => runner.live(id)?.wt?.slug === slug),
      log: (m) => server?.config.logger.info(`  lumen-deck: ${m}`),
    });
    agents = new Agents({ root, top: repo.top, rel: repo.rel, dataDir, store, runner, workers, deckPath: decks()[0].file });
    return agents;
  };
  const previewUrl = () => origin() + decks()[0].url;
  const mapOf = async (file: string): Promise<RawMap | null> => {
    const r = await server?.transformRequest(file);
    return r?.map && "mappings" in r.map && r.map.mappings ? (r.map as RawMap) : null;
  };
  const room = () => {
    if (!hub) {
      hub = new Hub(join(resolve(root, dataDir), "collab"), join(resolve(root, dataDir), "pins.json"));
      hub.room("project").onRefused = (what) => server?.config.logger.warn(`  lumen-deck: refused a viewer's change to others' comments (${what.join(", ")})`);
    }
    return hub.room("project");
  };

  const page = async (role: Role) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>lumen-deck</title>
<link rel="icon" href="${FAVICON}">
<link rel="stylesheet" href="${prefix}/studio.css">
<script>window.__STUDIO__ = ${JSON.stringify({
    base, path: prefix, deck: decks()[0].url, decks: decks().map(({ id, url }) => ({ id, url })), project: opts.project ?? basename(root),
    claude: claudeOn, role, share: !!shareOpt, agents: !!(await ensureAgents()), accept: agentsOpt?.accept ?? "host",
  }).replace(/</g, "\\u003c")};</script>
<script type="module" src="${base}@fs${CLIENT.replace(/\\/g, "/").replace(/^(?!\/)/, "/")}main.ts"></script>
</head>
<body></body>
</html>`;

  const can = (role: Role, what: "agents" | "approve" | "manage") => ROLES[role][what];
  const canAccept = (role: Role) => role === "host" || (role === "editor" && agentsOpt?.accept === "editors");

  async function api(route: string, req: IncomingMessage, res: ServerResponse, role: Role) {
    const method = req.method ?? "GET";
    const deny = (why: string) => json(res, 403, { error: why });
    if (route === "events" && method === "GET") {
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
      res.write(": studio\n\n");
      clients.set(res, role);
      const ping = setInterval(() => res.write(": ping\n\n"), 15000);
      req.on("close", () => {
        clearInterval(ping);
        clients.delete(res);
      });
      return;
    }
    if (route === "me" && method === "GET") return json(res, 200, { role, share: !!shareOpt, agents: !!(await ensureAgents()), canAgents: can(role, "agents"), canApprove: can(role, "approve"), canAccept: canAccept(role) });
    if (route === "share" && method === "GET") return role === "host" ? json(res, 200, await shareInfo()) : deny("only the host sees the invite links");
    if (route === "people" && method === "GET") return json(res, 200, room().people());
    if (route === "state" && method === "GET") return json(res, 200, { connected: clients.size > 0, age: state ? Date.now() - stateAt : null, ...state });
    if (route === "state" && method === "POST") {
      const body = (await readBody(req)) as { state?: Record<string, unknown>; ack?: number; error?: string };
      // The control API reads the host's studio; other people's studios only answer commands.
      if (role === "host") {
        state = body.state ?? state;
        stateAt = Date.now();
      }
      if (body.ack !== undefined) waiting.get(body.ack)?.({ state: body.state ?? state, error: body.error });
      return json(res, 200, { ok: true });
    }
    if (route === "go" && method === "POST") {
      if (!can(role, "manage")) return deny("viewers can't move the host's studio");
      const to = hostClients().length ? hostClients() : [...clients.keys()];
      if (!to.length) return json(res, 409, { error: "no studio page is open" });
      const id = ++seq;
      const reply = new Promise<{ state: unknown; error?: string } | null>((r) => {
        waiting.set(id, r);
        setTimeout(() => r(null), 3000);
      });
      broadcast({ ...((await readBody(req)) as object), type: "go", seq: id }, to);
      const r = await reply;
      waiting.delete(id);
      if (!r) return json(res, 504, { error: "the studio did not answer" });
      return r.error ? json(res, 400, { error: r.error, state: r.state }) : json(res, 200, { ok: true, state: r.state });
    }
    if (route === "source" && method === "POST") {
      const { locs } = (await readBody(req)) as { locs?: Loc[] };
      return json(res, 200, await Promise.all((locs ?? []).slice(0, 200).map((l) => resolveLoc(l, root, mapOf))));
    }
    if (route === "shot" && method === "GET") {
      // Thumbnails and snapshots of decks whose picture is the page (DOM), not a canvas.
      const q = new URL(req.url ?? "", "http://x").searchParams;
      shots ??= new Shots(origin());
      const deck = decks().find((d) => d.id === q.get("deck")) ?? decks()[0];
      const v = q.get("v");
      const png = await shots.get({
        url: v && /^[\w.-]+$/.test(v) ? `${prefix}/v/${v}/${deck.file}` : deck.url,
        scene: q.get("scene") ?? 0, beat: Number(q.get("beat") ?? 0), t: q.has("t") ? Number(q.get("t")) : undefined,
        w: Math.min(3840, Number(q.get("w")) || 1920), h: Math.min(2160, Number(q.get("h")) || 1080),
      });
      return void res.writeHead(200, { "content-type": "image/png", "cache-control": "no-store" }).end(png);
    }
    if (route === "actions" || route.startsWith("actions/") || route.startsWith("library")) return catalogApi(route, method, req, res, role);
    if (route.startsWith("claude")) return claudeApi(route.slice(6).replace(/^\//, ""), method, req, res, role);
    if (route.startsWith("agents/")) return agentsApi(route.slice(7), method, req, res, role);
    if (route === "pins" && method === "GET") {
      await room().ready();
      return json(res, 200, room().pins());
    }
    if (route === "pins" && method === "POST") {
      const b = (await readBody(req)) as Partial<Pin>;
      if (typeof b.note !== "string" || typeof b.scene !== "string") return json(res, 400, { error: "pin needs scene and note" });
      await room().ready();
      const pin = room().addPin({
        deck: typeof b.deck === "string" ? b.deck : undefined,
        scene: b.scene, beat: num(b.beat), t: num(b.t), x: num(b.x), y: num(b.y), note: b.note,
        view: typeof b.view === "string" ? b.view : undefined,
        author: typeof b.author === "string" ? b.author.slice(0, 60) : undefined,
      });
      return json(res, 201, pin);
    }
    const m = /^pins\/([\w-]+)$/.exec(route);
    if (m && (method === "DELETE" || method === "PATCH")) {
      await room().ready();
      if (method === "DELETE") {
        if (!can(role, "manage")) return deny("viewers can't delete threads");
        return room().deletePin(m[1]) ? json(res, 200, { ok: true }) : json(res, 404, { error: "no such pin" });
      }
      const b = (await readBody(req)) as { note?: string; resolved?: boolean; reply?: { author?: string; text?: string } };
      if (role === "viewer" && (b.note !== undefined || b.resolved !== undefined)) return deny("viewers can only reply to others' threads");
      const reply = b.reply && typeof b.reply.text === "string" ? { author: String(b.reply.author ?? "someone").slice(0, 60), text: b.reply.text } : undefined;
      const pin = room().updatePin(m[1], { note: b.note, resolved: b.resolved, reply });
      return pin ? json(res, 200, pin) : json(res, 404, { error: "no such pin" });
    }
    json(res, 404, { error: `no route ${method} ${route}` });
  }

  // ------------------------------------------------------------ catalog (Library panel, ⌘K)

  let catalog: Promise<typeof import("@lumen-deck/actions")> | null = null;
  const catalogMod = () => (catalog ??= import("@lumen-deck/actions").catch((e) => {
    catalog = null;
    throw e;
  }));
  /** Previews of library entries (the scenes package) and project entries (studio-library/). */
  const previewDirs = async () => {
    const m = await catalogMod();
    const lib = await m.loadLibrary(new m.Workspace(root));
    return { lib, dirs: { library: join(lib.pkgDir, "previews"), project: join(root, m.LOCAL_DIR) } as Record<string, string> };
  };

  /**
   * `GET actions` lists the catalog actions; `POST actions/:id { input, dryRun }` runs one. Reads
   * and dry runs are for everyone. Changes: the host's go into the working tree; an editor's go
   * through review (`POST library/jobs`, an agent-free job on its own branch) when the studio has
   * worktrees, else into the working tree like an agent's would; viewers can't change the deck.
   */
  async function catalogApi(route: string, method: string, req: IncomingMessage, res: ServerResponse, role: Role) {
    const m = await catalogMod();
    const fail = (e: unknown) => json(res, e instanceof m.ActionError ? 400 : 500, { error: e instanceof Error ? e.message : String(e) });
    if (route === "actions" && method === "GET") {
      return json(res, 200, { actions: m.actions.map((a) => ({ id: a.id, title: a.title, description: a.description, keywords: a.keywords, mutates: a.mutates, input: m.inputJsonSchema(a) })) });
    }
    if (route === "library" && method === "GET") {
      const { lib, dirs } = await previewDirs();
      const url = (origin: string, file: string) => `${prefix}/api/library/preview/${origin}/${encodeURIComponent(file)}`;
      const entries = lib.entries.map(({ source: _source, preview, ...e }) => {
        const dir = dirs[e.origin];
        const frames = [0, 1, 2, 3, 4, 5].map((n) => `${e.id}-${n}.png`).filter((f) => existsSync(join(dir, f)));
        return { ...e, preview: preview && url(e.origin, basename(preview)), frames: frames.map((f) => url(e.origin, f)) };
      });
      return json(res, 200, { entries, review: role === "editor" && !!(await ensureAgents()) });
    }
    const pv = /^library\/preview\/(library|project)\/([\w.-]+\.png)$/.exec(decodeURIComponent(route));
    if (pv && method === "GET") {
      const f = join((await previewDirs()).dirs[pv[1]], pv[2]);
      if (!existsSync(f)) return json(res, 404, { error: "no such preview" });
      return void res.writeHead(200, { "content-type": "image/png", "cache-control": "max-age=300" }).end(await readFile(f));
    }
    if (route === "library/jobs" && method === "POST") {
      if (!can(role, "agents")) return json(res, 403, { error: "viewers can't change the deck" });
      const b = (await readBody(req)) as { action?: string; input?: unknown; title?: string; author?: string; context?: ClaudeRequest["context"] };
      const action = m.registry.get(b.action ?? "");
      if (!action?.mutates) return json(res, 400, { error: `not a deck-changing action: ${b.action}` });
      if (typeof b.title !== "string" || !b.context) return json(res, 400, { error: "a library job needs a title and context" });
      const a = await ensureAgents();
      if (!a) return json(res, 409, { error: "no review queue here (not a git repository with a commit): apply directly" });
      try {
        // Fail fast on bad input, before a worktree is made.
        await m.runAction(action.id, b.input, { projectRoot: root, dryRun: true });
      } catch (e) {
        return fail(e);
      }
      const job = await a.submitWork({ text: b.title, author: b.author?.slice(0, 60), context: b.context }, async (dir) => {
        const r = await m.runAction(action.id, b.input, { projectRoot: dir });
        return { text: [r.summary, ...(r.notes ?? []).map((n) => `note: ${n}`)].join("\n"), changed: r.changedFiles };
      });
      return json(res, 201, job);
    }
    const am = /^actions\/([\w.-]+)$/.exec(route);
    if (am && method === "POST") {
      const action = m.registry.get(am[1]);
      if (!action) return json(res, 404, { error: `unknown action ${am[1]}` });
      let body: { input?: unknown; dryRun?: boolean };
      try {
        body = (await readBody(req)) as typeof body;
      } catch (e) {
        return json(res, 400, { error: e instanceof Error ? e.message : String(e) });
      }
      if (action.mutates && !body.dryRun) {
        if (role === "viewer") return json(res, 403, { error: "viewers can't change the deck" });
        if (role === "editor" && (await ensureAgents())) return json(res, 403, { error: "editors' changes go through review: POST library/jobs", review: true });
      }
      try {
        return json(res, 200, await m.runAction(action.id, body.input, { projectRoot: root, dryRun: body.dryRun }));
      } catch (e) {
        return fail(e);
      }
    }
    json(res, 404, { error: `no route ${method} ${route}` });
  }

  async function claudeApi(route: string, method: string, req: IncomingMessage, res: ServerResponse, role: Role) {
    if (!claudeOn) return json(res, 404, { error: "Claude is turned off (lumenDeck({ claude: false }))" });
    const { store, runner } = claude();
    const deny = (why: string) => json(res, 403, { error: why });
    if (route === "" && method === "GET") return json(res, 200, { enabled: true, jobs: await store.list(), running: runner.running(), agents: !!(await ensureAgents()) });
    if (route === "jobs" && method === "POST") {
      if (!can(role, "agents")) return deny("viewers can't start agents");
      const b = (await readBody(req, 40e6)) as ClaudeRequest;
      if (typeof b.text !== "string" || !b.text.trim() || !b.context) return json(res, 400, { error: "a request needs text and context" });
      const a = await ensureAgents();
      const job = a ? await a.submit(b) : await runner.submit(b, { cwd: root, previewUrl: previewUrl() });
      return json(res, 201, job);
    }
    const m = /^jobs\/([\w-]+)(?:\/(.+))?$/.exec(route);
    if (!m) return json(res, 404, { error: `no route ${method} claude/${route}` });
    const [, id, sub] = m;
    if (!sub && method === "GET") {
      const job = runner.live(id) ?? (await store.get(id));
      return job ? json(res, 200, job) : json(res, 404, { error: "no such job" });
    }
    if (sub?.endsWith(".png") && method === "GET") {
      const f = store.filePath(id, sub);
      if (!f || !existsSync(f)) return json(res, 404, { error: "no such file" });
      return void res.writeHead(200, { "content-type": "image/png", "cache-control": "no-store" }).end(await readFile(f));
    }
    if (sub === "approve" && method === "POST") {
      if (!can(role, "approve")) return deny("only the host approves an agent's actions");
      const b = (await readBody(req)) as { approvalId?: string; decision?: Approval };
      const ok = !!b.approvalId && ["allow", "always", "deny"].includes(b.decision ?? "") && runner.answer(id, b.approvalId, b.decision!);
      return ok ? json(res, 200, { ok }) : json(res, 404, { error: "no such pending approval" });
    }
    if (sub === "stop" && method === "POST") {
      if (!can(role, "manage")) return deny("viewers can't stop agents");
      return runner.stop(id) ? json(res, 200, { ok: true }) : json(res, 404, { error: "job is not running" });
    }
    if (sub === "after" && method === "POST") {
      if (!can(role, "manage")) return deny("viewers can't change jobs");
      const b = (await readBody(req, 40e6)) as { png?: string };
      const job = await store.get(id);
      if (!job || !b.png) return json(res, 400, { error: "need a job and a png" });
      await store.putFile(id, "after.png", Buffer.from(b.png, "base64"));
      if (!job.files.includes("after.png")) job.files.push("after.png");
      await store.save(job);
      return json(res, 200, { ok: true });
    }
    json(res, 404, { error: `no route ${method} claude/${route}` });
  }

  async function agentsApi(route: string, method: string, req: IncomingMessage, res: ServerResponse, role: Role) {
    const a = await ensureAgents();
    if (!a) return json(res, 404, { error: "agents run in the project itself (not a git repo with a commit, or agents: false)" });
    const m = /^([\w.-]+)\/(diff|accept|apply|reject|preview)$/.exec(route);
    if (!m) return json(res, 404, { error: `no route ${method} agents/${route}` });
    const [, slug, action] = m;
    try {
      if (action === "diff" && method === "GET") return json(res, 200, await a.diff(slug));
      if (method !== "POST") return json(res, 405, { error: "POST" });
      if (action === "preview") return json(res, 200, { port: await a.preview(slug) });
      if (action === "reject") {
        if (!can(role, "manage")) return json(res, 403, { error: "viewers can't reject agents' work" });
        await a.reject(slug);
        return json(res, 200, { ok: true });
      }
      if (!canAccept(role)) return json(res, 403, { error: agentsOpt?.accept === "editors" ? "viewers can't accept agents' work" : "only the host accepts agents' work" });
      const r = action === "accept" ? await a.accept(slug) : await a.apply(slug);
      return json(res, r.ok ? 200 : 409, r);
    } catch (e) {
      return json(res, 400, { error: e instanceof Error ? e.message : String(e) });
    }
  }

  // ------------------------------------------------------------ sharing

  const WARNING = "Anyone holding a link can open this project's files (sources and anything the dev server serves) while the studio runs, and editors can start agents that edit them. Share links only with people you trust; stop the server to revoke them.";

  async function shareInfo() {
    const link = (o: string) => ({ origin: o, ...access!.links(o, prefix) });
    const lan = lanAddresses().map((ip) => link(`http://${ip}:${port}`));
    const tun = tunnel ? link(tunnel.url) : null;
    const main = tun ?? lan[0] ?? link(origin());
    const svg = (s: string) => QRCode.toString(s, { type: "svg", margin: 1, errorCorrectionLevel: "M" });
    return { lan, tunnel: tun, tunnelNote, qr: { editor: await svg(main.editor), viewer: await svg(main.viewer) }, warning: WARNING };
  }

  async function announce() {
    if (!access) return;
    const log = (s = "") => console.log(s);
    if (tunnelOn) {
      if (!hasCloudflared()) tunnelNote = "cloudflared is not installed, so the studio is shared on your network only (brew install cloudflared for a remote link).";
      else {
        try {
          tunnel = await startTunnel(port);
        } catch (e) {
          tunnelNote = `The tunnel did not start (${e instanceof Error ? e.message.split("\n")[0] : String(e)}); sharing on your network only.`;
        }
      }
    }
    const info = await shareInfo();
    log();
    log(`  \x1b[1mlumen-deck is shared\x1b[0m  host: ${origin()}${prefix} (this machine)`);
    for (const l of [...info.lan.slice(0, 1), ...(info.tunnel ? [info.tunnel] : [])]) {
      log(`  ${l === info.tunnel ? "remote " : "network"}  editor  ${l.editor}`);
      log(`           viewer  ${l.viewer}`);
    }
    if (info.lan.length > 1) log(`  (also on ${info.lan.slice(1).map((l) => l.origin.replace(/^http:\/\//, "")).join(", ")}: see Share in the studio)`);
    if (tunnelNote) log(`  ! ${tunnelNote}`);
    const main = info.tunnel ?? info.lan[0];
    if (main) {
      log(`\n  editor link (${main === info.tunnel ? "remote" : "network"}):`);
      log((await QRCode.toString(main.editor, { type: "terminal", small: true })).replace(/^/gm, "  "));
    }
    log(`  \x1b[33m! ${WARNING}\x1b[0m\n`);
  }

  // ------------------------------------------------------------ shutdown

  let shutdown = false;
  const cleanupSync = () => {
    if (shutdown) return;
    shutdown = true;
    tunnel?.stop();
    shots?.closeSync();
    hub?.saveSync();
    if (agents && store) {
      const jobs = store.jobsSync((s) => s.wtState === "active" || s.wtState === "preparing").map((j) => runner?.live(j.id) ?? j);
      for (const j of jobs) if (runner?.live(j.id)) runner.stop(j.id);
      store.saveSync(agents.shutdownSync(jobs));
    } else workers?.stopAllSync();
  };

  return {
    name: "lumen-deck",
    apply: "serve",
    /** For servers that run Vite in middleware mode (`studio open`): pass websocket upgrades here first. */
    api: { upgrade: (req: IncomingMessage, socket: Duplex, head: Buffer) => upgrade(req, socket, head) },
    config(user) {
      const entries = user.optimizeDeps?.entries ?? (opts.decks ? Object.values(opts.decks).filter((d) => d.endsWith(".html") && !verbatim(d)) : ["*.html"]);
      return {
        server: {
          ...(shareOpt ? { host: user.server?.host ?? "0.0.0.0" } : {}),
          ...(tunnelOn && user.server?.allowedHosts !== true ? { allowedHosts: [...(user.server?.allowedHosts || []), ".trycloudflare.com"] } : {}),
          watch: { ignored: [`${resolve(user.root ?? process.cwd(), dataDir)}/**`] },
        },
        optimizeDeps: { entries: [...(Array.isArray(entries) ? entries : [entries]), join(CLIENT, "main.ts")], include: CLIENT_DEPS.filter((d) => resolvable(d, user.root ?? process.cwd())) },
      };
    },
    configResolved(config) {
      root = config.root;
      base = config.base;
      port = config.server.port ?? 5173;
      prefix = studioPrefix(base, path);
      config.server.fs.allow.push(CLIENT);
    },
    transformIndexHtml: injectHook(),
    handleHotUpdate({ file }) {
      shots?.clear();
      broadcast({ type: "hmr", file: relative(root, file) });
    },
    configureServer(s) {
      server = s;
      access = new Access({ share: !!shareOpt, tokens: shareOpt?.tokens }, `lumen_deck_${port}`);
      const wss = new WebSocketServer({ noServer: true, maxPayload: 16e6 });
      upgrade = (req, socket, head) => {
        const c = access!.check(req);
        if ("error" in c) {
          socket.end(`HTTP/1.1 ${c.error} ${c.error === 401 ? "Unauthorized" : "Too Many Requests"}\r\nconnection: close\r\n\r\n`);
          return true;
        }
        const url = (req.url ?? "").split("?")[0];
        if (url === `${prefix}/api/collab/project`) {
          const r = room();
          wss.handleUpgrade(req, socket, head, (ws) => {
            r.join(ws, c.role).catch((e) => {
              server?.config.logger.error(`  lumen-deck: collaboration unavailable: ${e instanceof Error ? e.message : e}`);
              ws.close(1011, "collaboration unavailable");
            });
          });
          return true;
        }
        if (url.startsWith(`${prefix}/v/`)) {
          const slug = url.slice(prefix.length + 3).split("/")[0];
          void (async () => {
            const p = workers?.port(slug) ?? (await (await ensureAgents())?.preview(slug).catch(() => undefined));
            if (!p || !workers) return socket.destroy();
            workers.proxyUpgrade(p, req, socket as Socket, head);
          })();
          return true;
        }
        return false;
      };

      // Every request: who is it (refused when sharing and there's no valid token).
      s.middlewares.use((req, res, next) => {
        // Behind another server (middleware mode) Vite never listens: learn the port from requests.
        if (!s.httpServer && req.socket.localPort) port = req.socket.localPort;
        const c = access!.check(req);
        if ("error" in c) return refuse(res, c.error);
        (req as IncomingMessage & { studioRole?: Role }).studioRole = c.role;
        if (c.set) {
          // An invite link: keep the token as a cookie and drop it from the address bar.
          access!.setCookie(res, c.set, req.headers["x-forwarded-proto"] === "https" || !!req.headers["cf-ray"]);
          const u = new URL(req.url ?? "/", "http://x");
          u.searchParams.delete("join");
          res.writeHead(302, { location: u.pathname + u.search, "cache-control": "no-store" }).end();
          return;
        }
        next();
      });

      s.middlewares.use(async (req, res, next) => {
        const url = (req.url ?? "").split("?")[0];
        if (url !== prefix && !url.startsWith(prefix + "/")) return next();
        const rest = url.slice(prefix.length).replace(/^\//, "");
        const role = (req as IncomingMessage & { studioRole?: Role }).studioRole ?? "host";
        try {
          if (rest === "" || rest === "index.html") {
            res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }).end(await page(role));
          } else if (rest === "studio.css") {
            res.writeHead(200, { "content-type": "text/css", "cache-control": "no-store" }).end(await readFile(join(CLIENT, "studio.css")));
          } else if (rest.startsWith("api/")) await api(rest.slice(4), req, res, role);
          else if (rest.startsWith("v/")) {
            // An agent's preview, proxied from its own dev server.
            const a = await ensureAgents();
            if (!a || !workers) return json(res, 404, { error: "no agent previews here" });
            workers.proxy(await a.preview(rest.slice(2).split("/")[0]), req, res);
          } else next();
        } catch (e) {
          json(res, 500, { error: e instanceof Error ? e.message : String(e) });
        }
      });

      // Websockets (Vite's HMR, the collaboration socket, previews' HMR) pass the same check.
      const http = s.httpServer;
      if (http) {
        const prior = http.listeners("upgrade") as ((req: IncomingMessage, socket: Duplex, head: Buffer) => void)[];
        http.removeAllListeners("upgrade");
        http.on("upgrade", (req: IncomingMessage, socket: Duplex, head: Buffer) => {
          if (!upgrade(req, socket, head)) for (const l of prior) l.call(http, req, socket, head);
        });
        http.once("listening", () => {
          const a = http.address();
          if (a && typeof a === "object") port = a.port;
          if (shareOpt) void announce();
        });
        http.once("close", cleanupSync);
      }
      process.once("exit", cleanupSync);
      for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
        process.once(sig, () => {
          cleanupSync();
          process.exit(sig === "SIGINT" ? 130 : sig === "SIGTERM" ? 143 : 129);
        });
      }
    },
  };
}

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);

function json(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify(body));
}

function readBody(req: IncomingMessage, limit = 1e6): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let data = "";
    req.on("data", (c) => {
      data += c;
      if (data.length > limit) reject(new Error("body too large"));
    });
    req.on("end", () => {
      try {
        resolve(data ? JSON.parse(data) : {});
      } catch {
        reject(new Error("invalid JSON"));
      }
    });
    req.on("error", reject);
  });
}
