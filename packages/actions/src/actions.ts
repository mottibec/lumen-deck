// The catalog actions: one registry the studio (HTTP), agents (MCP) and the CLI all call. Every
// mutation is an edit to the deck's source, returned as a unified diff.
import { readdirSync, readFileSync } from "node:fs";
import { basename, join, posix, relative } from "node:path";
import { Node, SyntaxKind, type CallExpression, type ObjectLiteralExpression } from "ts-morph";
import { z } from "zod";
import { analyse, deckDir, ejectedHeader, exportedSceneFacts, readDeck, resolveLocal, sceneOf, uniqueId, type DeckModel, type EnterWith, type SceneEntry } from "./deck.ts";
import { BUILTIN_TRANSITIONS, LOCAL_DIR, SCENES_PKG, loadLibrary, postPresetNames, type Library, type LibraryEntry } from "./library.ts";
import { Doc, NOT_LITERAL, Raw, deleteProp, dropImportIfUnused, ensureImport, freeName, importsOf, insertItem, itemText, listOf, literal, propName, propValue, removeItem, setModuleSpecifier, setProp, toCode, unwrap } from "./source.ts";
import { validateOptions } from "./validate.ts";
import { ActionError, Workspace } from "./workspace.ts";

export interface ActionResult {
  /** Project-relative files the action changed (or would change, on a dry run). */
  changedFiles: string[];
  summary: string;
  /** Unified diff of every change; empty for read-only actions. */
  diff: string;
  /** Structured result (lists, outlines, descriptions). */
  data?: unknown;
  /** What to look at afterwards: a scene, or the transition into it. */
  preview?: { scene: string; transition?: boolean };
  notes?: string[];
  dryRun?: boolean;
}

type Outcome = Omit<ActionResult, "changedFiles" | "diff" | "dryRun">;

export interface Project {
  ws: Workspace;
  lib: Library;
}

export interface Action<S extends z.ZodObject = z.ZodObject> {
  id: string;
  title: string;
  /** For LLMs and the command palette. */
  description: string;
  keywords: string[];
  /** Whether it edits files (read-only actions ignore dryRun). */
  mutates: boolean;
  input: S;
  run(p: Project, input: z.infer<S>): Promise<Outcome> | Outcome;
}

const define = <S extends z.ZodObject>(a: Action<S>) => a as unknown as Action;

// ---------------------------------------------------------------- shared inputs

const sceneRef = z.union([z.string().min(1), z.number().int().min(1)]).describe("Scene id, or 1-based index.");
const after = z
  .union([z.string().min(1), z.number().int().min(0)])
  .optional()
  .describe("Place after this scene (id or 1-based index); 0 = first. Default: last.");
const options = z.record(z.string(), z.unknown());

// ---------------------------------------------------------------- helpers

const camel = (s: string) => s.replace(/[^A-Za-z0-9]+(.)?/g, (_, c: string | undefined) => (c ? c.toUpperCase() : "")).replace(/^[^A-Za-z_$]+/, "") || "scene";
const posOf = (e: SceneEntry, m: DeckModel) => `${m.doc.path}:${e.line}`;

/** Write the deck doc back into the workspace. */
function save(p: Project, m: DeckModel) {
  p.ws.write(m.doc.path, m.doc.text);
}

function sceneEntry(lib: Library, id: string): LibraryEntry {
  const e = lib.get(id);
  if (e?.kind === "scene") return e;
  const scenes = lib.entries.filter((x) => x.kind === "scene").map((x) => x.id);
  throw new ActionError(`${JSON.stringify(id)} is not a scene in the library (${e ? `it is a ${e.kind}` : "unknown"}); scenes: ${scenes.join(", ")}`);
}

/** Index in the scenes array for `after` (id or 1-based index; 0 = first; undefined = last). */
function insertIndex(m: DeckModel, at: string | number | undefined): number {
  if (at === undefined) return m.entries.length;
  if (typeof at === "number") {
    if (at > m.entries.length) throw new ActionError(`after: ${at} is past the last scene (${m.entries.length})`);
    return at;
  }
  return sceneOf(m, at).index;
}

/** Add @lumen-deck/scenes to package.json, linked the same way as the engine. */
function ensureScenesDependency(p: Project, notes: string[]) {
  const text = p.ws.read("package.json");
  if (!text) return;
  const pkg = JSON.parse(text) as Record<string, Record<string, string> | undefined>;
  if (pkg.dependencies?.[SCENES_PKG] || pkg.devDependencies?.[SCENES_PKG]) return;
  const engine = pkg.dependencies?.["@lumen-deck/engine"] ?? pkg.devDependencies?.["@lumen-deck/engine"];
  const own = (JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string }).version;
  const spec = !engine ? `^${own}` : engine.startsWith("file:") ? engine.replace(/engine\/?$/, "scenes") : engine;
  const deps: Record<string, string> = {};
  for (const [k, v] of Object.entries(pkg.dependencies ?? {})) {
    deps[k] = v;
    if (k === "@lumen-deck/engine") deps[SCENES_PKG] = spec;
  }
  deps[SCENES_PKG] ??= spec;
  pkg.dependencies = deps;
  const indent = /^\{\n([ \t]+)/.exec(text)?.[1] ?? "  ";
  p.ws.write("package.json", `${JSON.stringify(pkg, null, indent)}\n`);
  notes.push(`package.json: added ${SCENES_PKG} (${spec}); run npm install`);
}

/** Import a library export into the deck (adding the dependency); returns the local name. */
function importLibrary(p: Project, m: DeckModel, name: string, notes: string[]): { local: string; m: DeckModel } {
  const local = ensureImport(m.doc, SCENES_PKG, name);
  ensureScenesDependency(p, notes);
  return { local, m: analyse(p.ws, p.lib, m.doc) };
}

/** The factory call's options object, creating `{}` (or `{ ...arg }`) when there is none. */
function optionsOf(p: Project, m: DeckModel, e: SceneEntry): { m: DeckModel; e: SceneEntry } {
  if (e.options) return { m, e };
  const call = unwrap(e.node)!;
  if (!Node.isCallExpression(call)) throw new ActionError(`scene ${e.id} is not a factory call`);
  const arg = call.getArguments()[0];
  if (arg) m.doc.splice(arg.getStart(), arg.getEnd(), `{ ...${arg.getText()} }`);
  else insertItem(m.doc, listOf(call), 0, "{}");
  m = analyse(p.ws, p.lib, m.doc);
  return { m, e: m.entries[e.index - 1] };
}

function transitionNames(p: Project, m: DeckModel) {
  const library = p.lib.entries.filter((e) => e.kind === "transition" && e.origin === "library").map((e) => e.id);
  return { library, all: [...new Set([...BUILTIN_TRANSITIONS, ...m.transitions.names, ...library])] };
}

/** Make `name` usable as `enterWith`: library transitions get registered in `transitions`. */
function registerTransition(p: Project, m: DeckModel, name: string, notes: string[]): DeckModel {
  const { library, all } = transitionNames(p, m);
  if (!all.includes(name)) throw new ActionError(`unknown transition ${JSON.stringify(name)}; available: ${all.join(", ")}`);
  if ((BUILTIN_TRANSITIONS as readonly string[]).includes(name) || m.transitions.names.includes(name) || !library.includes(name)) return m;
  let local: string;
  ({ local, m } = importLibrary(p, m, name, notes));
  const entry = local === name ? name : `${name}: ${local}`;
  const t = unwrap(propValue(m.config, "transitions"));
  if (!t) setProp(m.doc, m.config, "transitions", new Raw(`{ ${entry} }`));
  else if (Node.isObjectLiteralExpression(t)) insertItem(m.doc, listOf(t), t.getProperties().length, entry);
  else m.doc.splice(t.getStart(), t.getEnd(), `{ ...${t.getText()}, ${entry} }`);
  notes.push(`registered ${name} in the deck's transitions`);
  return analyse(p.ws, p.lib, m.doc);
}

/** Set an option-like property on any scene element (wrapping non-literal scenes as `{ ...x }`). */
function setOnScene(p: Project, m: DeckModel, e: SceneEntry, key: string, value: unknown): DeckModel {
  if (e.kind === "library" || e.kind === "factory") {
    ({ m, e } = optionsOf(p, m, e));
    setProp(m.doc, e.options!, key, value);
  } else if (e.kind === "inline") setProp(m.doc, unwrap(e.node)!, key, value);
  else {
    const n = e.node;
    m.doc.splice(n.getStart(), n.getEnd(), `{ ...${n.getText()}, ${key}: ${toCode(value, m.doc)} }`);
  }
  return analyse(p.ws, p.lib, m.doc);
}

/** Drop `local` and any @lumen-deck/scenes import nothing uses any more. */
function pruneImports(d: Doc, local?: string) {
  const names = [...importsOf(d.sf)].filter(([name, imp]) => name === local || imp.module === SCENES_PKG).map(([name]) => name);
  for (const name of names) dropImportIfUnused(d, name);
}

/** A factory call's options as data: literal values as they are, anything else as `{ $code }`. */
function optionValues(obj: ObjectLiteralExpression): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const p of obj.getProperties()) {
    if (Node.isPropertyAssignment(p)) {
      const v = literal(p.getInitializer());
      out[propName(p)] = v === NOT_LITERAL ? { $code: p.getInitializer()!.getText() } : v;
    } else if (Node.isShorthandPropertyAssignment(p)) out[propName(p)] = { $code: p.getName() };
  }
  return out;
}

const metaOf = (p: Project, e: SceneEntry) => (e.catalogId ? p.lib.get(e.catalogId) : undefined);

function brief(e: LibraryEntry) {
  return { kind: e.kind, id: e.id, title: e.title, description: e.description, tags: e.tags, origin: e.origin, preview: e.preview };
}

function usage(e: LibraryEntry, d: Doc): string {
  if (e.kind === "scene") {
    if (e.origin === "project") return `import { ${e.source!.export} } from "./${e.source!.file.replace(/\.[jt]sx?$/, "")}";`;
    return `import { ${e.id} } from "${SCENES_PKG}";\n\n${e.id}(${toCode(e.example ?? {}, d)})`;
  }
  if (e.kind === "transition") return `import { ${e.id} } from "${SCENES_PKG}";\n\ndefineDeck({ transitions: { ${e.id} }, scenes: [..., someScene({ enterWith: "${e.id}" })] })`;
  if (e.kind === "post") return `import { postPresets } from "${SCENES_PKG}";\n\nkineticTitle({ post: postPresets.${e.id.slice(5)} })  // or gfx.post(src, out, postPresets.${e.id.slice(5)})`;
  return `import { ${e.id} } from "${SCENES_PKG}";`;
}

// ---------------------------------------------------------------- actions

const libraryList = define({
  id: "library.list",
  title: "Browse the library",
  description: "List library scenes, transitions, post presets and parts (plus the project's own studio-library entries). Filter by kind, tag or free text.",
  keywords: ["catalog", "library", "browse", "search", "scenes", "transitions", "post", "presets"],
  mutates: false,
  input: z.object({
    kind: z.enum(["scene", "transition", "post", "part"]).optional(),
    tag: z.string().optional(),
    text: z.string().optional().describe("Words that must all appear in the id, title, description or tags."),
  }),
  run({ lib }, { kind, tag, text }) {
    const words = (text ?? "").toLowerCase().split(/\s+/).filter(Boolean);
    const hits = lib.entries.filter((e) => {
      const hay = `${e.id} ${e.title} ${e.description} ${e.tags.join(" ")}`.toLowerCase();
      return (!kind || e.kind === kind) && (!tag || e.tags.includes(tag)) && words.every((w) => hay.includes(w));
    });
    return {
      summary: hits.length ? hits.map((e) => `${e.kind.padEnd(10)} ${e.id.padEnd(16)} ${e.title}: ${e.description}${e.origin === "project" ? " (project)" : ""}`).join("\n") : "no matches",
      data: hits.map(brief),
    };
  },
});

const libraryDescribe = define({
  id: "library.describe",
  title: "Describe a library entry",
  description: "Everything about one library entry: description, options (types, defaults, ranges), beats, suggested transitions, example options, usage snippet and preview image path.",
  keywords: ["describe", "details", "options", "schema", "preview", "docs"],
  mutates: false,
  input: z.object({ id: z.string().describe("Catalog id, e.g. bigNumber, cloudDive, post.cinematic.") }),
  run({ lib }, { id }) {
    const e = lib.get(id);
    if (!e) throw new ActionError(`unknown catalog id ${JSON.stringify(id)}; try library.list`);
    const d = new Doc("usage.ts", "");
    const snippet = usage(e, d);
    d.dispose();
    const opts = Object.entries(e.options)
      .map(([k, s]) => `  ${k}${s.required ? "*" : ""}: ${s.enum ? s.enum.map((x) => JSON.stringify(x)).join(" | ") : s.type}${s.format ? ` (${s.format})` : ""}${s.default !== undefined ? ` = ${JSON.stringify(s.default)}` : ""}${s.min !== undefined || s.max !== undefined ? ` [${s.min ?? ""}..${s.max ?? ""}]` : ""}: ${s.description}`)
      .join("\n");
    const summary = [
      `${e.kind} ${e.id}: ${e.title}`,
      e.description,
      e.beats && `beats: ${e.beats.count}, ${e.beats.seconds}s: ${e.beats.summary.map((s, i) => `${i + 1}. ${s}`).join(" ")}`,
      e.duration !== undefined && `duration ${e.duration}s${e.linked ? ", linked" : ""}`,
      e.suggestedTransitions?.length && `suggested transitions: ${e.suggestedTransitions.join(", ")}`,
      opts && `options (* required):\n${opts}`,
      `usage:\n${snippet}`,
      e.preview && `preview: ${e.preview}`,
    ]
      .filter(Boolean)
      .join("\n");
    return { summary, data: { ...e, usage: snippet } };
  },
});

const librarySave = define({
  id: "library.saveFromProject",
  title: "Save a scene to the project library",
  description: `Register a scene from this project (a factory function or a Scene object export) as a project-local catalog entry in ${LOCAL_DIR}/<id>.json, so library.list and deck.addScene offer it.`,
  keywords: ["save", "library", "catalog", "share", "reuse", "register", "team"],
  mutates: true,
  input: z.object({
    file: z.string().describe("Project-relative source file, e.g. src/scenes/hero.ts."),
    export: z.string().default("default").describe('Export name; "default" for the default export.'),
    meta: z
      .object({
        id: z.string().regex(/^[A-Za-z][\w-]*$/).optional(),
        title: z.string().optional(),
        description: z.string().optional(),
        tags: z.array(z.string()).optional(),
        options: z.record(z.string(), z.any()).optional().describe("Option specs: { name: { type, description, default?, min?, max?, enum?, required? } }."),
        beats: z.object({ count: z.number().int(), seconds: z.number(), summary: z.array(z.string()) }).optional(),
        suggestedTransitions: z.array(z.string()).optional(),
        example: z.record(z.string(), z.unknown()).optional(),
      })
      .default({}),
  }),
  run(p, { file, export: name, meta }) {
    const rel = p.ws.rel(file);
    const text = p.ws.read(rel);
    if (text === null) throw new ActionError(`${rel} does not exist`);
    const d = new Doc(rel, text);
    let factory: boolean;
    try {
      const decl = name === "default" ? d.sf.getExportAssignment((e) => !e.isExportEquals())?.getExpression() : d.sf.getExportedDeclarations().get(name)?.[0];
      if (!decl) throw new ActionError(`${rel} has no export ${JSON.stringify(name)}`);
      const init = unwrap(Node.isVariableDeclaration(decl) ? decl.getInitializer() : decl);
      factory = !!init && (Node.isFunctionDeclaration(init) || Node.isArrowFunction(init) || Node.isFunctionExpression(init));
    } finally {
      d.dispose();
    }
    const id = meta.id ?? (name === "default" ? camel(basename(rel).replace(/\.[^.]+$/, "")) : name);
    const clash = p.lib.get(id);
    if (clash?.origin === "library") throw new ActionError(`${id} is already a library entry; pick another meta.id`);
    const entry = {
      kind: "scene",
      id,
      title: meta.title ?? id.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/^./, (c) => c.toUpperCase()),
      description: meta.description ?? "",
      tags: meta.tags ?? [],
      options: factory ? (meta.options ?? {}) : {},
      ...(meta.beats && { beats: meta.beats }),
      ...(meta.suggestedTransitions && { suggestedTransitions: meta.suggestedTransitions }),
      ...(meta.example && { example: meta.example }),
      source: { file: rel, export: name, factory },
    };
    const out = `${LOCAL_DIR}/${id}.json`;
    p.ws.write(out, `${JSON.stringify(entry, null, 2)}\n`);
    return {
      summary: `${clash ? "updated" : "saved"} ${out}: ${factory ? "factory" : "scene"} ${name} from ${rel}`,
      data: entry,
      notes: [`add a preview still as ${LOCAL_DIR}/${id}.png (e.g. studio shoot --scene <a scene using it> --out ${LOCAL_DIR}/${id}.png)`, ...(!factory && meta.options ? ["options ignored: a Scene object takes none"] : [])],
    };
  },
});

const deckOutline = define({
  id: "deck.outline",
  title: "Deck outline",
  description: "The deck's scenes in order: id, kind (library/factory/scene/inline), catalog id, source file:line, transition in (enterWith), beats, and a factory call's current options (literals as values, other code as { $code }); plus the registered transitions.",
  keywords: ["outline", "scenes", "structure", "order", "list", "deck"],
  mutates: false,
  input: z.object({}),
  run(p) {
    const m = readDeck(p.ws, p.lib);
    const scenes = m.entries.map((e) => ({
      index: e.index,
      id: e.id,
      title: e.title,
      kind: e.kind,
      catalogId: e.catalogId,
      source: posOf(e, m),
      definedIn: e.definedIn && `${e.definedIn.file}:${e.definedIn.line}`,
      enterWith: e.enterWith,
      beats: e.beats,
      options: e.options && optionValues(e.options),
    }));
    const fmt = (w: EnterWith | undefined) => (w === undefined ? "fade" : typeof w === "string" ? w : `${w.name}${w.dur ? ` ${w.dur}s` : ""}`);
    const summary = [
      `${m.doc.path}: ${scenes.length} scenes`,
      ...scenes.map((s) => `${String(s.index).padStart(2)}. ${s.id.padEnd(16)} ${(s.catalogId ? `${s.kind}:${s.catalogId}` : s.kind).padEnd(22)} enter ${fmt(s.enterWith).padEnd(10)} ${s.beats ? `${s.beats.count} beats${s.beats.seconds ? ` ${s.beats.seconds}s` : ""}` : "beats ?"}  ${s.source}${s.definedIn && !s.definedIn.startsWith(m.doc.path) ? ` → ${s.definedIn}` : ""}`),
      `transitions: ${transitionNames(p, m).all.filter((n) => (BUILTIN_TRANSITIONS as readonly string[]).includes(n) || m.transitions.names.includes(n)).join(", ")}`,
    ].join("\n");
    m.doc.dispose();
    return { summary, data: { deckFile: m.doc.path, scenes, transitions: m.transitions.names } };
  },
});

const addScene = define({
  id: "deck.addScene",
  title: "Add a library scene",
  description: "Insert a library scene into the deck: imports its factory from @lumen-deck/scenes (or the project library) and adds factory({ id, ...options }) to the scenes array. Options are validated against the catalog schema; the id is made unique.",
  keywords: ["add", "insert", "new scene", "library", "catalog"],
  mutates: true,
  input: z.object({
    catalogId: z.string().describe("Library scene id (library.list kind=scene), e.g. bigNumber."),
    options: options.default({}).describe("Scene options (see library.describe); strings are coerced to the option's type."),
    after,
    id: z.string().regex(/^[\w-]+$/).optional().describe("Scene id. Default: the scene's own default, made unique."),
  }),
  run(p, input) {
    const entry = sceneEntry(p.lib, input.catalogId);
    const notes: string[] = [];
    const { id: optId, ...rest } = input.options as Record<string, unknown>;
    let opts = rest;
    if (Object.keys(entry.options).length) {
      const v = validateOptions(entry.options, rest);
      if (v.errors.length) throw new ActionError(`invalid options for ${entry.id}:\n  ${v.errors.join("\n  ")}`);
      opts = v.value;
    }
    let m = readDeck(p.ws, p.lib);
    const factory = entry.origin === "library" || entry.source!.factory;
    if (!factory && Object.keys(opts).length) throw new ActionError(`${entry.id} is a Scene object, not a factory: it takes no options`);
    const ownId = factory ? undefined : exportedSceneFacts(p.ws, entry.source!.file, entry.source!.export).id;
    const id = uniqueId(m, input.id ?? (optId as string | undefined) ?? (entry.origin === "library" ? p.lib.defaultId(entry.id) : (ownId ?? camel(entry.id))));
    const at = insertIndex(m, input.after);
    const anchor = m.entries[at]?.id;
    if (typeof opts.enterWith === "string") m = registerTransition(p, m, opts.enterWith, notes);
    let local: string;
    if (entry.origin === "library") ({ local, m } = importLibrary(p, m, entry.id, notes));
    else {
      const { file, export: name } = entry.source!;
      const spec = posix.relative(deckDir(m), file).replace(/\.[cm]?[jt]sx?$/, "");
      local = ensureImport(m.doc, spec.startsWith(".") ? spec : `./${spec}`, name, name === "default" ? camel(entry.id) : undefined);
      m = analyse(p.ws, p.lib, m.doc);
    }
    const code = factory ? `${local}(${toCode({ id, ...opts }, m.doc)})` : id === ownId ? local : `{ ...${local}, id: ${m.doc.str(id)} }`;
    const index = anchor ? m.entries.findIndex((e) => e.id === anchor) : m.entries.length;
    insertItem(m.doc, listOf(m.scenes), index, code);
    save(p, m);
    const where = index === 0 ? "first" : `after ${m.entries[index - 1].id}`;
    m.doc.dispose();
    return { summary: `added ${entry.id} as scene ${JSON.stringify(id)} (${where})`, data: { id }, preview: { scene: id }, notes };
  },
});

const removeScene = define({
  id: "deck.removeScene",
  title: "Remove a scene",
  description: "Remove a scene from the deck's scenes array (and its import when nothing else uses it). The scene's own file, if any, is kept.",
  keywords: ["remove", "delete", "drop", "scene"],
  mutates: true,
  input: z.object({ sceneId: sceneRef }),
  run(p, { sceneId }) {
    const m = readDeck(p.ws, p.lib);
    const e = sceneOf(m, sceneId);
    if (m.entries.length === 1) throw new ActionError("a deck needs at least one scene");
    removeItem(m.doc, listOf(m.scenes), e.index - 1);
    pruneImports(m.doc, e.local);
    save(p, m);
    m.doc.dispose();
    return { summary: `removed scene ${e.id}`, data: { id: e.id } };
  },
});

const moveScene = define({
  id: "deck.moveScene",
  title: "Move a scene",
  description: "Move a scene to another position in the deck (its source text, comments included, moves verbatim).",
  keywords: ["move", "reorder", "order", "position", "scene"],
  mutates: true,
  input: z.object({ sceneId: sceneRef, after: after.describe("Place after this scene (id or 1-based index, counted before the move); 0 = first. Default: last.") }),
  run(p, { sceneId, after: to }) {
    let m = readDeck(p.ws, p.lib);
    const e = sceneOf(m, sceneId);
    const anchor = to === undefined ? undefined : to === 0 ? null : sceneOf(m, to).id;
    if (anchor === e.id) throw new ActionError("cannot move a scene after itself");
    const text = itemText(m.doc, e.node);
    removeItem(m.doc, listOf(m.scenes), e.index - 1);
    m = analyse(p.ws, p.lib, m.doc);
    const index = anchor === undefined ? m.entries.length : anchor === null ? 0 : m.entries.findIndex((x) => x.id === anchor) + 1;
    insertItem(m.doc, listOf(m.scenes), index, text);
    save(p, m);
    m.doc.dispose();
    return { summary: `moved ${e.id} to position ${index + 1}${anchor ? ` (after ${anchor})` : ""}`, preview: { scene: e.id } };
  },
});

const setSceneOptions = define({
  id: "deck.setSceneOptions",
  title: "Set scene options",
  description: "Merge options into a factory-created scene's options object (validated against its catalog schema when known). A null value removes that option. Nested objects are replaced, not merged.",
  keywords: ["options", "edit", "configure", "props", "settings", "copy", "colors"],
  mutates: true,
  input: z.object({ sceneId: sceneRef, options: options.describe("Options to set; null removes one.") }),
  run(p, input) {
    let m = readDeck(p.ws, p.lib);
    let e = sceneOf(m, input.sceneId);
    if (e.kind !== "library" && e.kind !== "factory")
      throw new ActionError(`scene ${e.id} is not created by a factory call (${e.kind}${e.definedIn ? ` at ${e.definedIn.file}:${e.definedIn.line}` : ""}): edit its source directly`);
    const meta = metaOf(p, e);
    const notes: string[] = [];
    let values = input.options as Record<string, unknown>;
    if (meta && Object.keys(meta.options).length) {
      const v = validateOptions(meta.options, values, { partial: true });
      if (v.errors.length) throw new ActionError(`invalid options for ${meta.id}:\n  ${v.errors.join("\n  ")}`);
      values = v.value;
    } else notes.push(`no option schema for ${e.local}: options written unchecked`);
    if (typeof values.id === "string" && values.id !== e.id && m.entries.some((x) => x.id === values.id)) throw new ActionError(`scene id ${values.id} is taken`);
    if (typeof values.enterWith === "string") {
      m = registerTransition(p, m, values.enterWith, notes);
      e = m.entries[e.index - 1];
    }
    for (const [k, v] of Object.entries(values)) {
      ({ m, e } = optionsOf(p, m, e));
      if (v === null) deleteProp(m.doc, e.options!, k);
      else setProp(m.doc, e.options!, k, v);
      m = analyse(p.ws, p.lib, m.doc);
      e = m.entries[e.index - 1];
    }
    save(p, m);
    m.doc.dispose();
    return { summary: `set ${Object.keys(values).join(", ")} on ${e.id}`, preview: { scene: e.id }, notes };
  },
});

const setTransition = define({
  id: "deck.setTransition",
  title: "Set a scene's transition",
  description: `Set the transition into a scene (its enterWith). Built-ins: ${BUILTIN_TRANSITIONS.join(", ")}; library transitions (cloudDive, lightLeak, inkWipe, glitchCut) are imported and registered in the deck's transitions map automatically.`,
  keywords: ["transition", "enterWith", "cut", "wipe", "fade", "dissolve", "cloudDive"],
  mutates: true,
  input: z.object({
    sceneId: sceneRef.describe("The incoming scene (id or 1-based index)."),
    transition: z.string().describe("Built-in, library or deck-registered transition name."),
    dur: z.number().positive().max(10).optional().describe("Seconds; default: the transition's own."),
  }),
  run(p, { sceneId, transition, dur }) {
    const notes: string[] = [];
    let m = readDeck(p.ws, p.lib);
    m = registerTransition(p, m, transition, notes);
    const e = sceneOf(m, sceneId);
    m = setOnScene(p, m, e, "enterWith", dur ? { name: transition, dur } : transition);
    if (e.index === 1) notes.push("this is the first scene: its transition only plays when another scene leads into it (e.g. looping)");
    save(p, m);
    m.doc.dispose();
    return { summary: `${e.id} now enters with ${transition}${dur ? ` (${dur}s)` : ""}`, preview: { scene: e.id, transition: true }, notes };
  },
});

const applyPost = define({
  id: "deck.applyPost",
  title: "Apply a post-processing preset",
  description:
    'Apply a post grade (cinematic, neon, film, clean, night, day; "none" removes it) to one scene or "all". Library scenes with a post option get post: postPresets.<preset>; other scenes need a code change, returned as file:line and the exact replacement.',
  keywords: ["post", "grade", "look", "color", "bloom", "cinematic", "film", "preset"],
  mutates: true,
  input: z.object({ sceneId: z.union([sceneRef, z.literal("all")]).describe('Scene id, 1-based index, or "all".'), preset: z.string().describe("Post preset name, or none.") }),
  run(p, { sceneId, preset }) {
    const presets = postPresetNames(p.lib);
    if (preset !== "none" && !presets.includes(preset)) throw new ActionError(`unknown post preset ${JSON.stringify(preset)}; presets: ${presets.join(", ")}, none`);
    const notes: string[] = [];
    let m = readDeck(p.ws, p.lib);
    const targets = sceneId === "all" ? m.entries.map((e) => e.id) : [sceneOf(m, sceneId).id];
    const applied: string[] = [];
    const manual: { sceneId: string; file?: string; line?: number; snippet: string; reason: string }[] = [];
    for (const id of targets) {
      let e = m.entries.find((x) => x.id === id)!;
      const meta = metaOf(p, e);
      if ((e.kind === "library" || e.kind === "factory") && meta?.options.post) {
        if (preset === "none") {
          if (e.options && deleteProp(m.doc, e.options, "post")) applied.push(id);
        } else {
          let local: string;
          ({ local, m } = importLibrary(p, m, "postPresets", notes));
          e = m.entries.find((x) => x.id === id)!;
          m = setOnScene(p, m, e, "post", new Raw(`${local}.${preset}`));
          applied.push(id);
        }
        m = analyse(p.ws, p.lib, m.doc);
        continue;
      }
      manual.push(postInstructions(p, e, preset));
    }
    save(p, m);
    m.doc.dispose();
    const lines = [
      applied.length ? `post ${preset} on ${applied.join(", ")}` : `no scene takes a post option directly`,
      ...manual.map((x) => `${x.sceneId}: ${x.reason}${x.file ? ` (${x.file}${x.line ? `:${x.line}` : ""})` : ""}\n${x.snippet.replace(/^/gm, "    ")}`),
    ];
    return { summary: lines.join("\n"), data: { applied, manual }, preview: applied[0] ? { scene: applied[0] } : undefined, notes };
  },
});

function postInstructions(p: Project, e: SceneEntry, preset: string) {
  const importLine = `import { postPresets } from "${SCENES_PKG}";`;
  const value = preset === "none" ? "{ /* your own PostOptions */ }" : `postPresets.${preset}`;
  if (e.kind === "library") return { sceneId: e.id, reason: `${e.catalogId} grades itself: eject it (deck.ejectScene), then pass the preset to its gfx.post call`, snippet: `${importLine}\ngfx.post(hdr, out, ${value});` };
  const file = e.definedIn?.file;
  const text = file ? p.ws.read(file) : null;
  if (file && text) {
    const d = new Doc(file, text);
    const calls = d.sf.getDescendantsOfKind(SyntaxKind.CallExpression).filter((c) => /\.post$/.test(c.getExpression().getText()) && c.getArguments().length >= 2);
    const out = calls.length
      ? {
          sceneId: e.id,
          file,
          line: calls[0].getStartLineNumber(),
          reason: "custom scene: replace the options of its post call",
          snippet: [importLine, ...calls.map((c) => {
            const [src, dst] = c.getArguments();
            return `${c.getExpression().getText()}(${src.getText()}, ${dst.getText()}, ${value});  // line ${c.getStartLineNumber()}, was ${c.getArguments()[2]?.getText().replace(/\s+/g, " ") ?? "no options"}`;
          })].join("\n"),
        }
      : { sceneId: e.id, file, reason: "custom scene without a gfx.post call: render into a target, then grade it", snippet: `${importLine}\nconst hdr = gfx.target();\n// render into hdr, then:\ngfx.post(hdr, out, ${value});` };
    d.dispose();
    return out;
  }
  return { sceneId: e.id, reason: "scene source not found in the project", snippet: `${importLine}\ngfx.post(hdr, out, ${value});` };
}

const ejectScene = define({
  id: "deck.ejectScene",
  title: "Eject a library scene",
  description:
    "Copy a library scene's source into the project (default src/scenes/<id>.ts, imports rewritten to @lumen-deck/scenes/util|meta|parts/*) and point that scene at the local copy, so its code can be customised. Other uses of the library scene are untouched.",
  keywords: ["eject", "customise", "customize", "copy", "fork", "source", "edit code"],
  mutates: true,
  input: z.object({ sceneId: sceneRef, file: z.string().optional().describe("Project-relative target file. Default: src/scenes/<scene id>.ts.") }),
  run(p, input) {
    let m = readDeck(p.ws, p.lib);
    let e = sceneOf(m, input.sceneId);
    if (e.kind !== "library") throw new ActionError(`scene ${e.id} is not a library scene (${e.kind}); only library scenes can be ejected`);
    const { file: srcFile, text } = librarySource(p.lib, e.catalogId!);
    const target = p.ws.rel(input.file ?? `src/scenes/${e.id}.ts`);
    if (p.ws.exists(target)) throw new ActionError(`${target} already exists; pass file`);
    const copy = new Doc(target, `${ejectedHeader(e.catalogId!)}\n${text}`);
    for (;;) {
      const decl = [...copy.sf.getImportDeclarations(), ...copy.sf.getExportDeclarations()].find((x) => x.getModuleSpecifierValue()?.startsWith("."));
      if (!decl) break;
      setModuleSpecifier(copy, decl as never, subpath(p.lib, srcFile, decl.getModuleSpecifierValue()!));
    }
    p.ws.write(target, copy.text);
    copy.dispose();
    const notes: string[] = [];
    if (!e.options || !propValue(e.options, "id")) {
      ({ m, e } = optionsOf(p, m, e));
      setProp(m.doc, e.options!, "id", e.id, 0);
      m = analyse(p.ws, p.lib, m.doc);
      e = m.entries[e.index - 1];
    }
    const spec = posix.relative(deckDir(m), target).replace(/\.[cm]?[jt]sx?$/, "");
    const local = ensureImport(m.doc, spec.startsWith(".") ? spec : `./${spec}`, e.catalogId!, freeName(m.doc.sf, `${camel(e.id)}Scene`));
    m = analyse(p.ws, p.lib, m.doc);
    e = m.entries[e.index - 1];
    const callee = (unwrap(e.node) as CallExpression).getExpression();
    m.doc.splice(callee.getStart(), callee.getEnd(), local);
    pruneImports(m.doc, e.local);
    save(p, m);
    m.doc.dispose();
    return { summary: `ejected ${e.catalogId} to ${target}; scene ${e.id} now uses ${local}`, data: { file: target, local }, preview: { scene: e.id }, notes };
  },
});

function librarySource(lib: Library, catalogId: string): { file: string; text: string } {
  const dir = join(lib.pkgDir, "src", "scenes");
  const re = new RegExp(`export\\s+(?:async\\s+)?function\\s+${catalogId}\\b|export\\s+const\\s+${catalogId}\\b`);
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".ts"))) {
    const text = readFileSync(join(dir, f), "utf8");
    if (re.test(text)) return { file: join(dir, f), text };
  }
  throw new ActionError(`cannot find the source of ${catalogId} under ${dir}`);
}

/** A relative import inside the scenes package, as a public subpath export. */
function subpath(lib: Library, fromFile: string, spec: string): string {
  const pkg = JSON.parse(readFileSync(join(lib.pkgDir, "package.json"), "utf8")) as { exports?: Record<string, string> };
  const target = relative(join(lib.pkgDir, "src"), join(fromFile, "..", spec)).split("\\").join("/").replace(/\.[jt]s$/, "");
  for (const key of Object.keys(pkg.exports ?? {})) {
    const k = key.replace(/^\.\/?/, "");
    if (k === target || (k.endsWith("*") && target.startsWith(k.slice(0, -1)))) return `${SCENES_PKG}/${target}`;
  }
  throw new ActionError(`${spec} (imported by ${basename(fromFile)}) is not exported by ${SCENES_PKG}; add "./${target}" to its package.json exports`);
}

export const actions: Action[] = [libraryList, libraryDescribe, librarySave, deckOutline, addScene, removeScene, moveScene, setSceneOptions, setTransition, applyPost, ejectScene];

export const registry: ReadonlyMap<string, Action> = new Map(actions.map((a) => [a.id, a]));

export interface RunOptions {
  projectRoot: string;
  /** Return the diff without writing anything. */
  dryRun?: boolean;
}

/** Validate `input`, run the action against the project, and write its edits unless dry-running. */
export async function runAction(id: string, input: unknown, o: RunOptions): Promise<ActionResult> {
  const action = registry.get(id);
  if (!action) throw new ActionError(`unknown action ${JSON.stringify(id)}; actions: ${[...registry.keys()].join(", ")}`);
  const parsed = action.input.safeParse(input ?? {});
  if (!parsed.success) throw new ActionError(`invalid input for ${id}: ${parsed.error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; ")}`);
  const ws = new Workspace(o.projectRoot);
  const out = await action.run({ ws, lib: await loadLibrary(ws) }, parsed.data);
  const dryRun = action.mutates && !!o.dryRun;
  if (action.mutates && !dryRun) ws.commit();
  return { ...out, changedFiles: ws.changed(), diff: ws.diff(), ...(action.mutates && { dryRun }), notes: out.notes?.length ? out.notes : undefined };
}

/** JSON Schema for an action's input (for the HTTP listing and other non-zod callers). */
export const inputJsonSchema = (a: Action) => z.toJSONSchema(a.input, { io: "input", unrepresentable: "any" });
