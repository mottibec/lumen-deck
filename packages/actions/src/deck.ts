// The deck as source: which file defines it, its scenes array, and what each element is.
import { readdirSync, statSync } from "node:fs";
import { basename, join, posix } from "node:path";
import { Node, SyntaxKind, type ArrayLiteralExpression, type ObjectLiteralExpression } from "ts-morph";
import { SCENES_PKG, type Library } from "./library.ts";
import { Doc, NOT_LITERAL, importsOf, lineOf, literal, propValue, unwrap } from "./source.ts";
import { ActionError, type Workspace } from "./workspace.ts";

export const CONFIG_FILE = "lumen-deck.json";
/** First line of an ejected scene's copy; `deck.ejectScene` writes it. */
export const ejectedHeader = (catalogId: string) => `// Ejected from ${SCENES_PKG} (${catalogId}) by lumen-deck: this copy is yours to change.`;
const EJECTED = /^\/\/ Ejected from @lumen-deck\/scenes \((\w+)\)/;
const DECK_CALLS = new Set(["defineDeck", "mount"]);
const SOURCE_EXT = /\.(?:[cm]?[jt]sx?)$/;
const RESOLVE_EXT = [".ts", ".tsx", ".js", ".jsx", ".mts", ".mjs", "/index.ts", "/index.js"];

export type EnterWith = string | { name: string; dur?: number };

export interface SceneEntry {
  /** 1-based position. */
  index: number;
  id: string;
  /**
   * library: a call to an @lumen-deck/scenes factory; factory: a call to a project factory;
   * scene: a reference to a Scene object; inline: an object literal; expression: anything else.
   */
  kind: "library" | "factory" | "scene" | "inline" | "expression";
  node: Node;
  /** Local name of the factory or scene binding. */
  local?: string;
  /** Module it is imported from. */
  module?: string;
  catalogId?: string;
  /** The factory call's options object. */
  options?: ObjectLiteralExpression;
  line: number;
  /** Where the scene object is defined, when that is another file. */
  definedIn?: { file: string; line: number };
  enterWith?: EnterWith;
  title?: string;
  beats?: { count: number; seconds?: number; summary?: string[] };
}

export interface DeckModel {
  doc: Doc;
  config: ObjectLiteralExpression;
  scenes: ArrayLiteralExpression;
  entries: SceneEntry[];
  /** Names registered in the deck's `transitions` (library ones when it spreads/uses the library map). */
  transitions: { names: string[]; library: boolean };
}

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir)) {
    if (e === "node_modules" || e.startsWith(".") || /^dist/.test(e)) continue;
    const p = join(dir, e);
    if (statSync(p).isDirectory()) sourceFiles(p, out);
    else if (SOURCE_EXT.test(e) && !/\.d\.ts$/.test(e)) out.push(p);
  }
  return out;
}

/** The object passed to `defineDeck`/`mount` that has a literal `scenes` array. */
export function deckConfig(doc: Doc): { config: ObjectLiteralExpression; scenes: ArrayLiteralExpression } | null {
  for (const call of doc.sf.getDescendantsOfKind(SyntaxKind.CallExpression)) {
    if (!DECK_CALLS.has(call.getExpression().getText())) continue;
    const arg = unwrap(call.getArguments()[0]);
    if (!Node.isObjectLiteralExpression(arg)) continue;
    const scenes = unwrap(propValue(arg, "scenes"));
    if (Node.isArrayLiteralExpression(scenes)) return { config: arg, scenes };
  }
  return null;
}

/** The deck file: lumen-deck.json `{ deckFile }`, else the one source file defining a deck. */
export function findDeckFile(ws: Workspace): string {
  const cfg = ws.read(CONFIG_FILE);
  if (cfg) {
    const { deckFile } = JSON.parse(cfg) as { deckFile?: string };
    if (deckFile) {
      if (!ws.exists(deckFile)) throw new ActionError(`${CONFIG_FILE}: deckFile ${deckFile} does not exist`);
      return ws.rel(deckFile);
    }
  }
  const root = ws.exists("src") ? join(ws.root, "src") : ws.root;
  const found = sourceFiles(root)
    .map((f) => ws.rel(f))
    .filter((f) => {
      const text = ws.read(f)!;
      if (!/\b(?:defineDeck|mount)\s*\(/.test(text)) return false;
      const doc = new Doc(f, text);
      const ok = !!deckConfig(doc);
      doc.dispose();
      return ok;
    });
  if (found.length === 1) return found[0];
  const named = found.filter((f) => /^deck\./.test(basename(f)));
  if (named.length === 1) return named[0];
  if (!found.length) throw new ActionError(`no deck found: no file calls defineDeck/mount with a literal scenes array. Point ${CONFIG_FILE} at it: { "deckFile": "src/deck.ts" }`);
  throw new ActionError(`several decks found (${found.join(", ")}): choose one in ${CONFIG_FILE}: { "deckFile": "${found[0]}" }`);
}

/** Resolve a relative module specifier from `fromFile` to a project file. */
export function resolveLocal(ws: Workspace, fromFile: string, spec: string): string | undefined {
  if (!spec.startsWith(".")) return undefined;
  const base = posix.join(posix.dirname(fromFile), spec);
  for (const c of [base, ...RESOLVE_EXT.map((e) => base.replace(/\.[cm]?js$/, "") + e)]) {
    try {
      if (ws.exists(c) && !statSync(ws.abs(c)).isDirectory()) return ws.rel(c);
    } catch {
      /* outside the root or missing */
    }
  }
  return undefined;
}

interface SceneFacts {
  id?: string;
  title?: string;
  enterWith?: EnterWith;
  beats?: SceneEntry["beats"];
  definedIn?: SceneEntry["definedIn"];
}

const lit = <T>(n: Node | undefined): T | undefined => {
  const v = literal(n);
  return v === NOT_LITERAL ? undefined : (v as T);
};

function beatsFrom(n: Node | undefined): SceneEntry["beats"] {
  const v = unwrap(n);
  if (!Node.isArrayLiteralExpression(v)) return undefined;
  const beats = lit<{ dur?: number; delay?: number }[]>(v);
  return { count: v.getElements().length, seconds: beats ? +beats.reduce((s, b) => s + (b.delay ?? 0) + Math.max(b.dur ?? 0, 0), 0).toFixed(2) : undefined };
}

/** Facts about a Scene object literal: own properties over spread ones. */
function objectFacts(ws: Workspace, doc: Doc, obj: ObjectLiteralExpression, depth: number): SceneFacts {
  let facts: SceneFacts = {};
  for (const p of obj.getProperties()) if (Node.isSpreadAssignment(p)) facts = { ...facts, ...bindingFacts(ws, doc, p.getExpression(), depth + 1) };
  const own: SceneFacts = { id: lit(propValue(obj, "id")), title: lit(propValue(obj, "title")), enterWith: lit(propValue(obj, "enterWith")), beats: beatsFrom(propValue(obj, "beats")) };
  for (const [k, v] of Object.entries(own)) if (v !== undefined) (facts as Record<string, unknown>)[k] = v;
  return facts;
}

/** Follow an identifier to the Scene object it names (same file or an imported module). */
function bindingFacts(ws: Workspace, doc: Doc, n: Node, depth = 0): SceneFacts {
  if (depth > 4 || !Node.isIdentifier(n)) return {};
  const name = n.getText();
  const local = doc.sf.getVariableDeclaration(name);
  if (local) {
    const init = unwrap(local.getInitializer());
    return Node.isObjectLiteralExpression(init) ? { ...objectFacts(ws, doc, init, depth), definedIn: { file: doc.path, line: lineOf(init) } } : {};
  }
  const imp = importsOf(doc.sf).get(name);
  const file = imp && resolveLocal(ws, doc.path, imp.module);
  if (!imp || !file) return {};
  const other = new Doc(file, ws.read(file)!);
  try {
    let target: Node | undefined;
    if (imp.name === "default") target = other.sf.getExportAssignment((e) => !e.isExportEquals())?.getExpression();
    else target = other.sf.getVariableDeclaration(imp.name)?.getInitializer();
    target = unwrap(target);
    if (Node.isObjectLiteralExpression(target)) return { ...objectFacts(ws, other, target, depth), definedIn: { file, line: lineOf(target) } };
    if (Node.isIdentifier(target)) return bindingFacts(ws, other, target, depth + 1);
    return { definedIn: target ? { file, line: lineOf(target) } : undefined };
  } finally {
    other.dispose();
  }
}

function entryOf(ws: Workspace, doc: Doc, lib: Library, node: Node, index: number): SceneEntry {
  const base = { index, node, line: lineOf(node) };
  const n = unwrap(node)!;
  const imports = importsOf(doc.sf);
  if (Node.isCallExpression(n) && Node.isIdentifier(n.getExpression())) {
    const local = n.getExpression().getText();
    const imp = imports.get(local);
    const arg = unwrap(n.getArguments()[0]);
    const options = Node.isObjectLiteralExpression(arg) ? arg : undefined;
    const facts = options ? objectFacts(ws, doc, options, 0) : {};
    if (imp?.module === SCENES_PKG && lib.get(imp.name)?.kind === "scene") {
      const meta = lib.get(imp.name)!;
      const custom = facts.beats;
      return {
        ...base, kind: "library", local, module: imp.module, catalogId: imp.name, options, enterWith: facts.enterWith,
        id: facts.id ?? lib.defaultId(imp.name), title: facts.title ?? meta.title,
        beats: custom ?? (meta.beats && { count: meta.beats.count, seconds: meta.beats.seconds, summary: meta.beats.summary }),
      };
    }
    const file = imp && resolveLocal(ws, doc.path, imp.module);
    const text = file ? ws.read(file)! : "";
    const own = file && lib.entries.find((e) => e.origin === "project" && e.source?.export === imp.name && e.source.file === file);
    // A scene ejected from the library keeps its catalog id (and so its option schema).
    const ejected = EJECTED.exec(text)?.[1];
    const catalogId = own ? own.id : ejected && ejected === imp?.name ? ejected : undefined;
    const meta = catalogId ? lib.get(catalogId) : undefined;
    const line = imp && text ? text.slice(0, Math.max(0, text.search(new RegExp(`export\\s+(?:async\\s+)?(?:function|const)\\s+${imp.name}\\b`)))).split("\n").length : 1;
    return {
      ...base, kind: "factory", local, module: imp?.module, catalogId, options, enterWith: facts.enterWith,
      id: facts.id ?? local, title: facts.title ?? meta?.title, definedIn: file ? { file, line } : undefined,
      beats: facts.beats ?? (meta?.beats && { count: meta.beats.count, seconds: meta.beats.seconds, summary: meta.beats.summary }),
    };
  }
  if (Node.isIdentifier(n)) {
    const f = bindingFacts(ws, doc, n);
    return { ...base, kind: "scene", local: n.getText(), module: imports.get(n.getText())?.module, id: f.id ?? n.getText(), title: f.title, enterWith: f.enterWith, beats: f.beats, definedIn: f.definedIn };
  }
  if (Node.isObjectLiteralExpression(n)) {
    const f = objectFacts(ws, doc, n, 0);
    return { ...base, kind: "inline", id: f.id ?? `#${index}`, title: f.title, enterWith: f.enterWith, beats: f.beats, definedIn: f.definedIn };
  }
  return { ...base, kind: "expression", id: `#${index}` };
}

/** Facts (id, title, beats…) about a Scene object exported from a project file. */
export function exportedSceneFacts(ws: Workspace, file: string, name: string): SceneFacts {
  const doc = new Doc("__probe.ts", `import ${name === "default" ? "probe" : `{ ${name} as probe }`} from "./${posix.relative(".", file)}";`);
  try {
    return bindingFacts(ws, doc, doc.sf.getDescendantsOfKind(SyntaxKind.Identifier).find((i) => i.getText() === "probe")!);
  } finally {
    doc.dispose();
  }
}

export function readDeck(ws: Workspace, lib: Library, file = findDeckFile(ws)): DeckModel {
  return analyse(ws, lib, new Doc(file, ws.read(file)!));
}

/** (Re-)read the model from a doc's current text. */
export function analyse(ws: Workspace, lib: Library, doc: Doc): DeckModel {
  const found = deckConfig(doc);
  if (!found) throw new ActionError(`${doc.path} no longer defines a deck with a literal scenes array`);
  const entries = found.scenes.getElements().map((el, i) => entryOf(ws, doc, lib, el, i + 1));
  const t = unwrap(propValue(found.config, "transitions"));
  const imports = importsOf(doc.sf);
  const isLibraryMap = (x: Node | undefined) => Node.isIdentifier(x) && imports.get(x.getText())?.module === SCENES_PKG && imports.get(x.getText())?.name === "transitions";
  let names: string[] = [];
  let library = isLibraryMap(t);
  if (Node.isObjectLiteralExpression(t))
    for (const p of t.getProperties()) {
      if (Node.isSpreadAssignment(p)) library ||= isLibraryMap(unwrap(p.getExpression()));
      else names.push(Node.isPropertyAssignment(p) || Node.isShorthandPropertyAssignment(p) ? (p.getNameNode().getText().replace(/^["']|["']$/g, "")) : "");
    }
  if (library) names = [...new Set([...names, ...lib.entries.filter((e) => e.kind === "transition" && e.origin === "library").map((e) => e.id)])];
  return { doc, config: found.config, scenes: found.scenes, entries, transitions: { names: names.filter(Boolean), library } };
}

/** A scene by id or 1-based index. */
export function sceneOf(m: DeckModel, ref: string | number): SceneEntry {
  const e = m.entries.find((x) => x.id === ref) ?? (typeof ref === "number" || /^\d+$/.test(ref) ? m.entries[Number(ref) - 1] : undefined);
  if (!e) throw new ActionError(`no scene ${JSON.stringify(ref)}; scenes: ${m.entries.map((x) => x.id).join(", ")}`);
  return e;
}

export function uniqueId(m: DeckModel, want: string): string {
  const ids = new Set(m.entries.map((e) => e.id));
  if (!ids.has(want)) return want;
  for (let k = 2; ; k++) if (!ids.has(`${want}-${k}`)) return `${want}-${k}`;
}

export const deckDir = (m: DeckModel) => posix.dirname(m.doc.path);
