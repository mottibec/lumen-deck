// A rolling-digit counter for the overlay: digits sit on drums like an odometer. The lowest digit
// spins continuously (motion-blurred by its speed), higher digits roll over with a small
// overshoot only when the digits below carry, leading digits fade in as the number grows and the
// whole number glides to stay aligned. Glyphs come from a digit atlas rasterised once, so
// counting never re-rasterises text.
import * as THREE from "three";
import { fontStack, type FontRole } from "@lumen-deck/engine";
import type { View } from "@lumen-deck/engine";
import { display } from "../util";

export interface CounterOptions {
  /** Largest value it will show (sets the number of digits). */
  max: number;
  decimals?: number;
  /** Thousands separator ("" for none). */
  group?: string;
  point?: string;
  /** Glyph height in design px (cap height ≈ 0.72 of this). */
  size?: number;
  color?: string;
  font?: FontRole;
  weight?: number;
  /** "left" | "center" | "right": which edge stays put as digits appear. */
  align?: "left" | "center" | "right";
  /** Letter spacing in ems (negative tightens). */
  tracking?: number;
}

const MAX_SLOTS = 20;
// Atlas cells: 0-9, then 0 again (so 9 → 0 rolls continuously), then the separator and point.
const CELLS = 13;

const VERT = /* glsl */ `precision highp float;
in vec3 position;
in vec2 uv;
in float aSlot;
uniform mat4 modelViewMatrix, projectionMatrix;
uniform float uX[${MAX_SLOTS}];
uniform vec2 uCell;
out vec2 vUv;
flat out int vSlot;
void main() {
  vUv = uv;
  vSlot = int(aSlot);
  vec3 p = vec3(position.xy * uCell + vec2(uX[vSlot], 0.), 0.);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.);
}`;

const FRAG = /* glsl */ `precision highp float;
uniform sampler2D tAtlas;
uniform float uPos[${MAX_SLOTS}], uVel[${MAX_SLOTS}], uVis[${MAX_SLOTS}];
uniform vec3 uColor;
uniform float uAlpha;
in vec2 vUv;
flat in int vSlot;
out vec4 o;
float cell(float c, float v) {
  // v: 0 at the top of the window, 1 at the bottom; c: cell index (fractional while rolling).
  float y = (c + v) / ${CELLS}.;
  return texture(tAtlas, vec2(vUv.x, y)).r;
}
void main() {
  float vis = uVis[vSlot];
  if (vis <= 0.) discard;
  float v = 1. - vUv.y;
  float pos = uPos[vSlot];
  float a;
  if (pos < 0.) a = cell(-pos - 1., v) * smoothstep(0., .12, v);
  else {
    float c = mod(pos, 10.);
    float blur = clamp(uVel[vSlot], 0., .6);
    a = 0.;
    for (int k = 0; k < 7; k++) a += cell(c + (float(k) / 6. - .5) * blur, v);
    a /= 7.;
    // A spinning drum reads as a soft blur, not a stack of glyphs.
    a *= 1. - .7 * smoothstep(.1, .6, blur);
    // The drum: glyphs dim toward the window's top and bottom.
    a *= smoothstep(0., .15, v) * smoothstep(1., .85, v);
  }
  a *= vis * uAlpha;
  o = vec4(uColor * a, a);
}`;

/** Digit layout for `max` with grouping: slot kinds left to right ("d" digit, "g" group, "p" point) and powers. */
export function counterSlots(max: number, decimals = 0, group = ","): { kind: ("d" | "g" | "p")[]; power: number[] } {
  const ints = Math.max(1, Math.floor(Math.log10(Math.max(1, Math.abs(max)))) + 1);
  const kind: ("d" | "g" | "p")[] = [], power: number[] = [];
  for (let i = ints - 1; i >= 0; i--) {
    kind.push("d");
    power.push(i + decimals);
    if (group && i > 0 && i % 3 === 0) {
      kind.push("g");
      power.push(i + decimals);
    }
  }
  if (decimals > 0) {
    kind.push("p");
    power.push(decimals);
    for (let i = decimals - 1; i >= 0; i--) {
      kind.push("d");
      power.push(i);
    }
  }
  return { kind, power };
}

/**
 * Drum position of the digit at `power` (in units of the last shown digit) for value V (already
 * scaled to whole units of that digit) moving at `speed` units per second. The lowest digit is
 * continuous; higher ones roll during the last `window` units before their carry.
 */
export function drum(V: number, power: number, speed: number): number {
  if (power === 0) return V;
  const unit = 10 ** power;
  const n = Math.floor(V / unit);
  const lower = V - n * unit;
  const window = Math.min(unit * 0.5, Math.max(1, Math.abs(speed) * 0.09));
  const t = Math.min(1, Math.max(0, (lower - (unit - window)) / window));
  // A little overshoot as the drum lands, like a spring-loaded wheel.
  const s = t * t * (3 - 2 * t);
  const over = Math.sin(t * Math.PI) * 0.12 * t;
  return n + s + over;
}

export class Counter {
  readonly mesh: THREE.Mesh;
  /** Full width / height in design px (all digits shown). */
  readonly width: number;
  readonly height: number;
  x = 0;
  y = 0;
  private slots: ReturnType<typeof counterSlots>;
  private u: Record<string, THREE.IUniform>;
  private cellW: number;
  private sepW: number;
  private decimals: number;
  private align: number;
  private tex: THREE.CanvasTexture;
  private _scale = 1;

  constructor(view: View, opts: CounterOptions) {
    const size = opts.size ?? 200;
    this.decimals = opts.decimals ?? 0;
    this.slots = counterSlots(opts.max, this.decimals, opts.group ?? ",");
    if (this.slots.kind.length > MAX_SLOTS) throw new Error(`Counter: at most ${MAX_SLOTS} slots`);
    this.align = opts.align === "left" ? 0 : opts.align === "right" ? 1 : 0.5;
    const font = `${opts.weight ?? 800} ${size}px ${fontStack(opts.font ?? "display")}`;

    // Atlas: one column of cells, rasterised at the device's resolution (capped).
    const res = Math.min(2, Math.max(1, view.ppu * 1.25));
    const measure = document.createElement("canvas").getContext("2d")!;
    measure.font = font;
    const track = (opts.tracking ?? -0.02) * size;
    const digitW = Math.max(...[..."0123456789"].map((c) => measure.measureText(c).width)) + track;
    const sepW = Math.max(measure.measureText(opts.group || ",").width, measure.measureText(opts.point ?? ".").width) * 0.8 + track;
    this.cellW = digitW;
    this.sepW = sepW;
    const cellH = size * 1.1;
    const canvas = document.createElement("canvas");
    canvas.width = Math.ceil(digitW * res);
    canvas.height = Math.ceil(cellH * res) * CELLS;
    const g = canvas.getContext("2d")!;
    const ch = canvas.height / CELLS;
    g.fillStyle = "#fff";
    g.font = `${opts.weight ?? 800} ${size * res}px ${fontStack(opts.font ?? "display")}`;
    g.textAlign = "center";
    g.textBaseline = "alphabetic";
    const glyphs = [..."01234567890", opts.group || ",", opts.point ?? "."];
    glyphs.forEach((c, i) => g.fillText(c, canvas.width / 2, i * ch + ch * 0.5 + size * res * 0.36));
    const tex = (this.tex = new THREE.CanvasTexture(canvas));
    tex.colorSpace = THREE.NoColorSpace;
    tex.flipY = false;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.anisotropy = 4;

    const n = this.slots.kind.length;
    this.width = this.slots.kind.reduce((s, k) => s + (k === "d" ? digitW : sepW), 0);
    this.height = cellH;
    this.u = {
      tAtlas: { value: tex },
      uX: { value: new Float32Array(MAX_SLOTS) },
      uPos: { value: new Float32Array(MAX_SLOTS) },
      uVel: { value: new Float32Array(MAX_SLOTS) },
      uVis: { value: new Float32Array(MAX_SLOTS) },
      uCell: { value: new THREE.Vector2(digitW, cellH) },
      uColor: { value: display(opts.color ?? "#ffffff") },
      uAlpha: { value: 1 },
    };
    // One quad per slot; separators use a narrower window over the same cell (centred).
    const geo = new THREE.BufferGeometry();
    const pos = new Float32Array(n * 12), uv = new Float32Array(n * 8), slot = new Float32Array(n * 4), idx: number[] = [];
    for (let i = 0; i < n; i++) {
      const narrow = this.slots.kind[i] === "d" ? 1 : sepW / digitW;
      const u0 = 0.5 - narrow / 2, u1 = 0.5 + narrow / 2;
      const xs = [-narrow / 2, narrow / 2, narrow / 2, -narrow / 2], ys = [-0.5, -0.5, 0.5, 0.5];
      for (let c = 0; c < 4; c++) {
        pos.set([xs[c], ys[c], 0], (i * 4 + c) * 3);
        uv.set([c === 0 || c === 3 ? u0 : u1, c < 2 ? 1 : 0], (i * 4 + c) * 2);
        slot[i * 4 + c] = i;
      }
      idx.push(i * 4, i * 4 + 1, i * 4 + 2, i * 4, i * 4 + 2, i * 4 + 3);
    }
    geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    geo.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
    geo.setAttribute("aSlot", new THREE.BufferAttribute(slot, 1));
    geo.setIndex(idx);
    this.mesh = new THREE.Mesh(
      geo,
      new THREE.RawShaderMaterial({
        glslVersion: THREE.GLSL3,
        vertexShader: VERT,
        fragmentShader: FRAG,
        uniforms: this.u,
        transparent: true,
        premultipliedAlpha: true,
        depthTest: false,
        depthWrite: false,
      }),
    );
    this.mesh.frustumCulled = false;
    this.set(0, 0);
  }

  get scale(): number {
    return this._scale;
  }
  set scale(v: number) {
    this._scale = v;
  }
  set alpha(v: number) {
    this.u.uAlpha.value = v;
    this.mesh.visible = v > 0.001;
  }
  get alpha(): number {
    return this.u.uAlpha.value as number;
  }
  setColor(hex: string): void {
    display(hex, this.u.uColor.value as THREE.Vector3);
  }

  /** Width (design px, before scale) of the digits currently visible. */
  visibleWidth = 0;

  /**
   * Show `value`, moving at `speed` (value units per second; drives blur and roll windows).
   * Call `place()` after to position it (x, y = the anchor edge's x and the vertical centre).
   */
  set(value: number, speed: number): this {
    const scale = 10 ** this.decimals;
    const V = Math.max(0, value) * scale;
    const vs = Math.abs(speed) * scale;
    const { kind, power } = this.slots;
    const X = this.u.uX.value as Float32Array, P = this.u.uPos.value as Float32Array;
    const Vel = this.u.uVel.value as Float32Array, Vis = this.u.uVis.value as Float32Array;
    let hidden = 0;
    for (let i = 0; i < kind.length; i++) {
      const pw = power[i];
      const unit = 10 ** pw;
      // Leading digits (and their separators) fade in just before the number reaches them.
      const lead = pw > this.decimals && kind[i] !== "p" ? smooth((V - unit * 0.92) / (unit * 0.08)) : 1;
      Vis[i] = lead;
      if (kind[i] === "d") {
        P[i] = drum(V, pw, vs);
        // Speed in cells per frame at 60 Hz for the lowest digits; crisp once it slows.
        Vel[i] = pw === 0 ? vs / 60 : 0;
        hidden += (1 - lead) * this.cellW;
      } else {
        P[i] = kind[i] === "g" ? -12 : -13;
        Vel[i] = 0;
        hidden += (1 - lead) * this.sepW;
      }
    }
    this.visibleWidth = this.width - hidden;
    let x = -hidden;
    for (let i = 0; i < kind.length; i++) {
      const w = kind[i] === "d" ? this.cellW : this.sepW;
      X[i] = x + w / 2;
      x += w;
    }
    return this;
  }

  /** Position: (x, y) is the left / centre / right edge (per `align`) and the vertical centre. */
  place(x: number, y: number): this {
    this.x = x;
    this.y = y;
    const s = this._scale;
    this.mesh.position.set(x - this.visibleWidth * this.align * s, y, 0);
    this.mesh.scale.set(s, s, 1);
    return this;
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
    this.tex.dispose();
  }
}

const smooth = (x: number) => {
  const t = Math.min(1, Math.max(0, x));
  return t * t * (3 - 2 * t);
};
