// Git plumbing for agent worktrees. Each agent job works on its own branch `studio/<slug>` in a
// worktree under `.studio/worktrees/<slug>`, started from the host's HEAD plus a snapshot of the
// host's uncommitted changes (a commit built in a temporary index, so the host's index and files
// are never touched). Accepting commits the agent's work as the requester, replays it onto the
// host's HEAD at the time (dropping the snapshot), and merges it with --no-ff. Nothing is forced.
import { execFile, execFileSync } from "node:child_process";
import { existsSync, symlinkSync, appendFileSync, readFileSync, realpathSync, rmSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

export interface GitResult {
  code: number;
  out: string;
  err: string;
}

export function git(cwd: string, args: string[], o: { env?: NodeJS.ProcessEnv; input?: string } = {}): Promise<GitResult> {
  return new Promise((resolve) => {
    const child = execFile("git", args, { cwd, env: { ...process.env, ...o.env }, maxBuffer: 64e6 }, (e, out, err) =>
      resolve({ code: e ? (typeof (e as { code?: unknown }).code === "number" ? (e as { code: number }).code : 1) : 0, out: String(out), err: String(err) }));
    if (o.input !== undefined) child.stdin?.end(o.input);
  });
}

async function ok(cwd: string, args: string[], o?: Parameters<typeof git>[2]): Promise<string> {
  const r = await git(cwd, args, o);
  if (r.code) throw new Error(`git ${args.join(" ")}: ${(r.err || r.out).trim()}`);
  return r.out.trim();
}

/**
 * Stage everything in a tree, except the `node_modules` link a worktree gets (a dir-only ignore
 * pattern like `node_modules/` doesn't match a symlink, and excluding an ignored path makes git fail).
 */
async function addAll(cwd: string, env?: NodeJS.ProcessEnv) {
  await ok(cwd, ["add", "-A"], { env });
  const added = (await ok(cwd, ["diff", "--cached", "--name-only", "--diff-filter=A", "--no-renames"], { env })).split("\n").filter((f) => f === "node_modules" || f.endsWith("/node_modules"));
  if (added.length) await ok(cwd, ["rm", "--cached", "-q", "--", ...added], { env });
}

/** Paths inside the repo: the repo's top level and the project folder relative to it; null when not a git repo with a commit. */
export async function repoOf(root: string): Promise<{ top: string; rel: string } | null> {
  const r = await git(root, ["rev-parse", "--show-toplevel"]);
  if (r.code) return null;
  if ((await git(root, ["rev-parse", "--verify", "-q", "HEAD"])).code) return null;
  const top = r.out.trim();
  return { top, rel: relative(realpathSync(top), realpathSync(root)) };
}

/** Add `.studio/` to the project's .gitignore when git doesn't ignore it yet. */
export async function ensureIgnored(root: string, dir = ".studio"): Promise<boolean> {
  if ((await git(root, ["check-ignore", "-q", `${dir}/x`])).code === 0) return false;
  const f = join(root, ".gitignore");
  const prev = existsSync(f) ? readFileSync(f, "utf8") : "";
  appendFileSync(f, `${prev && !prev.endsWith("\n") ? "\n" : ""}${dir}/\n`);
  return true;
}

const SNAPSHOT_ENV = { GIT_AUTHOR_NAME: "lumen-deck", GIT_AUTHOR_EMAIL: "studio@localhost", GIT_COMMITTER_NAME: "lumen-deck", GIT_COMMITTER_EMAIL: "studio@localhost" };

/**
 * HEAD plus the working tree's uncommitted changes (tracked edits and untracked, not ignored
 * files) as a commit object, built in a throwaway index. `start` is HEAD when there are none.
 */
export async function snapshot(top: string): Promise<{ base: string; start: string; dirty: boolean }> {
  const base = await ok(top, ["rev-parse", "HEAD"]);
  const dir = mkdtempSync(join(tmpdir(), "studio-index-"));
  const env = { GIT_INDEX_FILE: join(dir, "index"), ...SNAPSHOT_ENV };
  try {
    await ok(top, ["read-tree", "HEAD"], { env });
    await addAll(top, env);
    const tree = await ok(top, ["write-tree"], { env });
    if (tree === (await ok(top, ["rev-parse", "HEAD^{tree}"]))) return { base, start: base, dirty: false };
    const start = await ok(top, ["commit-tree", tree, "-p", base, "-m", "lumen-deck: snapshot of the host's uncommitted changes"], { env });
    return { base, start, dirty: true };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Reuse the host's installed packages: link node_modules into the worktree (nothing is installed). */
export function linkModules(root: string, wtProject: string) {
  const from = join(root, "node_modules"), to = join(wtProject, "node_modules");
  if (existsSync(from) && !existsSync(to)) symlinkSync(from, to, "dir");
}

export async function addWorktree(top: string, path: string, branch: string, start: string) {
  await ok(top, ["worktree", "add", "-b", branch, path, start]);
}

/** Check out an existing branch again (a job kept for review after a restart), replacing a broken checkout. */
export async function restoreWorktree(top: string, path: string, branch: string) {
  if (existsSync(path)) rmSync(path, { recursive: true, force: true });
  await git(top, ["worktree", "prune"]);
  await ok(top, ["worktree", "add", path, branch]);
}

/**
 * True when `wt` is a working worktree of its own. A worktree whose admin files are gone would
 * let git walk up to the host's repository, and every command meant for the agent's tree would
 * then touch the host's index: never run them there.
 */
export async function isWorktree(wt: string): Promise<boolean> {
  if (!existsSync(join(wt, ".git"))) return false;
  const r = await git(wt, ["rev-parse", "--show-toplevel"]);
  return r.code === 0 && realpathSync(r.out.trim()) === realpathSync(wt);
}

async function guard(wt: string) {
  if (!(await isWorktree(wt))) throw new Error(`${wt} is not a usable worktree (its git data is missing)`);
}

export interface FileChange {
  path: string;
  status: string;
  add: number;
  del: number;
}

/** What the agent changed in the worktree since `start` (committed or not), with the patch. */
export async function changes(wt: string, start: string): Promise<{ files: FileChange[]; patch: string }> {
  await guard(wt);
  await addAll(wt);
  const status = await ok(wt, ["diff", "--cached", "--name-status", "--no-renames", start]);
  const num = await ok(wt, ["diff", "--cached", "--numstat", "--no-renames", start]);
  const counts = new Map(num.split("\n").filter(Boolean).map((l) => {
    const [a, d, p] = l.split("\t");
    return [p, { add: Number(a) || 0, del: Number(d) || 0 }] as const;
  }));
  const files = status.split("\n").filter(Boolean).map((l) => {
    const [s, p] = l.split("\t");
    return { path: p, status: s, ...(counts.get(p) ?? { add: 0, del: 0 }) };
  });
  const patch = await ok(wt, ["diff", "--cached", "--no-renames", start]);
  return { files, patch };
}

export interface Author {
  name: string;
  email?: string;
}

export const authorOf = (a: Author) => `${a.name.replace(/[<>\n]/g, "")} <${a.email || `${a.name.toLowerCase().replace(/[^a-z0-9]+/g, ".").replace(/^\.|\.$/g, "") || "someone"}@lumen-deck.invalid`}>`;

/** `claude`: the agent co-authored it (false for agent-free Library jobs). */
export function commitMessage(request: string, requester: string, extra = "", claude = true): string {
  const first = request.replace(/\s+/g, " ").trim();
  const title = first.length > 72 ? `${first.slice(0, 71)}…` : first;
  const body = [first.length > 72 ? first : "", extra, `Requested by ${requester} in lumen-deck.`].filter(Boolean).join("\n\n");
  return `${title}\n\n${body}\n${claude ? "\nCo-Authored-By: Claude <noreply@anthropic.com>\n" : ""}`;
}

/** Commit whatever the agent left uncommitted, as the requester. False when there was nothing. */
export async function commitWork(wt: string, message: string, author: Author): Promise<boolean> {
  await guard(wt);
  await addAll(wt);
  if ((await git(wt, ["diff", "--cached", "--quiet"])).code === 0) return false;
  await ok(wt, ["commit", "-q", "--no-verify", "--author", authorOf(author), "-F", "-"], { input: message, env: await identity(wt) });
  return true;
}

/** A committer when the user has none configured (commits would fail otherwise). */
async function identity(cwd: string): Promise<NodeJS.ProcessEnv> {
  const name = (await git(cwd, ["config", "user.name"])).out.trim();
  const email = (await git(cwd, ["config", "user.email"])).out.trim();
  return { ...(name ? {} : { GIT_COMMITTER_NAME: "lumen-deck" }), ...(email ? {} : { GIT_COMMITTER_EMAIL: "studio@localhost" }) };
}

export type AcceptResult =
  | { ok: true; merge: string; commit: string; files: string[]; into: string }
  | { ok: false; reason: "empty" | "dirty" | "conflict" | "detached" | "error"; message: string; files?: string[]; canApply: boolean };

export interface WorktreeRef {
  top: string;
  path: string;
  branch: string;
  base: string;
  start: string;
}

/**
 * Merge the agent's branch into the host's current branch: commit leftovers as the requester,
 * replay the agent's commits onto `base` (dropping the snapshot of the host's uncommitted
 * changes), refuse when the host has uncommitted changes in a touched file, then `merge --no-ff`.
 * Conflicts abort and are reported.
 */
export async function accept(w: WorktreeRef, message: string, author: Author): Promise<AcceptResult> {
  try {
    await commitWork(w.path, message, author);
    const head = await ok(w.path, ["rev-parse", "HEAD"]);
    if (head === w.start) return { ok: false, reason: "empty", message: "The agent changed nothing.", canApply: false };
    const into = (await git(w.top, ["symbolic-ref", "-q", "--short", "HEAD"])).out.trim();
    if (!into) return { ok: false, reason: "detached", message: "The host's checkout is a detached HEAD; check out a branch to merge into.", canApply: true };
    const files = (await ok(w.path, ["diff", "--name-only", "--no-renames", w.start, head])).split("\n").filter(Boolean);
    const dirty = (await git(w.top, ["status", "--porcelain", "--", ...files.map((f) => `:(top)${f}`)])).out.split("\n").filter(Boolean).map((l) => l.slice(3));
    if (dirty.length) return { ok: false, reason: "dirty", message: "The host has uncommitted changes in files the agent touched.", files: dirty, canApply: true };
    const env = await identity(w.path);
    if (w.start !== w.base) {
      const r = await git(w.path, ["rebase", "-q", "--onto", w.base, w.start, w.branch], { env });
      if (r.code) {
        const conflicted = (await git(w.path, ["diff", "--name-only", "--diff-filter=U"])).out.split("\n").filter(Boolean);
        await git(w.path, ["rebase", "--abort"]);
        return { ok: false, reason: "conflict", message: "The agent's change depends on the host's uncommitted edits (it doesn't replay onto the last commit).", files: conflicted, canApply: true };
      }
    }
    const commit = await ok(w.path, ["rev-parse", "HEAD"]);
    const title = message.split("\n")[0];
    const m = await git(w.top, ["merge", "--no-ff", "--no-edit", "-m", `Merge ${w.branch}: ${title}`, w.branch], { env: await identity(w.top) });
    if (m.code) {
      const conflicted = (await git(w.top, ["diff", "--name-only", "--diff-filter=U"])).out.split("\n").filter(Boolean);
      if ((await git(w.top, ["rev-parse", "-q", "--verify", "MERGE_HEAD"])).code === 0) await git(w.top, ["merge", "--abort"]);
      return { ok: false, reason: conflicted.length ? "conflict" : "error", message: (m.err || m.out).trim().split("\n").slice(0, 6).join("\n"), files: conflicted, canApply: true };
    }
    return { ok: true, merge: await ok(w.top, ["rev-parse", "HEAD"]), commit, files, into };
  } catch (e) {
    return { ok: false, reason: "error", message: e instanceof Error ? e.message : String(e), canApply: true };
  }
}

/** The agent's changes as uncommitted edits in the host's working tree (`git apply`). */
export async function applyToHost(w: WorktreeRef): Promise<{ ok: true; files: string[] } | { ok: false; message: string }> {
  if (!(await isWorktree(w.path))) return { ok: false, message: `${w.path} is not a usable worktree` };
  await addAll(w.path);
  const patch = (await git(w.path, ["diff", "--cached", "--binary", "--no-renames", w.start])).out;
  if (!patch.trim()) return { ok: false, message: "The agent changed nothing." };
  const r = await git(w.top, ["apply", "--whitespace=nowarn", "-"], { input: patch });
  if (r.code) return { ok: false, message: r.err.trim() || "git apply failed" };
  const files = (await ok(w.path, ["diff", "--cached", "--name-only", "--no-renames", w.start])).split("\n").filter(Boolean);
  return { ok: true, files };
}

export async function removeWorktree(w: Pick<WorktreeRef, "top" | "path" | "branch">, deleteBranch: boolean) {
  if (existsSync(w.path)) await git(w.top, ["worktree", "remove", "--force", w.path]);
  if (existsSync(w.path)) rmSync(w.path, { recursive: true, force: true });
  await git(w.top, ["worktree", "prune"]);
  if (deleteBranch) await git(w.top, ["branch", "-D", w.branch]);
}

function execOut(cwd: string, args: string[]): string | null {
  try {
    return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    return null;
  }
}

/** On exit (synchronous): keep the work on the branch, or drop it, and remove the worktree. */
export function shutdownWorktree(w: Pick<WorktreeRef, "top" | "path" | "branch">, keep: { message: string; author: Author } | null) {
  const run = (cwd: string, args: string[], input?: string) => {
    try {
      execFileSync("git", args, { cwd, input, stdio: ["pipe", "ignore", "ignore"], env: { ...process.env, ...SNAPSHOT_ENV, GIT_AUTHOR_NAME: undefined, GIT_AUTHOR_EMAIL: undefined } });
      return true;
    } catch {
      return false;
    }
  };
  const valid = existsSync(join(w.path, ".git")) && (() => {
    const top = execOut(w.path, ["rev-parse", "--show-toplevel"])?.trim();
    return !!top && realpathSync(top) === realpathSync(w.path);
  })();
  if (keep && valid) {
    run(w.path, ["add", "-A"]);
    for (const f of (execOut(w.path, ["diff", "--cached", "--name-only", "--diff-filter=A"]) ?? "").split("\n")) if (f === "node_modules" || f.endsWith("/node_modules")) run(w.path, ["rm", "--cached", "-q", "--", f]);
    if (!run(w.path, ["diff", "--cached", "--quiet"])) run(w.path, ["commit", "-q", "--no-verify", "--author", authorOf(keep.author), "-F", "-"], keep.message);
  }
  if (existsSync(w.path)) run(w.top, ["worktree", "remove", "--force", w.path]);
  if (existsSync(w.path)) rmSync(w.path, { recursive: true, force: true });
  run(w.top, ["worktree", "prune"]);
  if (!keep) run(w.top, ["branch", "-D", w.branch]);
}
