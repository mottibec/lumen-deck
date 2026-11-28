import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { accept, addWorktree, applyToHost, changes, commitMessage, ensureIgnored, isWorktree, linkModules, removeWorktree, repoOf, restoreWorktree, snapshot } from "../src/server/git";

function repo() {
  const dir = mkdtempSync(join(tmpdir(), "studio-git-"));
  const g = (...a: string[]) => execFileSync("git", a, { cwd: dir, encoding: "utf8" }).trim();
  g("init", "-q", "-b", "main");
  g("config", "user.name", "Host");
  g("config", "user.email", "host@example.com");
  mkdirSync(join(dir, "src"));
  mkdirSync(join(dir, "node_modules"));
  writeFileSync(join(dir, ".gitignore"), "node_modules\n");
  writeFileSync(join(dir, "src/a.ts"), "export const color = '#fff';\n");
  writeFileSync(join(dir, "src/b.ts"), "export const size = 10;\n");
  g("add", "-A");
  g("commit", "-qm", "init");
  return { dir, g };
}

async function worktree(dir: string, slug: string) {
  await ensureIgnored(dir);
  const s = await snapshot(dir);
  const path = join(dir, ".studio/worktrees", slug);
  await addWorktree(dir, path, `studio/${slug}`, s.start);
  linkModules(dir, path);
  return { top: dir, path, branch: `studio/${slug}`, base: s.base, start: s.start, dirty: s.dirty };
}

describe("worktree helpers", () => {
  it("knows a repo with a commit, and ignores .studio once", async () => {
    const { dir } = repo();
    expect(await repoOf(dir)).toEqual({ top: expect.any(String), rel: "" });
    expect(await repoOf(mkdtempSync(join(tmpdir(), "nogit-")))).toBeNull();
    expect(await ensureIgnored(dir)).toBe(true);
    expect(await ensureIgnored(dir)).toBe(false);
    expect(readFileSync(join(dir, ".gitignore"), "utf8")).toBe("node_modules\n.studio/\n");
  });

  it("snapshots the host's uncommitted changes without touching its index", async () => {
    const { dir, g } = repo();
    writeFileSync(join(dir, "src/b.ts"), "export const size = 12;\n");
    writeFileSync(join(dir, "src/new.ts"), "export {};\n");
    const w = await worktree(dir, "one");
    expect(w.dirty).toBe(true);
    expect(w.start).not.toBe(w.base);
    expect(readFileSync(join(w.path, "src/b.ts"), "utf8")).toContain("12");
    expect(existsSync(join(w.path, "src/new.ts"))).toBe(true);
    expect(existsSync(join(w.path, "node_modules"))).toBe(true);
    // The host's own index is as it was.
    expect(g("diff", "--cached", "--name-only")).toBe("");
    expect(g("status", "--short")).toContain("?? src/new.ts");
  });

  it("accepts: commits as the requester with a Co-Authored-By line, replays onto base, merges --no-ff", async () => {
    const { dir, g } = repo();
    writeFileSync(join(dir, "src/b.ts"), "export const size = 12;\n"); // host's uncommitted edit, untouched by the agent
    const w = await worktree(dir, "amber");
    writeFileSync(join(w.path, "src/a.ts"), "export const color = '#ffb547';\n");
    const diff = await changes(w.path, w.start);
    expect(diff.files).toEqual([{ path: "src/a.ts", status: "M", add: 1, del: 1 }]);
    expect(diff.patch).toContain("+export const color = '#ffb547';");
    const r = await accept(w, commitMessage("make the headline amber", "Dana"), { name: "Dana" });
    expect(r).toMatchObject({ ok: true, files: ["src/a.ts"], into: "main" });
    expect(g("log", "-1", "--format=%P").split(" ")).toHaveLength(2);
    expect(g("log", "-1", "--format=%an|%ae|%s", "HEAD^2")).toBe("Dana|dana@lumen-deck.invalid|make the headline amber");
    expect(g("log", "-1", "--format=%B", "HEAD^2")).toContain("Co-Authored-By: Claude <noreply@anthropic.com>");
    // The snapshot of the host's edit did not land in history; the edit is still uncommitted.
    expect(g("show", "HEAD:src/b.ts")).toContain("10");
    expect(readFileSync(join(dir, "src/b.ts"), "utf8")).toContain("12");
    expect(readFileSync(join(dir, "src/a.ts"), "utf8")).toContain("#ffb547");
    await removeWorktree(w, true);
    expect(g("branch", "--list", "studio/*")).toBe("");
    expect(existsSync(w.path)).toBe(false);
  });

  it("refuses when the host has uncommitted changes in a touched file, then applies them uncommitted", async () => {
    const { dir, g } = repo();
    const w = await worktree(dir, "dirty");
    writeFileSync(join(w.path, "src/a.ts"), "export const color = '#ffb547';\n");
    writeFileSync(join(dir, "src/a.ts"), "export const color = '#eee';\n");
    const r = await accept(w, commitMessage("amber", "Dana"), { name: "Dana" });
    expect(r).toMatchObject({ ok: false, reason: "dirty", files: ["src/a.ts"], canApply: true });
    expect(g("log", "--oneline")).not.toContain("Merge");
    // Applying onto a conflicting edit fails cleanly; onto a clean file it works.
    expect((await applyToHost(w)).ok).toBe(false);
    g("checkout", "--", "src/a.ts");
    expect(await applyToHost(w)).toEqual({ ok: true, files: ["src/a.ts"] });
    expect(g("status", "--short")).toContain(" M src/a.ts");
  });

  it("aborts a conflicting merge and reports the files", async () => {
    const { dir, g } = repo();
    const w = await worktree(dir, "conflict");
    writeFileSync(join(w.path, "src/a.ts"), "export const color = '#ffb547';\n");
    writeFileSync(join(dir, "src/a.ts"), "export const color = '#000';\n");
    g("commit", "-qam", "host changed it too");
    const r = await accept(w, commitMessage("amber", "Dana"), { name: "Dana" });
    expect(r).toMatchObject({ ok: false, reason: "conflict", files: ["src/a.ts"] });
    expect(g("status", "--short")).toBe("");
    expect(existsSync(join(dir, ".git/MERGE_HEAD"))).toBe(false);
  });

  it("never runs in a worktree whose git data is gone (it would fall through to the host's repo)", async () => {
    const { dir, g } = repo();
    writeFileSync(join(dir, "src/b.ts"), "export const size = 12;\n");
    const w = await worktree(dir, "broken");
    rmSync(join(w.path, ".git"));
    expect(await isWorktree(w.path)).toBe(false);
    await expect(changes(w.path, w.start)).rejects.toThrow(/not a usable worktree/);
    expect((await applyToHost(w)).ok).toBe(false);
    expect(g("diff", "--cached", "--name-only")).toBe("");
    // Restoring replaces the broken checkout.
    await restoreWorktree(dir, w.path, w.branch);
    expect(await isWorktree(w.path)).toBe(true);
  });

  it("reports an empty change", async () => {
    const { dir } = repo();
    const w = await worktree(dir, "empty");
    expect(await accept(w, "x", { name: "Dana" })).toMatchObject({ ok: false, reason: "empty" });
  });
});
