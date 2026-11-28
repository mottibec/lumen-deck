import * as THREE from "three";
import { GLSL, lerp, type Scene } from "@lumen-deck/engine";
import { TILE } from "../tile";

const FRAG = /* glsl */ `
uniform vec2 uC;
uniform float uH, uSpin, uWarm;
${GLSL.noise}
${TILE}
void main() {
  vec2 asp = vec2(uRes.x / uRes.y, 1.);
  float n = fbm(vec3(vUv * asp * 2.5, uTime * .05));
  vec3 bg = mix(vec3(.02, .008, .006), vec3(.07, .025, .012), n) * (1.2 - length((vUv - .5) * asp));
  vec3 base = mix(vec3(.25, .45, 1.), vec3(1., .42, .18), uWarm);
  o = vec4(bg + tile(vUv, uC, uH, uSpin, base), 1.);
}`;

// Shows the outgoing scene's own pixels inside the kept region until the tile starts to move.
const HOLD = /* glsl */ `
uniform sampler2D tOwn;
uniform sampler2D tSrc;
uniform vec2 uC;
uniform float uHalf, uRadius, uHold;
${GLSL.sdf}
void main() {
  vec2 q = (vUv - uC) * vec2(uRes.x / uRes.y, 1.);
  float keep = 1. - smoothstep(-.004, .004, sdRoundRect(q, vec2(uHalf), uRadius));
  o = mix(texture(tOwn, vUv), texture(tSrc, vUv), keep * uHold);
}`;

export default {
  id: "adopt",
  title: "Match cut",
  enterWith: "match",
  beats: [{ dur: 2.6 }, { dur: 1.8, hold: 4 }],
  notes: [
    "Match cut: this scene adopted the tile at the exact place and size, then takes it to the centre.",
    "Same object, new world. That's the engine: scenes, beats, transitions, text and sound, in one HTML file.",
  ],
  create(ctx) {
    const { gfx, view } = ctx;
    const hdr = gfx.target();
    const mid = gfx.target();
    const held = gfx.target();
    const scene = gfx.pass(FRAG, { uC: { value: [0.5, 0.5] }, uH: 0.3, uSpin: 0, uWarm: 0 }, { name: "adopt/world.frag" });
    const hold = gfx.pass(HOLD, { tOwn: mid.texture, tSrc: held.texture, uC: { value: [0.5, 0.5] }, uHalf: 0.1, uRadius: 0.02, uHold: 0 }, { name: "adopt/hold.frag" });
    const overlay = ctx.overlay();
    const line = ctx.text("Same object, new world.", { font: "display", weight: 800, size: 92, align: "center" });
    const he = ctx.text("אותו אובייקט, עולם חדש", { font: "display", weight: 400, size: 54, align: "center", color: "#ffc2a6" });
    overlay.add(line, he);
    const from: [number, number] = [0.5, 0.5];
    const c: [number, number] = [0.5, 0.5];
    let h0 = 0.3, adopted = false, landed = false;
    const rise = { style: "rise" as const };
    const wipe = { style: "wipe" as const, by: "line" as const };

    return {
      enter() {
        adopted = landed = false;
        from[0] = 0.5;
        from[1] = 0.5;
        h0 = 0.3;
      },
      adoptFocus(src: THREE.Texture, fc: [number, number], h: number) {
        adopted = true;
        from[0] = fc[0];
        from[1] = fc[1];
        h0 = h;
        gfx.copy(src, held);
        hold.u.uC.value = from;
        hold.u.uHalf.value = h * 0.5;
        hold.u.uRadius.value = h * 0.22;
        return { half: h * 0.5, radius: h * 0.22 };
      },
      update(f) {
        if (!landed && f.dt > 0) {
          landed = true;
          if (f.dir > 0 && f.live) ctx.sfx("impact", { gain: 0.5 });
        }
        const move = f.k(0, 0.5, 2.6);
        const portrait = view.aspect < 1;
        c[0] = lerp(from[0], 0.5, move);
        c[1] = lerp(from[1], portrait ? 0.58 : 0.6, move);
        scene.u.uC.value = c;
        scene.u.uH.value = lerp(h0, portrait ? 0.22 : 0.36, move);
        scene.u.uSpin.value = move * Math.PI * 0.25;
        scene.u.uWarm.value = f.k(0, 1, 2.6);
        hold.u.uHold.value = adopted ? 1 - f.k(0, 0, 0.5) : 0;
        const cy = view.y0 + (1 - 0.6 + 0.36 * 0.5) * (view.y1 - view.y0) + 60;
        const s = portrait ? 1.9 : 1;
        line.scale = he.scale = s;
        line.x = he.x = 960;
        line.y = portrait ? view.y0 + 0.62 * (view.y1 - view.y0) : cy;
        he.y = line.y + (line.height + 18) * s;
        line.show(f.k(1, 0, 1.2), rise);
        he.show(f.k(1, 0.4, 1.8), wipe);
      },
      render(out) {
        scene.render(hdr);
        gfx.post(hdr, mid, { bloom: 0.7, threshold: 1, radius: 0.6, vignette: 0.3, grain: 0.02 });
        hold.render(out);
        overlay.render(out);
      },
      dispose() {
        for (const t of [hdr, mid, held]) gfx.free(t);
        scene.dispose();
        hold.dispose();
      },
    };
  },
} satisfies Scene;
