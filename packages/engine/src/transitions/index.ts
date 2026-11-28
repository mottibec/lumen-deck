import type { Ctx, Pass, Transition, TransitionArgs } from "../types";
import { GLSL } from "../glsl";

type Instance = ReturnType<Transition["create"]>;

function mixPass(ctx: Ctx, name: string, body: string, extra: Record<string, unknown> = {}): Pass {
  return ctx.gfx.pass(
    `uniform sampler2D tA;\nuniform sampler2D tB;\nuniform float uP;\n${GLSL.noise}\n${GLSL.sdf}\n${body}`,
    { tA: null, tB: null, uP: 0, ...extra },
    { name: `engine/transition-${name}` },
  );
}

function simple(name: string, dur: number, body: string): Transition {
  return {
    dur,
    create(ctx) {
      const pass = mixPass(ctx, name, body);
      return {
        render({ A, B, p, out }) {
          pass.u.tA.value = A.texture;
          pass.u.tB.value = B.texture;
          pass.u.uP.value = p;
          pass.render(out);
        },
        dispose: () => pass.dispose(),
      };
    },
  };
}

export const fade = simple(
  "fade",
  0.8,
  `void main() { float p = smoothstep(0., 1., uP); o = mix(texture(tA, vUv), texture(tB, vUv), p); }`,
);

export const dissolve = simple(
  "dissolve",
  1.1,
  `void main() {
  float n = fbm(vUv * vec2(uRes.x / uRes.y, 1.) * 3.2 + 4.1);
  float t = uP * 1.4 - .2;
  float m = smoothstep(n - .1, n + .1, t);
  o = mix(texture(tA, vUv), texture(tB, vUv), m);
}`,
);

export const wipe = simple(
  "wipe",
  1,
  `void main() {
  const float soft = .07;
  float x = vUv.x + (vnoise(vec2(vUv.y * 5., 3.7)) - .5) * .05;
  float p = uP * uP * (3. - 2. * uP);
  float t = p * (1. + 2. * soft + .06) - soft - .03;
  float m = 1. - smoothstep(t - soft, t + soft, x);
  o = mix(texture(tA, vUv), texture(tB, vUv), m);
}`,
);

export const zoom = simple(
  "zoom",
  1,
  `vec3 radial(sampler2D t, float z, float blur) {
  vec2 c = vec2(.5), uv = c + (vUv - c) / z, d = (uv - c) * blur * .18 / 16.;
  float j = hash12(gl_FragCoord.xy);
  vec3 s = vec3(0);
  for (int i = 0; i < 16; i++) s += texture(t, uv - d * (float(i) + j)).rgb;
  return s / 16.;
}
void main() {
  float e = uP;
  vec3 a = radial(tA, 1. + 1.6 * e * e, smoothstep(0., .6, e));
  vec3 b = radial(tB, 1. + .7 * (1. - e) * (1. - e), smoothstep(1., .4, e));
  o = vec4(mix(a, b, smoothstep(.35, .65, e)), 1.);
}`,
);

const MATCH = `uniform vec2 uC;
uniform float uHalf, uRadius;
void main() {
  vec2 asp = vec2(uRes.x / uRes.y, 1.);
  vec2 q = (vUv - uC) * asp;
  float sd = sdRoundRect(q, vec2(uHalf), min(uRadius, uHalf));
  float keep = 1. - smoothstep(-.006, .006, sd);
  // Dissolve front starts at the farthest corner and closes in on the kept object.
  vec2 far = max(abs(vec2(0) - uC), abs(vec2(1) - uC)) * asp;
  float r = length(q) / length(far) + vnoise(vUv * asp * 9.) * .08;
  float f = 1.2 - 1.4 * uP;
  float outside = smoothstep(f - .1, f + .1, r);
  float inside = smoothstep(.55, 1., uP);
  o = mix(texture(tA, vUv), texture(tB, vUv), mix(outside, inside, keep));
}`;

/**
 * Match cut: the outgoing scene's `focus()` object is handed to the incoming scene's
 * `adoptFocus()`, which places its own version on top; everything else dissolves from the
 * corners inward. Falls back to `dissolve` when either side lacks the methods.
 */
export const match: Transition = {
  dur: 1.4,
  create(ctx) {
    const pass = mixPass(ctx, "match", MATCH, { uC: { value: [0.5, 0.5] }, uHalf: 0.1, uRadius: 0.02 });
    const fallback = dissolve.create(ctx);
    let usable = false;
    return {
      start(args: TransitionArgs) {
        const { a, b, A } = args;
        usable = !!(a.focus && b.adoptFocus);
        if (!usable) return;
        const c = a.focus!();
        const h = a.focusSize?.() ?? 0.2;
        const keep = b.adoptFocus!(A.texture, c, h);
        pass.u.uC.value = [c[0], c[1]];
        pass.u.uHalf.value = keep.half;
        pass.u.uRadius.value = keep.radius;
      },
      render(args) {
        if (!usable) return fallback.render(args);
        pass.u.tA.value = args.A.texture;
        pass.u.tB.value = args.B.texture;
        pass.u.uP.value = args.p;
        pass.render(args.out);
      },
      dispose() {
        pass.dispose();
        fallback.dispose?.();
      },
    } satisfies Instance;
  },
};

export const builtinTransitions: Record<string, Transition> = { fade, dissolve, wipe, zoom, match };
