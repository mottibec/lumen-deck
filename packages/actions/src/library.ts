// The library an action sees: @lumen-deck/scenes' catalog (loaded through Vite's module runner,
// since the scenes import shaders, fonts and `import.meta.env`) plus the project's own entries in
// studio-library/*.json.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { CatalogMeta } from "@lumen-deck/scenes";
import { ActionError, type Workspace } from "./workspace.ts";

export type { CatalogMeta, OptionSpec } from "@lumen-deck/scenes";

export const SCENES_PKG = "@lumen-deck/scenes";
export const LOCAL_DIR = "studio-library";
export const BUILTIN_TRANSITIONS = ["fade", "dissolve", "wipe", "zoom", "match"] as const;

export interface LibraryEntry extends CatalogMeta {
  origin: "library" | "project";
  /** Absolute path of the preview still, when there is one. */
  preview?: string;
  /** Project entries: where the export lives, and whether it is a factory (`fn(options)`) or a Scene. */
  source?: { file: string; export: string; factory: boolean };
}

export interface Library {
  entries: LibraryEntry[];
  /** The @lumen-deck/scenes package folder in use. */
  pkgDir: string;
  get(id: string): LibraryEntry | undefined;
  /** The id a library scene factory gives its scene when none is passed. */
  defaultId(catalogId: string): string;
}

interface ScenesModule {
  catalog: CatalogMeta[];
  create(id: string, options?: Record<string, unknown>): { id?: string };
}

const loaded = new Map<string, Promise<{ mod: ScenesModule; pkgDir: string }>>();

function scenesEntry(root: string): string {
  for (const from of [join(root, "package.json"), fileURLToPath(import.meta.url)]) {
    try {
      return createRequire(from).resolve(SCENES_PKG);
    } catch {
      /* try the next */
    }
  }
  throw new ActionError(`cannot resolve ${SCENES_PKG} from ${root}`);
}

function pkgDirOf(file: string): string {
  let d = dirname(file);
  while (!existsSync(join(d, "package.json")) && dirname(d) !== d) d = dirname(d);
  return d;
}

async function loadScenes(root: string) {
  const entry = scenesEntry(root);
  let p = loaded.get(entry);
  if (!p) {
    const pkgDir = pkgDirOf(entry);
    p = import("vite").then(async ({ runnerImport }) => {
      const { module } = await runnerImport<ScenesModule>(entry, { root: pkgDir, configFile: false, logLevel: "silent" });
      return { mod: module, pkgDir };
    });
    loaded.set(entry, p);
    p.catch(() => loaded.delete(entry));
  }
  return p;
}

function projectEntries(ws: Workspace): LibraryEntry[] {
  const dir = join(ws.root, LOCAL_DIR);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .map((f) => {
      const meta = JSON.parse(readFileSync(join(dir, f), "utf8")) as LibraryEntry;
      const png = join(dir, f.replace(/\.json$/, ".png"));
      return { ...meta, options: meta.options ?? {}, tags: meta.tags ?? [], origin: "project" as const, preview: existsSync(png) ? png : undefined };
    });
}

export async function loadLibrary(ws: Workspace): Promise<Library> {
  const { mod, pkgDir } = await loadScenes(ws.root);
  const preview = (id: string) => {
    const f = join(pkgDir, "previews", `${id}.png`);
    return existsSync(f) ? f : undefined;
  };
  const own = projectEntries(ws);
  const ownIds = new Set(own.map((e) => e.id));
  const entries: LibraryEntry[] = [...mod.catalog.filter((m) => !ownIds.has(m.id)).map((m) => ({ ...m, origin: "library" as const, preview: preview(m.id) })), ...own];
  return {
    entries,
    pkgDir,
    get: (id) => entries.find((e) => e.id === id),
    defaultId: (id) => mod.create(id, {}).id ?? id,
  };
}

/** `post.cinematic` → `cinematic`, for every post preset in the library. */
export const postPresetNames = (lib: Library) => lib.entries.filter((e) => e.kind === "post" && e.origin === "library").map((e) => e.id.replace(/^post\./, ""));
