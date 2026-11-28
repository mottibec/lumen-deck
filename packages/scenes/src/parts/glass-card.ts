// A glass panel in design space (overlay, y down): rounded-rect SDF, dark translucent fill with a
// lit top edge, a soft drop shadow, an accent rim and bar on the reading side, and an optional
// "done" badge (disc + tick drawn stroke by stroke) on the far corner. Text goes on top from the
// engine's text blocks.
import * as THREE from "three";
import { display, overlayMaterial } from "../util";

export interface GlassCardOptions {
  accent?: string;
  /** Badge colour (default a calm green). */
  done?: string;
  /** Corner radius, design px. */
  radius?: number;
  /** Right-to-left: the bar goes on the right, the badge on the left. */
  rtl?: boolean;
  /** Bar width, design px (0 = none). */
  bar?: number;
  /** Fill opacity 0..1. */
  opacity?: number;
}

const FRAG = /* glsl */ `
uniform vec2 uSize;
uniform vec3 uAccent, uDoneCol;
uniform float uAlpha, uR, uBar, uRtl, uDone, uGlow, uOpacity, uM;
in vec2 vUv;
out vec4 o;
float sdRR(vec2 p, vec2 b, float r) { vec2 q = abs(p) - b + r; return length(max(q, 0.)) + min(max(q.x, q.y), 0.) - r; }
float sdSeg(vec2 p, vec2 a, vec2 b) { vec2 pa = p - a, ba = b - a; return length(pa - ba * clamp(dot(pa, ba) / dot(ba, ba), 0., 1.)); }
void main() {
  // Design px from the card's centre; y down (uv.y = 0 is the top edge on screen).
  vec2 full = uSize + 2. * uM;
  vec2 p = (vUv - .5) * full;
  p.y = -p.y;
  float d = sdRR(p, uSize * .5, uR);
  float px = max(fwidth(d), 1e-3);
  float inside = 1. - smoothstep(-px, px, d);
  // Soft shadow below the card.
  float sh = sdRR(p - vec2(0., 14.), uSize * .5, uR);
  float shadow = (1. - smoothstep(-20., 34., sh)) * .5 * (1. - inside);
  float top = clamp(.5 - p.y / uSize.y, 0., 1.);
  vec3 fill = mix(vec3(.035, .04, .06), vec3(.085, .095, .13), top);
  fill += uAccent * .04;
  // A lit top edge and a thin accent rim.
  float rimD = abs(d + .75);
  float rim = 1. - smoothstep(.4 * px, 1.3 + px, rimD);
  float lit = rim * smoothstep(0., -uSize.y * .5, p.y) * .7;
  vec3 col = fill + vec3(.55, .6, .7) * lit + uAccent * rim * (.35 + .65 * uGlow);
  // Accent bar on the reading side, clipped by the card's shape.
  float side = mix(p.x + uSize.x * .5, uSize.x * .5 - p.x, uRtl);
  float bar = (1. - smoothstep(uBar - px, uBar + px, side)) * inside * step(.5, uBar);
  col = mix(col, uAccent * 1.05, bar);
  float a = inside * uOpacity;
  a = max(a, max(rim * inside, bar));
  // Done badge on the far top corner: a disc that pops (slight overshoot) and a tick drawn in.
  if (uDone > 0.) {
    float s = clamp(uDone * 1.6, 0., 1.);
    float pop = 1. + .18 * sin(s * 3.14159) * (1. - s);
    vec2 bc = vec2(mix(uSize.x * .5 - 34., -uSize.x * .5 + 34., uRtl), uSize.y * .5 - 34.);
    vec2 q = (p - bc) / (pop * smoothstep(0., .6, s) + 1e-3);
    float disc = 1. - smoothstep(-px, px, length(q) - 17.);
    float ring = (1. - smoothstep(0., 2. + px, abs(length(p - bc) - 17. - 22. * s))) * (1. - s) * step(.01, s);
    float t = clamp((uDone - .3) / .6, 0., 1.);
    vec2 a0 = vec2(-7., .5), a1 = vec2(-2., -5.), a2 = vec2(8., 6.);
    float l1 = clamp(t * 2.2, 0., 1.), l2 = clamp(t * 2.2 - 1., 0., 1.);
    float tick = min(sdSeg(q, a0, mix(a0, a1, l1)), l2 > 0. ? sdSeg(q, a1, mix(a1, a2, l2)) : 1e3);
    float ink = (1. - smoothstep(2. - px, 2. + px, tick)) * step(.001, t);
    col = mix(col, uDoneCol, disc);
    col = mix(col, vec3(1.), ink * disc);
    col += uDoneCol * ring * .8;
    a = max(a, max(disc, ring * .8));
  }
  o = vec4(col * a, a) * uAlpha + vec4(0., 0., 0., shadow * uAlpha * uOpacity);
}`;

/** Margin around the card for its shadow and badge ring, design px. */
const M = 48;

export class GlassCard {
  readonly mesh: THREE.Mesh;
  readonly u: Record<string, THREE.IUniform>;
  /** Top-left corner and size, design px (read after `place`). */
  readonly rect = { x: 0, y: 0, w: 0, h: 0 };

  constructor(opts: GlassCardOptions = {}) {
    this.u = {
      uSize: { value: new THREE.Vector2(100, 60) },
      uAccent: { value: display(opts.accent ?? "#7aa2ff") },
      uDoneCol: { value: display(opts.done ?? "#34c77b") },
      uAlpha: { value: 1 },
      uR: { value: opts.radius ?? 22 },
      uBar: { value: opts.bar ?? 6 },
      uRtl: { value: opts.rtl ? 1 : 0 },
      uDone: { value: 0 },
      uGlow: { value: 0 },
      uOpacity: { value: opts.opacity ?? 0.82 },
      uM: { value: M },
    };
    this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), overlayMaterial(FRAG, this.u));
    this.mesh.frustumCulled = false;
  }

  setAccent(hex: string): this {
    display(hex, this.u.uAccent.value as THREE.Vector3);
    return this;
  }

  /** Place by top-left corner (x, y) and size, design px. `done` 0..1 animates the badge. */
  place(x: number, y: number, w: number, h: number, alpha = 1, done = 0, glow = 0): this {
    const r = this.rect;
    r.x = x;
    r.y = y;
    r.w = w;
    r.h = h;
    this.mesh.position.set(x + w / 2, y + h / 2, 0);
    this.mesh.scale.set(w + 2 * M, h + 2 * M, 1);
    (this.u.uSize.value as THREE.Vector2).set(w, h);
    this.u.uAlpha.value = alpha;
    this.u.uDone.value = done;
    this.u.uGlow.value = glow;
    this.mesh.visible = alpha > 0.001;
    return this;
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
  }
}
