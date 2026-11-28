import type { IncomingMessage } from "node:http";
import { describe, expect, it } from "vitest";
import { Access, ROLES, isLocal, clientIp } from "../src/server/share";

const req = (o: { ip?: string; host?: string; url?: string; cookie?: string; headers?: Record<string, string> } = {}) =>
  ({
    url: o.url ?? "/__studio",
    headers: { host: o.host ?? "192.168.1.5:5303", ...(o.cookie ? { cookie: o.cookie } : {}), ...o.headers },
    socket: { remoteAddress: o.ip ?? "192.168.1.20" },
  }) as unknown as IncomingMessage;

const tokens = { editor: "editor-token-123456", viewer: "viewer-token-654321" };

describe("Access", () => {
  it("lets everyone in as the host when sharing is off", () => {
    expect(new Access({ share: false }).check(req())).toEqual({ role: "host" });
  });

  it("treats this machine as the host, but not the tunnel or a LAN address", () => {
    expect(isLocal(req({ ip: "127.0.0.1", host: "localhost:5303" }))).toBe(true);
    expect(isLocal(req({ ip: "::1", host: "[::1]:5303" }))).toBe(true);
    // cloudflared connects from loopback but forwards the visitor.
    expect(isLocal(req({ ip: "127.0.0.1", host: "abc.trycloudflare.com", headers: { "cf-connecting-ip": "1.2.3.4" } }))).toBe(false);
    expect(isLocal(req({ ip: "127.0.0.1", host: "localhost:5303", headers: { "x-forwarded-for": "1.2.3.4" } }))).toBe(false);
    expect(isLocal(req({ ip: "192.168.1.20", host: "localhost:5303" }))).toBe(false);
    expect(clientIp(req({ ip: "127.0.0.1", headers: { "cf-connecting-ip": "1.2.3.4" } }))).toBe("1.2.3.4");
  });

  it("refuses requests without a token and maps tokens to roles", () => {
    const a = new Access({ share: true, tokens }, "c");
    expect(a.check(req())).toEqual({ error: 401 });
    expect(a.check(req({ url: `/__studio?join=${tokens.editor}` }))).toEqual({ role: "editor", set: tokens.editor });
    expect(a.check(req({ cookie: `c=${tokens.viewer}` }))).toEqual({ role: "viewer" });
    expect(a.check(req({ headers: { "x-lumen-deck-token": tokens.editor } }))).toEqual({ role: "editor" });
    expect(a.check(req({ cookie: "c=wrong" }))).toEqual({ error: 401 });
    expect(a.check(req({ ip: "127.0.0.1", host: "localhost:5303" }))).toEqual({ role: "host" });
  });

  it("rate-limits wrong tokens per address", () => {
    let now = 0;
    const a = new Access({ share: true, tokens, maxFailures: 3, windowMs: 1000, blockMs: 5000, now: () => now }, "c");
    expect(a.check(req({ url: "/?join=x1" }))).toEqual({ error: 401 });
    expect(a.check(req({ url: "/?join=x2" }))).toEqual({ error: 401 });
    expect(a.check(req({ url: "/?join=x3" }))).toEqual({ error: 429 });
    // Blocked even with the right token, until the block ends; other addresses are unaffected.
    expect(a.check(req({ url: `/?join=${tokens.editor}` }))).toEqual({ error: 429 });
    expect(a.check(req({ ip: "192.168.1.21", url: `/?join=${tokens.editor}` }))).toMatchObject({ role: "editor" });
    now = 6000;
    expect(a.check(req({ url: `/?join=${tokens.editor}` }))).toMatchObject({ role: "editor" });
  });

  it("doesn't block a stale cookie retried in a loop (one wrong token)", () => {
    const a = new Access({ share: true, tokens, maxFailures: 3 }, "c");
    for (let i = 0; i < 10; i++) expect(a.check(req({ cookie: "c=stale-from-before" }))).toEqual({ error: 401 });
    expect(a.check(req({ url: `/?join=${tokens.viewer}` }))).toMatchObject({ role: "viewer" });
  });

  it("keeps tokens across a server restart in the same process", () => {
    expect(new Access({ share: true }, "same").tokens).toEqual(new Access({ share: true }, "same").tokens);
    expect(new Access({ share: true }, "x1").tokens).not.toEqual(new Access({ share: true }, "x2").tokens);
  });

  it("generates distinct random tokens and invite links", () => {
    const a = new Access({ share: true }, "fresh");
    expect(a.tokens.editor).not.toBe(a.tokens.viewer);
    expect(a.tokens.editor.length).toBeGreaterThanOrEqual(24);
    expect(a.links("http://10.0.0.2:5303", "/__studio")).toEqual({ editor: `http://10.0.0.2:5303/__studio?join=${a.tokens.editor}`, viewer: `http://10.0.0.2:5303/__studio?join=${a.tokens.viewer}` });
  });
});

describe("roles", () => {
  it("viewers watch and comment; editors start agents; only the host approves", () => {
    expect(ROLES.viewer).toEqual({ agents: false, approve: false, manage: false });
    expect(ROLES.editor).toEqual({ agents: true, approve: false, manage: true });
    expect(ROLES.host).toEqual({ agents: true, approve: true, manage: true });
  });
});
