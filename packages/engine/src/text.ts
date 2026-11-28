// Text blocks: laid out per word (text-layout.ts), rasterised with Canvas2D at device
// resolution, drawn as one quad per word so reveals run in the shader per word or line.
import * as THREE from "three";
import type { RevealStyle, SourceLoc, TextBlock, TextOptions, TextRun } from "./types";
import { layoutText, type Layout, type Measurer, type Style } from "./text-layout";
import { fontStack } from "./fonts";
import type { ViewImpl } from "./view";
import { callerSource, TRACK } from "./source";

const MAX_TEX = 4096;
const STYLES: Record<RevealStyle, number> = { fade: 0, rise: 1, blur: 2, type: 3, wipe: 4, scatter: 5 };

const VERT = /* glsl */ `precision highp float;
precision highp int;
in vec3 position;
in vec2 uv;
in vec4 aItem;
in vec2 aCenter;
uniform mat4 modelViewMatrix, projectionMatrix;
uniform float uP, uQ, uStagger, uNWord, uNLine, uSize;
uniform int uStyle, uBy;
out vec2 vUv;
out vec3 vReveal;
out float vRead;
float hash(float n) { return fract(sin(n * 12.9898) * 43758.5453); }
float local(float p, float i, float n) {
  float d = 1. / (1. + uStagger * max(n - 1., 0.));
  return clamp((p - i * uStagger * d) / d, 0., 1.);
}
void main() {
  bool line = uBy == 1;
  float i = line ? aItem.y : aItem.x, n = line ? uNLine : uNWord;
  float a = local(uP, i, n), b = local(uQ, i, n);
  float ea = 1. - pow(1. - a, 3.), eb = b * b * b;
  vec3 pos = position;
  if (uStyle == 1) pos.y += ((1. - ea) - eb) * uSize * .45;
  if (uStyle == 5) {
    float r1 = hash(i + 1.), r2 = hash(i + 7.3), k = (1. - ea) + eb;
    vec2 d = pos.xy - aCenter;
    float ang = (r2 - .5) * 1.4 * k, cs = cos(ang), sn = sin(ang);
    d = mat2(cs, sn, -sn, cs) * d * (1. - .3 * k);
    float th = r1 * 6.2832;
    pos.xy = aCenter + d + vec2(cos(th), sin(th)) * k * uSize * 1.2;
  }
  vUv = uv;
  vReveal = vec3(ea, eb, (1. - ea) + eb);
  vRead = line ? aItem.w : aItem.z;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(pos, 1.);
}`;

const FRAG = /* glsl */ `precision highp float;
precision highp int;
uniform sampler2D tMap;
uniform vec2 uTexel;
uniform float uAlpha, uLinear, uSize, uPx;
uniform int uStyle;
in vec2 vUv;
in vec3 vReveal;
in float vRead;
out vec4 o;
float wipe(float p, float x, float s) { return 1. - smoothstep(p * (1. + s) - s, p * (1. + s), x); }
void main() {
  vec4 c;
  float blur = uStyle == 2 ? min(vReveal.z, 1.) : 0.;
  if (blur > .002) {
    vec2 r = uTexel * uSize * uPx * .12 * blur;
    c = texture(tMap, vUv) * .2;
    for (int k = 0; k < 8; k++) {
      float a = float(k) * .7854;
      vec2 d = vec2(cos(a), sin(a)) * r;
      c += texture(tMap, vUv + d) * .06 + texture(tMap, vUv + d * .45) * .04;
    }
  } else c = texture(tMap, vUv);
  float m;
  if (uStyle == 3) m = wipe(vReveal.x, vRead, .12) * (1. - wipe(vReveal.y, vRead, .12));
  else if (uStyle == 4) m = wipe(vReveal.x, vRead, .35) * (1. - wipe(vReveal.y, vRead, .35));
  else m = vReveal.x * (1. - vReveal.y);
  c *= m * uAlpha;
  if (uLinear > .5 && c.a > 0.) c.rgb = pow(c.rgb / c.a, vec3(2.2)) * c.a;
  o = c;
}`;

/** Measures with a shared Canvas2D context; widths are cached per font and string. */
export class CanvasMeasurer implements Measurer {
  private ctx = document.createElement("canvas").getContext("2d")!;
  private widths = new Map<string, number>();
  private mets = new Map<string, { ascent: number; descent: number }>();

  width(text: string, s: Style, tracking: number): number {
    const font = fontString(s);
    const key = `${font}|${tracking}|${text}`;
    let w = this.widths.get(key);
    if (w === undefined) {
      this.ctx.font = font;
      this.ctx.letterSpacing = `${tracking * s.size}px`;
      w = this.ctx.measureText(text).width;
      this.widths.set(key, w);
    }
    return w;
  }

  metrics(s: Style) {
    const font = fontString(s);
    let m = this.mets.get(font);
    if (!m) {
      this.ctx.font = font;
      this.ctx.letterSpacing = "0px";
      const t = this.ctx.measureText("Hgאץ");
      m = { ascent: t.fontBoundingBoxAscent ?? s.size * 0.8, descent: t.fontBoundingBoxDescent ?? s.size * 0.2 };
      this.mets.set(font, m);
    }
    return m;
  }
}

export const fontString = (s: Style): string => `${s.weight} ${s.size}px ${fontStack(s.font)}`;

export class TextBlockImpl implements TextBlock {
  readonly mesh: THREE.Mesh;
  private opts: TextOptions;
  private runs: string | TextRun[];
  private L!: Layout;
  private pad = 0;
  private geo = new THREE.BufferGeometry();
  private meshes: THREE.Mesh[] = [];
  private mat: THREE.RawShaderMaterial;
  private mat3D: THREE.RawShaderMaterial | null = null;
  private u: Record<string, THREE.IUniform>;
  private canvas: HTMLCanvasElement | null = null;
  private tex: THREE.CanvasTexture | null = null;
  /** Raster resolution (device px per design unit) of the current texture; 0 = stale. */
  private res = 0;
  private _x = 0;
  private _y = 0;
  private _scale = 1;
  private _rotation = 0;
  private _box = { x: 0, y: 0, w: 0, h: 0 };
  /** Dev builds: where `ctx.text()` was called. */
  readonly source?: SourceLoc;

  constructor(private measurer: Measurer, private view: ViewImpl, text: string | TextRun[], opts: TextOptions = {}) {
    this.runs = text;
    this.opts = { ...opts };
    this.u = {
      tMap: { value: null }, uTexel: { value: new THREE.Vector2(1, 1) }, uPx: { value: 1 }, uAlpha: { value: 1 }, uSize: { value: 48 },
      uP: { value: 1 }, uQ: { value: 0 }, uStagger: { value: 0.35 }, uNWord: { value: 1 }, uNLine: { value: 1 },
      uStyle: { value: 0 }, uBy: { value: 0 }, uLinear: { value: 0 },
    };
    this.mat = this.material(false);
    this.mesh = new THREE.Mesh(this.geo, this.mat);
    this.mesh.frustumCulled = false;
    this.meshes.push(this.mesh);
    // World scale includes parent groups, so text inside a scaled group stays sharp.
    this.mesh.onBeforeRender = () => {
      const e = this.mesh.matrixWorld.elements;
      this.ensureRaster(this.view.ppu * Math.hypot(e[0], e[1], e[2]));
    };
    this._x = opts.x ?? 0;
    this._y = opts.y ?? 0;
    if (TRACK) {
      this.source = callerSource();
      this.mesh.userData.deckText = this;
    }
    this.relayout();
    this.syncTransform();
  }

  private material(linear: boolean): THREE.RawShaderMaterial {
    return new THREE.RawShaderMaterial({
      name: "engine/text",
      glslVersion: THREE.GLSL3,
      vertexShader: VERT,
      fragmentShader: FRAG,
      uniforms: linear ? { ...this.u, uLinear: { value: 1 } } : this.u,
      transparent: true,
      premultipliedAlpha: true,
      blending: THREE.NormalBlending,
      depthTest: linear,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
  }

  get x() { return this._x; }
  set x(v: number) { this._x = v; this.mesh.position.x = v; }
  get y() { return this._y; }
  set y(v: number) { this._y = v; this.mesh.position.y = v; }
  get scale() { return this._scale; }
  set scale(v: number) { this._scale = v; this.mesh.scale.set(v, v, 1); }
  get rotation() { return this._rotation; }
  set rotation(v: number) { this._rotation = v; this.mesh.rotation.z = v; }
  get alpha() { return this.u.uAlpha.value as number; }
  set alpha(v: number) { this.u.uAlpha.value = v; this.mesh.visible = v > 0; }
  get width() { return this.L.w; }
  get height() { return this.L.h; }
  get box() { return this._box; }
  get dir() { return this.L.dir; }
  /** Plain text of the block. */
  get text() { return typeof this.runs === "string" ? this.runs : this.runs.map((r) => r.t).join(""); }
  /** Whether any of it shows now: alpha above 0 and the reveal past its start, not fully dismissed. */
  get showing() { return this.alpha > 0 && (this.u.uP.value as number) > 0 && (this.u.uQ.value as number) < 1; }

  set(text: string | TextRun[]): this {
    if (text === this.runs) return this;
    this.runs = text;
    this.relayout();
    return this;
  }

  style(opts: TextOptions): this {
    if (opts.x !== undefined) this.x = opts.x;
    if (opts.y !== undefined) this.y = opts.y;
    const o = this.opts as Record<string, unknown>;
    let changed = false;
    for (const [k, v] of Object.entries(opts)) {
      if (k === "x" || k === "y" || o[k] === v) continue;
      o[k] = v;
      changed = true;
    }
    // Relayout re-rasters and re-uploads the texture: skip it when nothing changed (resize handlers).
    if (changed) this.relayout();
    return this;
  }

  /** Raster and upload now if never drawn, so the first frame that shows it doesn't. */
  prewarm(renderer: THREE.WebGLRenderer): void {
    if (this.res > 0) return;
    this.ensureRaster(this.view.ppu * this._scale);
    renderer.initTexture(this.tex!);
  }

  show(p: number, o: { style?: RevealStyle; q?: number; stagger?: number; by?: "word" | "line" } = {}): this {
    const style = o.style ?? "fade";
    const u = this.u;
    u.uP.value = p;
    u.uQ.value = o.q ?? 0;
    u.uStyle.value = STYLES[style];
    u.uBy.value = o.by === "line" ? 1 : 0;
    u.uStagger.value = o.stagger ?? (style === "type" ? 1 : 0.35);
    return this;
  }

  in3D(unitsPerDesignPx = 0.01): THREE.Group {
    this.mat3D ??= this.material(true);
    const g = new THREE.Group();
    const m = new THREE.Mesh(this.geo, this.mat3D);
    m.frustumCulled = false;
    this.meshes.push(m);
    m.onBeforeRender = () => this.ensureRaster(Math.max(this.view.ppu, 1) * 1.5);
    g.scale.set(unitsPerDesignPx, -unitsPerDesignPx, unitsPerDesignPx);
    g.add(m);
    return g;
  }

  dispose(): void {
    this.geo.dispose();
    this.mat.dispose();
    this.mat3D?.dispose();
    this.tex?.dispose();
  }

  private syncTransform() {
    this.mesh.position.set(this._x, this._y, 0);
    this.mesh.scale.set(this._scale, this._scale, 1);
    this.mesh.rotation.z = this._rotation;
  }

  private relayout() {
    const L = (this.L = layoutText(this.runs, this.opts, this.measurer));
    this.pad = Math.ceil(L.maxSize * 0.4);
    this._box.x = L.ox;
    this._box.y = L.oy;
    this._box.w = L.w;
    this._box.h = L.h;
    this.u.uSize.value = L.maxSize;
    this.u.uNWord.value = Math.max(1, L.words.length);
    this.u.uNLine.value = Math.max(1, L.lines.length);
    this.buildGeometry();
    this.res = 0;
  }

  private buildGeometry() {
    const { L, pad } = this;
    const n = L.words.length;
    const pos = new Float32Array(n * 12), uv = new Float32Array(n * 8), item = new Float32Array(n * 16), center = new Float32Array(n * 8);
    const index: number[] = [];
    const cw = L.w + 2 * pad, ch = L.h + 2 * pad;
    let q = 0;
    // Lines meet a quarter of the way down from one baseline to the next, so descenders stay
    // with their own line's quads (ascenders are taller than descenders are deep).
    const split = (i: number) => L.lines[i].baseline + (L.lines[i + 1].baseline - L.lines[i].baseline) * 0.25;
    L.lines.forEach((line, li) => {
      const yt = li === 0 ? -pad : split(li - 1);
      const yb = li === L.lines.length - 1 ? L.h + pad : split(li);
      line.visual.forEach((w, vi) => {
        const prev = line.visual[vi - 1], next = line.visual[vi + 1];
        const xl = prev ? (prev.x + prev.w + w.x) / 2 : -pad;
        const xr = next ? (w.x + w.w + next.x) / 2 : L.w + pad;
        const corners = [[xl, yt], [xr, yt], [xr, yb], [xl, yb]];
        corners.forEach(([x, y], c) => {
          const v = q * 4 + c;
          pos.set([L.ox + x, L.oy + y, 0], v * 3);
          uv.set([(x + pad) / cw, (y + pad) / ch], v * 2);
          const right = c === 1 || c === 2;
          const readWord = w.dir === "rtl" ? (right ? 0 : 1) : right ? 1 : 0;
          const lx = line.w > 0 ? (x - line.x) / line.w : 0;
          const readLine = Math.min(1, Math.max(0, L.dir === "rtl" ? 1 - lx : lx));
          item.set([w.index, li, readWord, readLine], v * 4);
          center.set([L.ox + w.x + w.w / 2, L.oy + line.top + line.h / 2], v * 2);
        });
        const b = q * 4;
        index.push(b, b + 1, b + 2, b, b + 2, b + 3);
        q++;
      });
    });
    // A fresh geometry per layout: replacing attributes in place would leak their GL buffers.
    this.geo.dispose();
    const g = (this.geo = new THREE.BufferGeometry());
    for (const m of this.meshes) m.geometry = g;
    g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    g.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
    g.setAttribute("aItem", new THREE.BufferAttribute(item, 4));
    g.setAttribute("aCenter", new THREE.BufferAttribute(center, 2));
    g.setIndex(index);
  }

  private ensureRaster(want: number) {
    if (this.res > 0 && want <= this.res * 1.15 && want >= this.res * 0.5) return;
    const { L, pad } = this;
    const cw = L.w + 2 * pad, ch = L.h + 2 * pad;
    const r = Math.max(0.05, Math.min(want, MAX_TEX / cw, MAX_TEX / ch));
    const pw = Math.max(1, Math.ceil(cw * r)), ph = Math.max(1, Math.ceil(ch * r));
    if (!this.canvas || this.canvas.width !== pw || this.canvas.height !== ph) {
      this.tex?.dispose();
      this.canvas = document.createElement("canvas");
      this.canvas.width = pw;
      this.canvas.height = ph;
      const t = (this.tex = new THREE.CanvasTexture(this.canvas));
      t.flipY = false;
      t.premultiplyAlpha = true;
      t.colorSpace = THREE.NoColorSpace;
      t.minFilter = THREE.LinearMipmapLinearFilter;
      t.anisotropy = 4;
      this.u.tMap.value = t;
    }
    const ctx = this.canvas.getContext("2d")!;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, pw, ph);
    const sx = pw / cw, sy = ph / ch;
    ctx.setTransform(sx, 0, 0, sy, pad * sx, pad * sy);
    ctx.textAlign = "left";
    ctx.textBaseline = "alphabetic";
    const tracking = this.opts.tracking ?? 0;
    for (const line of L.lines)
      for (const w of line.words) {
        ctx.direction = w.dir;
        for (const p of w.pieces) {
          ctx.font = fontString(p.style);
          ctx.letterSpacing = `${tracking * p.style.size}px`;
          ctx.fillStyle = p.style.color;
          ctx.fillText(p.text, w.x + p.x, line.baseline);
        }
      }
    (this.u.uTexel.value as THREE.Vector2).set(1 / pw, 1 / ph);
    this.u.uPx.value = sx;
    this.tex!.needsUpdate = true;
    this.res = r;
  }
}
