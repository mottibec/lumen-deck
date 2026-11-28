// A big headline and a subline over a living shader background: aurora curtains, ink in water, a
// grid running to a glowing horizon, or drifting particles with depth. Words rise in, the subline
// follows by line; on the way out (linked transitions) the words leave first.
import { ease, GLSL, type Beat, type PostOptions, type RevealStyle, type Scene, type TextRun } from "@lumen-deck/engine";
import { beatsOf, isPortrait, linear, palette, type Palette, type SceneOptions } from "../util";
import { COLORS, SCENE_BASE, num, str, color, type CatalogMeta } from "../meta";

export type TitleBackground = "aurora" | "ink" | "grid" | "particles";

export interface KineticTitleOptions extends SceneOptions {
  headline: string | TextRun[];
  subline?: string | TextRun[];
  /** Small line above the headline (chapter, date). */
  kicker?: string;
  background?: TitleBackground;
  colors?: Partial<Palette>;
  /** "center" (default) or "start" (left, or right for right-to-left text). */
  align?: "center" | "start";
  reveal?: { headline?: RevealStyle; subline?: RevealStyle };
  /** Headline size, design px (default 132). */
  size?: number;
  /** Background energy (speed), default 1. */
  flow?: number;
  /** Post-processing overrides, e.g. one of `postPresets`. */
  post?: PostOptions;
}

const HEAD = /* glsl */ `
uniform vec3 uA, uB, uBg;
uniform float uIn, uFlow, uT;
${GLSL.noise}
${GLSL.aa}
vec2 asp() { return vec2(uRes.x / uRes.y, 1.); }
float stars(vec2 uv, float density) {
  vec2 p = uv * asp() * density;
  vec2 id = floor(p), f = fract(p) - .5;
  float h = hash12(id);
  vec2 off = (vec2(hash12(id + 3.1), hash12(id + 7.7)) - .5) * .7;
  float px = length(fwidth(p));
  float r = length(f - off);
  float size = mix(.6, 1.6, h * h) * px;
  float tw = .65 + .35 * sin(uT * (1. + 3. * h) + h * 40.);
  return step(.9, h) * smoothstep(size, 0., r) * tw * (.25 + 1.4 * pow(hash12(id + 11.), 8.));
}
// A soft dark ellipse behind the type, so the headline always reads.
float scrim() { vec2 q = (vUv - .5) * vec2(1.25, 2.6); return 1. - .45 * exp(-dot(q, q) * 2.2); }
`;

const BACKGROUNDS: Record<TitleBackground, string> = {
  aurora: /* glsl */ `
float curtain(vec2 p, float off, float t, float freq, float sharp) {
  float yc = off + .16 * (fbm(vec2(p.x * .55 + off * 3., t * .5)) - .5) + .035 * sin(p.x * 2.1 + t * 1.3);
  float dy = p.y - yc;
  float edge = exp(-max(-dy, 0.) * sharp);
  float up = exp(-max(dy, 0.) * 5.5);
  float rays = vnoise(vec2(p.x * freq + t * .8, t * .9)) * .65 + vnoise(vec2(p.x * freq * 3.3, t * 2.)) * .35;
  rays = pow(rays, 2.4);
  float sway = .5 + .5 * sin(p.x * 1.3 + off * 7. + t * 2.);
  return edge * up * (.08 + 2.2 * rays) * (.4 + .6 * sway);
}
void main() {
  vec2 p = (vUv - .5) * asp();
  float t = uT * .06 * uFlow;
  vec3 c = mix(uBg * .3 + vec3(.001, .0015, .006), vec3(.002, .004, .016), vUv.y);
  c += stars(vUv, 240.) * vec3(.8, .85, 1.) * smoothstep(.3, .8, vUv.y);
  float a = curtain(p, .02, t, 7., 34.), b = curtain(p + vec2(3.1, 0.), .2, t * 1.2 + 4., 11., 50.);
  c += mix(uA * 1.4, mix(uA, uB, .7) * .5, smoothstep(.0, .4, p.y)) * a * .55;
  c += mix(uB * 1.1, uA * .35, smoothstep(.15, .5, p.y)) * b * .3;
  c += vec3(1.) * pow(a * .5, 3.) * .3;
  float ridge = -.36 + .05 * fbm(vec2(p.x * 1.4, 2.)) + .012 * vnoise(vec2(p.x * 14., 5.));
  float land = smoothstep(ridge + .002, ridge - .002, p.y);
  c += uA * .04 * exp(-max(p.y - ridge, 0.) * 10.) * (1. - land);
  c = mix(c, uBg * .15 + vec3(.001, .0015, .003), land);
  o = vec4(c * scrim() * uIn, 1.);
}`,
  ink: /* glsl */ `
void main() {
  vec2 p = (vUv - .5) * asp() * 2.2;
  float t = uT * .035 * uFlow;
  vec2 q = vec2(fbm(p + vec2(0., t)), fbm(p + vec2(5.2, 1.3 - t)));
  vec2 r = vec2(fbm(p + 3.5 * q + vec2(1.7, 9.2) + t * 1.5), fbm(p + 3.5 * q + vec2(8.3, 2.8) - t));
  float f = fbm(p + 3. * r);
  vec3 c = uBg * .2 + vec3(.0015, .0015, .003);
  float plume = smoothstep(.5, .95, f);
  c = mix(c, uA * .55, plume * smoothstep(.3, 1., length(q)));
  c = mix(c, uB * .8, smoothstep(.62, 1.05, f) * clamp(r.x * r.x * 1.8, 0., 1.));
  c += mix(uA, vec3(1.), .5) * pow(smoothstep(.7, 1., f), 4.) * .6;
  c *= .25 + 1.1 * f * f;
  c *= 1. - .6 * smoothstep(.35, 1.2, length((vUv - .5) * asp()));
  o = vec4(c * scrim() * uIn, 1.);
}`,
  grid: /* glsl */ `
void main() {
  vec2 p = (vUv - .5) * asp();
  float hz = -.2;
  float y = p.y - hz;
  vec3 c = mix(uBg * .3 + vec3(.002, .003, .01), vec3(.005, .006, .02), smoothstep(0., .5, y));
  c += stars(vUv, 200.) * smoothstep(.05, .45, y) * .7;
  // A glow on the horizon in the accent colours.
  float glow = exp(-abs(y) * 9.) * (1. - smoothstep(0., 1.2, abs(p.x)));
  c += mix(uA, uB, smoothstep(-.6, .6, p.x)) * glow * .9;
  c += uB * exp(-length(vec2(p.x * .6, y * 2.2)) * 5.) * .35;
  if (y < 0.) {
    float z = .18 / -y;
    vec2 g = vec2(p.x * z * 3.2, z * 3.2 + uT * .35 * uFlow);
    vec2 cell = abs(fract(g) - .5);
    vec2 w = fwidth(g);
    vec2 l = 1. - smoothstep(vec2(0.), w * 1.2, cell - .006);
    float line = max(l.x, l.y);
    line = mix(line, .06, smoothstep(.25, .9, max(w.x, w.y)));
    float fog = exp(-z * .22);
    vec3 lc = mix(uA, uB, smoothstep(.0, .5, fog)) * 1.6;
    c = mix(vec3(.002, .002, .006), c, smoothstep(-.002, 0., y));
    c += lc * line * fog;
    c += uA * .05 * fog;
  }
  c += mix(uA, vec3(1.), .4) * exp(-abs(y) * 300.) * 1.5 * (1. - smoothstep(.2, 1.4, abs(p.x)));
  o = vec4(c * scrim() * uIn, 1.);
}`,
  particles: /* glsl */ `
vec3 layer(vec2 uv, float scale, float depth, float t, float seed) {
  vec2 p = uv * asp() * scale + vec2(t * .15 * depth, -t * .35 * depth) + seed;
  vec2 id = floor(p), f = fract(p) - .5;
  float h = hash12(id + seed);
  float px = length(fwidth(p));
  float size = mix(.04, .13, h) * (1.3 - depth);
  float blur = max(px * 1.5, size * (1. - depth) * .7);
  // Wander inside the cell without crossing its edge (no clipped discs).
  float room = max(.48 - size - blur, 0.);
  vec2 off = (vec2(hash12(id + 1.7 + seed), hash12(id + 5.3 + seed)) - .5) * 2. * room * .75;
  off += room * .25 * vec2(sin(t * 1.3 + h * 30.), cos(t * 1.1 + h * 20.));
  float r = length(f - off);
  float disc = smoothstep(size + blur, size - blur, r);
  disc *= mix(1., .55 + .45 * smoothstep(size * .2, size, r), 1. - depth);
  vec3 col = mix(uA, uB, step(.7, h)) * mix(1., 1.8, step(.93, h));
  return col * disc * step(.62, h) * (.25 + .75 * depth);
}
void main() {
  float t = uT * uFlow;
  vec2 p = (vUv - .5) * asp();
  vec3 c = uBg * .25 + mix(vec3(.003, .004, .012), vec3(.008, .01, .03), vUv.y);
  c += uA * .08 * exp(-length(p * vec2(.8, 1.3)) * 2.2);
  c += layer(vUv, 4., .15, t, 0.) * .5;
  c += layer(vUv, 9., .5, t, 13.) * .9;
  c += layer(vUv, 18., .95, t, 31.) * 1.4;
  c += layer(vUv, 34., 1., t, 57.) * .7;
  o = vec4(c * scrim() * uIn, 1.);
}`,
};

export function kineticTitle(opts: KineticTitleOptions): Scene {
  const two = opts.subline !== undefined;
  const defaults: Beat[] = two ? [{ dur: 2.4, delay: 0.2, hold: 1.5 }, { dur: 1.8, hold: 3 }] : [{ dur: 2.6, delay: 0.2, hold: 3 }];
  const bg = opts.background ?? "aurora";
  return {
    id: opts.id ?? "title",
    title: opts.title ?? (typeof opts.headline === "string" ? opts.headline : opts.headline.map((r) => r.t).join("")),
    enterWith: opts.enterWith,
    beats: beatsOf(defaults, opts),
    notes: opts.notes,
    create(ctx) {
      const { gfx, view } = ctx;
      const pal = palette(ctx, opts.colors);
      const hdr = gfx.target();
      const pass = gfx.pass(HEAD + BACKGROUNDS[bg], {
        uA: linear(pal.accent), uB: linear(pal.accent2), uBg: linear(pal.paper), uIn: 0, uFlow: opts.flow ?? 1, uT: 0,
      }, { name: `kinetic-title/${bg}` });
      const overlay = ctx.overlay();
      const size = opts.size ?? 132;
      const head = ctx.text(opts.headline, { font: "display", weight: 800, size, align: "center", valign: "bottom", leading: 1.04, tracking: -0.025, color: pal.ink });
      const sub = two ? ctx.text(opts.subline!, { font: "text", weight: 400, size: 46, align: "center", valign: "top", leading: 1.35, color: "#c9cfdc" }) : null;
      const kicker = opts.kicker ? ctx.text(opts.kicker.toUpperCase(), { font: "mono", weight: 700, size: 40, align: "center", valign: "bottom", tracking: 0.18, color: pal.accent }) : null;
      overlay.add(head, ...(sub ? [sub] : []), ...(kicker ? [kicker] : []));
      const headReveal = { style: opts.reveal?.headline ?? ("rise" as RevealStyle), q: 0, stagger: 0.28 };
      const subReveal = { style: opts.reveal?.subline ?? ("blur" as RevealStyle), q: 0, by: "line" as const, stagger: 0.5 };
      const kickReveal = { style: "type" as RevealStyle, q: 0 };
      const rtl = head.dir === "rtl";
      const centred = (opts.align ?? "center") === "center";
      const post: PostOptions = { bloom: 0.55, threshold: 0.9, radius: 0.65, vignette: 0.32, grain: 0.022, exposure: 1.05, ...opts.post };
      let last = -1;

      const layout = () => {
        const portrait = isPortrait(view);
        const s = portrait ? 1.9 : 1;
        const w = (portrait ? 0.86 : 0.78) * (view.x1 - view.x0);
        const align = centred ? "center" : "start";
        head.style({ size: size * s, maxWidth: w, align });
        sub?.style({ size: 46 * s, maxWidth: w, align });
        kicker?.style({ size: 40 * Math.min(s, 1.6), align });
      };
      layout();

      return {
        enter() {
          last = -1;
        },
        resize: layout,
        update(f) {
          if (f.beat !== last) {
            if (f.dir > 0 && f.live) ctx.sfx(f.beat === 0 ? "whoosh" : "shimmer", { gain: 0.45 });
            last = f.beat;
          }
          const portrait = isPortrait(view);
          const cy = (view.y0 + view.y1) / 2;
          const pad = portrait ? 120 : 160;
          const x = centred ? (view.x0 + view.x1) / 2 : rtl ? view.x1 - pad : view.x0 + pad;
          const lift = sub ? (portrait ? 60 : 20) : -head.height * 0.5;
          head.x = x;
          head.y = cy + lift;
          if (sub) {
            sub.x = x;
            sub.y = head.y + (portrait ? 60 : 36);
          }
          if (kicker) {
            kicker.x = x;
            kicker.y = head.y - head.height - (portrait ? 50 : 34);
          }
          const leave = f.exit;
          headReveal.q = subReveal.q = kickReveal.q = ease.inCubic(Math.min(1, leave * 1.6));
          head.show(f.k(0, 0.15, 2.2, ease.linear), headReveal);
          kicker?.show(f.k(0, 0, 1, ease.linear), kickReveal);
          if (sub) sub.show(f.k(1, 0, 1.6, ease.linear), subReveal);
          // A slow push on the headline keeps the frame alive while the presenter talks.
          head.scale = (1 + 0.025 * f.k(0, 0, 12, ease.outQuad) + 0.015 * (f.p[1] ?? 0));
          pass.u.uIn.value = (0.3 + 0.7 * f.k(0, 0, 1.8)) * (1 - 0.35 * leave);
          pass.u.uT.value = f.t + 20;
        },
        render(out) {
          pass.render(hdr);
          gfx.post(hdr, out, post);
          overlay.render(out);
        },
        dispose() {
          gfx.free(hdr);
          pass.dispose();
          head.dispose();
          sub?.dispose();
          kicker?.dispose();
        },
      };
    },
  };
}

export const meta: CatalogMeta = {
  kind: "scene",
  id: "kineticTitle",
  title: "Kinetic title",
  description: "A big headline and subline revealed word by word over a living shader background.",
  tags: ["title", "chapter", "text", "aurora", "ink", "grid", "particles", "rtl"],
  options: {
    ...SCENE_BASE,
    headline: str("The headline (≤ 7 words reads best).", { required: true, format: "rich-text" }),
    subline: str("Second line, revealed on the next beat.", { format: "rich-text" }),
    kicker: str("Small line above the headline (chapter, date)."),
    background: str("Background look.", { enum: ["aurora", "ink", "grid", "particles"], default: "aurora" }),
    align: str("Alignment.", { enum: ["center", "start"], default: "center" }),
    size: num("Headline size, design px.", { default: 132, min: 60, max: 260 }),
    flow: num("Background speed.", { default: 1, min: 0, max: 3 }),
    post: { type: "object", description: "Post-processing overrides (e.g. a post preset)." },
    colors: COLORS,
  },
  beats: { count: 2, seconds: 4.2, summary: ["Background fades up, headline rises in word by word.", "Subline blurs in by line."] },
  suggestedTransitions: ["lightLeak", "inkWipe", "glitchCut", "fade"],
  example: { headline: "Calm, at any scale.", subline: "Everything else runs itself.", background: "aurora" },
};
