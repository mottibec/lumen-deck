// The upgrade plan: Claude (the director) writes it from the IR, the audit and the reference
// renders; a human approves it; `port` builds it. JSON is the source of truth, upgrade-plan.md
// its human view. Mapping a plan to catalog actions is pure, so it can be tested and dry-run.
import { z } from "zod";
import { plainText, words, type DeckIR, type Slide } from "./ir.ts";

const transition = z.union([z.string().min(1), z.object({ name: z.string().min(1), dur: z.number().positive().optional() })]);

export const planScene = z.object({
  /** Original slides this scene carries (1-based). Several slides may merge into one scene. */
  from: z.array(z.number().int().min(1)).default([]),
  catalogId: z.string().min(1).describe("A library scene id (library.list kind=scene) or slideScene."),
  id: z.string().regex(/^[\w-]+$/).optional(),
  options: z.record(z.string(), z.unknown()).default({}),
  transition: transition.optional().describe("Transition into this scene."),
  post: z.string().optional().describe("Post preset for this scene (cinematic, neon, film, clean, night, day)."),
  /** Presenter notes per beat; default: the original slides' notes. */
  notes: z.array(z.string()).optional(),
  why: z.string().optional(),
  /** What in this scene is invented or still to be confirmed. */
  placeholder: z.array(z.string()).optional(),
});

export const upgradePlan = z.object({
  version: z.literal(1).default(1),
  title: z.string().min(1),
  brief: z.string().optional().describe("One sentence the audience should leave with."),
  brand: z
    .object({
      name: z.string().optional(),
      colors: z.object({ accent: z.string(), accent2: z.string(), ink: z.string(), paper: z.string() }).partial().optional(),
      logoSvg: z.string().optional(),
    })
    .optional(),
  /** Post preset applied to every scene that takes one. */
  post: z.string().optional(),
  scenes: z.array(planScene).min(1),
  /** Original slides deliberately not carried, and why. */
  dropped: z.array(z.object({ slide: z.number().int().min(1), why: z.string() })).default([]),
});

export type PlanScene = z.infer<typeof planScene>;
export type UpgradePlan = z.infer<typeof upgradePlan>;

export function parsePlan(json: unknown): UpgradePlan {
  const r = upgradePlan.safeParse(json);
  if (!r.success) throw new Error(`invalid upgrade plan: ${r.error.issues.map((i) => `${i.path.join(".") || "plan"}: ${i.message}`).join("; ")}`);
  return r.data;
}

export interface ActionCall {
  id: string;
  input: Record<string, unknown>;
}

/** Where imported assets are served from in the ported deck (copied to public/<dir>/). */
export const PUBLIC_ASSETS = "import";

/** "assets/x.png" (IR-relative) → "import/x.png" (served by the deck), anywhere in an option value. */
export function rewriteAssets(v: unknown): unknown {
  if (typeof v === "string") return v.startsWith("assets/") ? `${PUBLIC_ASSETS}/${v.slice(7)}` : v;
  if (Array.isArray(v)) return v.map(rewriteAssets);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, rewriteAssets(x)]));
  return v;
}

/** Every "assets/…" path a plan references. */
export function planAssets(plan: UpgradePlan): string[] {
  const out = new Set<string>();
  const walk = (v: unknown) => {
    if (typeof v === "string" && v.startsWith("assets/")) out.add(v);
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === "object") Object.values(v).forEach(walk);
  };
  plan.scenes.forEach((s) => walk(s.options));
  return [...out];
}

const notesOf = (s: PlanScene, ir: DeckIR): string[] | undefined => {
  if (s.notes) return s.notes;
  const carried = s.from.map((n) => ir.slides.find((x) => x.index === n)?.notes).filter((x): x is string => !!x);
  return carried.length ? [carried.join("\n\n")] : undefined;
};

/** The catalog actions that build the plan into a deck whose scenes array is empty. */
export function planActions(plan: UpgradePlan, ir: DeckIR): ActionCall[] {
  const calls: ActionCall[] = [];
  const ids = new Set<string>();
  plan.scenes.forEach((s, i) => {
    const id = s.id ?? `${s.catalogId.replace(/Scene$/, "").replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}-${i + 1}`;
    if (ids.has(id)) throw new Error(`plan: scene id "${id}" is used twice`);
    ids.add(id);
    const notes = notesOf(s, ir);
    const options = rewriteAssets({ ...s.options, ...(notes && { notes }) }) as Record<string, unknown>;
    calls.push({ id: "deck.addScene", input: { catalogId: s.catalogId, id, options } });
    if (s.transition && i > 0) {
      const t = typeof s.transition === "string" ? { name: s.transition } : s.transition;
      calls.push({ id: "deck.setTransition", input: { sceneId: id, transition: t.name, ...(t.dur && { dur: t.dur }) } });
    }
    if (s.post) calls.push({ id: "deck.applyPost", input: { sceneId: id, preset: s.post } });
  });
  if (plan.post) calls.push({ id: "deck.applyPost", input: { sceneId: "all", preset: plan.post } });
  return calls;
}

// ---------------------------------------------------------------- coverage

const norm = (s: string) =>
  s.toLowerCase().replace(/(?<!\d)\.|\.(?!\d)|,(?!\d)/g, " ").replace(/[^\p{L}\p{N}%$.,]+/gu, " ").replace(/\s+/g, " ").trim();

export interface Coverage {
  /** Slides no scene carries and the plan doesn't drop. */
  unplanned: number[];
  /** Per carried slide: lines of its text that no scene's options or notes contain. */
  missing: { slide: number; text: string }[];
  /** Fraction of the original on-screen words found in the plan (0..1). */
  words: number;
}

/**
 * Is anything from the original lost? A line counts as carried when ≥ 60% of its words appear in
 * the options or notes of the scenes that take its slide (charts: every value must appear).
 */
export function coverage(plan: UpgradePlan, ir: DeckIR): Coverage {
  const dropped = new Set(plan.dropped.map((d) => d.slide));
  const carriedBy = new Map<number, PlanScene[]>();
  for (const s of plan.scenes) for (const n of s.from) carriedBy.set(n, [...(carriedBy.get(n) ?? []), s]);
  const unplanned = ir.slides.filter((s) => !s.hidden && !carriedBy.has(s.index) && !dropped.has(s.index)).map((s) => s.index);
  const missing: Coverage["missing"] = [];
  let total = 0, found = 0;
  for (const slide of ir.slides) {
    const scenes = carriedBy.get(slide.index);
    if (!scenes) continue;
    const hay = ` ${norm(JSON.stringify(scenes.map((s) => [s.options, s.notes ?? ""])).replace(/\\n/g, " "))} ${norm(slide.notes ?? "")} `;
    for (const line of linesOf(slide)) {
      const ws = norm(line).split(" ").filter(Boolean);
      const hit = ws.filter((w) => hay.includes(` ${w} `)).length;
      total += ws.length;
      found += hit;
      if (ws.length && hit / ws.length < 0.6) missing.push({ slide: slide.index, text: line });
    }
    for (const b of slide.blocks)
      if (b.kind === "chart")
        for (const v of b.series.flatMap((s) => s.values)) if (v !== null && !new RegExp(`(^|[^\\d.])${String(v).replace(".", "\\.")}([^\\d]|$)`).test(hay)) missing.push({ slide: slide.index, text: `chart value ${v}` });
  }
  return { unplanned, missing, words: total ? +(found / total).toFixed(3) : 1 };
}

function linesOf(s: Slide): string[] {
  return s.blocks.flatMap((b) => (b.kind === "text" ? b.paragraphs.map(plainText) : b.kind === "table" ? b.rows.map((r) => r.join(" ")) : b.kind === "chart" ? [...(b.title ? [b.title] : []), ...b.categories] : b.alt ? [b.alt] : [])).filter((l) => words(l) > 0);
}

// ---------------------------------------------------------------- markdown view

const cell = (s: string) => s.replace(/\|/g, "\\|").replace(/\n/g, " ");

function brief(v: unknown, max = 90): string {
  const s = JSON.stringify(v, (k, x) => (k === "notes" ? undefined : x));
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

/** upgrade-plan.md: the human view of the plan, for approval. */
export function planMarkdown(plan: UpgradePlan, ir: DeckIR): string {
  const cov = coverage(plan, ir);
  const lines = [
    `# Upgrade plan: ${plan.title}`,
    "",
    ...(plan.brief ? [`> ${plan.brief}`, ""] : []),
    `From ${ir.slides.length} ${ir.source.kind.toUpperCase()} slides to ${plan.scenes.length} scenes.${plan.brand?.colors ? ` Brand: ${Object.entries(plan.brand.colors).map(([k, v]) => `${k} ${v}`).join(", ")}.` : ""}${plan.post ? ` Grade: ${plan.post}.` : ""}`,
    "",
    "| original | → scene | why | options | transition in | placeholder |",
    "|---|---|---|---|---|---|",
    ...plan.scenes.map((s) => {
      const orig = s.from.map((n) => `${n}. ${ir.slides.find((x) => x.index === n)?.title ?? ""}`).join("<br>") || "(new)";
      const t = !s.transition ? "–" : typeof s.transition === "string" ? s.transition : `${s.transition.name}${s.transition.dur ? ` ${s.transition.dur}s` : ""}`;
      return `| ${cell(orig)} | **${s.catalogId}**${s.id ? ` \`${s.id}\`` : ""} | ${cell(s.why ?? "")} | \`${cell(brief(s.options))}\` | ${t} | ${cell((s.placeholder ?? []).join("; ") || "–")} |`;
    }),
    "",
  ];
  if (plan.dropped.length) lines.push("## Dropped", "", ...plan.dropped.map((d) => `- slide ${d.slide}: ${d.why}`), "");
  lines.push("## Nothing lost?", "", `- original words carried: ${Math.round(cov.words * 100)}%`, `- slides not in the plan: ${cov.unplanned.join(", ") || "none"}`);
  for (const m of cov.missing) lines.push(`- slide ${m.slide} not carried: “${m.text}”`);
  if (!cov.missing.length) lines.push("- every line and chart value of the carried slides appears in a scene or its notes");
  lines.push("", "Approve, or edit upgrade-plan.json, then: `studio port <deck.ir.json> --plan upgrade-plan.json --out <dir>`", "");
  return lines.join("\n");
}

