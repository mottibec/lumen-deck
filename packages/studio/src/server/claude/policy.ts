// What Claude may do without asking, for one job's root (the project, or later a worktree).
// Reads and edits inside the root and the lumen-deck verification tools run; anything else
// (shell, web, files outside the root, secrets, dependencies, git internals) asks the person in
// the studio. There is no bypass mode.
import { existsSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, relative, resolve, sep } from "node:path";

export type Decision = { behavior: "allow" } | { behavior: "ask" | "deny"; reason: string };

const READ = new Set(["Read", "Glob", "Grep", "LS", "NotebookRead"]);
const EDIT = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);
/** Bookkeeping and delegation; subagents' own tool calls go through this policy again. */
const SAFE = new Set(["TodoWrite", "ToolSearch", "Skill", "Agent", "Task", "TaskCreate", "TaskGet", "TaskList", "TaskUpdate"]);
export const VERIFY_MCP = "lumen-deck";

const SECRET = /^\.env(?!\.example$)/;

/** Resolves symlinks through the deepest existing ancestor, so a link can't point the path out. */
function real(p: string): string {
  let head = p;
  const tail: string[] = [];
  while (!existsSync(head) && dirname(head) !== head) {
    tail.unshift(basename(head));
    head = dirname(head);
  }
  try {
    head = realpathSync(head);
  } catch {
    /* unreadable: compare as given */
  }
  return resolve(head, ...tail);
}

const within = (rel: string) => rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));

/** Path relative to root when `p` lies inside it (after resolving symlinks), else null. */
export function inside(root: string, p: string): string | null {
  const rel = relative(real(root), real(resolve(root, p)));
  return within(rel) ? rel : null;
}

/** Reads may also go through symlinks (workspace packages in node_modules) and into `readRoots`. */
function readable(root: string, p: string, readRoots: string[]): string | null {
  const abs = resolve(root, p);
  const lexical = relative(root, abs);
  if (within(lexical)) return lexical;
  for (const r of [root, ...readRoots]) {
    const rel = relative(real(r), real(abs));
    if (within(rel)) return r === root ? rel : abs;
  }
  return null;
}

const pathOf = (input: Record<string, unknown>): string | undefined => {
  const p = input.file_path ?? input.notebook_path ?? input.path;
  return typeof p === "string" && p ? p : undefined;
};

function protectedReason(rel: string): string | null {
  const parts = rel.split(sep);
  if (SECRET.test(basename(rel))) return "it is an environment file that may hold secrets";
  if (parts.includes("node_modules")) return "it is inside node_modules";
  if (parts.includes(".git")) return "it is inside .git";
  if (parts[0] === ".studio" && parts[1] === "claude") return "it is the studio's own Claude storage";
  return null;
}

/**
 * `root`: the job's working tree. `readRoots`: more folders Claude may read without asking
 * (e.g. the engine's source when it lives outside the project, as in a monorepo).
 */
export function decide(tool: string, input: Record<string, unknown>, root: string, readRoots: string[] = []): Decision {
  if (tool.startsWith(`mcp__${VERIFY_MCP}__`) || SAFE.has(tool)) return { behavior: "allow" };
  if (READ.has(tool) || EDIT.has(tool)) {
    const p = pathOf(input);
    if (!p) return READ.has(tool) ? { behavior: "allow" } : { behavior: "ask", reason: `${tool} without a file path` };
    const rel = READ.has(tool) ? readable(root, p, readRoots) : inside(root, p);
    if (rel === null) return { behavior: "ask", reason: `${p} is outside the project` };
    const why = rel === "" ? null : protectedReason(rel);
    if (why && (EDIT.has(tool) || why.startsWith("it is an env"))) return { behavior: "ask", reason: `${rel}: ${why}` };
    return { behavior: "allow" };
  }
  return { behavior: "ask", reason: describe(tool, input) };
}

/** One line for an approval card. */
export function describe(tool: string, input: Record<string, unknown>): string {
  if (tool === "Bash") return `Run: ${String(input.command ?? "")}`;
  if (tool === "WebFetch") return `Fetch ${String(input.url ?? "")}`;
  if (tool === "WebSearch") return `Search the web for “${String(input.query ?? "")}”`;
  const p = pathOf(input);
  return p ? `${tool} ${p}` : `${tool} ${JSON.stringify(input).slice(0, 200)}`;
}

/** What "always for this session" covers: one command name, one folder, or one tool. */
export function alwaysKey(tool: string, input: Record<string, unknown>, root: string): string {
  if (tool === "Bash") return `Bash:${String(input.command ?? "").trim().split(/\s+/)[0]}`;
  const p = pathOf(input);
  if (p) return `${tool}:${dirname(resolve(root, p))}`;
  return tool;
}
