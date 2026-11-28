// Word-level layout: wrapping, a minimal bidi (words reordered by direction runs; the browser
// shapes and orders characters inside each word), alignment and the per-word boxes the reveal
// shader animates. Pure: measuring is injected, so it runs without a canvas.
import type { FontRole, FontWeight, TextOptions, TextRun } from "./types";

export type Dir = "ltr" | "rtl";

export interface Style {
  size: number;
  font: FontRole;
  weight: FontWeight;
  color: string;
}

export interface Piece {
  text: string;
  style: Style;
  /** Width in design units, and x relative to the word's left edge. */
  w: number;
  x: number;
}

export interface Word {
  pieces: Piece[];
  /** Resolved direction this word is drawn in. */
  dir: Dir;
  w: number;
  /** Space after this word (logical order), 0 at a line end. */
  gap: number;
  /** Logical index across the block, and line number. */
  index: number;
  line: number;
  /** Left edge relative to the block's left edge. */
  x: number;
}

export interface Line {
  /** Logical order. */
  words: Word[];
  /** Visual order, left to right. */
  visual: Word[];
  w: number;
  /** Left edge of the line's content, relative to the block. */
  x: number;
  top: number;
  h: number;
  baseline: number;
}

export interface Layout {
  lines: Line[];
  words: Word[];
  w: number;
  h: number;
  dir: Dir;
  /** Block's top-left relative to the anchor (x, y), from align / valign. */
  ox: number;
  oy: number;
  maxSize: number;
}

export interface Measurer {
  width(text: string, s: Style, tracking: number): number;
  /** Ascent and descent in design units for the style's font. */
  metrics(s: Style): { ascent: number; descent: number };
}

const RTL = /[֐-ࣿיִ-﷿ﹰ-﻿]/;
const LTR = /[A-Za-zÀ-ɏͰ-ϿЀ-ӿḀ-῿぀-鿿가-힯]/;
const DIGIT = /[0-9٠-٩۰-۹]/;

export function strongDir(s: string): Dir | null {
  for (const ch of s) {
    if (RTL.test(ch)) return "rtl";
    if (LTR.test(ch)) return "ltr";
  }
  return null;
}

export function resolveDir(text: string, dir: TextOptions["dir"]): Dir {
  return dir === "ltr" || dir === "rtl" ? dir : strongDir(text) ?? "ltr";
}

export function normalizeRuns(text: string | TextRun[]): TextRun[] {
  return typeof text === "string" ? [{ t: text }] : text;
}

export function resolveAlign(align: TextOptions["align"], dir: Dir): "left" | "center" | "right" {
  const a = align ?? "start";
  if (a === "start") return dir === "rtl" ? "right" : "left";
  if (a === "end") return dir === "rtl" ? "left" : "right";
  return a;
}

interface Token {
  pieces: { text: string; style: Style }[];
  /** Style of the whitespace that followed, if any. */
  space: Style | null;
  newline: boolean;
}

function tokenize(runs: TextRun[], base: Style): Token[] {
  const out: Token[] = [];
  let cur: Token = { pieces: [], space: null, newline: false };
  const flush = (space: Style | null, newline: boolean) => {
    if (cur.pieces.length || newline) {
      cur.space = space;
      cur.newline = newline;
      out.push(cur);
    } else if (space && out.length && !out[out.length - 1].newline) out[out.length - 1].space ??= space;
    cur = { pieces: [], space: null, newline: false };
  };
  for (const r of runs) {
    const style: Style = { size: r.size ?? base.size, font: r.font ?? base.font, weight: r.weight ?? base.weight, color: r.color ?? base.color };
    let buf = "";
    const push = () => {
      if (buf) cur.pieces.push({ text: buf, style });
      buf = "";
    };
    for (const ch of r.t) {
      if (ch === "\n") {
        push();
        flush(null, true);
      } else if (/\s/.test(ch)) {
        push();
        flush(style, false);
      } else buf += ch;
    }
    push();
  }
  flush(null, false);
  return out;
}

/** Bidi at word level: neutral words take their neighbours' direction when both agree. */
function resolveWordDirs(words: Word[], para: Dir, raw: (Dir | "num" | null)[]): void {
  for (let i = 0; i < words.length; i++) {
    let d = raw[i];
    if (d === "num") {
      let j = i - 1;
      while (j >= 0 && (raw[j] === null || raw[j] === "num")) j--;
      d = j >= 0 && raw[j] === "ltr" ? "ltr" : null;
      if (d === null && para === "ltr") d = "ltr";
    }
    if (d === null) {
      let a = i - 1, b = i + 1;
      while (a >= 0 && (raw[a] === null || raw[a] === "num")) a--;
      while (b < raw.length && (raw[b] === null || raw[b] === "num")) b++;
      const da = a >= 0 ? raw[a] : para, db = b < raw.length ? raw[b] : para;
      d = da === db ? (da as Dir) : para;
    }
    words[i].dir = d;
  }
}

/** Visual order of a line: reverse runs of words against the paragraph direction (UBA L2). */
export function visualOrder(words: Word[], para: Dir): Word[] {
  const out: Word[] = [];
  let i = 0;
  while (i < words.length) {
    let j = i;
    if (words[i].dir !== para) while (j + 1 < words.length && words[j + 1].dir !== para) j++;
    const run = words.slice(i, j + 1);
    if (words[i].dir !== para) run.reverse();
    out.push(...run);
    i = j + 1;
  }
  return para === "rtl" ? out.reverse() : out;
}

export function layoutText(text: string | TextRun[], o: TextOptions, m: Measurer): Layout {
  const runs = normalizeRuns(text);
  const base: Style = { size: o.size ?? 48, font: o.font ?? "text", weight: o.weight ?? 400, color: o.color ?? "#ffffff" };
  const tracking = o.tracking ?? 0;
  const dir = resolveDir(runs.map((r) => r.t).join(""), o.dir ?? "auto");
  const tokens = tokenize(runs, base);

  const words: Word[] = [];
  const raw: (Dir | "num" | null)[] = [];
  /** Newlines after each word; `lead` before the first. */
  const breaks: number[] = [];
  let lead = 0;
  let maxSize = base.size;
  for (const tk of tokens) {
    if (!tk.pieces.length) {
      if (tk.newline && words.length) breaks[words.length - 1]++;
      else if (tk.newline) lead++;
      continue;
    }
    let x = 0;
    const pieces: Piece[] = tk.pieces.map((p) => {
      const w = m.width(p.text, p.style, tracking);
      maxSize = Math.max(maxSize, p.style.size);
      const pc = { text: p.text, style: p.style, w, x };
      x += w;
      return pc;
    });
    const str = tk.pieces.map((p) => p.text).join("");
    raw.push(strongDir(str) ?? (DIGIT.test(str) ? "num" : null));
    words.push({ pieces, dir, w: x, gap: tk.space ? m.width(" ", tk.space, tracking) : 0, index: words.length, line: 0, x: 0 });
    breaks[words.length - 1] = tk.newline ? 1 : 0;
  }
  resolveWordDirs(words, dir, raw);
  for (const w of words) {
    // Pieces of an RTL word run right to left.
    if (w.dir === "rtl") for (const p of w.pieces) p.x = w.w - p.x - p.w;
  }

  // Greedy wrap in logical order.
  const maxW = o.maxWidth ?? 0;
  const groups: Word[][] = Array.from({ length: lead }, () => []);
  let cur: Word[] = [];
  let curW = 0;
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    const add = cur.length ? cur[cur.length - 1].gap + w.w : w.w;
    if (maxW > 0 && cur.length && curW + add > maxW) {
      groups.push(cur);
      cur = [];
      curW = 0;
    }
    curW += cur.length ? cur[cur.length - 1].gap + w.w : w.w;
    cur.push(w);
    for (let b = 0; b < breaks[i]; b++) {
      groups.push(cur);
      cur = [];
      curW = 0;
    }
  }
  if (cur.length || !groups.length) groups.push(cur);

  const leading = o.leading ?? 1.15;
  const lines: Line[] = [];
  let top = 0;
  for (const g of groups) {
    let size = 0, ascent = 0, descent = 0;
    for (const w of g) for (const p of w.pieces) {
      size = Math.max(size, p.style.size);
      const mt = m.metrics(p.style);
      ascent = Math.max(ascent, mt.ascent);
      descent = Math.max(descent, mt.descent);
    }
    if (!g.length) {
      size = base.size;
      ({ ascent, descent } = m.metrics(base));
    }
    const h = size * leading;
    const visual = visualOrder(g, dir);
    let x = 0;
    for (let i = 0; i < visual.length; i++) {
      const w = visual[i];
      if (i > 0) {
        const prev = visual[i - 1];
        x += (prev.index < w.index ? prev : w).gap;
      }
      w.x = x;
      w.line = lines.length;
      x += w.w;
    }
    lines.push({ words: g, visual, w: x, x: 0, top, h, baseline: top + (h - (ascent + descent)) / 2 + ascent });
    top += h;
  }
  const W = Math.max(0, ...lines.map((l) => l.w));
  const align = resolveAlign(o.align, dir);
  for (const l of lines) {
    l.x = align === "left" ? 0 : align === "center" ? (W - l.w) / 2 : W - l.w;
    for (const w of l.visual) w.x += l.x;
  }
  const ox = align === "left" ? 0 : align === "center" ? -W / 2 : -W;
  const va = o.valign ?? "top";
  const oy = va === "top" ? 0 : va === "middle" ? -top / 2 : va === "bottom" ? -top : -(lines[0]?.baseline ?? 0);
  return { lines, words, w: W, h: top, dir, ox, oy, maxSize };
}
