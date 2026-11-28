import { defineDeck, type Transition } from "@lumen-deck/engine";
import intro from "./scenes/intro";
import orbit from "./scenes/orbit";
import focus from "./scenes/focus";
import adopt from "./scenes/adopt";

/** Linked: both scenes keep playing while B slides in over A. */
const push: Transition = {
  dur: 1.2,
  linked: true,
  create(ctx) {
    const pass = ctx.gfx.pass(
      /* glsl */ `uniform sampler2D tA;
uniform sampler2D tB;
uniform float uP;
void main() {
  float p = uP * uP * (3. - 2. * uP);
  vec2 ua = vec2(vUv.x + p * .35, vUv.y);
  vec2 ub = vec2(vUv.x - (1. - p), vUv.y);
  vec3 a = texture(tA, ua).rgb * (1. - .6 * p);
  vec3 b = texture(tB, ub).rgb;
  float edge = clamp(ub.x * uRes.x + .5, 0., 1.);
  float shadow = 1. - .5 * p * exp(min(ub.x, 0.) * 40.);
  o = vec4(mix(a * shadow, b, edge), 1.);
}`,
      { tA: null, tB: null, uP: 0 },
      { name: "hello/push" },
    );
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

export default defineDeck({
  title: "Hello, lumen-deck",
  scenes: [intro, orbit, focus, adopt],
  transitions: { push },
  background: "#05060a",
  brand: { name: "lumen-deck", colors: { accent: "#7aa2ff", accent2: "#ff8a5c", ink: "#eef1f6", paper: "#05060a" } },
});
