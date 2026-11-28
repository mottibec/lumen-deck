import { ease, GLSL, type Scene } from "@lumen-deck/engine";

// A flowing aurora in linear HDR; its brightest ribbons sit above 1 so bloom picks them up.
const SKY = /* glsl */ `
uniform float uFlow, uIn;
${GLSL.noise}
float ribbon(vec2 p, float off, float t, float w) {
  float y = p.y - off - .28 * (fbm(vec3(p.x * .9 + off * 4., off, t)) - .5) - .07 * sin(p.x * 2.3 + t * 2.);
  return exp(-pow(y * w, 2.)) * .6 + exp(-pow(y * w * 5., 2.));
}
void main() {
  vec2 asp = vec2(uRes.x / uRes.y, 1.);
  vec2 p = (vUv - .5) * asp;
  float t = uTime * .05 * uFlow;
  vec3 c = mix(vec3(.002, .003, .01), vec3(.006, .008, .028), vUv.y);
  float a = ribbon(p, -.26, t, 16.), b = ribbon(p, -.1, t * 1.3 + 3., 24.), g = ribbon(p, -.2, t, 3.);
  float shimmer = .55 + .9 * fbm(vec3(p.x * 5., p.y * 2., t * 2.));
  c += vec3(.1, .3, 1.3) * a * shimmer + vec3(1., .25, .6) * b * .45 * shimmer + vec3(.012, .025, .09) * g;
  c += vec3(.01, .014, .04) * fbm(vec3(p * 3., t));
  o = vec4(c * uIn, 1.);
}`;

export default {
  id: "intro",
  title: "Hello",
  beats: [{ dur: 2.2, delay: 0.2 }, { dur: 1.6 }, { dur: 1.4, hold: 4 }],
  notes: [
    "Open on the sky. The headline rises in word by word: the whole frame, text included, is rendered on the GPU.",
    "The Hebrew line blurs in, laid out right to left by the browser and drawn as crisp texture.",
    "The tagline types itself out. Next: a real 3D scene, and this one keeps moving as it slides away.",
  ],
  create(ctx) {
    const { gfx, view } = ctx;
    const hdr = gfx.target();
    const flow = ctx.tweak("intro.flow", 1, 0, 3);
    const bloom = ctx.tweak("intro.bloom", 0.6, 0, 2);
    const post = { bloom: 0.6, threshold: 1, radius: 0.7, vignette: 0.35, grain: 0.015 };
    const sky = gfx.pass(SKY, { uFlow: 1, uIn: 0 }, { name: "intro/sky.frag" });
    const overlay = ctx.overlay();
    const head = ctx.text("Presentations, rendered on the GPU", { font: "display", weight: 800, size: 118, align: "center", valign: "bottom", tracking: -0.02, leading: 1.05 });
    const he = ctx.text("מצגות שמרונדרות כולן בכרטיס המסך", { font: "display", weight: 700, size: 60, align: "center", color: "#a9c1ff" });
    const tag = ctx.text([{ t: "lumen-deck", weight: 700, color: "#7aa2ff" }, { t: "  ·  three.js  ·  WebGL2  ·  one HTML file" }], { font: "mono", size: 28, align: "center", color: "#8d97ad" });
    overlay.add(head, he, tag);
    let last = -1;
    const rise = { style: "rise" as const, q: 0, stagger: 0.25 };
    const blur = { style: "blur" as const, q: 0 };
    const type = { style: "type" as const, q: 0 };

    const layout = () => {
      const portrait = view.aspect < 1;
      head.style({ size: portrait ? 170 : 118, maxWidth: portrait ? 1700 : 1500 });
      he.style({ size: portrait ? 84 : 60, maxWidth: portrait ? 1700 : 0 });
      tag.style({ size: portrait ? 40 : 28, maxWidth: portrait ? 1600 : 0 });
    };
    layout();

    return {
      enter() {
        last = -1;
      },
      resize: layout,
      update(f) {
        if (f.beat !== last) {
          if (f.dir > 0 && f.live) ctx.sfx(f.beat === 0 ? "whoosh" : f.beat === 1 ? "shimmer" : "type", { gain: 0.6 });
          last = f.beat;
        }
        ctx.ambience("pad", 0.7 * (1 - f.exit));
        const cy = (view.y0 + view.y1) / 2;
        head.x = he.x = tag.x = 960;
        head.y = cy - 10;
        he.y = cy + 40;
        tag.y = cy + 40 + he.height + 50;
        rise.q = blur.q = type.q = f.exit;
        head.show(f.k(0, 0, 2.2, ease.linear), rise);
        he.show(f.k(1, 0, 1.6, ease.linear), blur);
        tag.show(f.k(2, 0, 1.4, ease.linear), type);
        sky.u.uFlow.value = flow.value;
        sky.u.uIn.value = 0.25 + 0.75 * f.k(0, 0, 1.6);
      },
      render(out) {
        sky.render(hdr);
        post.bloom = bloom.value;
        gfx.post(hdr, out, post);
        overlay.render(out);
      },
      dispose() {
        gfx.free(hdr);
        sky.dispose();
        for (const t of [head, he, tag]) t.dispose();
      },
    };
  },
} satisfies Scene;
