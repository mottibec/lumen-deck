// Big number: a figure that counts up on rolling drums (fast blurred low digits, higher digits
// clicking over with a little overshoot), its unit and caption, and an optional sparkline drawn on
// as a glowing line with a soft area under it.
import * as THREE from "three";
import { ease, GLSL, type Beat, type RevealStyle, type Scene } from "@lumen-deck/engine";
import { Counter } from "../parts/counter";
import { beatsOf, Cues, isPortrait, linear, palette, type Palette, type SceneOptions } from "../util";
import { COLORS, SCENE_BASE, num, str, color, type CatalogMeta } from "../meta";

export interface BigNumberOptions extends SceneOptions {
  value: number;
  from?: number;
  decimals?: number;
  /** After the number, e.g. "%", "hrs", "k". */
  unit?: string;
  caption?: string;
  kicker?: string;
  /** Values to draw as a sparkline (any scale). */
  sparkline?: number[];
  colors?: Partial<Palette>;
  /** Seconds the count takes (default 2.8). */
  count?: number;
}

const BACK = /* glsl */ `
uniform vec3 uA, uB;
uniform float uIn, uLift;
${GLSL.noise}
${GLSL.aa}
void main() {
  vec2 asp = vec2(uRes.x / uRes.y, 1.);
  vec2 p = (vUv - .5) * asp;
  vec3 c = mix(vec3(.003, .004, .009), vec3(.008, .01, .022), vUv.y);
  c += uA * .12 * exp(-length((p - vec2(0., .12)) * vec2(.7, 1.3)) * 2.6) * (.6 + .4 * uLift);
  c += uB * .05 * exp(-length(p - vec2(.6, -.4)) * 2.);
  vec2 g = p * 18.;
  vec2 cell = abs(fract(g) - .5);
  float line = max(aaStep(.485, cell.x), aaStep(.485, cell.y));
  line = aaPattern(line, .03, g / 18., 18.);
  c += vec3(.012, .016, .035) * line * (1. - smoothstep(.2, .9, length(p)));
  c *= .9 + .2 * fbm(vec3(p * 3., uTime * .03));
  o = vec4(c * uIn, 1.);
}`;

const LINE_VERT = /* glsl */ `
attribute vec2 aSide; // x: 0..1 along, y: -1..1 across
uniform float uW;
varying vec2 vS;
attribute vec2 aDir;
void main() {
  vS = aSide;
  vec2 n = vec2(-aDir.y, aDir.x);
  vec3 p = position + vec3(n * aSide.y * uW, 0.);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.);
}`;

const LINE_FRAG = /* glsl */ `
uniform vec3 uCol;
uniform float uDraw, uAlpha;
varying vec2 vS;
void main() {
  float d = abs(vS.y);
  float core = 1. - smoothstep(.08, .16, d);
  float glow = exp(-d * d * 9.) * .35;
  float on = 1. - smoothstep(uDraw - .004, uDraw, vS.x);
  float head = exp(-pow((vS.x - uDraw) * 60., 2.)) * step(.002, uDraw) * step(uDraw, .999);
  gl_FragColor = vec4(uCol * (core * 2.2 + glow + head * 3.) * on * uAlpha, 1.);
}`;

const AREA_FRAG = /* glsl */ `
uniform vec3 uCol;
uniform float uDraw, uAlpha;
varying vec2 vS;
void main() {
  float on = 1. - smoothstep(uDraw - .01, uDraw, vS.x);
  gl_FragColor = vec4(uCol * .16 * vS.y * vS.y * on * uAlpha, 1.);
}`;

/** Catmull-Rom resample of `v` to `n` points, normalised to 0..1. */
export function smoothSeries(v: number[], n: number): number[] {
  const lo = Math.min(...v), hi = Math.max(...v), span = hi - lo || 1;
  const y = v.map((x) => (x - lo) / span);
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    const t = (i / (n - 1)) * (y.length - 1);
    const k = Math.min(y.length - 2, Math.floor(t)), f = t - k;
    const p0 = y[Math.max(0, k - 1)], p1 = y[k], p2 = y[k + 1], p3 = y[Math.min(y.length - 1, k + 2)];
    const f2 = f * f, f3 = f2 * f;
    out.push(Math.min(1.08, Math.max(-0.08, 0.5 * (2 * p1 + (-p0 + p2) * f + (2 * p0 - 5 * p1 + 4 * p2 - p3) * f2 + (-p0 + 3 * p1 - 3 * p2 + p3) * f3))));
  }
  return out;
}

export function bigNumber(opts: BigNumberOptions): Scene {
  const spark = opts.sparkline && opts.sparkline.length > 1 ? opts.sparkline : null;
  const defaults: Beat[] = spark || opts.caption ? [{ dur: opts.count ?? 2.8, delay: 0.3, hold: 1.5 }, { dur: 2.6, hold: 3 }] : [{ dur: opts.count ?? 2.8, delay: 0.3, hold: 3 }];
  return {
    id: opts.id ?? "number",
    title: opts.title ?? `${opts.value}${opts.unit ?? ""}`,
    enterWith: opts.enterWith,
    beats: beatsOf(defaults, opts),
    notes: opts.notes,
    create(ctx) {
      const { gfx, view } = ctx;
      const pal = palette(ctx, opts.colors);
      const from = opts.from ?? 0;
      const hdr = gfx.target({ samples: 4 });
      const back = gfx.pass(BACK, { uA: linear(pal.accent), uB: linear(pal.accent2), uIn: 1, uLift: 0 }, { name: "big-number/back.frag" });
      const counter = new Counter(view, { max: Math.max(opts.value, from), decimals: opts.decimals ?? 0, size: 300, align: "center", color: pal.ink, tracking: -0.04 });
      const unit = opts.unit ? ctx.text(opts.unit, { font: "display", weight: 700, size: 120, color: pal.accent, valign: "middle" }) : null;
      const caption = opts.caption ? ctx.text(opts.caption, { font: "text", size: 52, color: "#c9cfdc", align: "center", valign: "top", leading: 1.3 }) : null;
      const kicker = opts.kicker ? ctx.text(opts.kicker.toUpperCase(), { font: "mono", weight: 700, size: 40, tracking: 0.2, color: pal.accent, align: "center", valign: "bottom" }) : null;
      const overlay = ctx.overlay();
      overlay.add(counter.mesh, ...[unit, caption, kicker].filter((x) => x !== null));

      // Sparkline: a strip mesh in design space, drawn into the HDR frame so it blooms.
      const lineScene = new THREE.Scene();
      const lineU = { uCol: { value: linear(pal.accent).multiplyScalar(2) }, uDraw: { value: 0 }, uAlpha: { value: 1 }, uW: { value: 14 } };
      let line: THREE.Mesh | null = null, area: THREE.Mesh | null = null;
      const N = 160;
      const series = spark ? smoothSeries(spark, N) : [];
      const sparkBox = { x: 0, y: 0, w: 1200, h: 220 };
      const buildSpark = () => {
        if (!spark) return;
        const pos = new Float32Array(N * 2 * 3), side = new Float32Array(N * 2 * 2), dir = new Float32Array(N * 2 * 2);
        const apos = new Float32Array(N * 2 * 3), aside = new Float32Array(N * 2 * 2);
        const idx: number[] = [];
        const P = (i: number) => [sparkBox.x + (sparkBox.w * i) / (N - 1), sparkBox.y + sparkBox.h * (1 - series[i])];
        for (let i = 0; i < N; i++) {
          const [x, y] = P(i);
          const [xa, ya] = P(Math.max(0, i - 1)), [xb, yb] = P(Math.min(N - 1, i + 1));
          const dx = xb - xa, dy = yb - ya, l = Math.hypot(dx, dy) || 1;
          for (let s = 0; s < 2; s++) {
            const v = i * 2 + s;
            pos.set([x, y, 0], v * 3);
            side.set([i / (N - 1), s ? 1 : -1], v * 2);
            dir.set([dx / l, dy / l], v * 2);
            apos.set([x, s ? y : sparkBox.y + sparkBox.h + 30, 0], v * 3);
            aside.set([i / (N - 1), s ? 1 : 0], v * 2);
          }
          if (i < N - 1) idx.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 1, i * 2 + 3, i * 2 + 2);
        }
        const g = new THREE.BufferGeometry();
        g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
        g.setAttribute("aSide", new THREE.BufferAttribute(side, 2));
        g.setAttribute("aDir", new THREE.BufferAttribute(dir, 2));
        g.setIndex(idx);
        const ga = new THREE.BufferGeometry();
        ga.setAttribute("position", new THREE.BufferAttribute(apos, 3));
        ga.setAttribute("aSide", new THREE.BufferAttribute(aside, 2));
        ga.setAttribute("aDir", new THREE.BufferAttribute(dir, 2));
        ga.setIndex(idx);
        const mat = (frag: string) => new THREE.ShaderMaterial({ vertexShader: LINE_VERT, fragmentShader: frag, uniforms: lineU, transparent: true, blending: THREE.AdditiveBlending, depthTest: false, depthWrite: false, side: THREE.DoubleSide });
        if (line) {
          line.geometry.dispose();
          area!.geometry.dispose();
          line.geometry = g;
          area!.geometry = ga;
        } else {
          area = new THREE.Mesh(ga, mat(AREA_FRAG));
          line = new THREE.Mesh(g, mat(LINE_FRAG));
          for (const m of [area, line]) m.frustumCulled = false;
          lineScene.add(area, line);
        }
      };

      const L = { cx: 960, cy: 420, s: 1 };
      const layout = () => {
        const portrait = isPortrait(view);
        const s = (L.s = portrait ? 1.7 : 1);
        const cy = (view.y0 + view.y1) / 2;
        L.cx = (view.x0 + view.x1) / 2;
        L.cy = spark ? (portrait ? cy - 520 : 400) : cy - 60;
        counter.scale = s;
        unit?.style({ size: 120 * s });
        caption?.style({ size: 52 * s, maxWidth: (view.x1 - view.x0) * 0.8, x: L.cx, y: L.cy + 190 * s });
        kicker?.style({ size: 40 * s, x: L.cx, y: L.cy - 190 * s });
        const w = portrait ? view.x1 - view.x0 - 220 : 1240;
        sparkBox.w = w;
        sparkBox.h = portrait ? 520 : 200;
        sparkBox.x = L.cx - w / 2;
        sparkBox.y = portrait ? L.cy + 190 * s + (caption?.height ?? 0) + 200 : 760;
        lineU.uW.value = 14 * s;
        buildSpark();
      };
      layout();

      const cues = new Cues(ctx);
      const rise = { style: "rise" as RevealStyle, q: 0 };
      const type = { style: "type" as RevealStyle, q: 0 };
      const unitIn = { style: "blur" as RevealStyle, q: 0 };
      const dur = opts.count ?? 2.8;
      const valueAt = (x: number) => from + (opts.value - from) * ease.outQuart(Math.min(1, Math.max(0, x)));

      return {
        enter() {
          cues.reset();
        },
        resize: layout,
        update(f) {
          const x = f.at(0) / dur;
          const v = valueAt(x);
          const speed = (valueAt(x + 1 / 60 / dur) - v) * 60;
          counter.set(v, speed);
          counter.place(L.cx - (unit ? (unit.width * L.s) / 2 + 10 : 0), L.cy);
          counter.alpha = f.k(0, 0, 0.4, ease.linear);
          cues.at(f, "count", x > 0.01, "riser", { gain: 0.3 });
          cues.at(f, "land", x > 0.97, "impact", { gain: 0.45 });
          const out = Math.min(1, f.exit * 2);
          if (unit) {
            unit.x = L.cx - (unit.width * L.s) / 2 + 10 + (counter.visibleWidth * counter.scale) / 2 + 24 * L.s;
            unit.y = L.cy + 10 * L.s;
            unitIn.q = out;
            unit.show(f.k(0, dur * 0.55, dur, ease.linear), unitIn);
          }
          rise.q = type.q = out;
          kicker?.show(f.k(0, 0, 1, ease.linear), type);
          caption?.show(f.k(1, 0, 1.4, ease.linear), rise);
          lineU.uDraw.value = f.k(1, 0.2, 2.6, ease.inOutQuad);
          lineU.uAlpha.value = 1 - out;
          back.u.uLift.value = ease.outCubic(Math.min(1, Math.max(0, x)));
          back.u.uIn.value = 1 - 0.4 * out;
        },
        render(out) {
          back.render(hdr);
          if (line) gfx.draw(lineScene, view.cam, hdr, { clear: false });
          gfx.post(hdr, out, { bloom: 0.8, threshold: 0.9, radius: 0.5, vignette: 0.3, grain: 0.02 });
          overlay.render(out);
        },
        dispose() {
          gfx.free(hdr);
          back.dispose();
          counter.dispose();
          for (const t of [unit, caption, kicker]) t?.dispose();
          line?.geometry.dispose();
          area?.geometry.dispose();
        },
      };
    },
  };
}

export const meta: CatalogMeta = {
  kind: "scene",
  id: "bigNumber",
  title: "Big number",
  description: "A number counting up on rolling drums, with unit, caption and an optional glowing sparkline.",
  tags: ["number", "stat", "counter", "chart", "sparkline", "proof"],
  options: {
    ...SCENE_BASE,
    value: num("The number.", { required: true }),
    from: num("Start value.", { default: 0 }),
    decimals: { type: "integer", description: "Decimal places.", default: 0, min: 0, max: 3 },
    unit: str("After the number (%, hrs, k)."),
    caption: str("Below the number."),
    kicker: str("Small line above."),
    sparkline: { type: "array", description: "Values to draw as a sparkline.", items: num("Value.") },
    count: num("Seconds the count takes.", { default: 2.8, min: 0.5, max: 10 }),
    colors: COLORS,
  },
  beats: { count: 2, seconds: 5.4, summary: ["The count rolls up and lands.", "Caption and sparkline draw on."] },
  suggestedTransitions: ["lightLeak", "fade"],
  example: { value: 31.5, decimals: 1, unit: "hrs", caption: "saved every week", sparkline: [3, 4, 6, 5, 9, 14, 13, 20, 31.5] },
};
