// Preview dev servers for agent worktrees. Each is a Vite process in the worktree (its own config,
// so its own lumenDeck() plugin, in "worker" mode: no studio UI, no Claude, no sharing), bound to
// 127.0.0.1 on a port from a small pool, with base `/__studio/v/<slug>/`. The host's server proxies
// that prefix (HTTP and the HMR websocket) to it, so a job's preview is same-origin with the studio
// and sits behind the same room token.
import { spawn, type ChildProcess } from "node:child_process";
import { createServer, request, type IncomingMessage, type ServerResponse } from "node:http";
import { connect, type Socket } from "node:net";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { readFileSync } from "node:fs";

export const WORKER_ENV = "LUMEN_DECK_WORKER";

interface Worker {
  slug: string;
  port: number;
  child: ChildProcess;
  ready: Promise<void>;
  used: number;
  log: string;
}

export function portFree(port: number): Promise<boolean> {
  return new Promise((r) => {
    const s = createServer();
    s.once("error", () => r(false));
    s.listen(port, "127.0.0.1", () => s.close(() => r(true)));
  });
}

export function viteBinOf(dir: string): string {
  const pkg = createRequire(join(dir, "package.json")).resolve("vite/package.json");
  const bin = (JSON.parse(readFileSync(pkg, "utf8")) as { bin?: string | Record<string, string> }).bin;
  return join(dirname(pkg), typeof bin === "string" ? bin : (bin?.vite ?? "bin/vite.js"));
}

export interface WorkersOptions {
  /** Inclusive port range for the preview servers. */
  ports: [number, number];
  /** URL prefix of previews on the host, e.g. "/__studio/v/". */
  prefix: string;
  log?: (msg: string) => void;
  /** Never stopped to free a port (the jobs currently running). */
  pinned?: (slug: string) => boolean;
}

export class Workers {
  private live = new Map<string, Worker>();
  private o: WorkersOptions;

  constructor(o: WorkersOptions) {
    this.o = o;
  }

  base(slug: string) {
    return `${this.o.prefix}${slug}/`;
  }

  port(slug: string): number | undefined {
    return this.live.get(slug)?.port;
  }

  running(): string[] {
    return [...this.live.keys()];
  }

  /** Start (or reuse) the preview server of a worktree; resolves once it answers. */
  async ensure(slug: string, cwd: string): Promise<number> {
    let w = this.live.get(slug);
    if (!w) w = await this.start(slug, cwd);
    w.used = Date.now();
    await w.ready;
    return w.port;
  }

  private async freePort(): Promise<number> {
    const [a, b] = this.o.ports;
    const taken = new Set([...this.live.values()].map((w) => w.port));
    for (let p = a; p <= b; p++) if (!taken.has(p) && (await portFree(p))) return p;
    // Pool full: stop the least recently used preview that no running job needs.
    const idle = [...this.live.values()].filter((w) => !this.o.pinned?.(w.slug)).sort((x, y) => x.used - y.used)[0];
    if (!idle) throw new Error(`no free preview port in ${a}–${b}`);
    await this.stop(idle.slug);
    return this.freePort();
  }

  private async start(slug: string, cwd: string): Promise<Worker> {
    const port = await this.freePort();
    const base = this.base(slug);
    const child = spawn(process.execPath, [viteBinOf(cwd), "--host", "127.0.0.1", "--port", String(port), "--strictPort", "--base", base, "--clearScreen", "false"], {
      cwd,
      env: { ...process.env, [WORKER_ENV]: "1", LUMEN_DECK_SHARE: "", LUMEN_DECK_TUNNEL: "" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const w: Worker = { slug, port, child, used: Date.now(), log: "", ready: Promise.resolve() };
    const keep = (b: Buffer) => (w.log = (w.log + b.toString()).slice(-4000));
    child.stdout?.on("data", keep);
    child.stderr?.on("data", keep);
    child.on("exit", () => {
      if (this.live.get(slug) === w) this.live.delete(slug);
    });
    w.ready = (async () => {
      for (let i = 0; i < 300; i++) {
        if (child.exitCode !== null) throw new Error(`preview server for ${slug} exited:\n${w.log.slice(-1200)}`);
        if (await ping(port, base)) return;
        await new Promise((r) => setTimeout(r, 100));
      }
      throw new Error(`preview server for ${slug} did not start:\n${w.log.slice(-1200)}`);
    })();
    w.ready.catch(() => this.stop(slug));
    this.live.set(slug, w);
    this.o.log?.(`preview for ${slug} on 127.0.0.1:${port}`);
    return w;
  }

  async stop(slug: string) {
    const w = this.live.get(slug);
    if (!w) return;
    this.live.delete(slug);
    if (w.child.exitCode !== null) return;
    w.child.kill("SIGTERM");
    await new Promise<void>((r) => {
      const t = setTimeout(() => (w.child.kill("SIGKILL"), r()), 3000);
      w.child.once("exit", () => (clearTimeout(t), r()));
    });
  }

  stopAllSync() {
    for (const w of this.live.values()) if (w.child.exitCode === null) w.child.kill("SIGTERM");
    this.live.clear();
  }

  /** Proxy one HTTP request to a running preview. */
  proxy(port: number, req: IncomingMessage, res: ServerResponse) {
    const up = request({ host: "127.0.0.1", port, method: req.method, path: req.url, headers: { ...req.headers, host: `127.0.0.1:${port}` } }, (r) => {
      res.writeHead(r.statusCode ?? 502, r.headers);
      r.pipe(res);
    });
    up.on("error", (e) => {
      if (!res.headersSent) res.writeHead(502, { "content-type": "text/plain" });
      res.end(`preview unavailable: ${e.message}`);
    });
    req.pipe(up);
  }

  /** Proxy a websocket upgrade (Vite's HMR socket) to a running preview. */
  proxyUpgrade(port: number, req: IncomingMessage, socket: Socket, head: Buffer) {
    const up = connect(port, "127.0.0.1", () => {
      const headers = { ...req.headers, host: `127.0.0.1:${port}` };
      const lines = [`${req.method} ${req.url} HTTP/1.1`, ...Object.entries(headers).flatMap(([k, v]) => (Array.isArray(v) ? v.map((x) => `${k}: ${x}`) : v === undefined ? [] : [`${k}: ${v}`]))];
      up.write(lines.join("\r\n") + "\r\n\r\n");
      if (head.length) up.write(head);
      up.pipe(socket).pipe(up);
    });
    const end = () => {
      up.destroy();
      socket.destroy();
    };
    up.on("error", end);
    socket.on("error", end);
  }
}

function ping(port: number, base: string): Promise<boolean> {
  return new Promise((r) => {
    const q = request({ host: "127.0.0.1", port, path: base, method: "GET", timeout: 1500 }, (res) => {
      res.resume();
      r((res.statusCode ?? 500) < 500);
    });
    q.on("error", () => r(false));
    q.on("timeout", () => (q.destroy(), r(false)));
    q.end();
  });
}
