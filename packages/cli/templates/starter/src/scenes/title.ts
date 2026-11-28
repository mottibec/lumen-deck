import { ease, GLSL, type Scene } from "@lumen-deck/engine";

// Slow drifting light in linear HDR: the bright core sits above 1, so bloom catches it.
const SKY = /* glsl */ `
uniform float uIn, uDrift;
uniform vec3 uAccent;
${GLSL.noise}
void main() {
  vec2 p = (vUv - .5) * vec2(uRes.x / uRes.y, 1.);
  float t = uTime * .04 * uDrift;
  float n = fbm(vec3(p * 1.6, t));
  vec2 q = p - vec2(.3 * sin(t * 3.), -.32);
  float glow = exp(-dot(q, q) * 9.);
  vec3 c = mix(vec3(.002, .003, .008), vec3(.006, .008, .022), vUv.y);
  c += uAccent * glow * (.2 + 1.2 * n * n) * .9;
  c += uAccent * pow(n, 8.) * .25;
  o = vec4(c * uIn, 1.);
}`;

export default {
  id: "title",
  title: "Title",
  beats: [{ dur: 2, delay: 0.2 }, { dur: 1.2, hold: 3 }],
  notes: [
    "The headline rises in word by word over a slow field of light.",
    "The subtitle fades in. Click to move on to the 3D scene.",
  ],
  create(ctx) {
    const { gfx, view } = ctx;
    const hdr = gfx.target();
    const accent = new ctx.THREE.Color(ctx.brand.colors?.accent ?? "#7aa2ff");
    const drift = ctx.tweak("title.drift", 1, 0, 4);
    const sky = gfx.pass(SKY, { uIn: 0, uDrift: 1, uAccent: accent }, { name: "title/sky.frag" });
    const overlay = ctx.overlay();
    const head = ctx.text("{{title}}", { font: "display", weight: 800, size: 128, align: "center", valign: "bottom", tracking: -0.02, maxWidth: 1600 });
    const sub = ctx.text("A deck rendered on the GPU", { font: "text", size: 40, align: "center", color: "#b4bfd8" });
    overlay.add(head, sub);
    const rise = { style: "rise" as const, q: 0, stagger: 0.3 };

    return {
      update(f) {
        const cy = (view.y0 + view.y1) / 2;
        head.x = sub.x = 960;
        head.y = cy + 10;
        sub.y = cy + 70;
        rise.q = f.exit;
        head.show(f.k(0, 0, 2, ease.linear), rise);
        sub.show(f.k(1, 0, 1.2), { style: "fade", q: f.exit });
        sky.u.uIn.value = 0.3 + 0.7 * f.k(0, 0, 1.5);
        sky.u.uDrift.value = drift.value;
      },
      render(out) {
        sky.render(hdr);
        gfx.post(hdr, out, { bloom: 0.7, threshold: 1, radius: 0.7, vignette: 0.35, grain: 0.015 });
        overlay.render(out);
      },
      dispose() {
        gfx.free(hdr);
        sky.dispose();
        head.dispose();
        sub.dispose();
      },
    };
  },
} satisfies Scene;
