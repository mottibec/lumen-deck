// Formatting-preserving edits to TypeScript source. ts-morph parses (full TS syntax, comments,
// positions); every edit is a text splice at node positions followed by a re-parse, so code the
// action does not touch stays byte-for-byte as written.
import { Node, Project, SyntaxKind, type ImportDeclaration, type SourceFile } from "ts-morph";

const project = new Project({ useInMemoryFileSystem: true, skipFileDependencyResolution: true, compilerOptions: { allowJs: true } });
let seq = 0;

export class Doc {
  sf!: SourceFile;
  readonly unit: string;
  readonly quote: string;
  readonly path: string;
  text: string;

  constructor(path: string, text: string) {
    this.path = path;
    this.text = text;
    this.parse();
    this.unit = detectIndent(text);
    this.quote = /^import[^\n]*from\s+'/m.test(text) && !/^import[^\n]*from\s+"/m.test(text) ? "'" : '"';
  }

  private parse() {
    if (this.sf) project.removeSourceFile(this.sf);
    this.sf = project.createSourceFile(`/${seq++}/${this.path.replace(/^\/+/, "")}`, this.text, { overwrite: true });
  }

  splice(start: number, end: number, insert: string): void {
    this.text = this.text.slice(0, start) + insert + this.text.slice(end);
    this.parse();
  }

  dispose(): void {
    project.removeSourceFile(this.sf);
  }

  str(s: string): string {
    return this.quote === "'" ? `'${JSON.stringify(s).slice(1, -1).replace(/\\"/g, '"').replace(/'/g, "\\'")}'` : JSON.stringify(s);
  }
}

function detectIndent(text: string): string {
  if (/^\t/m.test(text)) return "\t";
  const sizes = [...text.matchAll(/^( +)\S/gm)].map((m) => m[1].length);
  const min = sizes.length ? Math.min(...sizes) : 2;
  return " ".repeat(min >= 2 && min <= 8 ? min : 2);
}

// ---------------------------------------------------------------- literals

export const NOT_LITERAL = Symbol("not literal");

/** Strip `x as T`, `x satisfies T`, `(x)`. */
export function unwrap(n: Node | undefined): Node | undefined {
  while (n && (Node.isAsExpression(n) || Node.isSatisfiesExpression(n) || Node.isParenthesizedExpression(n) || Node.isNonNullExpression(n))) n = n.getExpression();
  return n;
}

/** The value of a literal expression, or NOT_LITERAL. */
export function literal(node: Node | undefined): unknown {
  const n = unwrap(node);
  if (!n) return NOT_LITERAL;
  if (Node.isStringLiteral(n) || Node.isNoSubstitutionTemplateLiteral(n)) return n.getLiteralValue();
  if (Node.isNumericLiteral(n)) return n.getLiteralValue();
  if (Node.isPrefixUnaryExpression(n) && n.getOperatorToken() === SyntaxKind.MinusToken) {
    const v = literal(n.getOperand());
    return typeof v === "number" ? -v : NOT_LITERAL;
  }
  if (n.getKind() === SyntaxKind.TrueKeyword) return true;
  if (n.getKind() === SyntaxKind.FalseKeyword) return false;
  if (n.getKind() === SyntaxKind.NullKeyword) return null;
  if (Node.isArrayLiteralExpression(n)) {
    const out = n.getElements().map(literal);
    return out.includes(NOT_LITERAL) ? NOT_LITERAL : out;
  }
  if (Node.isObjectLiteralExpression(n)) {
    const out: Record<string, unknown> = {};
    for (const p of n.getProperties()) {
      if (!Node.isPropertyAssignment(p)) return NOT_LITERAL;
      const v = literal(p.getInitializer());
      if (v === NOT_LITERAL) return NOT_LITERAL;
      out[propName(p)] = v;
    }
    return out;
  }
  return NOT_LITERAL;
}

export function propName(p: Node): string {
  if (Node.isPropertyAssignment(p) || Node.isShorthandPropertyAssignment(p) || Node.isMethodDeclaration(p)) {
    const name = p.getNameNode();
    return Node.isStringLiteral(name) ? name.getLiteralValue() : name.getText();
  }
  return "";
}

export function getProp(obj: Node, key: string): Node | undefined {
  return Node.isObjectLiteralExpression(obj) ? obj.getProperties().find((p) => propName(p) === key) : undefined;
}

/** A property's value node (the identifier for shorthand `{ key }`). */
export function propValue(obj: Node, key: string): Node | undefined {
  const p = getProp(obj, key);
  if (Node.isPropertyAssignment(p)) return p.getInitializer();
  if (Node.isShorthandPropertyAssignment(p)) return p.getNameNode();
  return undefined;
}

// ---------------------------------------------------------------- code generation

/** Source code inserted verbatim by `toCode`. */
export class Raw {
  readonly code: string;
  constructor(code: string) {
    this.code = code;
  }
}

const keyCode = (k: string, d: Doc) => (/^[A-Za-z_$][\w$]*$/.test(k) ? k : d.str(k));

/** A value as source, inline when it fits in `width`, else one entry per line (relative indent). */
export function toCode(v: unknown, d: Doc, width = 96): string {
  const inline = inlineCode(v, d);
  if (inline.length <= width || !(Array.isArray(v) || (v && typeof v === "object" && !(v instanceof Raw)))) return inline;
  const pad = (s: string) => s.split("\n").join(`\n${d.unit}`);
  if (Array.isArray(v)) return `[\n${v.map((x) => `${d.unit}${pad(toCode(x, d, width - d.unit.length))},`).join("\n")}\n]`;
  const entries = Object.entries(v as Record<string, unknown>).filter(([, x]) => x !== undefined);
  return `{\n${entries.map(([k, x]) => `${d.unit}${keyCode(k, d)}: ${pad(toCode(x, d, width - d.unit.length))},`).join("\n")}\n}`;
}

function inlineCode(v: unknown, d: Doc): string {
  if (v instanceof Raw) return v.code;
  if (typeof v === "string") return d.str(v);
  if (v === null || typeof v === "number" || typeof v === "boolean") return String(v);
  if (Array.isArray(v)) return `[${v.map((x) => inlineCode(x, d)).join(", ")}]`;
  if (typeof v === "object") {
    const entries = Object.entries(v).filter(([, x]) => x !== undefined);
    return entries.length ? `{ ${entries.map(([k, x]) => `${keyCode(k, d)}: ${inlineCode(x, d)}`).join(", ")} }` : "{}";
  }
  throw new Error(`cannot write ${typeof v} as source`);
}

// ---------------------------------------------------------------- positions

const lineStart = (text: string, pos: number) => text.lastIndexOf("\n", pos - 1) + 1;
export const indentAt = (text: string, pos: number) => /^[ \t]*/.exec(text.slice(lineStart(text, pos)))![0];
export const lineOf = (n: Node) => n.getStartLineNumber();

/** Start of a node including comments on the lines above it. */
function itemStart(n: Node): number {
  const c = n.getLeadingCommentRanges();
  return c.length ? c[0].getPos() : n.getStart();
}

/** Re-indent relative-indented text for a position whose line indent is `ind`. */
const reindent = (s: string, ind: string) => s.split("\n").join(`\n${ind}`);

/** A node's source with comments above it, de-indented to relative form. */
export function itemText(d: Doc, n: Node): string {
  const start = itemStart(n);
  const ind = indentAt(d.text, start);
  return d.text
    .slice(start, n.getEnd())
    .split("\n")
    .map((l, i) => (i && l.startsWith(ind) ? l.slice(ind.length) : l))
    .join("\n");
}

// ---------------------------------------------------------------- comma lists

interface List {
  node: Node;
  items: Node[];
  trailingComma: boolean;
  open: string;
  close: string;
}

export function listOf(node: Node): List {
  if (Node.isArrayLiteralExpression(node)) return { node, items: node.getElements(), trailingComma: node.compilerNode.elements.hasTrailingComma, open: "[", close: "]" };
  if (Node.isObjectLiteralExpression(node)) return { node, items: node.getProperties(), trailingComma: node.compilerNode.properties.hasTrailingComma, open: "{", close: "}" };
  if (Node.isNamedImports(node)) return { node, items: node.getElements(), trailingComma: node.compilerNode.elements.hasTrailingComma, open: "{", close: "}" };
  if (Node.isCallExpression(node)) return { node, items: node.getArguments(), trailingComma: node.compilerNode.arguments.hasTrailingComma, open: "(", close: ")" };
  throw new Error(`not a list: ${node.getKindName()}`);
}

const multiline = (d: Doc, l: List) => {
  const open = listOpen(d, l);
  return d.text.slice(open, l.node.getEnd()).includes("\n");
};

/** Position just after the list's opening bracket. */
function listOpen(d: Doc, l: List): number {
  if (Node.isCallExpression(l.node)) return l.node.getFirstChildByKindOrThrow(SyntaxKind.OpenParenToken).getEnd();
  return l.node.getStart() + 1;
}

function commaAfter(d: Doc, pos: number): number {
  const m = /^[ \t]*,/.exec(d.text.slice(pos));
  return m ? pos + m[0].length : pos;
}

/** Whether the item sits on lines of its own (comments above it included). */
function ownLines(d: Doc, l: List, i: number): boolean {
  const it = l.items[i];
  const before = d.text.slice(lineStart(d.text, itemStart(it)), itemStart(it));
  const after = d.text.slice(commaAfter(d, it.getEnd())).match(/^[^\n]*/)![0];
  return /^\s*$/.test(before) && /^\s*(\/\/.*)?$/.test(after);
}

export function insertItem(d: Doc, l: List, i: number, code: string, width = 110): void {
  const { items } = l;
  const n = items.length;
  if (!n) {
    const open = listOpen(d, l), close = l.node.getEnd() - 1;
    const pad = l.open === "{" ? " " : "";
    if (code.includes("\n") && l.open === "[") {
      const base = indentAt(d.text, open);
      return d.splice(open, close, `\n${base}${d.unit}${reindent(code, base + d.unit)},\n${base}`);
    }
    return d.splice(open, close, `${pad}${reindent(code, indentAt(d.text, open))}${pad}`);
  }
  if (multiline(d, l)) {
    const ind = indentAt(d.text, itemStart(items[0]));
    const body = reindent(code, ind);
    if (i < n) {
      if (ownLines(d, l, i)) return d.splice(lineStart(d.text, itemStart(items[i])), lineStart(d.text, itemStart(items[i])), `${ind}${body},\n`);
      return d.splice(items[i].getStart(), items[i].getStart(), `${body}, `);
    }
    const last = items[n - 1];
    if (l.trailingComma) {
      const at = commaAfter(d, last.getEnd());
      return d.splice(at, at, `\n${ind}${body},`);
    }
    return d.splice(last.getEnd(), last.getEnd(), `,\n${ind}${body}`);
  }
  const lineEnd = d.text.indexOf("\n", l.node.getEnd());
  const lineLen = (lineEnd < 0 ? d.text.length : lineEnd) - lineStart(d.text, l.node.getStart());
  // Stay on one line when it still fits, or when the line was already past the width (its author's style).
  if (!code.includes("\n") && (lineLen + code.length + 2 <= width || lineLen > width)) {
    if (i < n) return d.splice(items[i].getStart(), items[i].getStart(), `${code}, `);
    return d.splice(items[n - 1].getEnd(), items[n - 1].getEnd(), `, ${code}`);
  }
  // Too long for one line: one item per line.
  const base = indentAt(d.text, l.node.getStart());
  const ind = base + d.unit;
  const texts = items.map((it) => itemText(d, it));
  texts.splice(i, 0, code);
  const open = listOpen(d, l);
  d.splice(open, l.node.getEnd() - 1, `\n${texts.map((t) => `${ind}${reindent(t, ind)},`).join("\n")}\n${base}`);
}

export function removeItem(d: Doc, l: List, i: number): void {
  const { items } = l;
  const it = items[i];
  const n = items.length;
  if (multiline(d, l) && ownLines(d, l, i)) {
    const start = lineStart(d.text, itemStart(it));
    let end = commaAfter(d, it.getEnd());
    end += d.text.slice(end).match(/^[^\n]*\n?/)![0].length;
    // The new last item keeps its comma only if the list had trailing commas.
    if (i === n - 1 && n > 1 && !l.trailingComma) return d.splice(items[i - 1].getEnd(), it.getEnd(), "");
    return d.splice(start, end, "");
  }
  if (i < n - 1) return d.splice(it.getStart(), itemStart(items[i + 1]), "");
  if (i > 0) return d.splice(items[i - 1].getEnd(), it.getEnd(), "");
  return d.splice(listOpen(d, l), l.node.getEnd() - 1, "");
}

/** Set `key` on an object literal (replacing its value, or adding it at the end). */
export function setProp(d: Doc, obj: Node, key: string, value: unknown, at?: number): void {
  const p = getProp(obj, key);
  const ind = p ? indentAt(d.text, p.getStart()) : "";
  if (Node.isPropertyAssignment(p)) {
    const init = p.getInitializerOrThrow();
    return d.splice(init.getStart(), init.getEnd(), reindent(toCode(value, d), ind));
  }
  if (Node.isShorthandPropertyAssignment(p)) return d.splice(p.getStart(), p.getEnd(), `${keyCode(key, d)}: ${reindent(toCode(value, d), ind)}`);
  const l = listOf(obj);
  insertItem(d, l, at ?? l.items.length, `${keyCode(key, d)}: ${toCode(value, d)}`);
}

export function deleteProp(d: Doc, obj: Node, key: string): boolean {
  const l = listOf(obj);
  const i = l.items.findIndex((p) => propName(p) === key);
  if (i < 0) return false;
  removeItem(d, l, i);
  return true;
}

// ---------------------------------------------------------------- imports

export interface Imported {
  module: string;
  /** "default", "*", or the exported name. */
  name: string;
  decl: ImportDeclaration;
}

export function importsOf(sf: SourceFile): Map<string, Imported> {
  const out = new Map<string, Imported>();
  for (const decl of sf.getImportDeclarations()) {
    if (decl.isTypeOnly()) continue;
    const module = decl.getModuleSpecifierValue();
    const def = decl.getDefaultImport();
    if (def) out.set(def.getText(), { module, name: "default", decl });
    const ns = decl.getNamespaceImport();
    if (ns) out.set(ns.getText(), { module, name: "*", decl });
    for (const s of decl.getNamedImports()) if (!s.isTypeOnly()) out.set(s.getAliasNode()?.getText() ?? s.getName(), { module, name: s.getName(), decl });
  }
  return out;
}

const identifiers = (sf: SourceFile) => sf.getDescendantsOfKind(SyntaxKind.Identifier);

/** Uses of `name` outside import declarations. */
export const usesOf = (sf: SourceFile, name: string) => identifiers(sf).filter((i) => i.getText() === name && !i.getFirstAncestorByKind(SyntaxKind.ImportDeclaration));

/** Whether an identifier could name a binding (not a member name, property key or the imported side of `a as b`). */
function bindingLike(i: Node): boolean {
  const p = i.getParent();
  if (Node.isPropertyAccessExpression(p) && p.getNameNode() === i) return false;
  if (Node.isPropertyAssignment(p) && p.getNameNode() === i) return false;
  if (Node.isImportSpecifier(p) && p.getAliasNode() && p.getNameNode() === i) return false;
  return true;
}

export function freeName(sf: SourceFile, want: string): string {
  const taken = new Set(identifiers(sf).filter(bindingLike).map((i) => i.getText()));
  if (!taken.has(want)) return want;
  for (let k = 2; ; k++) if (!taken.has(`${want}${k}`)) return `${want}${k}`;
}

const namedBindings = (decl: ImportDeclaration) => decl.getImportClause()?.getNamedBindings();

/** Import `name` from `module` (merging into an existing import); returns the local name. */
export function ensureImport(d: Doc, module: string, name: string, prefer?: string): string {
  for (const [local, imp] of importsOf(d.sf)) if (imp.module === module && imp.name === name) return local;
  const local = freeName(d.sf, prefer ?? name);
  if (name === "default") return addImportLine(d, `import ${local} from ${d.str(module)};`, module), local;
  const spec = local === name ? name : `${name} as ${local}`;
  const decl = d.sf.getImportDeclarations().find((x) => x.getModuleSpecifierValue() === module && !x.isTypeOnly() && !x.getNamespaceImport() && namedBindings(x));
  const named = decl && namedBindings(decl);
  if (named && Node.isNamedImports(named)) {
    const l = listOf(named);
    const names = l.items.map((s) => (s as unknown as { getName(): string }).getName());
    const sorted = names.every((x, i) => !i || names[i - 1].localeCompare(x) <= 0);
    const at = sorted ? names.findIndex((x) => x.localeCompare(name) > 0) : -1;
    insertItem(d, l, at < 0 ? names.length : at, spec);
    return local;
  }
  addImportLine(d, `import { ${spec} } from ${d.str(module)};`, module);
  return local;
}

/** Add an import line: package imports after the last package import, local ones after all imports. */
function addImportLine(d: Doc, line: string, module: string): void {
  const imports = d.sf.getImportDeclarations();
  const bare = imports.filter((i) => !i.getModuleSpecifierValue().startsWith("."));
  const after = module.startsWith(".") ? imports.at(-1) : bare.at(-1);
  if (after) return d.splice(after.getEnd(), after.getEnd(), `\n${line}`);
  const first = imports[0] ?? d.sf.getStatements()[0];
  const at = first ? first.getStart() : d.text.length;
  d.splice(at, at, `${line}\n${first && !imports.length ? "\n" : ""}`);
}

/** Drop the import of local `name` when nothing uses it any more (and the declaration if empty). */
export function dropImportIfUnused(d: Doc, name: string): void {
  const imp = importsOf(d.sf).get(name);
  if (!imp || usesOf(d.sf, name).length) return;
  const decl = imp.decl;
  const named = decl.getNamedImports();
  const remaining = named.length + (decl.getDefaultImport() ? 1 : 0) + (decl.getNamespaceImport() ? 1 : 0);
  if (remaining <= 1) {
    const start = lineStart(d.text, decl.getStart());
    const end = decl.getEnd() + (d.text.slice(decl.getEnd()).match(/^[^\n]*\n?/)![0].length);
    return d.splice(start, end, "");
  }
  if (imp.name === "default") {
    const def = decl.getDefaultImportOrThrow();
    return d.splice(def.getStart(), namedBindings(decl)!.getStart(), "");
  }
  const l = listOf(namedBindings(decl)!);
  removeItem(d, l, l.items.findIndex((s) => (s as unknown as { getName(): string }).getName() === imp.name));
}

export function setModuleSpecifier(d: Doc, decl: ImportDeclaration, module: string): void {
  const s = decl.getModuleSpecifier();
  d.splice(s.getStart(), s.getEnd(), d.str(module));
}
