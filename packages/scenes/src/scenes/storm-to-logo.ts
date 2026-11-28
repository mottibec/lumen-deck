// Storm to logo: rain and lightning under a low cloud ceiling; the clouds part, one of them
// condenses into the brand's logo (a distance field of `brand.logoSvg`), the sun rises behind it
// and the headline arrives. Exposes focus()/focusSize() on the logo for a match cut out.
import * as THREE from "three";
import { ease, GLSL, type Beat, type RevealStyle, type Scene } from "@lumen-deck/engine";
import { bindLogo, LOGO_GLSL, logoSdf, logoUniforms, type LogoSdf } from "../parts/logo-sdf";
import { skyGradient } from "../parts/sky";
import { beatsOf, Cues, isPortrait, linear, palette, type Palette, type SceneOptions } from "../util";
import { COLORS, SCENE_BASE, num, str, color, type CatalogMeta } from "../meta";

export interface StormToLogoOptions extends SceneOptions {
  /** Defaults to `brand.logoSvg`. Single-colour silhouettes work best. */
  logoSvg?: string;
  copy?: {
    /** Beat 1: the storm. */
    storm?: string;
    /** Beat 2: the sky clears. */
    clear?: string;
    /** Beat 3: under the logo (default: the brand name). */
    headline?: string;
    tagline?: string;
  };
  colors?: Partial<Palette>;
  /** Logo height as a fraction of the screen height (default 0.34). */
  logoHeight?: number;
  /** Seconds into beat 1 at which lightning strikes. */
  strikes?: number[];
}

const NOISE = GLSL.noise;

// Shared by the passes: where the logo is, the clouds' perspective ceiling and their density.
const CLOUD_FN = /* glsl */ `
uniform float uT, uCover, uClear, uForm;
${LOGO_GLSL}
vec2 ar() { return vec2(uRes.x / uRes.y, 1.); }
// Screen uv → a point on a cloud ceiling above the viewer (far toward the horizon).
vec2 ceiling(vec2 uv) {
  float z = 1. / max(uv.y - .02, .035);
  return vec2((uv.x - .5) * ar().x * z * .9, z * 1.4);
}
float deck(vec2 uv) {
  vec2 c = ceiling(uv);
  vec2 a = c * vec2(.38, .62) + vec2(uT * .05, uT * .02);
  float n = fbm(a + 1.1 * vec2(fbm(a * .7 + uT * .015), fbm(a * .7 + 3.1)));
  n = .7 * n + .3 * fbm(c * 1.9 + vec2(uT * .09, 0.));
  // Clearing opens a hole around the logo that widens until only banks remain at the sides.
  vec2 q = (uv - uLogo.xy) * ar();
  float fit = clamp(ar().x * .6, .35, 1.);
  float r = length(q * vec2(.8, 1.15)) + (n - .5) * .35 * fit;
  float hole = uClear * smoothstep((.1 + .62 * uClear) * fit, (.02 + .3 * uClear) * fit, r);
  float cover = uCover * (1. - .3 * uClear) * (1. - hole);
  return smoothstep(1. - cover, 1. - cover + .25, n) * smoothstep(.05, .2, uv.y + .06 * n);
}
float hero(vec2 uv) {
  if (uForm <= 0.) return 0.;
  vec2 p = logoP(uv);
  float billow = (fbm(p * 5. + vec2(uT * .05, 0.)) - .5) * mix(.35, .045, uForm);
  float sd = logoSdP(p) + billow - mix(.1, 0., uForm);
  float px = fwidth(sd) + .004;
  return uForm * smoothstep(px, -px - .02 * (1. - uForm), sd);
}
`;

const CLOUDS = /* glsl */ `
uniform float uSun, uFlash;
uniform vec2 uSunPos, uBolt;
uniform vec3 uWarm;
${NOISE}
${CLOUD_FN}
void main() {
  float d = deck(vUv), h = hero(vUv);
  float dens = max(d, h);
  if (dens < .002) { o = vec4(0.); return; }
  vec2 toSun = normalize((uSunPos - vUv) * ar()) / ar();
  float shade = deck(vUv + toSun * .03) * .6 + deck(vUv + toSun * .075) * .4;
  float lit = 1. - shade;
  float puff = fbm(ceiling(vUv) * 2.7 + uT * .03);
  // Storm: near-black bases, pale crowns where the light gets through; lightning glows inside
  // the clouds near the strike.
  float crown = smoothstep(.15, .95, puff * (.35 + .85 * lit));
  vec3 storm = mix(vec3(.012, .014, .019), vec3(.2, .21, .24), crown * crown);
  storm *= .6 + .4 * smoothstep(.0, .6, d);
  storm *= .55 + .45 * smoothstep(.0, .5, vUv.y - .1);
  float near = exp(-length((vUv - uBolt) * ar()) * 3.5);
  storm += vec3(.9, .95, 1.2) * uFlash * (.25 + 1.4 * near) * (.4 + .8 * puff) * (1. - .6 * shade);
  // Dawn: lavender shadow, warm undersides lit by the low sun, gold edges toward it.
  vec3 dawn = mix(vec3(.05, .045, .09), uWarm * 1.3, pow(lit, 3.)) * (.6 + .6 * puff);
  dawn += uWarm * 1.2 * pow(lit, 6.) * exp(-length((vUv - uSunPos) * ar()) * 2.5);
  vec3 col = mix(storm, dawn, uSun);
  // The logo cloud: bright, soft inside, a warm rim where the light behind comes through.
  if (h > 0. && h >= d * .9) {
    float sd = logoSd(vUv);
    float depth = smoothstep(0., -.18, sd);
    float rim = smoothstep(-.07, -.004, sd);
    float glow = exp(-length((vUv - uSunPos) * ar()) * 4.);
    vec3 body = mix(vec3(1.25, 1.22, 1.2), vec3(.7, .72, .85), depth * .55) * (.82 + .3 * puff);
    body += uWarm * (2.6 * rim + .8 * glow * (1. - depth)) * uSun;
    vec3 night = body * vec3(.3, .34, .45) + vec3(.6, .65, .8) * rim * .25 + vec3(.9, .95, 1.2) * uFlash * .3;
    col = mix(col, mix(night, body, uSun), smoothstep(.0, 1., h / max(dens, 1e-3)));
  }
  o = vec4(col * dens, dens);
}`;

const SHAFTS = /* glsl */ `
uniform sampler2D tClouds;
uniform vec2 uSunPos;
uniform float uSun;
void main() {
  vec2 st = (uSunPos - vUv) / 32.;
  vec2 p = vUv;
  float light = 0., w = 1.;
  for (int i = 0; i < 32; i++) {
    p += st;
    light += (1. - texture(tClouds, p).a) * w;
    w *= .93;
  }
  o = vec4(vec3(light / 14. * uSun), 1.);
}`;

const COMPOSITE = /* glsl */ `
uniform sampler2D tClouds, tShafts;
uniform float uT, uSun, uRain, uFlash, uShafts, uStrike, uClear, uElev;
uniform vec2 uSunPos, uBolt;
uniform vec3 uWarm;
${NOISE}
${skyGradient}
vec2 ar() { return vec2(uRes.x / uRes.y, 1.); }
float rainLayer(vec2 uv, float cols, float speed, float len, float seed) {
  vec2 p = vec2(uv.x * ar().x + uv.y * .14, uv.y);
  float cx = p.x * cols, id = floor(cx), fx = fract(cx) - .5;
  float h = hash12(vec2(id, seed));
  float y = p.y * cols * .055 + uT * speed * (.8 + .4 * h) + h * 17.;
  float fy = fract(y);
  float on = step(.5, hash12(vec2(id * 3.1 + floor(y) * 7.3, seed)));
  float px = fwidth(cx) * 1.5;
  return on * smoothstep(.06 + px, 0., abs(fx + (h - .5) * .6)) * smoothstep(len, 0., fy) * smoothstep(0., .03, fy);
}
// A jagged bolt from the clouds to the ground at x, with one branch.
float bolt(vec2 uv, float x, float seed) {
  float y = uv.y;
  float path = x + .06 * (vnoise(vec2(y * 7., seed)) - .5) + .02 * (vnoise(vec2(y * 31., seed + 3.)) - .5) + .006 * (vnoise(vec2(y * 120., seed)) - .5);
  float d = abs(uv.x - path) * ar().x;
  float br = path + (.75 - y) * .35 * sign(hash12(vec2(seed, 2.)) - .5) + .012 * (vnoise(vec2(y * 40., seed + 9.)) - .5);
  float db = abs(uv.x - br) * ar().x + step(.75, y) * 9. + step(y, .38) * 9.;
  float span = smoothstep(.06, .1, y) * smoothstep(.9, .7, y);
  float px = fwidth(uv.x) * ar().x;
  return span * (smoothstep(px * 1.5, 0., d) * 3. + exp(-d * 260.) * .9 + exp(-d * 30.) * .12 + (smoothstep(px, 0., db) * 1.5 + exp(-db * 400.) * .4) * .6);
}
void main() {
  vec2 uv = vUv;
  // The sun climbs from below the horizon; the sky follows its elevation.
  vec3 sunDir = normalize(vec3(0., uElev, 1.));
  vec3 dir = normalize(vec3((uv.x - .5) * ar().x * .9, (uv.y - .14) * 1.1, 1.));
  vec3 storm = mix(vec3(.04, .045, .055), vec3(.01, .012, .016), smoothstep(.1, .9, uv.y));
  // Blue hour in the clearing, then the sunrise.
  vec3 pre = skyGradient(dir, normalize(vec3(0., -.12, 1.))) * 3.;
  vec3 dawn = skyGradient(dir, sunDir) * 1.6;
  dawn = mix(dawn, vec3(.012, .03, .11), smoothstep(.4, 1., uv.y) * .75);
  dawn += uWarm * .22 * exp(-length((uv - uSunPos) * ar() * vec2(.5, 1.2)) * 3.2);
  vec3 c = mix(mix(storm, pre, uClear), dawn, uSun);
  float sd = length((uv - uSunPos) * ar());
  c += vec3(3.2, 2.3, 1.4) * uSun * (smoothstep(.03, .025, sd) * 6. + exp(-sd * 14.) * .9 + exp(-sd * 4.) * .08);
  // Lightning: behind the rain, in front of the far sky.
  c += vec3(.75, .8, 1.2) * bolt(uv, uBolt.x, floor(uStrike) + 1.) * uFlash * 2.2;
  // Two ridges: a hazy far one and a dark near one.
  float x = uv.x * ar().x;
  float far = .11 + .05 * fbm(vec2(x * 1.2, 1.7)) + .008 * vnoise(vec2(x * 18., 3.));
  float near = .06 + .035 * fbm(vec2(x * 2.1 + 4., 6.2)) + .006 * vnoise(vec2(x * 30., 9.));
  float px = fwidth(uv.y);
  float farHill = smoothstep(far + px, far - px, uv.y), hill = smoothstep(near + px, near - px, uv.y);
  vec3 farCol = mix(vec3(.02, .022, .028), vec3(.3, .2, .24), uSun) * (1. + uFlash * 2.5);
  vec3 nearCol = mix(vec3(.006, .007, .009), vec3(.05, .04, .06), uSun) * (1. + uFlash * 1.5);
  c = mix(c, farCol, farHill);
  c = mix(c, nearCol, hill);
  hill = max(hill, farHill);
  vec4 cl = texture(tClouds, uv) * (1. - hill);
  c = c * (1. - cl.a) + cl.rgb;
  float shaft = pow(texture(tShafts, uv).r, 4.);
  c += uWarm * 1.4 * shaft * exp(-sd * 2.) * uShafts * (1. - hill);
  // Rain at three depths, lit by the sky and the lightning; a haze where it is heaviest.
  float r = rainLayer(uv, 70., .9, .45, 1.) * .4 + rainLayer(uv, 130., 1.3, .3, 2.) * .28 + rainLayer(uv, 240., 1.8, .22, 3.) * .16;
  c += (vec3(.17, .19, .23) + vec3(1.4, 1.5, 1.8) * uFlash) * r * uRain;
  c = mix(c, vec3(.05, .055, .07) + uFlash * .35, .14 * uRain * (1. - uSun));
  c += vec3(.22, .25, .33) * uFlash * (1. - hill * .6);
  o = vec4(c, 1.);
}`;

export function stormToLogo(opts: StormToLogoOptions = {}): Scene {
  const defaults: Beat[] = [{ dur: 6, hold: 2 }, { dur: 5.5, hold: 2 }, { dur: 5, hold: 4 }];
  const strikes = opts.strikes ?? [1.6, 1.95, 4.3];
  return {
    id: opts.id ?? "storm",
    title: opts.title ?? "After the storm",
    enterWith: opts.enterWith,
    beats: beatsOf(defaults, opts),
    notes: opts.notes ?? [
      "Everyone has days like this: everything at once, nothing under control.",
      "Then the sky starts to clear.",
      "That's what we built. Let the sun come up before you say the name.",
    ],
    create(ctx) {
      const { gfx, view } = ctx;
      const pal = palette(ctx, opts.colors);
      const copy = {
        storm: opts.copy?.storm ?? "Some days feel like this.",
        clear: opts.copy?.clear ?? "Then the sky clears.",
        headline: opts.copy?.headline ?? ctx.brand.name ?? "",
        tagline: opts.copy?.tagline ?? "",
      };
      const look = {
        cover: ctx.tweak("storm.cover", 0.7, 0, 1),
        rain: ctx.tweak("storm.rain", 1, 0, 2),
        shafts: ctx.tweak("storm.shafts", 0.7, 0, 2),
        exposure: ctx.tweak("storm.exposure", 1, 0.3, 3),
      };
      const logoU = logoUniforms();
      let sdf: LogoSdf | null = null;
      const warm = linear("#ff9a52").lerp(linear(pal.accent2), 0.25);
      const sunPos = new THREE.Vector2(0.5, 0);
      const boltPos = new THREE.Vector2(0.3, 0.6);
      const cloudsRT = gfx.target({ scale: 0.5 });
      const shaftsRT = gfx.target({ scale: 0.25 });
      const hdr = gfx.target();
      const shared = { uT: { value: 0 }, uSun: { value: 0 }, uFlash: { value: 0 }, uSunPos: { value: sunPos }, uBolt: { value: boltPos }, uWarm: { value: warm } };
      const clouds = gfx.pass(CLOUDS, { ...logoU, ...shared, uCover: 0.7, uClear: 0, uForm: 0 }, { name: "storm/clouds.frag" });
      const shafts = gfx.pass(SHAFTS, { tClouds: cloudsRT.texture, uSunPos: shared.uSunPos, uSun: shared.uSun }, { name: "storm/shafts.frag" });
      const composite = gfx.pass(COMPOSITE, { ...shared, tClouds: cloudsRT.texture, tShafts: shaftsRT.texture, uRain: 0, uShafts: 0.7, uStrike: 0, uClear: 0, uElev: -0.1 }, { name: "storm/composite.frag" });

      const overlay = ctx.overlay();
      const line = { font: "display" as const, weight: 700 as const, size: 64, valign: "bottom" as const, color: "#ffffff", align: "start" as const };
      const l1 = ctx.text(copy.storm, line);
      const l2 = ctx.text(copy.clear, line);
      const head = ctx.text(copy.headline, { font: "display", weight: 800, size: 120, align: "center", valign: "top", tracking: -0.02, color: "#ffffff" });
      const tag = copy.tagline ? ctx.text(copy.tagline, { font: "text", size: 44, align: "center", valign: "top", color: "#ffe9d6" }) : null;
      overlay.add(l1, l2, head, ...(tag ? [tag] : []));
      const blur = { style: "blur" as RevealStyle, q: 0, stagger: 0.3 };
      const blur2 = { style: "blur" as RevealStyle, q: 0, stagger: 0.3 };
      const rise = { style: "rise" as RevealStyle, q: 0, stagger: 0.12 };
      const fade = { style: "fade" as RevealStyle, q: 0 };
      const cues = new Cues(ctx);
      const layout = { y: 0.6, h: 0.34 };

      const relayout = () => {
        const portrait = isPortrait(view);
        const aspect = view.aspect;
        const want = opts.logoHeight ?? 0.34;
        const logoAspect = sdf?.aspect ?? 1;
        layout.h = Math.min(portrait ? 0.24 : want, (0.62 * aspect) / logoAspect);
        layout.y = portrait ? 0.6 : 0.6;
        const s = portrait ? 1.9 : 1;
        const pad = portrait ? 110 : 140;
        const w = view.x1 - view.x0 - 2 * pad;
        const rtl = l1.dir === "rtl";
        for (const t of [l1, l2]) t.style({ size: 64 * s, maxWidth: w, x: rtl ? view.x1 - pad : view.x0 + pad, y: view.y1 - (portrait ? 260 : 120) });
        const logoBottom = view.y0 + (1 - (layout.y - layout.h / 2)) * (view.y1 - view.y0);
        head.style({ size: 120 * s, maxWidth: w, x: (view.x0 + view.x1) / 2, y: logoBottom + (portrait ? 80 : 40) });
        tag?.style({ size: 44 * s, maxWidth: w, x: (view.x0 + view.x1) / 2, y: logoBottom + (portrait ? 80 : 40) + head.height + (portrait ? 30 : 14) });
      };
      relayout();

      return {
        async init() {
          sdf = await logoSdf(opts.logoSvg ?? ctx.brand.logoSvg);
          bindLogo(logoU, sdf);
          relayout();
        },
        enter() {
          cues.reset();
        },
        resize: relayout,
        focus: () => [0.5, layout.y],
        focusSize: () => layout.h,
        update(f) {
          const clear = f.k(1, 0.2, 4.6);
          const form = f.k(1, 1.4, 5.4, ease.outCubic);
          const sun = f.k(2, 0, 4.6);
          const rain = f.k(0, 0, 1.6, ease.outQuad) * (1 - clear * 0.97);
          const t0 = f.at(0);
          let flash = 0, strike = 0;
          for (let i = 0; i < strikes.length; i++) {
            const s = strikes[i];
            if (t0 > s) {
              const dt = t0 - s;
              const fl = Math.exp(-dt * 6) * (0.65 + 0.35 * Math.cos(dt * 55));
              if (fl > flash) {
                flash = fl;
                strike = i;
              }
            }
            cues.at(f, `thunder${i}`, t0 > s + 0.3, "thud", { gain: 0.7, pitch: 0.6 });
          }
          flash *= 1 - clear;
          boltPos.set([0.22, 0.74, 0.36][strike % 3] ?? 0.3, 0.62);
          cues.at(f, "sun", f.p[2] > 0.04, "shimmer", { gain: 0.55 });
          cues.at(f, "form", form > 0.05, "riser", { gain: 0.35 });
          ctx.ambience("rain", 0.9 * rain);
          ctx.ambience("wind", 0.6 * (1 - clear * 0.8) * (1 - f.exit));

          // The sun comes up from behind the hills and stops right behind the logo, backlighting it.
          sunPos.set(0.5, -0.08 + (layout.y - layout.h * 0.08 + 0.08) * sun);
          composite.u.uElev.value = -0.14 + 0.13 * sun;
          shared.uT.value = f.t + 7;
          shared.uSun.value = sun;
          shared.uFlash.value = flash;
          logoU.uLogo.value.set(0.5, layout.y, layout.h, sdf?.aspect ?? 1);
          clouds.u.uCover.value = look.cover.value;
          clouds.u.uClear.value = composite.u.uClear.value = clear;
          clouds.u.uForm.value = form;
          composite.u.uRain.value = rain * look.rain.value;
          composite.u.uShafts.value = look.shafts.value;
          composite.u.uStrike.value = strike;

          // Words leave first on the way out, so only the sky and the logo go on.
          const gone = Math.min(1, f.exit * 2);
          blur.q = f.k(1, 0, 0.8);
          blur2.q = Math.max(f.k(2, 0, 0.8), gone);
          rise.q = fade.q = gone;
          l1.show(f.k(0, 1.2, 3.4, ease.linear), blur);
          l2.show(f.k(1, 0.8, 2.8, ease.linear), blur2);
          head.show(f.k(2, 2.2, 3.6, ease.linear), rise);
          tag?.show(f.k(2, 3, 4.6, ease.linear), fade);
        },
        render(out) {
          clouds.render(cloudsRT);
          shafts.render(shaftsRT);
          composite.render(hdr);
          const sun = shared.uSun.value as number, clear = clouds.u.uClear.value as number;
          gfx.post(hdr, out, {
            exposure: look.exposure.value * (0.55 + 0.25 * clear - 0.05 * sun),
            bloom: 0.5 - 0.15 * sun, threshold: 1 + 0.3 * sun, radius: 0.6, contrast: 1.05, saturation: 1.04, vignette: 0.3, grain: 0.028,
          });
          overlay.render(out);
        },
        dispose() {
          for (const t of [cloudsRT, shaftsRT, hdr]) gfx.free(t);
          for (const p of [clouds, shafts, composite]) p.dispose();
          for (const t of [l1, l2, head, tag]) t?.dispose();
          sdf?.texture.dispose();
        },
      };
    },
  };
}

export const meta: CatalogMeta = {
  kind: "scene",
  id: "stormToLogo",
  title: "Storm to logo",
  description: "Rain and lightning under a cloud ceiling; the sky clears, a cloud condenses into the logo and the sun rises behind it.",
  tags: ["opener", "logo", "reveal", "weather", "sunrise", "match-cut-out"],
  options: {
    ...SCENE_BASE,
    logoSvg: str("Logo SVG markup (single-colour silhouettes work best).", { format: "svg", brand: "logoSvg" }),
    copy: { type: "object", description: "On-screen words.", properties: {
      storm: str("Beat 1 line.", { default: "Some days feel like this." }),
      clear: str("Beat 2 line.", { default: "Then the sky clears." }),
      headline: str("Under the logo.", { brand: "name" }),
      tagline: str("Under the headline."),
    } },
    logoHeight: num("Logo height as a fraction of the screen.", { default: 0.34, min: 0.15, max: 0.6 }),
    strikes: { type: "array", description: "Seconds into beat 1 when lightning strikes.", items: num("Seconds."), default: [1.6, 1.95, 4.3] },
    colors: COLORS,
  },
  beats: { count: 3, seconds: 16.5, summary: ["Storm: rain, lightning, line 1.", "Clouds part, the logo condenses, line 2.", "Sunrise behind the logo, headline."] },
  suggestedTransitions: ["inkWipe", "fade"],
  example: { copy: { tagline: "Calm, at any scale." } },
};
