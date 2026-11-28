// Globe flight: a stylised procedural Earth at night (a hand-made land mask, procedural terrain,
// clouds and city lights whose point grid is picked per pixel like a mip level, so they sparkle
// instead of smearing), a terminator sweeping night into day, then one smooth camera flight from
// orbit down to a chosen place, distance interpolated in log space. Ray-traced in one pass.
import * as THREE from "three";
import { ease, GLSL, type Beat, type RevealStyle, type Scene } from "@lumen-deck/engine";
import { landMask } from "../parts/land";
import { beatsOf, Cues, isPortrait, linear, palette, type Palette, type SceneOptions } from "../util";
import { COLORS, SCENE_BASE, num, str, color, type CatalogMeta } from "../meta";

export interface GlobeFlightOptions extends SceneOptions {
  /** Where the camera lands. */
  target?: { lat: number; lon: number; label?: string };
  copy?: { orbit?: string; dawn?: string; arrive?: string };
  colors?: Partial<Palette>;
  /** City-light density multiplier (default 1). */
  lights?: number;
}

const GLOBE = /* glsl */ `
uniform sampler2D tLand;
uniform vec3 uCam, uRight, uUp, uFwd, uSun, uTarget, uAccent, uWarm;
uniform float uTan, uLights, uMark, uT;
${GLSL.noise}
const float PI = 3.14159265;
vec2 ll(vec3 n) { return vec2(atan(n.x, n.z), asin(clamp(n.y, -1., 1.))); }
float land(vec3 n) {
  vec2 l = ll(n);
  vec2 uv = vec2(l.x / (2. * PI) + .5, .5 + l.y / PI);
  float m = textureLod(tLand, uv, 0.).r;
  // Coastal detail the coarse mask does not have.
  float d = fbm(n * 11.) - .5;
  return smoothstep(.47, .53, m + d * .9);
}
// One level of the city-light grid: a jittered point per cell where people live.
float lightsAt(vec2 q, float lv, float pop) {
  float s = exp2(-lv);
  vec2 p = q * s;
  vec2 id = floor(p), f = fract(p);
  float h = hash12(id + lv * 17.);
  vec2 off = vec2(hash12(id + 3.1 + lv), hash12(id + 7.7 + lv)) * .7 + .15;
  float px = length(fwidth(p));
  float r = length(f - off) / max(px, 1e-5);
  float on = step(1. - pop * (.35 + .5 * exp2(-lv * .5)), h);
  float b = .4 + 1.6 * pow(hash12(id + 11.3 + lv), 3.);
  return on * b * (exp(-r * r * .9) + .15 * exp(-r * .7));
}
void main() {
  vec2 sp = (vUv - .5) * 2. * vec2(uRes.x / uRes.y, 1.) * uTan;
  vec3 rd = normalize(uFwd + uRight * sp.x + uUp * sp.y);
  vec3 ro = uCam;
  float b = dot(ro, rd), c = dot(ro, ro) - 1.;
  float disc = b * b - c;
  float closest = sqrt(max(dot(ro, ro) - b * b, 0.));
  // Stars and the atmosphere's glow around the limb.
  vec3 col = vec3(0.);
  vec3 sd = abs(rd);
  vec3 sdir = rd / max(sd.x, max(sd.y, sd.z));
  vec2 sg = (sd.x > sd.y && sd.x > sd.z ? sdir.yz : sd.y > sd.z ? sdir.xz : sdir.xy) * 260.;
  vec2 sid = floor(sg);
  float sh = hash12(sid + sign(rd.x) * 3. + sign(rd.y) * 7. + sign(rd.z) * 13.);
  float spx = length(fwidth(sg));
  col += vec3(.75, .8, 1.) * step(.985, sh) * smoothstep(.9 * spx, 0., length(fract(sg) - .5)) * (.3 + 2. * pow(hash12(sid + 5.), 6.));
  float limb = 1. - smoothstep(1., 1.12, closest);
  vec3 sunSideRay = normalize(ro + rd * max(-b, 0.));
  float lit = smoothstep(-.25, .35, dot(sunSideRay, uSun));
  vec3 atmo = mix(vec3(.02, .05, .16), vec3(.25, .55, 1.3), lit) + uWarm * exp(-pow(dot(sunSideRay, uSun) / .2, 2.)) * .6;
  if (disc > 0. && b < 0.) {
    float t = -b - sqrt(disc);
    vec3 n = normalize(ro + rd * t);
    float mu = dot(n, uSun);
    float day = smoothstep(-.06, .14, mu);
    float m = land(n);
    vec2 l = ll(n);
    float lat = l.y;
    // Day: ocean with a sun glint, land coloured by latitude and dryness, ice toward the poles.
    float n6 = fbm(n * 6.);
    vec3 ocean = mix(vec3(.004, .018, .05), vec3(.01, .05, .11), n6);
    vec3 h = normalize(uSun - rd);
    ocean += vec3(.45, .4, .35) * pow(max(dot(n, h), 0.), 500.) * (1. - m) * day + vec3(.03, .06, .1) * pow(max(dot(n, h), 0.), 12.) * (1. - m) * day;
    float dry = smoothstep(.1, .45, abs(abs(lat) - .38) < .14 ? .5 + n6 : n6 * .6);
    float fine = snoise(n * 18.) * .5 + .5;
    vec3 green = mix(vec3(.03, .07, .025), vec3(.09, .1, .04), fine);
    vec3 desert = vec3(.28, .2, .11) * (.8 + .4 * fine);
    vec3 ground = mix(green, desert, dry);
    ground = mix(ground, vec3(.7, .75, .8), smoothstep(1.05, 1.2, abs(lat)));
    vec3 surf = mix(ocean, ground, m) * max(mu, 0.) * 2.2;
    // Clouds: light by day, faint grey by night, dimming the lights below.
    float cl = smoothstep(.6, .9, fbm(n * 5. + vec3(uT * .01, 0., 0.)) + .06 * sin(lat * 6.)) * .8;
    surf = mix(surf, vec3(.9, .92, .95) * max(mu, 0.) * 2.2, cl * .85);
    // Night: city lights where people live, from a per-pixel grid level (no smear, no glare).
    float pop = m * smoothstep(.5, .85, fbm(n * 7. + 2.)) * (.4 + .6 * smoothstep(.4, .8, fbm(n * 23. + 5.))) * (1. - smoothstep(.95, 1.15, abs(lat)));
    vec2 q = vec2(l.x * cos(lat), lat) * 900.;
    float lv = max(log2(length(fwidth(q)) * 3.), 0.);
    float f0 = floor(lv), fr = fract(lv);
    float pts = mix(lightsAt(q, f0, pop), lightsAt(q, f0 + 1., pop), fr);
    vec3 city = vec3(2.4, 1.5, .7) * pts * uLights + vec3(1., .55, .25) * pop * .05;
    city *= (1. - day) * (1. - cl * .7);
    // The terminator: soft, with a warm band just inside the lit side.
    vec3 band = uWarm * exp(-pow((mu - .01) / .04, 2.)) * .18 * (.3 + .7 * m);
    col = surf * day + city + band * (1. - cl * .5);
    col += atmo * pow(1. - max(dot(n, -rd), 0.), 3.) * (.25 + .9 * lit);
    // The destination: a pulsing ring.
    float dt = acos(clamp(dot(n, uTarget), -1., 1.));
    float pulse = fract(uT * .5);
    float px = fwidth(dt);
    col += uAccent * uMark * ((1. - smoothstep(0., px * 1.5, abs(dt - .002 - pulse * .008))) * (1. - pulse) * 1.5 + exp(-dt / max(px * 2.5, 1e-5)) * 5.);
  } else {
    col += atmo * exp(-max(closest - 1., 0.) * 22.) * limb * .9;
  }
  o = vec4(col, 1.);
}`;

const dirOf = (lat: number, lon: number, out = new THREE.Vector3()) => {
  const la = (lat * Math.PI) / 180, lo = (lon * Math.PI) / 180;
  return out.set(Math.cos(la) * Math.sin(lo), Math.sin(la), Math.cos(la) * Math.cos(lo));
};

export function globeFlight(opts: GlobeFlightOptions = {}): Scene {
  const defaults: Beat[] = [{ dur: 4, hold: 2 }, { dur: 5, hold: 2 }, { dur: 6.5, hold: 4 }];
  const target = opts.target ?? { lat: 38.72, lon: -9.14, label: "Lisbon" };
  return {
    id: opts.id ?? "globe",
    title: opts.title ?? "Around the world",
    enterWith: opts.enterWith,
    beats: beatsOf(defaults, opts),
    notes: opts.notes ?? [
      "The whole planet at night. Every light is somewhere people are working.",
      "Morning moves across the world, one city at a time.",
      `And we land here${target.label ? `: ${target.label}` : ""}. One continuous flight, orbit to street.`,
    ],
    create(ctx) {
      const { gfx, view } = ctx;
      const pal = palette(ctx, opts.colors);
      const copy = { orbit: opts.copy?.orbit ?? "Every light is someone working.", dawn: opts.copy?.dawn ?? "Morning, one city at a time.", arrive: opts.copy?.arrive ?? `Next stop: ${target.label ?? "here"}.` };
      const tex = landMask();
      const hdr = gfx.target();
      const u = {
        tLand: tex, uCam: { value: new THREE.Vector3() }, uRight: { value: new THREE.Vector3() }, uUp: { value: new THREE.Vector3() },
        uFwd: { value: new THREE.Vector3() }, uSun: { value: new THREE.Vector3() }, uTarget: { value: dirOf(target.lat, target.lon) },
        uAccent: { value: linear(pal.accent) }, uWarm: { value: linear("#ff9a52") }, uTan: 0.3, uLights: opts.lights ?? 1, uMark: 0, uT: 0,
      };
      const pass = gfx.pass(GLOBE, u, { name: "globe/globe.frag" });
      const camera = new THREE.PerspectiveCamera(34, 16 / 9, 0.001, 100);
      const overlay = ctx.overlay();
      const heads = [copy.orbit, copy.dawn, copy.arrive].map((t) => ctx.text(t, { font: "display", weight: 800, size: 76, color: pal.ink, valign: "bottom", tracking: -0.02 }));
      const label = ctx.text(target.label ?? "", { font: "display", weight: 700, size: 48, color: "#ffffff", valign: "bottom", align: "center" });
      overlay.add(label, ...heads);
      const reveal = heads.map(() => ({ style: "rise" as RevealStyle, q: 0, stagger: 0.2 }));
      const labelReveal = { style: "blur" as RevealStyle, q: 0 };
      const cues = new Cues(ctx);
      const tDir = dirOf(target.lat, target.lon);
      const startDir = dirOf(target.lat - 12, target.lon - 70);
      const endDir = dirOf(target.lat - 4.5, target.lon - 0.5);
      const dir = new THREE.Vector3(), look = new THREE.Vector3(), north = new THREE.Vector3(), tmp = new THREE.Vector3();
      const q0 = new THREE.Quaternion(), q1 = new THREE.Quaternion(), qa = new THREE.Quaternion();
      const Z = new THREE.Vector3(0, 0, 1);
      q0.setFromUnitVectors(Z, startDir);
      q1.setFromUnitVectors(Z, endDir);
      const D0 = 3.4, D1 = 1.16;
      const layout = () => {
        const portrait = isPortrait(view);
        const s = portrait ? 1.9 : 1;
        const rtl = heads[0].dir === "rtl";
        const pad = portrait ? 110 : 140;
        for (const h of heads) h.style({ size: 76 * s, x: portrait ? (view.x0 + view.x1) / 2 : rtl ? view.x1 - pad : view.x0 + pad, y: view.y1 - (portrait ? 300 : 110), align: portrait ? "center" : "start", maxWidth: view.x1 - view.x0 - 2 * pad });
        label.style({ size: 48 * s });
      };
      layout();

      return {
        enter() {
          cues.reset();
        },
        resize: layout,
        update(f) {
          const t = f.t;
          const fly = f.k(2, 0, 6.2, ease.inOutCubic);
          // One flight: log distance; direction along the great circle; the look target follows
          // the distance (centre while far, the destination once close).
          const dist = Math.exp(Math.log(D0) + (Math.log(D1) - Math.log(D0)) * fly);
          const w = (D0 - dist) / (D0 - D1);
          const spin = (1 - w) * (t * 0.02 + f.k(1, 0, 5) * 0.25);
          qa.slerpQuaternions(q0, q1, Math.min(1, w * 1.05));
          dir.copy(Z).applyQuaternion(qa);
          tmp.set(0, 1, 0);
          dir.applyAxisAngle(tmp, -spin);
          camera.position.copy(dir).multiplyScalar(dist);
          look.copy(tDir).multiplyScalar(w * w);
          north.set(0, 1, 0);
          camera.up.copy(north);
          camera.lookAt(look);
          camera.aspect = view.aspect;
          camera.fov = isPortrait(view) ? 52 : 34;
          camera.updateMatrixWorld();
          const e = camera.matrixWorld.elements;
          u.uRight.value.set(e[0], e[1], e[2]);
          u.uUp.value.set(e[4], e[5], e[6]);
          u.uFwd.value.set(-e[8], -e[9], -e[10]);
          u.uCam.value.copy(camera.position);
          pass.u.uTan.value = Math.tan((camera.fov * Math.PI) / 360);
          // The sun: behind the globe at night, sweeping round to light the destination.
          const sweep = f.k(1, 0, 5, ease.inOutSine);
          // Night over the hemisphere we start on; day sweeps across it; the destination ends just
          // past the terminator, its lights still on.
          const tl = Math.atan2(tDir.x, tDir.z);
          const ang = tl + 1.92 + (-1.75 - 1.92) * sweep - 0.12 * fly;
          u.uSun.value.set(Math.sin(ang), 0.2, Math.cos(ang)).normalize();
          pass.u.uMark.value = f.k(2, 3.5, 5.5);
          pass.u.uT.value = t;
          cues.at(f, "dawn", sweep > 0.02, "shimmer", { gain: 0.4 });
          cues.at(f, "fly", fly > 0.02, "whoosh", { gain: 0.5 });
          cues.at(f, "land", fly > 0.95, "chime", { gain: 0.4 });
          ctx.ambience("wind", 0.4 * f.k(2, 0, 3) * (1 - f.k(2, 5, 6.5)));

          for (let i = 0; i < 3; i++) {
            reveal[i].q = i < 2 ? f.k(i + 1, 0, 0.5) : Math.min(1, f.exit * 2);
            heads[i].show(f.k(i, i === 2 ? 4.5 : 0.4, i === 2 ? 6 : 1.8, ease.linear), reveal[i]);
          }
          // The label sits just above the destination on screen.
          tmp.copy(tDir).project(camera);
          const [lx, ly] = view.fromClip(tmp.x, tmp.y);
          label.x = lx;
          label.y = ly - 40;
          labelReveal.q = Math.min(1, f.exit * 2);
          label.show(f.k(2, 4.8, 6.2, ease.linear), labelReveal);
        },
        render(out) {
          pass.render(hdr);
          gfx.post(hdr, out, { bloom: 0.6, threshold: 1, radius: 0.55, vignette: 0.3, grain: 0.02, exposure: 1.1 });
          overlay.render(out);
        },
        dispose() {
          gfx.free(hdr);
          pass.dispose();
          tex.dispose();
          for (const h of [...heads, label]) h.dispose();
        },
      };
    },
  };
}

export const meta: CatalogMeta = {
  kind: "scene",
  id: "globeFlight",
  title: "Globe flight",
  description: "A stylised Earth at night with city lights, a terminator sweeping into day, and one flight from orbit down to a place.",
  tags: ["globe", "world", "map", "scale", "flight", "night", "3d"],
  options: {
    ...SCENE_BASE,
    target: { type: "object", description: "Destination.", properties: { lat: num("Latitude.", { min: -90, max: 90, default: 38.72 }), lon: num("Longitude.", { min: -180, max: 180, default: -9.14 }), label: str("Label.", { default: "Lisbon" }) } },
    copy: { type: "object", description: "Lines.", properties: { orbit: str("Beat 1."), dawn: str("Beat 2."), arrive: str("Beat 3.") } },
    lights: num("City-light density.", { default: 1, min: 0, max: 3 }),
    colors: COLORS,
  },
  beats: { count: 3, seconds: 15.5, summary: ["Night from orbit, city lights.", "Day sweeps across the globe.", "Flight down to the destination."] },
  suggestedTransitions: ["dissolve", "inkWipe"],
};
