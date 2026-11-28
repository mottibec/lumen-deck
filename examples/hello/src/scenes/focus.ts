import { GLSL, lerp, type Scene } from "@lumen-deck/engine";
import { TILE } from "../tile";

const FRAG = /* glsl */ `
uniform vec2 uC;
uniform float uH, uSpin;
${GLSL.aa}
${TILE}
void main() {
  vec2 asp = vec2(uRes.x / uRes.y, 1.);
  vec2 g = vUv * asp * 14.;
  vec2 cell = abs(fract(g) - .5);
  float line = max(aaStep(.48, cell.x), aaStep(.48, cell.y));
  line = aaPattern(line, .08, g / 14., 14.);
  vec3 bg = mix(vec3(.004, .006, .014), vec3(.01, .014, .03), vUv.y) + vec3(.006, .009, .022) * line;
  o = vec4(bg + tile(vUv, uC, uH, uSpin, vec3(.25, .45, 1.)), 1.);
}`;

export const TILE_SIZE = 320;

export default {
  id: "focus",
  title: "Focus",
  enterWith: "wipe",
  beats: [{ dur: 1.6 }, { dur: 1.8, hold: 3 }],
  notes: [
    "One glowing object. This scene tells the engine where it is (focus) and how big (focusSize).",
    "It drifts right as the caption arrives. Next is a match cut: the tile stays put while the world changes around it.",
  ],
  create(ctx) {
    const { gfx, view } = ctx;
    const hdr = gfx.target();
    const pass = gfx.pass(FRAG, { uC: { value: [0.5, 0.5] }, uH: 0.3, uSpin: 0 }, { name: "focus/tile.frag" });
    const overlay = ctx.overlay();
    const cap = ctx.text([{ t: "Hand it over.\n", weight: 800, size: 84 }, { t: "focus() and focusSize() mark the object to carry into the next scene.", size: 30, color: "#aab3c8" }], {
      font: "display", maxWidth: 640, leading: 1.4, valign: "middle",
    });
    overlay.add(cap);
    const c: [number, number] = [0.5, 0.5];
    let size = TILE_SIZE;
    const reveal = { style: "rise" as const, by: "line" as const, stagger: 0.4 };

    const place = (x: number, y: number) => {
      c[0] = (x - view.x0) / (view.x1 - view.x0);
      c[1] = 1 - (y - view.y0) / (view.y1 - view.y0);
    };

    const layout = () => {
      cap.style({ align: view.aspect < 1 ? "center" : "start" });
      cap.scale = view.aspect < 1 ? 2.2 : 1;
    };
    layout();

    return {
      resize: layout,
      update(f) {
        const move = f.k(1, 0, 1.8);
        const portrait = view.aspect < 1;
        const cy = (view.y0 + view.y1) / 2;
        const x = portrait ? 960 : lerp(960, 1340, move);
        const y = portrait ? lerp(cy, cy - 260, move) : 540;
        size = TILE_SIZE * (portrait ? 1.6 : 1) * (0.6 + 0.4 * f.k(0, 0, 1.4));
        place(x, y);
        pass.u.uC.value = c;
        pass.u.uH.value = size / (view.y1 - view.y0);
        cap.x = portrait ? 960 : 260;
        cap.y = portrait ? cy + 420 : 540;
        cap.show(move, reveal);
      },
      render(out) {
        pass.render(hdr);
        gfx.post(hdr, out, { bloom: 0.7, threshold: 1, radius: 0.6, vignette: 0.3, grain: 0.02 });
        overlay.render(out);
      },
      focus: () => c,
      focusSize: () => size / (view.y1 - view.y0),
      dispose() {
        gfx.free(hdr);
        pass.dispose();
        cap.dispose();
      },
    };
  },
} satisfies Scene;
