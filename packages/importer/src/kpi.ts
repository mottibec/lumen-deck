// Numbers in slide copy that could be hero figures: "37%", "$1.24M", "3×", "14 ports".
import type { Kpi } from "./ir.ts";

const SCALE: Record<string, number> = { k: 1e3, K: 1e3, m: 1e6, M: 1e6, mm: 1e6, b: 1e9, B: 1e9, bn: 1e9 };
const NUM = /(?<prefix>[$€£₪¥]\s?)?(?<n>\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)(?<scale>\s?(?:bn|mm|[kKmMbB])\b)?(?<unit>\s?(?:%|×|x\b|percent\b|pts?\b|hrs?\b|hours?\b|min(?:utes)?\b|days?\b|weeks?\b|ms\b|s\b|[A-Za-z]+))?/g;

/** Words after a number that make it a count of something rather than a label. */
const COUNT_UNITS = /^(ports?|customers?|clients?|users?|countries|cities|clinics?|teams?|people|employees|ships?|stores?|sites?|markets?|deals?|patients?|downloads?|orders?|hospitals?|partners?)$/i;
const TIME_UNITS = /^(hrs?|hours?|min(?:utes)?|days?|weeks?|ms|s)$/i;

export function sentences(text: string): string[] {
  return text.split(/(?<=[.!?])\s+|\n+/).map((s) => s.trim()).filter(Boolean);
}

/**
 * Score: percentages, money and multipliers read as headline numbers (0.8–1); counts of things
 * and durations are good (0.5–0.7); bare numbers are weak (0.2); years, quarters ("Q4") and list
 * numbering are ignored.
 */
export function detectKpis(text: string, blockId: string): Kpi[] {
  const out: Kpi[] = [];
  for (const sentence of sentences(text)) {
    for (const m of sentence.matchAll(NUM)) {
      const g = m.groups!;
      const before = sentence.slice(0, m.index);
      if (/[A-Za-z]$/.test(before)) continue; // Q4, FY2026, H2
      const n = Number(g.n.replace(/,/g, ""));
      const scaleKey = g.scale?.trim();
      const value = scaleKey ? n * SCALE[scaleKey] : n;
      let unit: string | undefined = g.unit?.trim();
      const prefix = g.prefix?.trim();
      const generic = !!unit && /^[A-Za-z]+$/.test(unit) && unit !== "x" && !TIME_UNITS.test(unit) && !COUNT_UNITS.test(unit) && unit !== "percent";
      if (!prefix && (!unit || generic) && !scaleKey && /^(19|20)\d\d$/.test(g.n)) continue; // years
      if (!prefix && !unit && /^\s*$/.test(before) && /^\d\.?$/.test(g.n)) continue; // "1." list numbering
      let score = 0.2;
      if (unit === "%" || unit === "percent") score = 1;
      else if (prefix) score = 0.9;
      else if (unit === "×" || unit === "x") score = 0.85;
      else if (scaleKey) score = 0.75;
      else if (unit && TIME_UNITS.test(unit)) score = 0.65;
      else if (unit && COUNT_UNITS.test(unit)) score = 0.55;
      else if (unit && /^[A-Za-z]+$/.test(unit)) {
        unit = undefined;
        score = 0.25;
      }
      if (/\b(reduc|increas|cut|grew|growth|saved?|faster|more|less|up|down|improv|boost|lower|higher|drop)/i.test(sentence)) score = Math.min(1, score + 0.1);
      const raw = `${g.prefix ?? ""}${g.n}${g.scale ?? ""}${unit ? (g.unit ?? "") : ""}`.trim();
      out.push({ value, raw, ...(prefix && { prefix }), ...(unit && { unit: unit === "percent" ? "%" : unit }), ...(scaleKey && !unit && { unit: scaleKey.toUpperCase() }), context: sentence, blockId, score: +score.toFixed(2) });
    }
  }
  return out;
}
