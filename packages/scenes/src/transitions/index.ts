// Transitions: each is exactly the outgoing frame at p = 0 and the incoming one at p = 1.
//   cloudDive: match cut; the focus object is kept, the world dissolves around it from the far
//              corners inward along a soft, cloudy, faintly glowing front.
//   lightLeak: linked; a warm anamorphic leak sweeps across and the scenes cross under its peak.
//   inkWipe:   ink blooms from a few points, with a dark fringe at its edge, revealing B.
//   glitchCut: a short digital cut: slices, block swaps and colour split, then B.
import { GLSL, type Pass, type Transition, type TransitionArgs } from "@lumen-deck/engine";
import type { CatalogMeta } from "../meta";

const HEAD = `uniform sampler2D tA;\nuniform sampler2D tB;\nuniform float uP;\n${GLSL.noise}\n${GLSL.sdf}\n`;

function bind(pass: Pass, { A, B, p, out }: TransitionArgs) {
  pass.u.tA.value = A.texture;
  pass.u.tB.value = B.texture;
  pass.u.uP.value = p;
  pass.render(out);
}

function simple(name: string, dur: number, body: string, linked = false, extra: Record<string, unknown> = {}): Transition {
  return {
    dur,
    linked,
    create(ctx) {
      const pass = ctx.gfx.pass(HEAD + body, { tA: null, tB: null, uP: 0, ...extra }, { name: `scenes/transition-${name}` });
      return { render: (args) => bind(pass, args), dispose: () => pass.dispose() };
    },
  };
}

const DIVE = /* glsl */ `
uniform vec2 uC;
uniform float uHalf, uRadius;
void main() {
  vec3 a = texture(tA, vUv).rgb, b = texture(tB, vUv).rgb;
  vec2 asp = vec2(uRes.x / uRes.y, 1.);
  vec2 q = (vUv - uC) * asp;
  float w;
  float rim = 0.;
  if (uHalf > 0.) {
    float d = sdRoundRect(q, vec2(uHalf), min(uRadius, uHalf));
    float far = sdRoundRect(max(uC, 1. - uC) * asp, vec2(uHalf), min(uRadius, uHalf));
    float dn = max(d, 0.) / max(far, 1e-3) + (fbm(vUv * asp * 5. + uP * .6) - .5) * .22;
    float front = 1.18 - 1.36 * smoothstep(0., .9, uP);
    w = d > 0. ? smoothstep(front - .12, front + .12, dn) : 0.;
    rim = exp(-pow((dn - front) / .05, 2.)) * step(0., d) * sin(3.14159 * uP);
    w = max(w, smoothstep(.88, 1., uP));
  } else w = smoothstep(0., 1., uP);
  o = vec4(mix(a, b, w) + vec3(1., .97, .92) * rim * .18, 1.);
}`;

/**
 * Match cut into the incoming scene's adopted object (`focus()` → `adoptFocus()`); the kept
 * rounded rectangle stays the outgoing pixels while everything else dissolves corners-inward.
 * Falls back to a cloudy dissolve when either side lacks the hooks.
 */
export const cloudDive: Transition = {
  dur: 1.8,
  create(ctx) {
    const pass = ctx.gfx.pass(HEAD + DIVE, { tA: null, tB: null, uP: 0, uC: { value: [0.5, 0.5] }, uHalf: 0, uRadius: 0 }, { name: "scenes/transition-cloud-dive" });
    return {
      start({ a, b, A }) {
        pass.u.uHalf.value = 0;
        if (!a.focus || !b.adoptFocus) return;
        const c = a.focus();
        const keep = b.adoptFocus(A.texture, c, a.focusSize?.() ?? 0.2);
        pass.u.uC.value = [c[0], c[1]];
        pass.u.uHalf.value = keep.half;
        pass.u.uRadius.value = keep.radius;
      },
      render: (args) => bind(pass, args),
      dispose: () => pass.dispose(),
    };
  },
};

export const lightLeak: Transition = simple(
  "light-leak",
  1.6,
  /* glsl */ `
void main() {
  vec2 asp = vec2(uRes.x / uRes.y, 1.);
  float p = uP;
  float peak = sin(3.14159 * p);
  // Leaks drift across with the transition; slightly squashed, warm, with a magenta edge.
  vec2 c1 = vec2(-.3 + 1.6 * p, .62), c2 = vec2(1.25 - 1.4 * p, .3);
  float l1 = exp(-pow(length((vUv - c1) * asp * vec2(.55, 1.5)), 2.) * 4.);
  float l2 = exp(-pow(length((vUv - c2) * asp * vec2(.7, 1.2)), 2.) * 6.);
  float streak = exp(-pow((vUv.y - .62) * 14., 2.)) * exp(-pow((vUv.x - c1.x) * 1.2, 2.));
  float grainy = .85 + .3 * fbm(vUv * asp * 3. + p);
  vec3 leak = (vec3(1.6, .75, .3) * l1 + vec3(1.1, .35, .55) * l2 + vec3(1.6, 1.2, .8) * streak * .6) * grainy;
  float m = smoothstep(.3, .7, p);
  vec3 col = mix(texture(tA, vUv).rgb, texture(tB, vUv).rgb, m);
  col = 1. - (1. - col) * (1. - clamp(leak * peak * .55, 0., 1.));
  o = vec4(col, 1.);
}`,
  true,
);

export const inkWipe: Transition = simple(
  "ink-wipe",
  1.4,
  /* glsl */ `
void main() {
  vec2 asp = vec2(uRes.x / uRes.y, 1.);
  vec2 p = vUv * asp;
  float e = uP * uP * (3. - 2. * uP);
  float warp = (fbm(p * 3.2 + 1.7) - .5) * .32 + (fbm(p * 11. + 4.) - .5) * .08;
  float d = min(min(length(p - vec2(.35, .3) * asp), length(p - vec2(.78, .7) * asp) + .1), length(p - vec2(.15, .85) * asp) + .2);
  float r = e * 1.75 - .2;
  float s = d + warp - r;
  float m = 1. - smoothstep(-.012, .012, s);
  float fringe = exp(-pow(s / .03, 2.)) * step(.001, uP) * step(uP, .999);
  vec3 col = mix(texture(tA, vUv).rgb, texture(tB, vUv).rgb, m);
  col *= 1. - .75 * fringe;
  o = vec4(col, 1.);
}`,
);

export const glitchCut: Transition = simple(
  "glitch-cut",
  0.55,
  /* glsl */ `
void main() {
  float p = uP, k = sin(3.14159 * p);
  float tk = floor(p * 14.);
  vec2 uv = vUv;
  float row = floor(uv.y * 28.);
  float shift = (hash12(vec2(row, tk)) - .5) * .18 * k * step(.55, hash12(vec2(row * 1.7, tk + 3.)));
  uv.x = fract(uv.x + shift);
  vec2 blk = floor(vUv * vec2(16., 9.));
  float pick = step(hash12(blk + tk * 7.1), p * 1.15 - .05);
  float ca = .012 * k;
  vec3 a = vec3(texture(tA, uv + vec2(ca, 0.)).r, texture(tA, uv).g, texture(tA, uv - vec2(ca, 0.)).b);
  vec3 b = vec3(texture(tB, uv - vec2(ca, 0.)).r, texture(tB, uv).g, texture(tB, uv + vec2(ca, 0.)).b);
  vec3 col = mix(a, b, pick);
  col *= 1. - .25 * k * step(.5, fract(vUv.y * uRes.y * .25));
  col += vec3(.3, .9, 1.) * k * .15 * step(.97, hash12(vec2(row, tk + 9.)));
  o = vec4(mix(col, texture(tB, vUv).rgb, smoothstep(.85, 1., p)) * (1. - step(p, 0.)) + texture(tA, vUv).rgb * step(p, 0.), 1.);
}`,
);

export const transitions: Record<string, Transition> = { cloudDive, lightLeak, inkWipe, glitchCut };

const T = (id: string, title: string, description: string, duration: number, tags: string[], linked = false): CatalogMeta => ({ kind: "transition", id, title, description, tags: ["transition", ...tags], options: {}, duration, linked });

export const metas: CatalogMeta[] = [
  T("cloudDive", "Cloud dive", "Match cut: the focus object is kept while the world dissolves around it, corners inward.", 1.8, ["match-cut", "focus"]),
  T("lightLeak", "Light leak", "A warm anamorphic leak sweeps across; both scenes keep playing.", 1.6, ["warm", "film", "linked"], true),
  T("inkWipe", "Ink wipe", "Ink blooms from a few points with a dark fringe, revealing the next scene.", 1.4, ["organic", "wipe"]),
  T("glitchCut", "Glitch cut", "A short digital cut: slices, block swaps and colour split.", 0.55, ["digital", "fast", "energy"]),
];
