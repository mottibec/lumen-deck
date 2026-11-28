// Named grading presets for `ctx.gfx.post(src, out, preset)` (spread and override as needed).
import type { PostOptions } from "@lumen-deck/engine";
import type { CatalogMeta } from "./meta";

export const postPresets = {
  /** Filmic contrast, gentle bloom, warm highlights, cool shadows. */
  cinematic: { tone: "agx", exposure: 1, bloom: 0.55, threshold: 1, radius: 0.6, contrast: 1.08, saturation: 1.02, vignette: 0.35, grain: 0.025, lift: [0.0, 0.005, 0.015], gain: [1.03, 1, 0.96] },
  /** Saturated, glowing, for emissive and synthwave looks. */
  neon: { tone: "agx", exposure: 1.1, bloom: 1.1, threshold: 0.7, radius: 0.75, contrast: 1.12, saturation: 1.3, vignette: 0.3, grain: 0.015, ca: 0.6 },
  /** Soft, lifted blacks, heavy grain, a little chromatic aberration. */
  film: { tone: "agx", exposure: 1.05, bloom: 0.35, threshold: 1, radius: 0.5, contrast: 0.94, saturation: 0.9, vignette: 0.4, grain: 0.06, ca: 0.4, lift: [0.025, 0.02, 0.018] },
  /** Neutral and crisp: product and UI scenes. */
  clean: { tone: "agx", exposure: 1, bloom: 0.15, threshold: 1.2, radius: 0.4, contrast: 1.02, saturation: 1, vignette: 0.12, grain: 0.008 },
  /** Cool, dark, bloom on lights only. */
  night: { tone: "agx", exposure: 0.9, bloom: 0.8, threshold: 1.1, radius: 0.55, contrast: 1.1, saturation: 0.95, vignette: 0.4, grain: 0.03, gain: [0.94, 0.98, 1.06] },
  /** Bright, airy, slightly warm. */
  day: { tone: "aces", exposure: 1.15, bloom: 0.25, threshold: 1.3, radius: 0.5, contrast: 1, saturation: 1.05, vignette: 0.15, grain: 0.01, gain: [1.03, 1.01, 0.97] },
} satisfies Record<string, PostOptions>;

export type PostPreset = keyof typeof postPresets;

const DESCRIPTIONS: Record<PostPreset, string> = {
  cinematic: "Filmic contrast, gentle bloom, warm highlights over cool shadows.",
  neon: "Saturated colour and wide glow for emissive, synthwave looks.",
  film: "Lifted blacks, heavy grain and a touch of colour fringing.",
  clean: "Neutral and crisp, for product shots and UI.",
  night: "Cool and dark, with bloom only on the lights.",
  day: "Bright and airy, slightly warm.",
};

export const postMetas: CatalogMeta[] = (Object.keys(postPresets) as PostPreset[]).map((id) => ({
  kind: "post",
  id: `post.${id}`,
  title: id[0].toUpperCase() + id.slice(1),
  description: DESCRIPTIONS[id],
  tags: ["post", "grade", id],
  options: {},
  example: postPresets[id],
}));
