import { mkdirSync, mkdtempSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { alwaysKey, decide, inside } from "../src/server/claude/policy";

const root = mkdtempSync(join(tmpdir(), "policy-"));
mkdirSync(join(root, "src"));
const outside = mkdtempSync(join(tmpdir(), "elsewhere-"));
symlinkSync(outside, join(root, "link"));

const allow = { behavior: "allow" };
const b = (tool: string, input: Record<string, unknown>) => decide(tool, input, root).behavior;

describe("permission policy", () => {
  it("allows reads, searches and the verification tools", () => {
    expect(decide("Read", { file_path: join(root, "src/a.ts") }, root)).toEqual(allow);
    expect(b("Read", { file_path: "node_modules/@lumen-deck/engine/src/types.ts" })).toBe("allow");
    expect(b("Grep", { pattern: "x" })).toBe("allow");
    expect(b("Glob", { pattern: "**/*.ts", path: root })).toBe("allow");
    expect(b("mcp__lumen-deck__deck_shot", { scene: "intro" })).toBe("allow");
    expect(b("TodoWrite", {})).toBe("allow");
  });

  it("allows edits inside the root, including files not created yet", () => {
    expect(b("Edit", { file_path: join(root, "src/scenes/intro.ts") })).toBe("allow");
    expect(b("Write", { file_path: "src/new/scene.ts" })).toBe("allow");
  });

  it("asks for edits outside the root, through symlinks, and to protected files", () => {
    expect(b("Edit", { file_path: join(outside, "a.ts") })).toBe("ask");
    expect(b("Edit", { file_path: join(root, "../x.ts") })).toBe("ask");
    expect(b("Write", { file_path: join(root, "link/a.ts") })).toBe("ask");
    expect(b("Edit", { file_path: join(root, ".env") })).toBe("ask");
    expect(b("Edit", { file_path: join(root, ".env.local") })).toBe("ask");
    expect(b("Edit", { file_path: join(root, "node_modules/three/index.js") })).toBe("ask");
    expect(b("Edit", { file_path: join(root, ".git/config") })).toBe("ask");
    expect(b("Write", { file_path: join(root, ".studio/claude/index.json") })).toBe("ask");
    expect(b("Write", {})).toBe("ask");
    expect(b("Edit", { file_path: join(root, ".env.example") })).toBe("allow");
  });

  it("asks for reads outside the root and of env files", () => {
    expect(b("Read", { file_path: "/etc/hosts" })).toBe("ask");
    expect(b("Read", { file_path: join(root, ".env") })).toBe("ask");
    expect(b("Grep", { pattern: "x", path: outside })).toBe("ask");
  });

  it("asks for everything else, with a readable reason", () => {
    expect(decide("Bash", { command: "rm -rf dist" }, root)).toEqual({ behavior: "ask", reason: "Run: rm -rf dist" });
    expect(b("WebFetch", { url: "https://example.com" })).toBe("ask");
    expect(b("mcp__other__tool", {})).toBe("ask");
  });

  it("judges against the job's root, not the process's", () => {
    const wt = mkdtempSync(join(tmpdir(), "worktree-"));
    expect(decide("Edit", { file_path: join(wt, "src/a.ts") }, wt)).toEqual(allow);
    expect(b("Edit", { file_path: join(wt, "src/a.ts") })).toBe("ask");
  });

  it("scopes 'always' to a command name or a folder", () => {
    expect(alwaysKey("Bash", { command: "  npm run build" }, root)).toBe("Bash:npm");
    expect(alwaysKey("Edit", { file_path: "/x/y/z.ts" }, root)).toBe("Edit:/x/y");
    expect(alwaysKey("WebSearch", { query: "q" }, root)).toBe("WebSearch");
  });

  it("inside() resolves relative paths against the root", () => {
    expect(inside(root, "src/a.ts")).toBe(join("src", "a.ts"));
    expect(inside(root, root)).toBe("");
    expect(inside(root, "/")).toBeNull();
  });
});

describe("reads through workspace symlinks", () => {
  it("allows reads via node_modules links and in read roots, not edits", () => {
    const pkg = mkdtempSync(join(tmpdir(), "engine-"));
    mkdirSync(join(root, "node_modules/@x"), { recursive: true });
    symlinkSync(pkg, join(root, "node_modules/@x/engine"));
    expect(decide("Read", { file_path: join(root, "node_modules/@x/engine/types.ts") }, root).behavior).toBe("allow");
    expect(decide("Read", { file_path: join(pkg, "types.ts") }, root).behavior).toBe("ask");
    expect(decide("Read", { file_path: join(pkg, "types.ts") }, root, [pkg]).behavior).toBe("allow");
    expect(decide("Edit", { file_path: join(pkg, "types.ts") }, root, [pkg]).behavior).toBe("ask");
  });
});
