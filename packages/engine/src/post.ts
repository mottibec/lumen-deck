// Bloom (soft threshold → dual-filter mip chain at half resolution), exposure, tone map, grade,
// vignette, grain, chromatic aberration, fade. Linear HDR in, display-referred sRGB out.
import * as THREE from "three";
import type { Pass, PostOptions } from "./types";
import type { GfxImpl } from "./gfx";
import { GLSL } from "./glsl";

const LEVELS = 6;

const PREFILTER = /* glsl */ `
uniform sampler2D tSrc;
uniform vec2 uTexel;
uniform float uThreshold;
vec3 soft(vec3 c) {
  float br = max(c.r, max(c.g, c.b));
  float knee = uThreshold * .5 + 1e-4;
  float s = clamp(br - uThreshold + knee, 0., 2. * knee);
  s = s * s / (4. * knee);
  return c * max(s, br - uThreshold) / max(br, 1e-4);
}
void main() {
  vec2 d = uTexel;
  vec3 a = min(texture(tSrc, vUv + vec2(-d.x, -d.y)).rgb, 64.), b = min(texture(tSrc, vUv + vec2(d.x, -d.y)).rgb, 64.);
  vec3 c = min(texture(tSrc, vUv + vec2(-d.x, d.y)).rgb, 64.), e = min(texture(tSrc, vUv + vec2(d.x, d.y)).rgb, 64.);
  // Luma-weighted average keeps single hot pixels from flickering into big blobs.
  vec4 w = 1. / (1. + vec4(dot(a, vec3(.3, .6, .1)), dot(b, vec3(.3, .6, .1)), dot(c, vec3(.3, .6, .1)), dot(e, vec3(.3, .6, .1))));
  vec3 avg = (a * w.x + b * w.y + c * w.z + e * w.w) / (w.x + w.y + w.z + w.w);
  o = vec4(soft(avg), 1.);
}`;

const DOWN = /* glsl */ `
uniform sampler2D tSrc;
uniform vec2 uTexel;
void main() {
  vec2 d = uTexel;
  vec3 s = texture(tSrc, vUv).rgb * 4.;
  s += texture(tSrc, vUv - d).rgb + texture(tSrc, vUv + d).rgb;
  s += texture(tSrc, vUv + vec2(d.x, -d.y)).rgb + texture(tSrc, vUv - vec2(d.x, -d.y)).rgb;
  o = vec4(s / 8., 1.);
}`;

const UP = /* glsl */ `
uniform sampler2D tCoarse;
uniform sampler2D tFine;
uniform vec2 uTexel;
uniform float uWeight;
void main() {
  vec2 h = uTexel * .5;
  vec3 s = texture(tCoarse, vUv + vec2(-2. * h.x, 0)).rgb + texture(tCoarse, vUv + vec2(2. * h.x, 0)).rgb;
  s += texture(tCoarse, vUv + vec2(0, -2. * h.y)).rgb + texture(tCoarse, vUv + vec2(0, 2. * h.y)).rgb;
  s += 2. * (texture(tCoarse, vUv + h).rgb + texture(tCoarse, vUv - h).rgb + texture(tCoarse, vUv + vec2(h.x, -h.y)).rgb + texture(tCoarse, vUv + vec2(-h.x, h.y)).rgb);
  o = vec4(texture(tFine, vUv).rgb + uWeight * s / 12., 1.);
}`;

const COMPOSITE = /* glsl */ `
uniform sampler2D tSrc;
uniform sampler2D tBloom;
uniform float uExposure, uBloom, uContrast, uSaturation, uVignette, uGrain, uCa, uFade;
uniform int uTone;
uniform vec3 uLift, uGain, uFadeColor;
${GLSL.color}
float hash(vec2 p) { vec3 p3 = fract(p.xyx * .1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
// AgX after Troy Sobotka's design, with the common minimal sigmoid fit.
vec3 agx(vec3 c) {
  const mat3 inset = mat3(.842479062253094, .0423282422610123, .0423756549057051, .0784335999999992, .878468636469772, .0784336, .0792237451477643, .0791661274605434, .879142973793104);
  const mat3 outset = mat3(1.19687900512017, -.0528968517574562, -.0529716355144438, -.0980208811401368, 1.15190312990417, -.0980434501171241, -.0990297440797205, -.0989611768448433, 1.15107367264116);
  const float lo = -12.47393, hi = 4.026069;
  c = inset * max(c, 0.);
  c = clamp((log2(max(c, 1e-10)) - lo) / (hi - lo), 0., 1.);
  vec3 x2 = c * c, x4 = x2 * x2;
  c = 15.5 * x4 * x2 - 40.14 * x4 * c + 31.96 * x4 - 6.868 * x2 * c + .4298 * x2 + .1191 * c - .00232;
  return pow(max(outset * c, 0.), vec3(2.2));
}
vec3 aces(vec3 c) {
  const mat3 i = mat3(.59719, .07600, .02840, .35458, .90834, .13383, .04823, .01566, .83777);
  const mat3 f = mat3(1.60475, -.10208, -.00327, -.53108, 1.10813, -.07276, -.07367, -.00605, 1.07602);
  c = i * (c / .6);
  c = (c * (c + .0245786) - .000090537) / (c * (.983729 * c + .4329510) + .238081);
  return f * c;
}
void main() {
  vec3 c;
  if (uCa > 0.) {
    vec2 d = (vUv - .5) * uCa * .012;
    c = vec3(texture(tSrc, vUv + d).r, texture(tSrc, vUv).g, texture(tSrc, vUv - d).b);
  } else c = texture(tSrc, vUv).rgb;
  if (uBloom > 0.) c += texture(tBloom, vUv).rgb * uBloom;
  c *= uExposure;
  c = uTone == 0 ? agx(c) : uTone == 1 ? aces(c) : c;
  c = lin2srgb(clamp(c, 0., 1.));
  c = (c - .5) * uContrast + .5;
  c = mix(vec3(luma(c)), c, uSaturation);
  c = uGain * (c + uLift * (1. - c));
  vec2 q = (vUv - .5) * vec2(uRes.x / uRes.y, 1.);
  c *= 1. - uVignette * smoothstep(.15, 1.1, dot(q, q) * 1.4);
  vec2 g = gl_FragCoord.xy + fract(uTime * 7.31) * vec2(97.3, 61.7);
  float n = hash(g) + hash(g + 19.19) - 1.;
  c += n * (uGrain * (1. - abs(luma(c) * 2. - 1.) * .6) + 1. / 255.);
  c = mix(c, uFadeColor, uFade);
  o = vec4(clamp(c, 0., 1.), 1.);
}`;

export interface PostChain {
  render(src: THREE.WebGLRenderTarget, out: THREE.WebGLRenderTarget, opts: PostOptions): void;
}

export function createPost(gfx: GfxImpl): PostChain {
  const down: THREE.WebGLRenderTarget[] = [];
  const up: THREE.WebGLRenderTarget[] = [];
  for (let i = 0; i < LEVELS; i++) {
    down.push(gfx.target({ scale: 0.5 / 2 ** i }));
    if (i < LEVELS - 1) up.push(gfx.target({ scale: 0.5 / 2 ** i }));
  }
  const texel = () => ({ value: new THREE.Vector2() });
  const pre = gfx.pass(PREFILTER, { tSrc: null, uTexel: texel(), uThreshold: 1 }, { name: "engine/bloom-prefilter" });
  const dn = gfx.pass(DOWN, { tSrc: null, uTexel: texel() }, { name: "engine/bloom-down" });
  const upP = gfx.pass(UP, { tCoarse: null, tFine: null, uTexel: texel(), uWeight: 1 }, { name: "engine/bloom-up" });
  const comp: Pass = gfx.pass(
    COMPOSITE,
    {
      tSrc: null, tBloom: null, uExposure: 1, uBloom: 0, uContrast: 1, uSaturation: 1, uVignette: 0, uGrain: 0, uCa: 0, uFade: 0, uTone: 0,
      uLift: { value: new THREE.Vector3() }, uGain: { value: new THREE.Vector3(1, 1, 1) }, uFadeColor: { value: new THREE.Vector3() },
    },
    { name: "engine/post" },
  );
  const tex = (rt: THREE.WebGLRenderTarget, u: THREE.IUniform) => (u.value as THREE.Vector2).set(1 / rt.width, 1 / rt.height);
  const set3 = (u: THREE.IUniform, v: readonly number[] | undefined, d: number) => (u.value as THREE.Vector3).set(v?.[0] ?? d, v?.[1] ?? d, v?.[2] ?? d);
  const TONES = { agx: 0, aces: 1, none: 2 } as const;

  return {
    render(src, out, o) {
      const bloom = o.bloom ?? 0.3;
      if (bloom > 0) {
        tex(src, pre.u.uTexel);
        pre.u.tSrc.value = src.texture;
        pre.u.uThreshold.value = o.threshold ?? 1;
        pre.render(down[0]);
        for (let i = 1; i < LEVELS; i++) {
          tex(down[i - 1], dn.u.uTexel);
          dn.u.tSrc.value = down[i - 1].texture;
          dn.render(down[i]);
        }
        const w = 0.25 + 0.55 * Math.min(1, Math.max(0, o.radius ?? 0.6));
        upP.u.uWeight.value = w;
        let coarse = down[LEVELS - 1];
        for (let i = LEVELS - 2; i >= 0; i--) {
          tex(coarse, upP.u.uTexel);
          upP.u.tCoarse.value = coarse.texture;
          upP.u.tFine.value = down[i].texture;
          upP.render(up[i]);
          coarse = up[i];
        }
        let norm = 0;
        for (let i = 0; i < LEVELS; i++) norm += w ** i;
        comp.u.uBloom.value = bloom / norm;
        comp.u.tBloom.value = up[0].texture;
      } else comp.u.uBloom.value = 0;
      const u = comp.u;
      u.tSrc.value = src.texture;
      u.uExposure.value = o.exposure ?? 1;
      u.uContrast.value = o.contrast ?? 1;
      u.uSaturation.value = o.saturation ?? 1;
      u.uVignette.value = o.vignette ?? 0.2;
      u.uGrain.value = o.grain ?? 0.02;
      u.uCa.value = o.ca ?? 0;
      u.uFade.value = o.fade ?? 0;
      u.uTone.value = TONES[o.tone ?? "agx"];
      set3(u.uLift, o.lift, 0);
      set3(u.uGain, o.gain, 1);
      set3(u.uFadeColor, o.fadeColor, 0);
      const t = gfx.time;
      if (o.time !== undefined) gfx.time = o.time;
      comp.render(out);
      gfx.time = t;
    },
  };
}
