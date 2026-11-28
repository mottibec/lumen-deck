// Who may use a shared studio. Sharing off: the dev server is bound to localhost and everyone is the
// host, as before. Sharing on: the server listens on the LAN (and optionally a Cloudflare quick
// tunnel), and every request — studio, deck, source files, /@fs, the API, SSE and websockets —
// needs a room token, set as a cookie by an invite link (`?join=<token>`). The token decides the
// role: editor or viewer. Requests from this machine itself (loopback, not forwarded) are the host.
import { randomBytes, timingSafeEqual } from "node:crypto";
import { networkInterfaces } from "node:os";
import type { IncomingMessage, ServerResponse } from "node:http";

export type Role = "host" | "editor" | "viewer";

export const ROLES: Record<Role, { agents: boolean; approve: boolean; manage: boolean }> = {
  host: { agents: true, approve: true, manage: true },
  editor: { agents: true, approve: false, manage: true },
  viewer: { agents: false, approve: false, manage: false },
};

/** Header a tool can send instead of the cookie. */
export const TOKEN_HEADER = "x-lumen-deck-token";

const FORWARDED = ["cf-connecting-ip", "cf-ray", "x-forwarded-for", "x-forwarded-host", "forwarded", "x-real-ip"];
const LOOPBACK = /^(127\.\d+\.\d+\.\d+|::1|::ffff:127\.\d+\.\d+\.\d+)$/;
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

export const newToken = () => randomBytes(18).toString("base64url");

/**
 * Tokens for this process: Vite restarts its server (and so the plugin) when the config or its
 * imports change, and invite links must keep working through that. New process, new tokens.
 */
function sessionTokens(key: string): { editor: string; viewer: string } {
  const all = ((globalThis as { __lumenDeckTokens?: Map<string, { editor: string; viewer: string }> }).__lumenDeckTokens ??= new Map());
  let t = all.get(key);
  if (!t) all.set(key, (t = { editor: newToken(), viewer: newToken() }));
  return t;
}

function hostname(req: IncomingMessage): string {
  const h = req.headers.host ?? "";
  return h.startsWith("[") ? h.slice(0, h.indexOf("]") + 1) : h.split(":")[0];
}

/** This machine, talking to the server directly: not via the tunnel (cloudflared connects from loopback but forwards headers) or a LAN address. */
export function isLocal(req: IncomingMessage): boolean {
  return LOOPBACK.test(req.socket.remoteAddress ?? "") && LOCAL_HOSTS.has(hostname(req)) && !FORWARDED.some((h) => h in req.headers);
}

/** The client's address for rate limiting: the tunnel's forwarded address when it came through it. */
export function clientIp(req: IncomingMessage): string {
  const ra = req.socket.remoteAddress ?? "?";
  const cf = req.headers["cf-connecting-ip"];
  return LOOPBACK.test(ra) && typeof cf === "string" ? cf : ra;
}

export function cookies(req: IncomingMessage): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (req.headers.cookie ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

const same = (a: string, b: string) => {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

export interface AccessOptions {
  share: boolean;
  /** Fixed tokens (tests); default: new random ones per run, so old links die with the server. */
  tokens?: { editor: string; viewer: string };
  /** Failed attempts per client address before it is blocked for `blockMs`. */
  maxFailures?: number;
  windowMs?: number;
  blockMs?: number;
  now?: () => number;
}

export type Check = { role: Role; set?: string } | { error: 401 | 429 };

export class Access {
  readonly share: boolean;
  readonly tokens: { editor: string; viewer: string };
  readonly cookie: string;
  /** Distinct wrong tokens per address: a guesser tries many, a stale cookie in a reconnect loop is one. */
  private failures = new Map<string, { wrong: Set<string>; since: number; blockedUntil: number }>();
  private o: Required<Omit<AccessOptions, "tokens">>;

  constructor(o: AccessOptions, cookieName = "lumen_deck") {
    this.share = o.share;
    this.tokens = o.tokens ?? sessionTokens(cookieName);
    this.cookie = cookieName;
    this.o = { share: o.share, maxFailures: o.maxFailures ?? 20, windowMs: o.windowMs ?? 10 * 60e3, blockMs: o.blockMs ?? 10 * 60e3, now: o.now ?? Date.now };
  }

  roleOfToken(t: string | undefined): Role | null {
    if (!t) return null;
    if (same(t, this.tokens.editor)) return "editor";
    if (same(t, this.tokens.viewer)) return "viewer";
    return null;
  }

  /**
   * The role of a request, or why it's refused. `set` is a token to store as the cookie (it came
   * from a `?join=` link). Counts failed attempts per address and blocks after too many.
   */
  check(req: IncomingMessage): Check {
    if (!this.share || isLocal(req)) return { role: "host" };
    const ip = clientIp(req);
    const now = this.o.now();
    const f = this.failures.get(ip);
    if (f && f.blockedUntil > now) return { error: 429 };
    const join = new URL(req.url ?? "/", "http://x").searchParams.get("join") ?? undefined;
    const header = req.headers[TOKEN_HEADER];
    const presented = [join, typeof header === "string" ? header : undefined, cookies(req)[this.cookie]].filter((x): x is string => !!x);
    for (const t of presented) {
      const role = this.roleOfToken(t);
      if (role) return { role, set: t === join ? t : undefined };
    }
    if (presented.length) {
      const g = f && now - f.since < this.o.windowMs ? f : { wrong: new Set<string>(), since: now, blockedUntil: 0 };
      for (const t of presented) if (g.wrong.size < 1000) g.wrong.add(t);
      if (g.wrong.size >= this.o.maxFailures) g.blockedUntil = now + this.o.blockMs;
      this.failures.set(ip, g);
      if (g.blockedUntil > now) return { error: 429 };
    }
    return { error: 401 };
  }

  setCookie(res: ServerResponse, token: string, secure: boolean) {
    res.setHeader("set-cookie", `${this.cookie}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=604800${secure ? "; Secure" : ""}`);
  }

  links(origin: string, path: string): { editor: string; viewer: string } {
    return { editor: `${origin}${path}?join=${this.tokens.editor}`, viewer: `${origin}${path}?join=${this.tokens.viewer}` };
  }
}

export function refuse(res: ServerResponse, code: 401 | 429) {
  const msg = code === 429 ? "Too many attempts with a wrong link. Try again later." : "This studio is shared by invitation. Ask the host for a link.";
  res.writeHead(code, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
  res.end(`<!doctype html><meta charset="utf-8"><title>lumen-deck</title><body style="font:15px system-ui;background:#0d0f14;color:#cfd6e4;display:grid;place-items:center;height:100vh;margin:0"><p>${msg}</p>`);
}

/** IPv4 addresses of this machine's network interfaces, the physical ones (Wi-Fi, Ethernet) first. */
export function lanAddresses(): string[] {
  const out: { ip: string; rank: number }[] = [];
  for (const [name, list] of Object.entries(networkInterfaces())) {
    const rank = /^(en|eth|wl)/.test(name) ? 0 : /^(bridge|vmnet|docker|utun|veth|br-)/.test(name) ? 2 : 1;
    for (const a of list ?? []) if (a.family === "IPv4" && !a.internal && !a.address.startsWith("127.")) out.push({ ip: a.address, rank });
  }
  return out.sort((a, b) => a.rank - b.rank).map((a) => a.ip);
}
