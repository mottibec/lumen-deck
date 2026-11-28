// `studio new`: copy the starter template, filling in the title and dependency specs.
import { existsSync, readdirSync } from "node:fs";
import { cp, readdir, readFile, rename, writeFile } from "node:fs/promises";
import { basename, extname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));
const TEMPLATE = join(here, "..", "templates", "starter");
/** The monorepo root when this CLI runs from a lumen-deck checkout (not from node_modules). */
const MONOREPO = resolve(here, "..", "..", "..");
const inCheckout = !here.includes(`${sep}node_modules${sep}`) && existsSync(join(MONOREPO, "packages", "engine", "package.json"));

const PACKAGES = { engine: "engine", cli: "cli", mcp: "mcp", studio: "studio" } as const;

/**
 * Published: `^0.1.0`. From a checkout: workspace linking (`*`) inside the monorepo's own
 * workspaces, `file:` links to the checkout's packages anywhere else.
 */
function depSpecs(dir: string): Record<keyof typeof PACKAGES, string> {
  const out = {} as Record<keyof typeof PACKAGES, string>;
  const rel = relative(MONOREPO, dir);
  const workspace = inCheckout && !rel.startsWith("..") && /^(examples|packages)[\\/][^\\/]+$/.test(rel);
  for (const [k, folder] of Object.entries(PACKAGES) as [keyof typeof PACKAGES, string][])
    out[k] = !inCheckout ? "^0.1.0" : workspace ? "*" : `file:${join(MONOREPO, "packages", folder)}`;
  return out;
}

const escape: Record<string, (s: string) => string> = {
  ".ts": (s) => JSON.stringify(s).slice(1, -1),
  ".json": (s) => JSON.stringify(s).slice(1, -1),
  ".html": (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"),
};

async function* files(dir: string): AsyncGenerator<string> {
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) yield* files(p);
    else yield p;
  }
}

export async function scaffold(target: string, opts: { title?: string } = {}): Promise<{ dir: string; deps: Record<string, string> }> {
  const dir = resolve(target);
  if (existsSync(dir) && readdirSync(dir).length) throw new Error(`${dir} exists and is not empty`);
  const name = basename(dir).toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^[._-]+/, "") || "deck";
  const title = opts.title ?? basename(dir).replace(/[-_]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
  const deps = depSpecs(dir);
  await cp(TEMPLATE, dir, { recursive: true });
  // npm strips .gitignore from published packages, so the template carries it without the dot.
  await rename(join(dir, "gitignore"), join(dir, ".gitignore"));
  const vars: Record<string, string> = { name, title, ...deps };
  for await (const f of files(dir)) {
    const src = await readFile(f, "utf8");
    const esc = escape[extname(f)] ?? ((s: string) => s);
    const out = src.replace(/\{\{(\w+)\}\}/g, (m, k: string) => (k in vars ? (k === "title" ? esc(vars[k]) : vars[k]) : m));
    if (out !== src) await writeFile(f, out);
  }
  return { dir, deps };
}
