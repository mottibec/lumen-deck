// `studio audit`: a deterministic report on an imported deck, for humans (audit.md) and for Claude
// (audit.json), who writes the upgrade plan from it. Nothing here decides the plan; it measures.
import { existsSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { PNG } from "pngjs";
import { slideText, words, type Box, type DeckIR, type Kpi, type Slide, type TextBlock } from "./ir.ts";

/** Body text below this many design px at 1080p is hard to read from the back of a room. */
export const MIN_TEXT_PX = 40;
/** More words than this on screen at once is reading, not listening. */
export const MAX_WORDS = 12;
const WALL_WORDS = 40;
/** Speaking rate for timing estimates, words per second (~140 wpm). */
const WPS = 2.3;

export type Phase = "problem" | "turn" | "proof" | "payoff";

const ARC: Record<Phase, RegExp> = {
  problem: /\b(problems?|challenges?|pain|lose|loses|lost|losing|waste[sd]?|slow|manual|risk|costly|struggl\w*|broken|wait(?:ing)?|uncertain\w*|still|only|frustrat\w*|hard|gap|churn|delays?)\b/gi,
  turn: /\b(introduc\w*|meet|solution|solves?|we built|new|launch\w*|platform|product|how it works|dashboard|console|approach|instead|vs\.?|versus|compare\w*)\b/gi,
  proof: /\b(results?|customers?|case|grew|growth|reduced?|increased?|revenue|saved?|faster|deployed|ports?|measured|%|percent|tripled|doubled|million|quarterly)\b/gi,
  payoff: /\b(next|future|join|thank\w*|questions?|roadmap|vision|ask|contact|together|sign|start|today|tomorrow)\b/gi,
};

export interface SlideAudit {
  index: number;
  title?: string;
  reference?: string;
  words: number;
  bullets: { count: number; maxDepth: number };
  /** Text below MIN_TEXT_PX (design px at 1080p). */
  smallText: { blockId: string; size: number; text: string }[];
  /** Lowest text/background contrast measured on the render (WCAG ratio). */
  contrast?: { ratio: number; blockId: string; from: "render" | "styles" };
  /** Words per 10% of the screen covered by text boxes. */
  density: number;
  imageOnly: boolean;
  layout: string;
  /** Slides sharing this layout (including this one). */
  sameLayout: number[];
  /** Hero-number candidates, best first. */
  kpis: Kpi[];
  charts: { id: string; type: string; points: number; series: number }[];
  missingNotes: boolean;
  arc: Record<Phase, number>;
  phase?: Phase;
  /** Seconds, from timing when known, else estimated from words and notes. */
  seconds: number;
  transition?: string;
  builds: number;
  flags: string[];
}

export interface TraceSummary {
  renderer: string;
  fps: number;
  median: number;
  p95: number;
  max: number;
  hitches: number;
  budget?: number;
}

export interface Audit {
  title: string;
  source: DeckIR["source"];
  slides: SlideAudit[];
  deck: {
    slides: number;
    words: number;
    minutes: number;
    pacing: { from: "timing" | "estimate"; median: number; outliers: number[] };
    arc: { sequence: (Phase | "-")[]; missing: Phase[]; problemBeforeProof: boolean; ending: string };
    transitions: Record<string, number>;
    repeatedLayouts: { layout: string; slides: number[] }[];
    heroNumbers: (Kpi & { slide: number })[];
    notesCoverage: number;
    smallTextSlides: number[];
    lowContrastSlides: number[];
    denseSlides: number[];
  };
  trace?: TraceSummary;
  /** The most important findings, one line each. */
  summary: string[];
}

// ---------------------------------------------------------------- contrast

const lin = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
export const luminance = (r: number, g: number, b: number): number => 0.2126 * lin(r / 255) + 0.7152 * lin(g / 255) + 0.0722 * lin(b / 255);
export const contrastRatio = (l1: number, l2: number): number => (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
const hexLum = (h: string) => luminance(parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16));

/**
 * Text contrast inside `box` of a render: the background is the most common colour, the ink the
 * pixels furthest from it. Undefined when the box holds (almost) no ink.
 */
export function measureContrast(png: PNG, box: Box, design = { w: 1920, h: 1080 }): number | undefined {
  const sx = png.width / design.w, sy = png.height / design.h;
  const x0 = Math.max(0, Math.floor(box.x * sx)), y0 = Math.max(0, Math.floor(box.y * sy));
  const x1 = Math.min(png.width, Math.ceil((box.x + box.w) * sx)), y1 = Math.min(png.height, Math.ceil((box.y + box.h) * sy));
  if (x1 - x0 < 4 || y1 - y0 < 4) return undefined;
  const hist = new Map<number, number>();
  const lums: number[] = [];
  const step = Math.max(1, Math.floor(Math.sqrt(((x1 - x0) * (y1 - y0)) / 60000)));
  for (let y = y0; y < y1; y += step)
    for (let x = x0; x < x1; x += step) {
      const i = (y * png.width + x) * 4;
      const l = luminance(png.data[i], png.data[i + 1], png.data[i + 2]);
      lums.push(l);
      const q = Math.round(l * 64);
      hist.set(q, (hist.get(q) ?? 0) + 1);
    }
  const mode = [...hist].sort((a, b) => b[1] - a[1])[0][0] / 64;
  const bg = lums.filter((l) => Math.abs(l - mode) < 1 / 64);
  const bgL = bg.reduce((a, b) => a + b, 0) / (bg.length || 1);
  const ink = lums.filter((l) => Math.abs(l - bgL) > 0.04).sort((a, b) => Math.abs(b - bgL) - Math.abs(a - bgL));
  if (ink.length < lums.length * 0.002) return undefined;
  const top = ink.slice(0, Math.max(1, Math.floor(ink.length * 0.25)));
  return +contrastRatio(bgL, top.reduce((a, b) => a + b, 0) / top.length).toFixed(2);
}

// ---------------------------------------------------------------- per slide

const q = (v: number, g = 160) => Math.round(v / g);

/** Layout fingerprint: block kinds and roles on a coarse grid. */
export function layoutOf(s: Slide): string {
  return (
    s.blocks
      .map((b) => `${b.kind === "text" ? b.role : b.kind}${b.box ? `@${q(b.box.x)},${q(b.box.y)},${q(b.box.w)}` : ""}`)
      .sort()
      .join(" ") || "empty"
  );
}

export function arcScores(text: string): Record<Phase, number> {
  const out = {} as Record<Phase, number>;
  for (const [k, re] of Object.entries(ARC) as [Phase, RegExp][]) out[k] = (text.match(re) ?? []).length;
  return out;
}

function auditSlide(s: Slide, dir: string | undefined, editable: boolean): Omit<SlideAudit, "sameLayout"> {
  const flags: string[] = [];
  const texts = s.blocks.filter((b): b is TextBlock => b.kind === "text");
  const onScreen = slideText(s);
  const w = words(onScreen);
  const bulletParas = texts.flatMap((b) => b.paragraphs.filter((p) => p.bullet));
  const maxDepth = bulletParas.length ? Math.max(...bulletParas.map((p) => p.level + 1)) : 0;
  const smallText = texts.flatMap((b) =>
    b.paragraphs.flatMap((p) => p.runs.filter((r) => r.size !== undefined && r.size < MIN_TEXT_PX && r.text.trim()).map((r) => ({ blockId: b.id, size: r.size!, text: r.text.trim().slice(0, 60) }))),
  );
  const textArea = texts.reduce((a, b) => a + (b.box ? b.box.w * b.box.h : 0), 0) / (1920 * 1080);
  const density = textArea > 0 ? +(w / (textArea * 10)).toFixed(1) : 0;

  let contrast: SlideAudit["contrast"];
  const ref = s.reference && dir ? join(dir, s.reference) : undefined;
  if (ref && existsSync(ref)) {
    const png = PNG.sync.read(readFileSync(ref));
    for (const b of texts) {
      if (!b.box) continue;
      const r = measureContrast(png, b.box);
      if (r !== undefined && (!contrast || r < contrast.ratio)) contrast = { ratio: r, blockId: b.id, from: "render" };
    }
  } else if (s.background?.color) {
    for (const b of texts)
      for (const p of b.paragraphs)
        for (const r of p.runs) {
          if (!r.color) continue;
          const ratio = +contrastRatio(hexLum(r.color), hexLum(s.background.color)).toFixed(2);
          if (!contrast || ratio < contrast.ratio) contrast = { ratio, blockId: b.id, from: "styles" };
        }
  }

  const kpis = [...s.kpis].sort((a, b) => b.score - a.score).filter((k) => k.score >= 0.5);
  const charts = s.blocks.flatMap((b) => (b.kind === "chart" ? [{ id: b.id, type: b.chartType, points: b.categories.length || (b.series[0]?.values.length ?? 0), series: b.series.length }] : []));
  const images = s.blocks.filter((b) => b.kind === "image").length;
  const imageOnly = images > 0 && w <= 12 && !charts.length;
  const arc = arcScores(`${onScreen}\n${s.notes ?? ""}`);
  // The opening title and an agenda frame the story; they are not part of the arc.
  const structural = (s.index === 1 && w <= 12 && !charts.length) || /^(agenda|outline|contents|overview|today)\b/i.test(s.title ?? "");
  const best = (Object.entries(arc) as [Phase, number][]).sort((a, b) => b[1] - a[1])[0];
  const timed = s.timing?.beats?.reduce((a, b) => a + b.dur + (b.hold ?? 0), 0) ?? s.timing?.advanceAfter;
  const seconds = Math.round(timed ?? Math.max(10, w / WPS / 2 + words(s.notes ?? "") / WPS + images * 4 + charts.length * 8));

  if (!s.blocks.length && editable) flags.push("no extracted content (render only)");
  if (w > WALL_WORDS) flags.push(`wall of text: ${w} words`);
  else if (w > MAX_WORDS) flags.push(`${w} words on screen (> ${MAX_WORDS})`);
  if (bulletParas.length >= 3) flags.push(`${bulletParas.length} bullets${maxDepth > 1 ? `, ${maxDepth} levels deep` : ""}`);
  if (smallText.length) flags.push(`text below ${MIN_TEXT_PX}px: ${[...new Set(smallText.map((t) => t.size))].sort((a, b) => a - b).join(", ")}px`);
  if (contrast && contrast.ratio < 4.5) flags.push(`low contrast ${contrast.ratio}:1`);
  if (imageOnly) flags.push("image-only slide");
  for (const k of kpis.filter((k) => k.score >= 0.8)) flags.push(`hero number buried in text: ${k.raw}`);
  for (const c of charts) flags.push(`${c.type} chart, ${c.points} points × ${c.series} series`);
  if (!s.notes) flags.push("no speaker notes");
  if (/^(thank(s| you)|questions\??|q\s*&\s*a)\b/i.test(onScreen.trim())) flags.push("ends on thanks/questions");

  return {
    index: s.index,
    ...(s.title && { title: s.title }),
    ...(s.reference && { reference: s.reference }),
    words: w,
    bullets: { count: bulletParas.length, maxDepth },
    smallText,
    ...(contrast && { contrast }),
    density,
    imageOnly,
    layout: layoutOf(s),
    kpis,
    charts,
    missingNotes: !s.notes,
    arc,
    ...(best[1] > 0 && !structural && { phase: best[0] }),
    seconds,
    ...(s.transition && { transition: s.transition.type }),
    builds: s.builds?.length ?? 0,
    flags,
  };
}

// ---------------------------------------------------------------- deck

const median = (v: number[]) => {
  const s = [...v].sort((a, b) => a - b);
  return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : 0;
};

export function audit(ir: DeckIR, dir?: string, trace?: TraceSummary): Audit {
  const partial = ir.slides.filter((s) => !s.hidden).map((s) => auditSlide(s, dir, ir.source.editable));
  const byLayout = new Map<string, number[]>();
  for (const s of partial) byLayout.set(s.layout, [...(byLayout.get(s.layout) ?? []), s.index]);
  const slides: SlideAudit[] = partial.map((s) => {
    const same = byLayout.get(s.layout)!;
    if (same.length >= 3 && s.layout !== "empty") s.flags.push(`same layout as ${same.length - 1} other slides`);
    return { ...s, sameLayout: same };
  });

  const seq = slides.map((s) => s.phase ?? "-");
  const firstOf = (p: Phase) => seq.indexOf(p);
  const missing = (["problem", "turn", "proof", "payoff"] as Phase[]).filter((p) => firstOf(p) < 0);
  const last = slides[slides.length - 1];
  const ending = !last ? "empty deck" : last.flags.includes("ends on thanks/questions") ? "ends on thanks/questions, not on the payoff or the ask" : last.phase === "payoff" ? "ends on the payoff" : `ends on ${last.phase ?? "an unclassified slide"}`;
  const secs = slides.map((s) => s.seconds);
  const med = median(secs);
  const transitions: Record<string, number> = {};
  for (const s of slides.slice(1)) transitions[s.transition ?? "none (cut)"] = (transitions[s.transition ?? "none (cut)"] ?? 0) + 1;
  const heroNumbers = slides.flatMap((s) => s.kpis.map((k) => ({ ...k, slide: s.index }))).sort((a, b) => b.score - a.score).slice(0, 8);
  const timed = ir.slides.some((s) => s.timing);
  const deck: Audit["deck"] = {
    slides: slides.length,
    words: slides.reduce((a, s) => a + s.words, 0),
    minutes: +(secs.reduce((a, b) => a + b, 0) / 60).toFixed(1),
    pacing: { from: timed ? "timing" : "estimate", median: med, outliers: slides.filter((s) => s.seconds > med * 2 || s.seconds < med / 2.5).map((s) => s.index) },
    arc: { sequence: seq, missing, problemBeforeProof: firstOf("problem") >= 0 && (firstOf("proof") < 0 || firstOf("problem") < firstOf("proof")), ending },
    transitions,
    repeatedLayouts: [...byLayout].filter(([l, v]) => v.length >= 2 && l !== "empty").map(([layout, v]) => ({ layout, slides: v })),
    heroNumbers,
    notesCoverage: +(slides.filter((s) => !s.missingNotes).length / (slides.length || 1)).toFixed(2),
    smallTextSlides: slides.filter((s) => s.smallText.length).map((s) => s.index),
    lowContrastSlides: slides.filter((s) => s.contrast && s.contrast.ratio < 4.5).map((s) => s.index),
    denseSlides: slides.filter((s) => s.words > MAX_WORDS).map((s) => s.index),
  };

  const summary: string[] = [];
  const bulletSlides = slides.filter((s) => s.bullets.count >= 3).map((s) => s.index);
  if (bulletSlides.length) summary.push(`${bulletSlides.length}/${slides.length} slides are bullet lists (${bulletSlides.join(", ")})`);
  if (deck.denseSlides.length) summary.push(`${deck.denseSlides.length} slides show more than ${MAX_WORDS} words at once (${deck.denseSlides.join(", ")})`);
  const buried = heroNumbers.filter((k) => k.score >= 0.8);
  if (buried.length) summary.push(`hero numbers buried in text: ${buried.map((k) => `${k.raw} (slide ${k.slide})`).join(", ")}`);
  const charts = slides.filter((s) => s.charts.length);
  if (charts.length) summary.push(`charts with data: ${charts.map((s) => `slide ${s.index} (${s.charts.map((c) => `${c.type}, ${c.points} points`).join("; ")})`).join(", ")}`);
  const rep = deck.repeatedLayouts.filter((r) => r.slides.length >= 3);
  if (rep.length) summary.push(`repeated layout on slides ${rep.map((r) => r.slides.join(", ")).join(" / ")}`);
  if (deck.smallTextSlides.length) summary.push(`text below ${MIN_TEXT_PX}px on slides ${deck.smallTextSlides.join(", ")}`);
  if (deck.lowContrastSlides.length) summary.push(`low contrast on slides ${deck.lowContrastSlides.join(", ")}`);
  const noTrans = transitions["none (cut)"] ?? 0;
  if (noTrans === slides.length - 1 && slides.length > 1) summary.push("no transitions: every change is a hard cut");
  if (missing.length) summary.push(`story arc: no ${missing.join(", ")} signal`);
  summary.push(`arc: ${seq.join(" → ")}; ${ending}`);
  if (deck.notesCoverage < 1) summary.push(`speaker notes on ${Math.round(deck.notesCoverage * 100)}% of slides (missing: ${slides.filter((s) => s.missingNotes).map((s) => s.index).join(", ")})`);
  const imgOnly = slides.filter((s) => s.imageOnly).map((s) => s.index);
  if (imgOnly.length) summary.push(`image-only slides: ${imgOnly.join(", ")}`);
  if (trace) summary.push(`frame trace: ${trace.fps.toFixed(0)} fps, median ${trace.median.toFixed(1)} ms, p95 ${trace.p95.toFixed(1)} ms, ${trace.hitches} hitches`);

  return { title: ir.title, source: ir.source, slides, deck, ...(trace && { trace }), summary };
}

// ---------------------------------------------------------------- markdown

const cell = (s: string) => s.replace(/\|/g, "\\|").replace(/\n/g, " ");

/** audit.md; image paths are relative to `mdDir`, the folder the markdown is written to. */
export function auditMarkdown(a: Audit, irDir: string, mdDir: string, sheet?: string): string {
  const img = (p: string) => relative(mdDir, join(irDir, p)).split("\\").join("/");
  const lines: string[] = [
    `# Audit: ${a.title}`,
    "",
    `${a.source.kind.toUpperCase()} · ${a.deck.slides} slides · ${a.deck.words} words on screen · ~${a.deck.minutes} min (${a.deck.pacing.from}) · notes on ${Math.round(a.deck.notesCoverage * 100)}%${a.source.editable ? "" : " · renders only (no editable text)"}`,
    "",
    ...(sheet ? [`![contact sheet](${relative(mdDir, sheet).split("\\").join("/")})`, ""] : []),
    "## Findings",
    "",
    ...a.summary.map((s) => `- ${s}`),
    "",
    "## Slides",
    "",
    "| # | title | words | bullets | min px | contrast | phase | secs | flags |",
    "|---|---|---|---|---|---|---|---|---|",
    ...a.slides.map((s) =>
      `| ${s.index} | ${cell(s.title ?? "")} | ${s.words} | ${s.bullets.count}${s.bullets.maxDepth > 1 ? ` (${s.bullets.maxDepth} lvl)` : ""} | ${s.smallText.length ? Math.min(...s.smallText.map((t) => t.size)) : "ok"} | ${s.contrast ? `${s.contrast.ratio}:1` : "–"} | ${s.phase ?? "–"} | ${s.seconds} | ${cell(s.flags.join("; "))} |`,
    ),
    "",
  ];
  if (a.deck.heroNumbers.length) {
    lines.push("## Hero-number candidates", "", "| slide | number | score | in |", "|---|---|---|---|");
    for (const k of a.deck.heroNumbers) lines.push(`| ${k.slide} | **${k.raw}** | ${k.score} | ${cell(k.context)} |`);
    lines.push("");
  }
  lines.push("## Deck", "", `- transitions: ${Object.entries(a.deck.transitions).map(([k, v]) => `${k} ×${v}`).join(", ") || "–"}`, `- pacing: median ${a.deck.pacing.median}s per slide${a.deck.pacing.outliers.length ? `; outliers ${a.deck.pacing.outliers.join(", ")}` : ""}`, `- arc: ${a.deck.arc.sequence.join(" → ")} (${a.deck.arc.ending}${a.deck.arc.problemBeforeProof ? "" : "; proof comes before the problem"})`);
  for (const r of a.deck.repeatedLayouts) lines.push(`- same layout: slides ${r.slides.join(", ")} (\`${r.layout}\`)`);
  if (a.trace) lines.push(`- frame trace (${a.trace.renderer}): ${a.trace.fps.toFixed(1)} fps, median ${a.trace.median.toFixed(1)} ms, p95 ${a.trace.p95.toFixed(1)} ms, max ${a.trace.max.toFixed(1)} ms, ${a.trace.hitches} hitches${a.trace.budget ? ` (budget ${a.trace.budget} ms)` : ""}`);
  lines.push("");
  for (const s of a.slides) {
    lines.push(`### ${s.index}. ${s.title ?? "(untitled)"}`, "");
    if (s.reference) lines.push(`<img src="${img(s.reference)}" width="480">`, "");
    lines.push(...(s.flags.length ? s.flags.map((f) => `- ${f}`) : ["- nothing flagged"]), "");
  }
  return lines.join("\n");
}

