// The Deck IR: a neutral description of an existing presentation, whatever it was made with.
// Importers write it (`deck.ir.json` + `assets/` + `reference/<n>.png`), the audit reads it,
// Claude plans an upgrade from it, and `port` builds a lumen-deck deck from it.
// Geometry is in design units: the slide fitted into 1920×1080, y down (like the engine overlay).

export const DESIGN = { w: 1920, h: 1080 } as const;

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Run {
  text: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  /** Hex "#rrggbb". */
  color?: string;
  /** Design px (at 1080p). */
  size?: number;
  font?: string;
  link?: string;
}

export interface Paragraph {
  runs: Run[];
  /** 0 = top level. */
  level: number;
  /** A bullet glyph ("•"), "1." for auto-numbering, or false. */
  bullet: string | false;
  align?: "left" | "center" | "right" | "justify";
}

/** "heading": a short label over another block (a column head). */
export type TextRole = "title" | "subtitle" | "heading" | "body" | "caption" | "other";

interface BlockBase {
  /** Stable within the deck: `s<slide>-<source id>`. */
  id: string;
  box?: Box;
}

export interface TextBlock extends BlockBase {
  kind: "text";
  role: TextRole;
  paragraphs: Paragraph[];
}

export interface ImageBlock extends BlockBase {
  kind: "image";
  /** Path relative to the IR file, e.g. "assets/s6-image1.png". */
  src: string;
  alt?: string;
  /** Pixel size of the file, when known. */
  px?: { w: number; h: number };
}

export interface ChartSeries {
  name: string;
  values: (number | null)[];
}

export interface ChartBlock extends BlockBase {
  kind: "chart";
  chartType: "bar" | "column" | "line" | "area" | "pie" | "doughnut" | "scatter" | "other";
  title?: string;
  categories: string[];
  series: ChartSeries[];
}

export interface TableBlock extends BlockBase {
  kind: "table";
  rows: string[][];
}

export type Block = TextBlock | ImageBlock | ChartBlock | TableBlock;

/** A number in the slide's copy that could be a hero figure. */
export interface Kpi {
  value: number;
  /** As written ("37%", "$1.24M"). */
  raw: string;
  prefix?: string;
  unit?: string;
  /** The sentence it was found in. */
  context: string;
  blockId: string;
  /** 0..1: how much it reads as a headline number (%, money, multipliers score high; years and list numbers low). */
  score: number;
}

export interface Slide {
  /** 1-based, in presentation order. */
  index: number;
  id: string;
  title?: string;
  blocks: Block[];
  notes?: string;
  background?: { color?: string; image?: string };
  /** Render of the original slide, relative to the IR file. */
  reference?: string;
  transition?: { type: string; dur?: number };
  /** Build order of blocks (PowerPoint animations, reveal fragments). */
  builds?: { blockId?: string; order: number; effect?: string }[];
  /** Seconds: auto-advance (PPTX), or beat timing of a live deck. */
  timing?: { advanceAfter?: number; beats?: { dur: number; hold?: number }[] };
  layout?: string;
  hidden?: boolean;
  kpis: Kpi[];
}

export interface Theme {
  /** Scheme colours by name (dk1, lt1, accent1… for OOXML), hex. */
  colors: Record<string, string>;
  fonts: { heading?: string; body?: string };
}

export type SourceKind = "pptx" | "pdf" | "html" | "driver";

export interface DeckIR {
  version: 1;
  title: string;
  source: {
    kind: SourceKind;
    /** What was imported (absolute path or URL). */
    target: string;
    /** The adapter that drove it (html / driver imports). */
    adapter?: string;
    /** False when the IR only has renders, notes and timing (no editable text). */
    editable: boolean;
    /** Original slide size (EMU, PDF points, CSS px…) and its unit. */
    size?: { w: number; h: number; unit: string };
  };
  design: { w: number; h: number };
  theme: Theme;
  slides: Slide[];
  /** Things the importer could not carry over. */
  warnings: string[];
}

export const plainText = (p: Paragraph): string => p.runs.map((r) => r.text).join("");

export const blockText = (b: Block): string =>
  b.kind === "text" ? b.paragraphs.map(plainText).join("\n") : b.kind === "table" ? b.rows.map((r) => r.join(" | ")).join("\n") : b.kind === "chart" ? (b.title ?? "") : (b.alt ?? "");

/** All visible words on a slide (titles, bodies, tables, chart titles). */
export const slideText = (s: Slide): string => s.blocks.map(blockText).filter(Boolean).join("\n");

export const words = (t: string): number => (t.match(/[\p{L}\p{N}][\p{L}\p{N}'’.,%$-]*/gu) ?? []).length;
