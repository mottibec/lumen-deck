// Serving a deck that knows nothing about lumen-deck: static files from a folder, or a reverse
// proxy to a running server (a URL, or a project's own dev server), with the adapter injected
// into every HTML page. Usable as a request handler on its own server or mounted in another.
import { request as httpRequest, type IncomingMessage, type ServerResponse } from "node:http";
import { request as httpsRequest } from "node:https";
import { connect as netConnect, type Socket } from "node:net";
import { connect as tlsConnect } from "node:tls";
import { existsSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, extname, join, resolve, sep } from "node:path";
import { createBrotliDecompress, createGunzip, createInflate } from "node:zlib";
import type { Duplex } from "node:stream";
import { ADAPTER_PATH, adapterTag, injectHtml, isHtml } from "./inject";
import { bundle } from "./bundle";

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".htm": "text/html; charset=utf-8", ".js": "text/javascript", ".mjs": "text/javascript",
  ".css": "text/css", ".json": "application/json", ".map": "application/json", ".png": "image/png", ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".avif": "image/avif", ".svg": "image/svg+xml",
  ".ico": "image/x-icon", ".woff2": "font/woff2", ".woff": "font/woff", ".ttf": "font/ttf", ".otf": "font/otf",
  ".wasm": "application/wasm", ".mp3": "audio/mpeg", ".ogg": "audio/ogg", ".wav": "audio/wav", ".mp4": "video/mp4",
  ".webm": "video/webm", ".glb": "model/gltf-binary", ".gltf": "model/gltf+json", ".ktx2": "image/ktx2", ".hdr": "application/octet-stream",
  ".txt": "text/plain; charset=utf-8", ".md": "text/markdown; charset=utf-8",
};

export type DeckSource = { dir: string } | { upstream: string };

export interface DeckServerOptions {
  source: DeckSource;
  /** "none" serves the page untouched. Default "auto". */
  adapter?: string;
  /** Adapter options (chapters, duration…) passed to the page. */
  options?: Record<string, unknown>;
}

export interface DeckServer {
  /** Serve `path` (in the target's own URL space, query included). */
  handle(req: IncomingMessage, res: ServerResponse, path?: string): void;
  /** Forward a WebSocket upgrade (the target's own HMR) to the upstream. */
  upgrade(req: IncomingMessage, socket: Duplex, head: Buffer, path?: string): void;
}

const send = (res: ServerResponse, status: number, body: string | Buffer, type = "text/plain; charset=utf-8") =>
  void res.writeHead(status, { "content-type": type, "cache-control": "no-store" }).end(body);

/** `node_modules/x` under a folder in a workspace: found by walking up, as Node resolves. */
function findUp(root: string, rel: string): string | null {
  const i = rel.indexOf("node_modules/");
  if (i < 0) return null;
  const tail = rel.slice(i);
  for (let d = root; ; d = dirname(d)) {
    const p = join(d, tail);
    if (existsSync(p)) return p;
    if (dirname(d) === d) return null;
  }
}

function decode(res: IncomingMessage): NodeJS.ReadableStream {
  const enc = String(res.headers["content-encoding"] ?? "").toLowerCase();
  if (enc === "gzip" || enc === "x-gzip") return res.pipe(createGunzip());
  if (enc === "br") return res.pipe(createBrotliDecompress());
  if (enc === "deflate") return res.pipe(createInflate());
  return res;
}

async function text(s: NodeJS.ReadableStream): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of s) chunks.push(Buffer.from(c as Buffer));
  return Buffer.concat(chunks).toString("utf8");
}

export function createDeckServer(o: DeckServerOptions): DeckServer {
  const inject = o.adapter !== "none";
  const opts = { ...(o.options ?? {}), ...(o.adapter && o.adapter !== "auto" && o.adapter !== "none" ? { adapter: o.adapter } : {}) };
  const tag = adapterTag(opts);
  const page = (html: string) => (inject ? injectHtml(html, tag) : html);

  async function adapterScript(res: ServerResponse) {
    send(res, 200, await bundle(), "text/javascript; charset=utf-8");
  }

  async function serveStatic(dir: string, req: IncomingMessage, res: ServerResponse, path: string) {
    const root = resolve(dir);
    const rel = decodeURIComponent(path.split(/[?#]/)[0]);
    let p = join(root, rel);
    if (p !== root && !p.startsWith(root + sep)) return send(res, 403, "forbidden");
    if (existsSync(p) && statSync(p).isDirectory()) {
      if (!rel.endsWith("/")) return void res.writeHead(301, { location: `${rel}/${path.slice(rel.length)}` }).end();
      p = join(p, "index.html");
    }
    if (!existsSync(p)) p = findUp(root, rel.replace(/^\//, "")) ?? p;
    const body = await readFile(p).catch(() => null);
    if (!body) return send(res, 404, `not found: ${rel}`);
    const type = TYPES[extname(p).toLowerCase()] ?? "application/octet-stream";
    if (req.method === "HEAD") return void res.writeHead(200, { "content-type": type }).end();
    send(res, 200, isHtml(type) ? page(body.toString("utf8")) : body, type);
  }

  function proxy(base: URL, req: IncomingMessage, res: ServerResponse, path: string) {
    const target = new URL(path, base);
    const headers = { ...req.headers, host: target.host };
    headers["accept-encoding"] = "gzip, deflate, br";
    if (headers.origin) headers.origin = target.origin;
    if (headers.referer) headers.referer = String(headers.referer).replace(/^https?:\/\/[^/]+/, target.origin);
    const fire = target.protocol === "https:" ? httpsRequest : httpRequest;
    const up = fire(target, { method: req.method, headers }, async (r) => {
      const h = { ...r.headers };
      delete h["x-frame-options"];
      if (typeof h.location === "string" && h.location.startsWith(target.origin)) h.location = h.location.slice(target.origin.length) || "/";
      if (!inject || !isHtml(h["content-type"]) || req.method === "HEAD") {
        res.writeHead(r.statusCode ?? 502, h);
        return void r.pipe(res);
      }
      try {
        const body = Buffer.from(page(await text(decode(r))), "utf8");
        delete h["content-encoding"];
        delete h["transfer-encoding"];
        delete h.etag;
        h["content-length"] = String(body.length);
        h["cache-control"] = "no-store";
        res.writeHead(r.statusCode ?? 200, h).end(body);
      } catch (e) {
        send(res, 502, `deck proxy: ${(e as Error).message}`);
      }
    });
    up.on("error", (e) => (res.headersSent ? res.destroy() : send(res, 502, `deck proxy: ${target.origin} — ${e.message}`)));
    req.pipe(up);
  }

  return {
    handle(req, res, path = req.url ?? "/") {
      if (path.split("?")[0] === ADAPTER_PATH) return void adapterScript(res).catch((e) => send(res, 500, String(e)));
      const run = "dir" in o.source ? serveStatic(o.source.dir, req, res, path) : Promise.resolve(proxy(new URL(o.source.upstream), req, res, path));
      run.catch((e) => (res.headersSent ? res.destroy() : send(res, 500, (e as Error).message)));
    },
    upgrade(req, socket, head, path = req.url ?? "/") {
      if (!("upstream" in o.source)) return void socket.destroy();
      const base = new URL(o.source.upstream);
      const tls = base.protocol === "https:" || base.protocol === "wss:";
      const port = Number(base.port) || (tls ? 443 : 80);
      const up: Socket = tls ? tlsConnect({ host: base.hostname, port, servername: base.hostname }) : netConnect(port, base.hostname);
      up.once(tls ? "secureConnect" : "connect", () => {
        const lines = [`${req.method} ${path} HTTP/${req.httpVersion}`];
        for (let i = 0; i < req.rawHeaders.length; i += 2) {
          const k = req.rawHeaders[i], v = req.rawHeaders[i + 1];
          const lk = k.toLowerCase();
          lines.push(`${k}: ${lk === "host" ? base.host : lk === "origin" ? base.origin : v}`);
        }
        up.write(lines.join("\r\n") + "\r\n\r\n");
        if (head.length) up.write(head);
        up.pipe(socket);
        socket.pipe(up);
      });
      const end = () => (up.destroy(), socket.destroy());
      up.on("error", end);
      socket.on("error", end);
    },
  };
}
