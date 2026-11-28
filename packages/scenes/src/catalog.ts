// Everything in the library as data: `catalog` lists every scene, transition, post preset and
// part with its options; `create(id, options)` builds a scene, transition or post preset from data.
import type { PostOptions, Scene, Transition } from "@lumen-deck/engine";
import type { CatalogMeta } from "./meta";
import { postMetas, postPresets, type PostPreset } from "./post";
import { kineticTitle, meta as kineticTitleMeta } from "./scenes/kinetic-title";
import { stormToLogo, meta as stormToLogoMeta } from "./scenes/storm-to-logo";
import { phoneReveal, meta as phoneRevealMeta } from "./scenes/phone-reveal";
import { hologramBuild, meta as hologramBuildMeta } from "./scenes/hologram-build";
import { workStorm, meta as workStormMeta } from "./scenes/work-storm";
import { bigNumber, meta as bigNumberMeta } from "./scenes/big-number";
import { globeFlight, meta as globeFlightMeta } from "./scenes/globe-flight";
import { slideScene, meta as slideSceneMeta } from "./scenes/slide-scene";
import { metas as transitionMetas, transitions } from "./transitions";

const P = (id: string, title: string, description: string, tags: string[], options: CatalogMeta["options"] = {}): CatalogMeta => ({ kind: "part", id, title, description, tags: ["part", ...tags], options });

export const partMetas: CatalogMeta[] = [
  P("GlassCard", "Glass card", "Overlay panel: rounded glass, accent rim and bar on the reading side, animated done badge.", ["overlay", "card", "ui", "rtl"], {
    accent: { type: "string", format: "color", brand: "accent", description: "Rim and bar colour." }, radius: { type: "number", default: 22, description: "Corner radius, design px." },
    rtl: { type: "boolean", default: false, description: "Bar on the right, badge on the left." }, bar: { type: "number", default: 6, description: "Bar width, design px." },
  }),
  P("Streaks", "Streaks", "Instanced additive comets in design space, refilled per frame without allocation.", ["overlay", "particles", "motion"], { cap: { type: "integer", default: 1024, description: "Maximum streaks." } }),
  P("Links", "Links", "Anti-aliased connector lines with a travelling pulse.", ["overlay", "lines"], { cap: { type: "integer", default: 64, description: "Maximum links." } }),
  P("Counter", "Counter", "Rolling-drum number with motion blur and carry, from a digit atlas (no text re-raster).", ["overlay", "number", "counter"], {
    max: { type: "number", required: true, description: "Largest value." }, decimals: { type: "integer", default: 0, description: "Decimals." }, size: { type: "number", default: 200, description: "Glyph size, design px." },
    color: { type: "string", format: "color", brand: "ink", description: "Digit colour." }, align: { type: "string", enum: ["left", "center", "right"], default: "center", description: "Edge that stays put." },
  }),
  P("logoSdf", "Logo SDF", "Rasterise an SVG logo to a signed distance field texture (with LOGO_GLSL helpers).", ["logo", "sdf", "glsl"], { svg: { type: "string", format: "svg", brand: "logoSvg", description: "Logo SVG." }, size: { type: "integer", default: 384, description: "Raster height." } }),
  P("skyGradient", "Sky gradient", "GLSL: analytic sky from night through sunrise to day, plus a sun disc.", ["glsl", "sky", "light"]),
  P("orbitCamera", "Orbit camera", "Place a camera from a shot: target, distance, yaw, pitch (plus a slow sway).", ["camera", "3d"]),
  P("flight", "Flight", "Interpolate two shots as one smooth flight, distance in log space, target following the distance.", ["camera", "3d", "motion"]),
];

const SCENES: Record<string, (o: never) => Scene> = { kineticTitle, stormToLogo, phoneReveal, hologramBuild, workStorm, bigNumber, globeFlight, slideScene };

export const sceneMetas: CatalogMeta[] = [kineticTitleMeta, stormToLogoMeta, phoneRevealMeta, hologramBuildMeta, workStormMeta, bigNumberMeta, globeFlightMeta, slideSceneMeta];

export const catalog: CatalogMeta[] = [...sceneMetas, ...transitionMetas, ...postMetas, ...partMetas];

/** Build a scene, transition or post preset by catalog id; `options` go over the entry's example. */
export function create(id: string, options: Record<string, unknown> = {}): Scene | Transition | PostOptions {
  const meta = catalog.find((m) => m.id === id);
  if (!meta) throw new Error(`Unknown catalog entry "${id}"`);
  if (meta.kind === "scene") return SCENES[id]({ ...meta.example, ...options } as never);
  if (meta.kind === "transition") return transitions[id];
  if (meta.kind === "post") return { ...postPresets[id.slice(5) as PostPreset], ...options } as PostOptions;
  throw new Error(`"${id}" is a part: use its export directly`);
}
