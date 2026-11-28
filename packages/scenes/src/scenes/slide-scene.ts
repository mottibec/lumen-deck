// Slide: the faithful upgrade of an ordinary slide, for content no other scene fits. A headline
// over a slow field of light, then the slide's own content as glass cards that rise in one by
// one: bullets (a numbered grid when they are short), columns (one can be made the hero), a
// framed screenshot that wipes in under a sheen, a bar chart whose bars grow and bloom, a table,
// a paragraph. Nothing from the original is dropped; everything is engine text and GPU light.
import * as THREE from "three";
import { ease, GLSL, type Beat, type PostOptions, type RevealStyle, type Scene, type TextBlock, type TextRun } from "@lumen-deck/engine";
import { GlassCard } from "../parts/glass-card";
import { beatsOf, Cues, display, isPortrait, linear, overlayMaterial, palette, type Palette, type SceneOptions } from "../util";
import { COLORS, SCENE_BASE, str, type CatalogMeta } from "../meta";

export type SlideBullet = string | { text: string; level?: number };

export interface SlideSceneOptions extends SceneOptions {
  headline: string;
  kicker?: string;
  subline?: string;
  /** Bullets; `{ text, level: 1 }` nests under the bullet before it. */
  bullets?: SlideBullet[];
  /** Side-by-side columns (a comparison). */
  columns?: { heading?: string; items: string[] }[];
  /** Index of the column (or top-level bullet) that becomes the hero on an extra last beat. */
  emphasis?: number;
  image?: { src: string; caption?: string; aspect?: number };
  chart?: { labels: string[]; values: number[]; prefix?: string; unit?: string; decimals?: number; caption?: string; growth?: boolean };
  table?: { rows: string[][]; header?: boolean };
  /** A paragraph. */
  body?: string;
  /** Small line at the bottom (source, footnote, contact). */
  caption?: string;
  colors?: Partial<Palette>;
  post?: PostOptions;
}

const BACK = /* glsl */ `
uniform vec3 uA, uB, uBg;
uniform float uIn, uT;
${GLSL.noise}
void main() {
  vec2 asp = vec2(uRes.x / uRes.y, 1.);
  vec2 p = (vUv - .5) * asp;
  float t = uT * .03;
  vec3 c = mix(uBg * .25 + vec3(.002, .003, .008), vec3(.006, .008, .02), vUv.y);
  float n = fbm(vec3(p * 1.3, t));
  vec2 a = p - vec2(-.55 + .08 * sin(t * 2.), .38);
  vec2 b = p - vec2(.62, -.42 + .06 * cos(t * 1.7));
  c += uA * .11 * exp(-dot(a, a) * 3.6) * (.5 + .8 * n);
  c += uB * .05 * exp(-dot(b, b) * 4.5) * (.4 + .8 * n);
  // A faint dot lattice that drifts, brighter near the glows.
  vec2 g = (p + vec2(t * .2, 0.)) * 34.;
  vec2 f = fract(g) - .5;
  float px = length(fwidth(g));
  float dots = smoothstep(.06 + px, .06, length(f)) * (.012 + .05 * exp(-dot(a, a) * 2.5));
  c += mix(uA, vec3(1.), .5) * dots;
  c *= 1. - .35 * smoothstep(.4, 1.1, length(p));
  o = vec4(c * uIn, 1.);
}`;

const BAR_VERT = /* glsl */ `
varying vec2 vUv;
void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }`;

// Bars draw into the HDR frame: a gradient body, a lit rim and a hot top edge that blooms.
const BAR_FRAG = /* glsl */ `
uniform vec3 uLo, uHi, uTop;
uniform vec2 uSize;
uniform float uGlow, uAlpha;
varying vec2 vUv;
float sdRR(vec2 p, vec2 b, float r) { vec2 q = abs(p) - b + r; return length(max(q, 0.)) + min(max(q.x, q.y), 0.) - r; }
void main() {
  // The overlay camera is y-down, so uv.y = 0 is the bar's top on screen.
  vec2 p = (vec2(vUv.x, 1. - vUv.y) - .5) * uSize;
  float r = min(18., uSize.x * .2);
  // Round only the top corners: extend the shape below the bottom edge.
  float d = sdRR(p - vec2(0., -r), uSize * .5 + vec2(0., r), r);
  float px = max(fwidth(d), 1e-3);
  float inside = 1. - smoothstep(-px, px, d);
  float y = 1. - vUv.y;
  vec3 c = mix(uLo, uHi, smoothstep(0., 1., y));
  float rim = (1. - smoothstep(0., 3. + px, -d)) * .9;
  float top = exp(-max(uSize.y * (1. - y), 0.) * .12);
  c += uTop * (rim * .5 + top * (1.4 + 2.2 * uGlow));
  c *= .75 + .5 * uGlow;
  gl_FragColor = vec4(c * inside * uAlpha, inside * uAlpha);
}`;

const LINE_FRAG = /* glsl */ `
uniform vec3 uCol;
uniform float uAlpha;
varying vec2 vUv;
void main() { gl_FragColor = vec4(uCol * uAlpha, uAlpha); }`;

const IMG_FRAG = /* glsl */ `
uniform sampler2D uTex;
uniform vec2 uSize;
uniform vec3 uEdge;
uniform float uR, uAlpha, uReveal, uSheen, uZoom;
in vec2 vUv;
out vec4 o;
float sdRR(vec2 p, vec2 b, float r) { vec2 q = abs(p) - b + r; return length(max(q, 0.)) + min(max(q.x, q.y), 0.) - r; }
void main() {
  vec2 p = (vUv - .5) * uSize;
  float d = sdRR(p, uSize * .5, uR);
  float px = max(fwidth(d), 1e-3);
  float inside = 1. - smoothstep(-px, px, d);
  vec2 uv = (vUv - .5) / uZoom + .5;
  vec3 c = texture(uTex, vec2(uv.x, 1. - uv.y)).rgb;
  // Diagonal wipe from the top-left with a glowing front.
  float diag = (vUv.x + vUv.y) * .5;
  float front = uReveal * 1.25 - .1;
  float shown = smoothstep(front, front - .08, diag);
  float glow = exp(-pow((diag - front + .03) * 22., 2.)) * step(.001, uReveal) * step(uReveal, .999);
  c += vec3(.16) * exp(-pow((vUv.x - .45 * vUv.y - uSheen) * 6., 2.));
  c = mix(c, uEdge, glow * .85);
  float a = inside * clamp(shown + glow, 0., 1.) * uAlpha;
  o = vec4(c * a, a);
}`;

type Mode = "chart" | "image" | "columns" | "table" | "grid" | "bullets" | "body" | "none";

interface Item {
  card?: GlassCard;
  texts: TextBlock[];
  /** Layout rect, design px (top-left). */
  r: { x: number; y: number; w: number; h: number };
}

const fmt = (v: number, d = 0) => v.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
const bulletOf = (b: SlideBullet) => (typeof b === "string" ? { text: b, level: 0 } : { text: b.text, level: b.level ?? 0 });
const wordsIn = (s: string) => s.split(/\s+/).filter(Boolean).length;

export function slideScene(opts: SlideSceneOptions): Scene {
  const chart = opts.chart && opts.chart.values.length ? opts.chart : undefined;
  const mode: Mode = chart ? "chart" : opts.image ? "image" : opts.columns?.length ? "columns" : opts.table?.rows.length ? "table" : opts.bullets?.length ? "bullets" : opts.body ? "body" : "none";
  const groups: { text: string; subs: string[] }[] = [];
  for (const b of (opts.bullets ?? []).map(bulletOf)) {
    if (b.level > 0 && groups.length) groups[groups.length - 1].subs.push(b.text);
    else groups.push({ text: b.text, subs: [] });
  }
  const grid = mode === "bullets" && groups.length >= 5 && groups.every((g) => wordsIn(g.text) <= 5 && !g.subs.length);
  const hero = opts.emphasis !== undefined && (mode === "columns" || mode === "bullets");
  const defaults: Beat[] = [{ dur: 1.6, delay: 0.2, hold: 1 }, { dur: mode === "chart" ? 2.6 : 2, hold: hero ? 1.5 : 3 }, ...(hero ? [{ dur: 1.2, hold: 3 }] : [])];
  return {
    id: opts.id ?? "slide",
    title: opts.title ?? opts.headline,
    enterWith: opts.enterWith,
    beats: beatsOf(mode === "none" ? defaults.slice(0, 1) : defaults, opts),
    notes: opts.notes,
    create(ctx) {
      const { gfx, view, THREE: T } = ctx;
      const pal = palette(ctx, opts.colors);
      const muted = "#9aa4b8";
      const hdr = gfx.target({ samples: 4 });
      const back = gfx.pass(BACK, { uA: linear(pal.accent), uB: linear(pal.accent2), uBg: linear(pal.paper), uIn: 0, uT: 0 }, { name: "slide/back.frag" });
      const overlay = ctx.overlay();
      const post: PostOptions = { bloom: 0.6, threshold: 0.85, radius: 0.6, vignette: 0.3, grain: 0.02, ...opts.post };
      const cues = new Cues(ctx);

      const head = ctx.text(opts.headline, { font: "display", weight: 800, size: 84, valign: "top", leading: 1.06, tracking: -0.02, color: pal.ink });
      const kicker = opts.kicker ? ctx.text(opts.kicker.toUpperCase(), { font: "mono", weight: 700, size: 34, valign: "bottom", tracking: 0.2, color: pal.accent }) : null;
      const sub = opts.subline ? ctx.text(opts.subline, { font: "text", size: 44, valign: "top", leading: 1.3, color: "#c3cad8" }) : null;
      const caption = opts.caption ?? opts.image?.caption ?? chart?.caption;
      const foot = caption ? ctx.text(caption, { font: "text", size: 40, align: "center", valign: "bottom", color: muted }) : null;

      // ------------------------------------------------------------ content
      const items: Item[] = [];
      const card = (accent = pal.accent, o: { bar?: number; opacity?: number } = {}) => new GlassCard({ accent, radius: 26, bar: o.bar ?? 6, opacity: o.opacity ?? 0.78 });
      const t = (s: string | TextRun[], o: Parameters<typeof ctx.text>[1]) => ctx.text(s, { font: "text", size: 44, valign: "top", leading: 1.3, color: pal.ink, ...o });

      if (mode === "bullets")
        groups.forEach((g, i) => {
          const texts = grid
            ? [t(String(i + 1).padStart(2, "0"), { font: "mono", weight: 700, size: 40, color: pal.accent }), t(g.text, { font: "display", weight: 700, size: 48 })]
            : [t(g.text, { size: 48, weight: 600 }), ...(g.subs.length ? [t(g.subs.join("\n"), { size: 40, color: "#b9c1d2" })] : [])];
          items.push({ card: card(), texts, r: { x: 0, y: 0, w: 0, h: 0 } });
        });
      else if (mode === "columns")
        opts.columns!.forEach((c, i) => {
          const on = opts.emphasis === undefined || opts.emphasis === i;
          const runs: TextRun[] = c.items.flatMap((it, k) => [{ t: `${k ? "\n" : ""}●  `, color: on ? pal.accent : "#6b7487", size: 30 }, { t: it, color: on ? pal.ink : "#c3cad8" }]);
          const texts = [...(c.heading ? [t(c.heading, { font: "display", weight: 800, size: 56, color: on ? pal.ink : "#aab2c3" })] : []), t(runs, { size: 44, leading: 1.6 })];
          items.push({ card: card(on ? pal.accent : "#5b6476"), texts, r: { x: 0, y: 0, w: 0, h: 0 } });
        });
      else if (mode === "body") items.push({ card: card(pal.accent, { bar: 0 }), texts: [t(opts.body!, { size: 46, leading: 1.45 })], r: { x: 0, y: 0, w: 0, h: 0 } });
      else if (mode === "table") {
        const rows = opts.table!.rows, header = opts.table!.header ?? true;
        items.push({ card: card(pal.accent, { bar: 0 }), texts: rows.flatMap((row, ri) => row.map((c) => t(c, { size: 42, weight: header && ri === 0 ? 700 : 400, color: header && ri === 0 ? pal.accent : pal.ink }))), r: { x: 0, y: 0, w: 0, h: 0 } });
      }
      for (const it of items) if (it.card) overlay.add(it.card.mesh);

      // Image: a framed, rounded screenshot.
      let img: THREE.Mesh | null = null;
      const imgU = { uTex: { value: null as THREE.Texture | null }, uSize: { value: new T.Vector2(1, 1) }, uEdge: { value: display(pal.accent) }, uR: { value: 18 }, uAlpha: { value: 0 }, uReveal: { value: 0 }, uSheen: { value: -1 }, uZoom: { value: 1 } };
      const frame = opts.image ? card(pal.accent, { bar: 0, opacity: 0.9 }) : null;
      if (opts.image) {
        img = new T.Mesh(new T.PlaneGeometry(1, 1), overlayMaterial(IMG_FRAG, imgU));
        img.frustumCulled = false;
        overlay.add(frame!.mesh, img);
      }

      // Chart: bars and grid lines in the HDR frame, labels as overlay text.
      const chartScene = new T.Scene();
      const bars: { mesh: THREE.Mesh; u: Record<string, THREE.IUniform> }[] = [];
      const lines: THREE.Mesh[] = [];
      const valueTexts: TextBlock[] = [], labelTexts: TextBlock[] = [];
      let growth: TextBlock | null = null, growthSub: TextBlock | null = null;
      if (chart) {
        const max = Math.max(...chart.values);
        const best = chart.values.indexOf(max);
        for (let k = 0; k < 4; k++) {
          const m = new T.Mesh(new T.PlaneGeometry(1, 1), new T.ShaderMaterial({ vertexShader: BAR_VERT, fragmentShader: LINE_FRAG, uniforms: { uCol: { value: linear(pal.accent).multiplyScalar(k ? 0.05 : 0.25) }, uAlpha: { value: 0 } }, transparent: true, depthTest: false, depthWrite: false, side: T.DoubleSide }));
          m.frustumCulled = false;
          chartScene.add(m);
          lines.push(m);
        }
        chart.values.forEach((v, i) => {
          const hot = i === best;
          const u = {
            uLo: { value: linear(pal.accent).multiplyScalar(hot ? 0.35 : 0.18) },
            uHi: { value: linear(hot ? pal.accent2 : pal.accent).multiplyScalar(hot ? 1.1 : 0.75) },
            uTop: { value: linear(hot ? pal.accent2 : pal.accent).multiplyScalar(1.2) },
            uSize: { value: new T.Vector2(1, 1) },
            uGlow: { value: 0 },
            uAlpha: { value: 1 },
          };
          const mesh = new T.Mesh(new T.PlaneGeometry(1, 1), new T.ShaderMaterial({ vertexShader: BAR_VERT, fragmentShader: BAR_FRAG, uniforms: u, transparent: true, depthTest: false, depthWrite: false, side: T.DoubleSide }));
          mesh.frustumCulled = false;
          chartScene.add(mesh);
          bars.push({ mesh, u });
          valueTexts.push(ctx.text(`${chart.prefix ?? ""}${fmt(v, chart.decimals)}${chart.unit ?? ""}`, { font: "display", weight: 700, size: 46, align: "center", valign: "bottom", color: hot ? pal.ink : "#d5dbe7" }));
          labelTexts.push(ctx.text(chart.labels[i] ?? "", { font: "mono", weight: 700, size: 40, align: "center", valign: "top", tracking: 0.08, color: muted }));
        });
        const first = chart.values[0], last = chart.values[chart.values.length - 1];
        if ((chart.growth ?? true) && chart.values.length >= 3 && first > 0 && last >= first * 1.5) {
          growth = ctx.text(`×${fmt(last / first, last / first < 10 ? 2 : 1).replace(/\.?0+$/, "")}`, { font: "display", weight: 800, size: 120, align: "right", valign: "bottom", tracking: -0.03, color: pal.accent2 });
          growthSub = ctx.text(`${chart.labels[0] ?? "first"} → ${chart.labels[chart.labels.length - 1] ?? "last"}`, { font: "mono", weight: 700, size: 36, align: "right", valign: "top", tracking: 0.12, color: muted });
        }
      }

      const allTexts = [head, kicker, sub, foot, ...items.flatMap((i) => i.texts), ...valueTexts, ...labelTexts, growth, growthSub].filter((x): x is TextBlock => !!x);
      overlay.add(allTexts[0], ...allTexts.slice(1));

      // ------------------------------------------------------------ layout
      const L = { s: 1, x0: 0, x1: 0, top: 0, bottom: 0, plot: { x: 0, y: 0, w: 0, h: 0 } };
      const layout = () => {
        const portrait = isPortrait(view);
        const s = (L.s = portrait ? 1.75 : 1);
        const pad = portrait ? 110 : 150;
        L.x0 = view.x0 + pad;
        L.x1 = view.x1 - pad;
        const W = L.x1 - L.x0;
        const y0 = portrait ? view.y0 + (view.y1 - view.y0) * 0.1 : view.y0 + 110;
        const headSize = (opts.headline.length > 42 ? 72 : 84) * s;
        kicker?.style({ size: 34 * s, x: L.x0, y: y0 + 34 * s });
        head.style({ size: headSize, maxWidth: W, x: L.x0, y: y0 + (kicker ? 60 : 20) * s });
        let y = head.y + head.height;
        if (sub) {
          sub.style({ size: 44 * s, maxWidth: W * 0.9, x: L.x0, y: y + 22 * s });
          y = sub.y + sub.height;
        }
        L.top = y + 64 * s;
        foot?.style({ size: 40 * s, maxWidth: W, x: (L.x0 + L.x1) / 2, y: view.y1 - (portrait ? 160 : 56) });
        L.bottom = (foot ? foot.y - foot.height - 36 * s : view.y1 - (portrait ? 200 : 90));
        const H = L.bottom - L.top;
        const gap = 28 * s, cpad = 40 * s;

        if (mode === "bullets" && grid) {
          const cols = portrait ? 2 : groups.length <= 6 ? 3 : 4;
          const rows = Math.ceil(groups.length / cols);
          const cw = (W - gap * (cols - 1)) / cols, ch = Math.min(220 * s, (H - gap * (rows - 1)) / rows);
          items.forEach((it, i) => {
            const c = i % cols, r = Math.floor(i / cols);
            it.r = { x: L.x0 + c * (cw + gap), y: L.top + r * (ch + gap), w: cw, h: ch };
            it.texts[0].style({ size: 40 * Math.min(s, 1.5), x: it.r.x + cpad, y: it.r.y + cpad * 0.9 });
            it.texts[1].style({ size: 48 * s, maxWidth: cw - cpad * 2, x: it.r.x + cpad, y: it.r.y + cpad * 0.9 + 60 * s });
          });
        } else if (mode === "bullets" || mode === "body") {
          let size = 48;
          // Shrink to fit (never below 40) before giving up space between cards.
          for (; size >= 40; size -= 2) {
            let total = 0;
            for (const it of items) {
              it.texts[0].style({ size: size * s, maxWidth: W - cpad * 2 - 20 });
              it.texts[1]?.style({ size: Math.max(40, size - 8) * s, maxWidth: W - cpad * 2 - 60 });
              total += it.texts[0].height + (it.texts[1] ? it.texts[1].height + 16 * s : 0) + cpad * 2;
            }
            if (total + gap * (items.length - 1) <= H) break;
          }
          let cy = L.top;
          for (const it of items) {
            const h = it.texts[0].height + (it.texts[1] ? it.texts[1].height + 16 * s : 0) + cpad * 2;
            it.r = { x: L.x0, y: cy, w: W, h };
            it.texts[0].style({ x: it.r.x + cpad + 12, y: cy + cpad });
            it.texts[1]?.style({ x: it.r.x + cpad + 52, y: cy + cpad + it.texts[0].height + 16 * s });
            cy += h + gap;
          }
        } else if (mode === "columns") {
          const n = items.length, stack = portrait && n > 1;
          const cw = stack ? W : (W - gap * 1.5 * (n - 1)) / n;
          let cy = L.top;
          items.forEach((it, i) => {
            const [hd, list] = it.texts.length > 1 ? it.texts : [null, it.texts[0]];
            hd?.style({ size: 56 * s, maxWidth: cw - cpad * 2 });
            list.style({ size: 44 * s, maxWidth: cw - cpad * 2 });
            const h = cpad * 2 + (hd ? hd.height + 30 * s : 0) + list.height;
            it.r = stack ? { x: L.x0, y: cy, w: cw, h } : { x: L.x0 + i * (cw + gap * 1.5), y: L.top, w: cw, h: Math.max(h, Math.min(H, h + 40)) };
            hd?.style({ x: it.r.x + cpad + 8, y: it.r.y + cpad });
            list.style({ x: it.r.x + cpad + 8, y: it.r.y + cpad + (hd ? hd.height + 30 * s : 0) });
            cy += h + gap;
          });
          if (!stack) {
            const h = Math.max(...items.map((i) => i.r.h));
            for (const it of items) it.r.h = h;
          }
        } else if (mode === "table") {
          const it = items[0], rows = opts.table!.rows, cols = Math.max(...rows.map((r) => r.length));
          const cw = (W - cpad * 2) / cols;
          let k = 0, ry = L.top + cpad;
          for (const row of rows) {
            let rh = 0;
            for (let c = 0; c < cols; c++) {
              const tb = it.texts[k + c];
              if (!tb) continue;
              tb.style({ size: 42 * s, maxWidth: cw - 24, x: L.x0 + cpad + c * cw, y: ry });
              rh = Math.max(rh, tb.height);
            }
            k += row.length;
            ry += rh + 26 * s;
          }
          it.r = { x: L.x0, y: L.top, w: W, h: ry - L.top + cpad - 26 * s };
        } else if (mode === "image") {
          const aspect = opts.image!.aspect ?? 16 / 9;
          let w = W, h = w / aspect;
          if (h > H) {
            h = H;
            w = h * aspect;
          }
          const x = (L.x0 + L.x1) / 2 - w / 2;
          L.plot = { x, y: L.top, w, h };
          imgU.uSize.value.set(w, h);
          img!.position.set(x + w / 2, L.top + h / 2, 0);
          img!.scale.set(w, h, 1);
        } else if (mode === "chart") {
          const n = bars.length;
          const gw = growth ? (portrait ? 0 : 360) : 0;
          const plot = (L.plot = { x: L.x0, y: L.top + 70 * s + (portrait && growth ? 260 * s : 0), w: W - gw, h: 0 });
          plot.h = L.bottom - 70 * s - plot.y;
          const slot = plot.w / n, bw = Math.min(slot * 0.56, 260);
          bars.forEach((b, i) => {
            b.u.uSize.value.set(bw, plot.h);
            b.mesh.userData.x = plot.x + slot * (i + 0.5);
            valueTexts[i].style({ size: 46 * s, x: plot.x + slot * (i + 0.5) });
            labelTexts[i].style({ size: 40 * s, x: plot.x + slot * (i + 0.5), y: plot.y + plot.h + 22 * s });
          });
          lines.forEach((m, k) => {
            m.position.set(plot.x + plot.w / 2, plot.y + plot.h - (plot.h * k) / 3, 0);
            m.scale.set(plot.w, k ? 1.5 : 3, 1);
          });
          growth?.style({ size: 120 * s, x: L.x1, y: portrait ? L.top + 170 * s : plot.y + plot.h * 0.42 });
          growthSub?.style({ size: 36 * s, x: L.x1, y: (growth?.y ?? 0) + 16 * s });
        }

        // Content shorter than its area sits a little below the headline instead of under it,
        // and an image keeps its caption right under it.
        if (mode !== "chart" && mode !== "none") {
          const end = mode === "image" ? L.plot.y + L.plot.h + (foot ? foot.height + 40 * s : 0) : Math.max(...items.map((i) => i.r.y + i.r.h));
          const limit = mode === "image" && foot ? view.y1 - (portrait ? 160 : 56) : L.bottom;
          const dy = Math.max(0, limit - end) * (portrait ? 0.4 : 0.3);
          for (const it of items) {
            it.r.y += dy;
            for (const tb of it.texts) tb.y += dy;
          }
          if (mode === "image") {
            L.plot.y += dy;
            img!.position.y += dy;
            if (foot) foot.y = L.plot.y + L.plot.h + 40 * s + foot.height;
          }
        }
      };
      layout();

      const rise = { style: "rise" as RevealStyle, q: 0, stagger: 0.12 };
      const lineRise = { style: "rise" as RevealStyle, q: 0, by: "line" as const, stagger: 0.18 };
      const type = { style: "type" as RevealStyle, q: 0 };
      const blur = { style: "blur" as RevealStyle, q: 0, by: "line" as const };
      const max = chart ? Math.max(...chart.values, 0) : 1;

      return {
        async init() {
          if (opts.image) {
            const tex = await new T.TextureLoader().loadAsync(ctx.asset(opts.image.src));
            tex.colorSpace = T.NoColorSpace;
            tex.anisotropy = 8;
            imgU.uTex.value = tex;
          }
        },
        enter() {
          cues.reset();
        },
        resize: layout,
        update(f) {
          const q = ease.inCubic(Math.min(1, f.exit * 1.6));
          rise.q = lineRise.q = type.q = blur.q = q;
          head.show(f.k(0, 0, 1.4, ease.linear), { style: "rise", q, stagger: 0.22 });
          kicker?.show(f.k(0, 0, 0.9, ease.linear), type);
          sub?.show(f.k(0, 0.6, 1.6, ease.linear), blur);
          foot?.show(f.k(1, 0.8, 1.8, ease.linear), blur);
          back.u.uIn.value = (0.35 + 0.65 * f.k(0, 0, 1.2)) * (1 - 0.3 * q);
          back.u.uT.value = f.t + 10;
          const emph = hero ? f.k(2, 0, 1.2) : 0;
          cues.at(f, "content", f.p[1] > 0.02, "whoosh", { gain: 0.25 });

          const n = items.length;
          const stagger = Math.min(0.28, 1.2 / Math.max(1, n));
          items.forEach((it, i) => {
            const p = f.k(1, i * stagger, i * stagger + 0.9, ease.outCubic);
            const on = opts.emphasis === undefined || opts.emphasis === i;
            const dim = hero && !on ? 1 - 0.5 * emph : 1;
            const lift = (1 - p) * 46 * L.s + (hero && on ? -8 * emph : 0);
            it.card?.place(it.r.x, it.r.y + lift, it.r.w, it.r.h, p * dim * (1 - q), hero && on ? emph : 0, hero && on ? emph : 0.15 * p);
            for (const [k, tb] of it.texts.entries()) {
              tb.alpha = dim;
              tb.show(f.k(1, i * stagger + 0.15 + k * 0.1, i * stagger + 1.1 + k * 0.1, ease.linear), k === it.texts.length - 1 && it.texts.length > 1 ? lineRise : rise);
              tb.mesh.position.y = tb.y + lift;
            }
          });

          if (img) {
            const p = f.k(1, 0, 1.6, ease.inOutCubic);
            imgU.uReveal.value = p;
            imgU.uAlpha.value = 1 - q;
            imgU.uSheen.value = -0.6 + 2.2 * f.k(1, 0.6, 2.2, ease.inOutQuad);
            imgU.uZoom.value = 1.06 - 0.06 * f.k(1, 0, 8, ease.outQuad);
            const r = L.plot;
            frame!.place(r.x - 12, r.y - 12, r.w + 24, r.h + 24, f.k(1, 0, 0.6) * (1 - q), 0, 0.6 * p);
          }

          if (chart) {
            const P = L.plot;
            lines.forEach((m, k) => ((m.material as THREE.ShaderMaterial).uniforms.uAlpha.value = f.k(1, k * 0.08, 0.6 + k * 0.08) * (1 - q)));
            const st = Math.min(0.32, 1.4 / bars.length);
            bars.forEach((b, i) => {
              const g = f.k(1, 0.2 + i * st, 1.3 + i * st, ease.outExpo);
              const h = Math.max(0.001, (P.h * Math.max(0, chart.values[i])) / (max || 1)) * g;
              b.mesh.position.set(b.mesh.userData.x as number, P.y + P.h - h / 2, 0);
              b.mesh.scale.set(b.u.uSize.value.x, Math.max(h, 0.001), 1);
              b.u.uSize.value.y = Math.max(h, 1);
              b.u.uAlpha.value = (g > 0 ? 1 : 0) * (1 - q);
              b.u.uGlow.value = i === chart.values.indexOf(max) ? f.k(1, 1.6, 2.6) : 0;
              const vt = valueTexts[i];
              vt.y = P.y + P.h - h - 14 * L.s;
              vt.show(f.k(1, 0.9 + i * st, 1.5 + i * st, ease.linear), rise);
              labelTexts[i].show(f.k(1, i * st, 0.6 + i * st, ease.linear), type);
              cues.at(f, `bar${i}`, g > 0.6, "tick", { gain: 0.25, pitch: 1 + i * 0.12 });
            });
            growth?.show(f.k(1, 1.8, 2.6, ease.linear), { style: "rise", q });
            growthSub?.show(f.k(1, 2.0, 2.6, ease.linear), type);
          }
        },
        render(out) {
          back.render(hdr);
          if (chart) gfx.draw(chartScene, view.cam, hdr, { clear: false });
          gfx.post(hdr, out, post);
          overlay.render(out);
        },
        dispose() {
          gfx.free(hdr);
          back.dispose();
          for (const tb of allTexts) tb.dispose();
          for (const it of items) it.card?.dispose();
          frame?.dispose();
          if (img) {
            img.geometry.dispose();
            (img.material as THREE.Material).dispose();
          }
          imgU.uTex.value?.dispose();
          for (const m of [...bars.map((b) => b.mesh), ...lines]) {
            m.geometry.dispose();
            (m.material as THREE.Material).dispose();
          }
        },
      };
    },
  };
}

export const meta: CatalogMeta = {
  kind: "scene",
  id: "slideScene",
  title: "Slide",
  description: "A faithful upgrade of an ordinary slide: headline, then its bullets, columns, screenshot, bar chart, table or paragraph as glass cards, glowing bars and a framed image that reveal one by one. The fallback when no other scene fits; nothing is dropped.",
  tags: ["slide", "import", "bullets", "columns", "comparison", "chart", "bar", "image", "screenshot", "table", "text"],
  options: {
    ...SCENE_BASE,
    headline: str("The slide's headline.", { required: true }),
    kicker: str("Small line above the headline (section)."),
    subline: str("A line under the headline."),
    bullets: { type: "array", description: 'Bullets: strings, or { text, level } (level 1 nests under the bullet before it). Five or more short ones become a numbered grid.' },
    columns: { type: "array", description: "Side-by-side columns: [{ heading?, items: string[] }]." },
    emphasis: { type: "integer", description: "Column (or bullet) index that becomes the hero on an extra last beat; the others dim.", min: 0 },
    image: { type: "object", description: "{ src (URL or path served with the deck), caption?, aspect? (w/h) }: a framed screenshot that wipes in." },
    chart: { type: "object", description: "{ labels, values, prefix?, unit?, decimals?, caption?, growth? }: bars that grow and bloom; the tallest glows; growth (default on) shows ×last/first." },
    table: { type: "object", description: "{ rows: string[][], header? (default true) }." },
    body: str("A paragraph."),
    caption: str("Small line at the bottom (source, contact). Defaults to the image's or chart's caption."),
    post: { type: "object", description: "Post-processing overrides (e.g. a post preset)." },
    colors: COLORS,
  },
  beats: { count: 3, seconds: 4.8, summary: ["Headline rises in over a slow field of light.", "The content reveals: cards rise one by one, bars grow, the image wipes in.", "Only with emphasis: the hero column or bullet lights up and the rest dims."] },
  suggestedTransitions: ["fade", "lightLeak", "inkWipe"],
  example: {
    headline: "Tidewater vs. legacy tools",
    kicker: "Why switch",
    columns: [
      { heading: "Legacy tools", items: ["Forecasts twice a day", "Spreadsheets and radio", "Weeks to onboard"] },
      { heading: "Tidewater", items: ["Forecasts every 10 minutes", "One shared live console", "Live in 5 days"] },
    ],
    emphasis: 1,
  },
};
