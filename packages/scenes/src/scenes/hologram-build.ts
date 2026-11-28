// Hologram build: a building or room, described as a list of boxes, appears as a blueprint
// hologram (glowing edges nudged toward the camera, dark glass faces, an anti-aliased floor grid
// woken by a scan ring), assembles box by box, then turns real: solid lit materials, contact
// shadows on a real floor, all on one ramp.
import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { ease, type Beat, type RevealStyle, type Scene } from "@lumen-deck/engine";
import { flight, orbitCamera, shot, sway, type Shot } from "../parts/camera";
import { beatsOf, Cues, fitFov, isPortrait, linear, palette, type Palette, type SceneOptions } from "../util";
import { COLORS, SCENE_BASE, num, str, color, type CatalogMeta } from "../meta";

export interface HoloBox {
  /** Centre of the box's footprint on the floor (x, z) and its base height y, metres. */
  at: [number, number, number];
  /** Width (x), height (y), depth (z). */
  size: [number, number, number];
  /** Colour once real (sRGB hex). */
  color?: string;
}

export interface HologramBuildOptions extends SceneOptions {
  boxes?: HoloBox[];
  copy?: { title?: string; build?: string; real?: string };
  colors?: Partial<Palette> & { holo?: string };
}

const MAX_SHADOWS = 48;

/** A small two-room workspace: slab, walls with a doorway, desks, a meeting table, shelves, a mezzanine. */
export const DEFAULT_BOXES: HoloBox[] = [
  { at: [0, 0, 0], size: [10, 0.16, 7], color: "#b9b2a6" },
  { at: [0, 0.16, -3.4], size: [10, 3, 0.2], color: "#e9e6e0" },
  { at: [-4.9, 0.16, 0], size: [0.2, 3, 7], color: "#e9e6e0" },
  { at: [4.9, 0.16, -1.6], size: [0.2, 3, 3.8], color: "#e9e6e0" },
  { at: [0.6, 0.16, -0.6], size: [0.16, 3, 5.4], color: "#dcd8d0" },
  { at: [-2.4, 0.16, -2.2], size: [2.2, 0.75, 0.9], color: "#8a6a4f" },
  { at: [-2.4, 0.16, 0.4], size: [2.2, 0.75, 0.9], color: "#8a6a4f" },
  { at: [-2.4, 0.91, -2.5], size: [0.6, 0.4, 0.05], color: "#22252c" },
  { at: [-2.4, 0.91, 0.1], size: [0.6, 0.4, 0.05], color: "#22252c" },
  { at: [-4.4, 0.16, 2.3], size: [0.6, 2.2, 1.8], color: "#5b6b7a" },
  { at: [2.8, 0.16, -1.2], size: [2.6, 0.74, 1.3], color: "#f2efe9" },
  { at: [1.9, 0.16, -0.2], size: [0.5, 0.9, 0.5], color: "#3c4a5c" },
  { at: [3.7, 0.16, -0.2], size: [0.5, 0.9, 0.5], color: "#3c4a5c" },
  { at: [1.9, 0.16, -2.2], size: [0.5, 0.9, 0.5], color: "#3c4a5c" },
  { at: [3.7, 0.16, -2.2], size: [0.5, 0.9, 0.5], color: "#3c4a5c" },
  { at: [3.4, 0.16, 2.3], size: [2.4, 0.9, 0.9], color: "#c46f4b" },
  { at: [-1.6, 0.16, 2.6], size: [0.5, 1.2, 0.5], color: "#4d7a52" },
  { at: [2.7, 3.16, -2.4], size: [4.2, 0.18, 2.2], color: "#cfcac1" },
  { at: [2.7, 3.34, -3.35], size: [4.2, 1.1, 0.12], color: "#9fc2e0" },
];

const COMMON = /* glsl */ `
attribute vec3 aBase;
attribute vec4 aInfo; // order (0..1), colour rgb packed below
attribute vec3 aCol;
uniform float uBuild;
varying float vIn;
vec3 assemble(vec3 p) {
  float e = clamp((uBuild - aInfo.x * .78) / .22, 0., 1.);
  float s = e * e * (3. - 2. * e);
  vIn = s;
  vec3 local = p - aBase;
  local *= mix(.7, 1., s);
  return aBase + local + vec3(0., (1. - s) * (1.6 + 2. * aInfo.y), 0.);
}`;

const EDGE_VERT = /* glsl */ `
${COMMON}
varying vec3 vW;
void main() {
  vec4 w = modelMatrix * vec4(assemble(position), 1.);
  vW = w.xyz;
  gl_Position = projectionMatrix * viewMatrix * w;
  gl_Position.z -= .0015 * gl_Position.w; // in front of the faces they outline
}`;

const EDGE_FRAG = /* glsl */ `
uniform vec3 uHolo;
uniform float uGlow, uScan;
varying float vIn;
varying vec3 vW;
void main() {
  float land = vIn * (1. - vIn) * 4.;
  float scan = exp(-pow((vW.y - uScan) * 5., 2.));
  vec3 c = uHolo * (1.2 + 3. * land + 2.5 * scan) * vIn * uGlow;
  gl_FragColor = vec4(c, 1.);
}`;

const FACE_VERT = /* glsl */ `
${COMMON}
varying vec3 vW, vN, vC;
void main() {
  vec4 w = modelMatrix * vec4(assemble(position), 1.);
  vW = w.xyz;
  vN = normalize(mat3(modelMatrix) * normal);
  vC = aCol;
  gl_Position = projectionMatrix * viewMatrix * w;
}`;

const GLASS_FRAG = /* glsl */ `
uniform vec3 uHolo, uCam;
uniform float uGlow;
varying float vIn;
varying vec3 vW, vN, vC;
void main() {
  vec3 v = normalize(uCam - vW);
  float fres = pow(1. - abs(dot(v, normalize(vN))), 3.);
  float lines = smoothstep(.92, 1., fract(vW.y * 4.)) * .3;
  gl_FragColor = vec4(uHolo * (.025 + .2 * fres + lines * .08) * vIn * uGlow, 1.);
}`;

const SOLID_FRAG = /* glsl */ `
uniform vec3 uSun, uCam, uSky;
uniform float uReal;
varying float vIn;
varying vec3 vW, vN, vC;
void main() {
  vec3 n = normalize(vN), v = normalize(uCam - vW);
  float key = max(dot(n, uSun), 0.);
  float hemi = .5 + .5 * n.y;
  float ao = mix(.45, 1., smoothstep(.1, 1.2, vW.y)) * mix(.8, 1., hemi);
  vec3 h = normalize(uSun + v);
  float spec = pow(max(dot(n, h), 0.), 40.) * .15;
  vec3 c = vC * (key * vec3(2.6, 2.4, 2.1) + uSky * hemi * .9 + .05) * ao + spec * vec3(2.4, 2.3, 2.1) * key;
  gl_FragColor = vec4(c, uReal * vIn);
}`;

const FLOOR_FRAG = /* glsl */ `
uniform vec3 uHolo, uSky, uSun;
uniform float uGlow, uWake, uReal, uExt;
uniform vec4 uFoot[${MAX_SHADOWS}];
uniform int uNFoot;
varying vec3 vW;
float grid(vec2 p, float step_, float w) {
  vec2 g = p / step_;
  vec2 fw = fwidth(g);
  vec2 l = 1. - smoothstep(vec2(0.), fw * w, abs(fract(g - .5) - .5));
  return max(l.x, l.y) * (1. - smoothstep(.2, .5, max(fw.x, fw.y)));
}
void main() {
  vec2 p = vW.xz;
  float r = length(p);
  float shown = smoothstep(uWake + .3, uWake - .6, r);
  float ring = exp(-pow((r - uWake) * 2.5, 2.)) * step(.01, uWake) * smoothstep(uExt * 2.4, uExt * 1.2, uWake);
  float fade = smoothstep(uExt * 3., uExt * 1.1, r);
  float g = grid(p, .5, 1.) * .3 + grid(p, 2., 1.6) * .85;
  vec3 holo = uHolo * (g * shown * .5 + ring * 1.6 + .006) * fade * uGlow;
  // Real: a pale floor with soft contact shadows under every box.
  float occ = 0.;
  for (int i = 0; i < ${MAX_SHADOWS}; i++) {
    if (i >= uNFoot) break;
    vec4 f = uFoot[i];
    vec2 q = abs(p - f.xy) - f.zw;
    float d = length(max(q, 0.)) + min(max(q.x, q.y), 0.);
    occ = max(occ, smoothstep(.9, -.15, d) * .75);
  }
  vec3 floorCol = vec3(.32, .31, .3) * (uSky * .9 + vec3(2.2, 2., 1.8) * max(uSun.y, 0.)) * (1. - occ) * fade;
  gl_FragColor = vec4(mix(holo, floorCol, uReal), 1.);
}`;

const BACK = /* glsl */ `
uniform vec3 uHolo, uWarm;
uniform float uReal;
void main() {
  vec3 night = vec3(.002, .003, .008) + uHolo * .006 * vUv.y;
  vec3 day = vec3(.006, .006, .008) + vec3(.01, .011, .014) * vUv.y;
  o = vec4(mix(night, day, uReal), 1.);
}`;

function packBoxes(boxes: HoloBox[]) {
  const faces: THREE.BufferGeometry[] = [], edges: THREE.BufferGeometry[] = [];
  const order = boxes.map((b, i) => ({ i, key: b.at[1] * 2 + i * 0.05 })).sort((a, b) => a.key - b.key);
  const rank = new Map(order.map((o, r) => [o.i, boxes.length > 1 ? r / (boxes.length - 1) : 0]));
  const col = new THREE.Color();
  boxes.forEach((b, i) => {
    const [x, y, z] = b.at, [w, h, d] = b.size;
    const g = new THREE.BoxGeometry(w, h, d);
    g.translate(x, y + h / 2, z);
    col.set(b.color ?? "#d8d4cc");
    for (const geo of [g, new THREE.EdgesGeometry(g)]) {
      const n = geo.attributes.position.count;
      const base = new Float32Array(n * 3), info = new Float32Array(n * 4), c = new Float32Array(n * 3);
      for (let k = 0; k < n; k++) {
        base.set([x, y, z], k * 3);
        info.set([rank.get(i)!, Math.min(1, (y + h) / 4), 0, 0], k * 4);
        c.set([col.r, col.g, col.b], k * 3);
      }
      geo.setAttribute("aBase", new THREE.BufferAttribute(base, 3));
      geo.setAttribute("aInfo", new THREE.BufferAttribute(info, 4));
      geo.setAttribute("aCol", new THREE.BufferAttribute(c, 3));
      if (geo === g) {
        geo.deleteAttribute("uv");
        faces.push(geo);
      } else edges.push(geo);
    }
  });
  return { faces: mergeGeometries(faces)!, edges: mergeGeometries(edges)! };
}

export function hologramBuild(opts: HologramBuildOptions = {}): Scene {
  const defaults: Beat[] = [{ dur: 3.5, hold: 2 }, { dur: 5, hold: 2 }, { dur: 4.5, hold: 4 }];
  return {
    id: opts.id ?? "hologram",
    title: opts.title ?? "Blueprint",
    enterWith: opts.enterWith,
    beats: beatsOf(defaults, opts),
    notes: opts.notes ?? [
      "We start from your space: every room, mapped.",
      "Piece by piece it comes together, the way the real thing will.",
      "And then it's real. Pause here and let the room land.",
    ],
    create(ctx) {
      const { gfx, view } = ctx;
      const r = gfx.renderer;
      const pal = palette(ctx, opts.colors);
      const boxes = opts.boxes ?? DEFAULT_BOXES;
      const copy = { title: opts.copy?.title ?? "Every room, mapped.", build: opts.copy?.build ?? "Built the way it will be.", real: opts.copy?.real ?? "Then it's real." };
      const holo = linear(opts.colors?.holo ?? pal.accent);
      const uCam = { value: new THREE.Vector3() };
      const uSun = { value: new THREE.Vector3(0.5, 0.75, 0.35).normalize() };
      const uSky = { value: new THREE.Vector3(0.35, 0.42, 0.55) };
      const shared = { uBuild: { value: 0 }, uHolo: { value: holo }, uGlow: { value: 1 }, uScan: { value: -1 }, uReal: { value: 0 }, uCam, uSun, uSky };
      const { faces, edges } = packBoxes(boxes);
      const glass = new THREE.Mesh(faces, new THREE.ShaderMaterial({ vertexShader: FACE_VERT, fragmentShader: GLASS_FRAG, uniforms: shared, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }));
      const solid = new THREE.Mesh(faces, new THREE.ShaderMaterial({ vertexShader: FACE_VERT, fragmentShader: SOLID_FRAG, uniforms: shared, transparent: true }));
      const lines = new THREE.LineSegments(edges, new THREE.ShaderMaterial({ vertexShader: EDGE_VERT, fragmentShader: EDGE_FRAG, uniforms: shared, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }));
      const foot = Array.from({ length: MAX_SHADOWS }, () => new THREE.Vector4());
      boxes.slice(0, MAX_SHADOWS).forEach((b, i) => foot[i].set(b.at[0], b.at[2], b.size[0] / 2, b.size[2] / 2));
      const floorU = { ...shared, uWake: { value: 0 }, uFoot: { value: foot }, uNFoot: { value: Math.min(boxes.length, MAX_SHADOWS) }, uExt: { value: 1 } };
      const floor = new THREE.Mesh(new THREE.PlaneGeometry(600, 600), new THREE.ShaderMaterial({
        vertexShader: "varying vec3 vW; void main() { vec4 w = modelMatrix * vec4(position, 1.); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }",
        fragmentShader: FLOOR_FRAG, uniforms: floorU, depthWrite: false,
      }));
      floor.rotation.x = -Math.PI / 2;
      floor.position.y = -0.001;
      floor.renderOrder = -1;
      solid.renderOrder = 1;
      glass.renderOrder = 2;
      lines.renderOrder = 3;
      const world = new THREE.Scene();
      world.add(floor, solid, glass, lines);
      const camera = new THREE.PerspectiveCamera(34, 16 / 9, 0.1, 120);
      const hdr = gfx.target({ samples: 4, depth: true });
      const back = gfx.pass(BACK, { uHolo: holo, uWarm: linear(pal.accent2), uReal: shared.uReal }, { name: "hologram/back.frag" });

      // Size the shot to the model's footprint.
      let ext = 1;
      for (const b of boxes) ext = Math.max(ext, Math.abs(b.at[0]) + b.size[0] / 2, Math.abs(b.at[2]) + b.size[2] / 2);
      const far = shot([0, 1.6, 0], ext * 3.7, -0.55, 0.62);
      const near = shot([0, 1.3, 0], ext * 2.9, 0.3, 0.5);
      floorU.uExt.value = ext;
      const fly = flight(far, near);
      const cam: Shot = shot([0, 0, 0], 1);

      const overlay = ctx.overlay();
      const style = { font: "display" as const, weight: 800 as const, size: 76, color: pal.ink, valign: "top" as const, tracking: -0.02 };
      const lines3 = [ctx.text(copy.title, style), ctx.text(copy.build, style), ctx.text(copy.real, style)];
      const kicker = ctx.text("BLUEPRINT", { font: "mono", weight: 700, size: 40, tracking: 0.2, color: pal.accent, valign: "bottom" });
      overlay.add(kicker, ...lines3);
      const reveal = lines3.map(() => ({ style: "rise" as RevealStyle, q: 0, stagger: 0.2 }));
      const typed = { style: "type" as RevealStyle, q: 0 };
      const cues = new Cues(ctx);

      const layout = () => {
        const portrait = isPortrait(view);
        const s = portrait ? 1.9 : 1;
        const rtl = lines3[0].dir === "rtl";
        const pad = portrait ? 110 : 140;
        const x = portrait ? (view.x0 + view.x1) / 2 : rtl ? view.x1 - pad : view.x0 + pad;
        const align = portrait ? "center" : "start";
        const y = portrait ? view.y0 + 380 : 150;
        for (const t of lines3) t.style({ size: 76 * s, x, y, align, maxWidth: view.x1 - view.x0 - 2 * pad });
        kicker.style({ size: 40 * Math.min(s, 1.5), x, y: y - 24, align });
      };
      layout();

      return {
        enter() {
          cues.reset();
        },
        resize: layout,
        update(f) {
          const t = f.t;
          const wake = f.k(0, 0.3, 3.4, ease.outCubic);
          const build = f.k(1, 0, 4.6, ease.linear);
          const real = f.k(2, 0.2, 3.2);
          cues.at(f, "wake", wake > 0.02, "shimmer", { gain: 0.4 });
          cues.at(f, "build", build > 0.02, "riser", { gain: 0.35 });
          cues.at(f, "real", real > 0.02, "swoosh", { gain: 0.4 });
          ctx.ambience("hum", 0.4 * (1 - real));

          fly(f.k(2, 0, 4.5) * 0.8 + f.k(1, 0, 5) * 0.2, cam);
          cam.yaw += t * 0.035;
          sway(cam, t, 0.6);
          camera.aspect = view.aspect;
          camera.fov = fitFov(34, view.aspect);
          camera.updateProjectionMatrix();
          orbitCamera(camera, cam);
          uCam.value.copy(camera.position);

          shared.uBuild.value = build;
          shared.uReal.value = real;
          shared.uGlow.value = (0.25 + 0.75 * wake) * (1 - 0.85 * real);
          shared.uScan.value = -0.5 + 5 * f.k(1, 0, 5, ease.linear);
          floorU.uWake.value = wake * ext * 2.4;
          glass.visible = real < 0.999;
          solid.visible = real > 0.001;

          const ins = [f.k(0, 0.6, 2.2, ease.linear), f.k(1, 0.4, 2, ease.linear), f.k(2, 0.6, 2.2, ease.linear)];
          for (let i = 0; i < 3; i++) {
            reveal[i].q = i < 2 ? f.k(i + 1, 0, 0.5) : Math.min(1, f.exit * 2);
            lines3[i].show(ins[i], reveal[i]);
          }
          kicker.show(f.k(0, 0, 1, ease.linear) * (1 - real), typed);
        },
        render(out) {
          back.render(hdr);
          r.setRenderTarget(hdr);
          r.clear(false, true, false);
          r.render(world, camera);
          const real = shared.uReal.value as number;
          gfx.post(hdr, out, { bloom: 0.9 - 0.6 * real, threshold: 1, radius: 0.55, vignette: 0.3, grain: 0.02, exposure: 1 });
          overlay.render(out);
        },
        dispose() {
          gfx.free(hdr);
          back.dispose();
          faces.dispose();
          edges.dispose();
          for (const t of [...lines3, kicker]) t.dispose();
        },
      };
    },
  };
}

export const meta: CatalogMeta = {
  kind: "scene",
  id: "hologramBuild",
  title: "Hologram build",
  description: "A space from a list of boxes as a blueprint hologram that assembles piece by piece, then turns real.",
  tags: ["3d", "architecture", "blueprint", "hologram", "build", "reveal"],
  options: {
    ...SCENE_BASE,
    boxes: { type: "array", description: "Boxes: { at: [x, y, z] footprint centre and base height, size: [w, h, d], color? } in metres.", items: { type: "object", description: "A box." } },
    copy: { type: "object", description: "Lines per beat.", properties: { title: str("Beat 1.", { default: "Every room, mapped." }), build: str("Beat 2.", { default: "Built the way it will be." }), real: str("Beat 3.", { default: "Then it's real." }) } },
    colors: { ...COLORS, properties: { ...COLORS.properties, holo: color("Hologram colour.", "accent") } },
  },
  beats: { count: 3, seconds: 13, summary: ["The floor grid wakes with a scan ring.", "Boxes drop in and assemble.", "Everything turns solid and lit."] },
  suggestedTransitions: ["lightLeak", "dissolve"],
};
