// Batches of glowing segments in design space (overlay, y down), one instanced quad each, refilled
// every frame without allocation: `begin()`, `add(...)` per segment, `end()`.
//   Streaks: a comet: bright soft head at (x1, y1), tail fading back to (x0, y0).
//   Links:   a thin anti-aliased line with a pulse travelling from (x0, y0) to (x1, y1).
import * as THREE from "three";

const VERT = /* glsl */ `precision highp float;
in vec3 position;
in vec4 aSeg;
in vec4 aCol;
in float aW;
uniform mat4 modelViewMatrix, projectionMatrix;
out vec2 vL;
out float vLen, vW, vSeed;
out vec4 vCol;
void main() {
  vec2 a = aSeg.xy, b = aSeg.zw;
  vec2 d = b - a;
  float len = max(length(d), 1e-3);
  vec2 t = d / len, n = vec2(-t.y, t.x);
  float pad = aW * 1.5 + 2.;
  float along = mix(-pad, len + pad, position.x + .5);
  float across = position.y * 2. * pad;
  vL = vec2(along, across);
  vLen = len;
  vW = aW;
  vCol = aCol;
  vSeed = float(gl_InstanceID);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(a + t * along + n * across, 0., 1.);
}`;

const STREAK = /* glsl */ `precision highp float;
in vec2 vL;
in float vLen, vW, vSeed;
in vec4 vCol;
out vec4 o;
void main() {
  float u = clamp(vL.x / vLen, 0., 1.);
  float dx = max(max(-vL.x, vL.x - vLen), 0.);
  float r = length(vec2(dx, vL.y));
  // Width tapers toward the tail; the head is a soft disc with a hot core.
  float w = vW * (.25 + .75 * u);
  float tail = exp(-pow(abs(vL.y) / max(w * .5, .5), 2.)) * u * u * step(0., vL.x) * step(vL.x, vLen);
  float hd = length(vL - vec2(vLen, 0.));
  float head = exp(-pow(hd / (vW * .9), 2.)) * 1.2 + exp(-hd / (vW * 2.5)) * .35;
  float i = (tail * .7 + head) * vCol.a;
  o = vec4(vCol.rgb * i + vec3(i * i * .25), 0.);
}`;

const LINK = /* glsl */ `precision highp float;
uniform float uTime;
in vec2 vL;
in float vLen, vW, vSeed;
in vec4 vCol;
out vec4 o;
void main() {
  float dx = max(max(-vL.x, vL.x - vLen), 0.);
  float d = length(vec2(dx, vL.y)) - vW * .5;
  float px = max(fwidth(d), 1e-3);
  float line = 1. - smoothstep(-px, px, d);
  float u = clamp(vL.x / vLen, 0., 1.);
  float glow = exp(-max(d, 0.) / (vW * 2.)) * .25;
  float head = fract(uTime * .45 + vSeed * .618);
  float pulse = exp(-pow((u - head) * vLen / (vW * 7.), 2.)) * smoothstep(0., .1, u) * smoothstep(1., .9, u);
  float i = (line * (.45 + .55 * u) + glow + pulse * 1.4 * (line + glow * 2.)) * vCol.a;
  o = vec4(vCol.rgb * i, 0.);
}`;

class SegmentBatch {
  readonly mesh: THREE.Mesh;
  protected seg: Float32Array;
  protected col: Float32Array;
  protected w: Float32Array;
  protected n = 0;
  private geo: THREE.InstancedBufferGeometry;
  private attrs: THREE.InstancedBufferAttribute[];
  readonly u: Record<string, THREE.IUniform> = { uTime: { value: 0 } };

  constructor(readonly cap: number, frag: string) {
    const base = new THREE.PlaneGeometry(1, 1);
    const g = (this.geo = new THREE.InstancedBufferGeometry());
    g.index = base.index;
    g.setAttribute("position", base.getAttribute("position"));
    this.seg = new Float32Array(cap * 4);
    this.col = new Float32Array(cap * 4);
    this.w = new Float32Array(cap);
    this.attrs = [
      new THREE.InstancedBufferAttribute(this.seg, 4),
      new THREE.InstancedBufferAttribute(this.col, 4),
      new THREE.InstancedBufferAttribute(this.w, 1),
    ];
    for (const a of this.attrs) a.setUsage(THREE.DynamicDrawUsage);
    g.setAttribute("aSeg", this.attrs[0]);
    g.setAttribute("aCol", this.attrs[1]);
    g.setAttribute("aW", this.attrs[2]);
    g.instanceCount = 0;
    this.mesh = new THREE.Mesh(
      g,
      new THREE.RawShaderMaterial({
        glslVersion: THREE.GLSL3,
        vertexShader: VERT,
        fragmentShader: frag,
        uniforms: this.u,
        transparent: true,
        premultipliedAlpha: true,
        blending: THREE.AdditiveBlending,
        depthTest: false,
        depthWrite: false,
      }),
    );
    this.mesh.frustumCulled = false;
  }

  begin(time = 0): this {
    this.n = 0;
    this.u.uTime.value = time;
    return this;
  }

  /** Colour in display RGB (0..1), `a` its intensity, `w` width in design px. */
  add(x0: number, y0: number, x1: number, y1: number, r: number, g: number, b: number, a: number, w: number): this {
    if (this.n >= this.cap || a <= 0.002) return this;
    const i = this.n++;
    this.seg[i * 4] = x0;
    this.seg[i * 4 + 1] = y0;
    this.seg[i * 4 + 2] = x1;
    this.seg[i * 4 + 3] = y1;
    this.col[i * 4] = r;
    this.col[i * 4 + 1] = g;
    this.col[i * 4 + 2] = b;
    this.col[i * 4 + 3] = a;
    this.w[i] = w;
    return this;
  }

  end(): this {
    this.geo.instanceCount = this.n;
    for (const a of this.attrs) {
      a.clearUpdateRanges();
      a.addUpdateRange(0, this.n * a.itemSize);
      a.needsUpdate = true;
    }
    this.mesh.visible = this.n > 0;
    return this;
  }

  get count(): number {
    return this.n;
  }

  dispose(): void {
    this.geo.dispose();
    (this.mesh.material as THREE.Material).dispose();
  }
}

/** Comets of work: additive streaks with a soft head, coloured per agent. */
export class Streaks extends SegmentBatch {
  constructor(cap = 1024) {
    super(cap, STREAK);
  }
}

/** Connector lines with a travelling pulse: who is working on what, hand-offs. */
export class Links extends SegmentBatch {
  constructor(cap = 64) {
    super(cap, LINK);
  }
}
