import type { FontFace as FaceSpec, FontRole, FontWeight } from "./types";
import interLatin400 from "@fontsource/inter/files/inter-latin-400-normal.woff2?inline";
import interLatin600 from "@fontsource/inter/files/inter-latin-600-normal.woff2?inline";
import interLatin800 from "@fontsource/inter/files/inter-latin-800-normal.woff2?inline";
import heebo400 from "@fontsource/heebo/files/heebo-hebrew-400-normal.woff2?inline";
import heebo700 from "@fontsource/heebo/files/heebo-hebrew-700-normal.woff2?inline";
import heebo800 from "@fontsource/heebo/files/heebo-hebrew-800-normal.woff2?inline";
import mono400 from "@fontsource/jetbrains-mono/files/jetbrains-mono-latin-400-normal.woff2?inline";
import mono700 from "@fontsource/jetbrains-mono/files/jetbrains-mono-latin-700-normal.woff2?inline";

const HEBREW = "U+0590-05FF, U+200C-2010, U+20AA, U+25CC, U+FB1D-FB4F";
const face = (family: string, src: string, weight: FontWeight, unicodeRange?: string): FaceSpec => ({ family, src, weight, unicodeRange });

const latinAndHebrew = (): FaceSpec[] => [
  face("Inter", interLatin400, 400),
  face("Inter", interLatin600, 600),
  face("Inter", interLatin800, 800),
  face("Heebo", heebo400, 400, HEBREW),
  face("Heebo", heebo700, 700, HEBREW),
  face("Heebo", heebo800, 800, HEBREW),
];

export function defaultFonts(): Record<FontRole, FaceSpec[]> {
  return {
    display: latinAndHebrew(),
    text: latinAndHebrew(),
    mono: [face("JetBrains Mono", mono400, 400), face("JetBrains Mono", mono700, 700), face("Heebo", heebo400, 400, HEBREW)],
  };
}

const FALLBACK: Record<FontRole, string> = { display: "system-ui, sans-serif", text: "system-ui, sans-serif", mono: "ui-monospace, monospace" };
const stacks: Record<FontRole, string> = { ...FALLBACK };

/** CSS font-family list for a role (the role's families in order, then a system fallback). */
export const fontStack = (role: FontRole): string => stacks[role];

/** Register and load every face; resolves once they are usable by Canvas2D. */
export async function loadFonts(config: Partial<Record<FontRole, FaceSpec[]>> | undefined): Promise<void> {
  const roles = { ...defaultFonts(), ...config };
  const seen = new Set<string>();
  const loads: Promise<unknown>[] = [];
  for (const role of Object.keys(roles) as FontRole[]) {
    const faces = roles[role] ?? [];
    const families = [...new Set(faces.map((f) => f.family))];
    stacks[role] = [...families.map((f) => JSON.stringify(f)), FALLBACK[role]].join(", ");
    for (const f of faces) {
      const key = `${f.family}|${f.weight ?? 400}|${f.style ?? "normal"}|${f.unicodeRange ?? ""}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const ff = new globalThis.FontFace(f.family, `url(${JSON.stringify(f.src)})`, {
        weight: String(f.weight ?? 400),
        style: f.style ?? "normal",
        ...(f.unicodeRange ? { unicodeRange: f.unicodeRange } : {}),
      });
      document.fonts.add(ff);
      loads.push(ff.load().catch((e) => console.warn(`font ${f.family} ${f.weight ?? 400} failed to load`, e)));
    }
  }
  await Promise.all(loads);
  await document.fonts.ready;
}
