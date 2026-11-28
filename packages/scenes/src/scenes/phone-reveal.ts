// Phone reveal: a match cut lands the previous scene's focus object on this phone's home screen
// as the app icon (adoptFocus copies those pixels), the camera pulls back on a log scale to reveal
// a realistic phone (extruded titanium body, glass, studio reflections), the app launches out of
// its icon, its screens swipe by, and the phone settles for the closing line.
import * as THREE from "three";
import { ease, GLSL, type Beat, type RevealStyle, type Scene } from "@lumen-deck/engine";
import { defaultScreens, SCREEN_PX } from "../parts/app-screens";
import { bindLogo, LOGO_GLSL, logoSdf, logoUniforms, type LogoSdf } from "../parts/logo-sdf";
import { beatsOf, Cues, display, isPortrait, linear, palette, roundedRectShape, type Palette, type SceneOptions } from "../util";
import { COLORS, SCENE_BASE, num, str, color, type CatalogMeta } from "../meta";

export interface PhoneScreen {
  /** Image URL (or data URL), a canvas you drew, or nothing for a placeholder. */
  image?: string;
  canvas?: HTMLCanvasElement;
  caption?: string;
}

export interface PhoneRevealOptions extends SceneOptions {
  screens?: PhoneScreen[];
  copy?: { launch?: string; end?: string };
  colors?: Partial<Palette>;
  /** Icon art when there is no match cut in: defaults to `brand.logoSvg` on an accent tile. */
  logoSvg?: string;
}

const FOV = 30;
const SCREEN_ASPECT = SCREEN_PX.w / SCREEN_PX.h;
const SCREEN_W = 0.68;
const SCREEN_H = SCREEN_W / SCREEN_ASPECT;
const BEZEL = 0.017;
const BODY = { w: SCREEN_W + 2 * BEZEL, h: SCREEN_H + 2 * BEZEL, d: 0.08, r: 0.115 };
const SCREEN_R = BODY.r - BEZEL;
/** Icon side as a fraction of the screen's width, its corner radius per half side, and where it sits (screen uv). */
const ICON = 0.26, ICON_R = 0.45, ICON_UV = new THREE.Vector2(0.5, 0.56);
/** The icon's tile around the adopted object, per object height. */
const TILE = 1.5;
/** Seconds into beat 2 at which each swipe starts. */
const SWIPE_AT = [0.7, 2.6, 4.5];

const VERT = /* glsl */ `
varying vec3 vN, vW;
varying vec2 vUv;
void main() {
  vec4 w = modelMatrix * vec4(position, 1.);
  vW = w.xyz;
  vN = normalize(mat3(modelMatrix) * normal);
  vUv = uv;
  gl_Position = projectionMatrix * viewMatrix * w;
}`;

// A dark studio: two tall soft boxes, a top light and an accent kicker behind, for reflections.
const ENV = /* glsl */ `
uniform vec3 uKick;
float box(vec3 r, float az, float el, vec2 size) {
  float a = atan(r.x, r.z), e = asin(clamp(r.y, -1., 1.));
  vec2 d = abs(vec2(a - az, e - el)) - size;
  return 1. - smoothstep(-.06, .06, max(d.x, d.y));
}
vec3 env(vec3 r) {
  vec3 c = vec3(.004, .005, .007) + vec3(.012, .014, .02) * smoothstep(-.3, .8, r.y);
  c += vec3(4.2, 4.1, 4.) * box(r, -.95, .15, vec2(.16, .6));
  c += vec3(2.6, 2.65, 2.8) * box(r, 1.15, .3, vec2(.09, .45));
  c += vec3(1.6) * box(r, 0., 1.1, vec2(1.2, .18));
  c += uKick * 2.5 * box(r, 2.6, .1, vec2(.35, .5));
  c += uKick * .25 * smoothstep(.2, -.4, r.y);
  return c;
}`;

const BODY_FRAG = /* glsl */ `
uniform vec3 uCam;
varying vec3 vN, vW;
${ENV}
void main() {
  vec3 n = normalize(vN), v = normalize(vW - uCam), r = reflect(v, n);
  float fres = .04 + .96 * pow(1. - max(dot(-v, n), 0.), 5.);
  float front = smoothstep(.92, .99, n.z), back = smoothstep(.92, .99, -n.z);
  float side = clamp(1. - front - back, 0., 1.);
  // Brushed titanium on the sides (a slightly blurred reflection), black glass front and back.
  vec3 blur = (env(r) + env(normalize(r + vec3(.12, 0., 0.))) + env(normalize(r - vec3(0., .12, 0.)))) / 3.;
  vec3 c = side * (vec3(.42, .42, .44) * blur + vec3(.01));
  c += front * (vec3(.002) + env(r) * fres * .6);
  c += back * (vec3(.02, .021, .024) + blur * .05);
  gl_FragColor = vec4(c, 1.);
}`;

// The lit display, drawn after tone mapping so the app keeps its real colours, under glass.
const DISPLAY_FRAG = /* glsl */ `
uniform sampler2D tScreen;
uniform vec3 uCam;
uniform vec2 uSize;
uniform float uRadius, uGlass, uSheen;
varying vec3 vN, vW;
varying vec2 vUv;
${ENV}
float sdRR(vec2 p, vec2 b, float r) { vec2 q = abs(p) - b + r; return length(max(q, 0.)) + min(max(q.x, q.y), 0.) - r; }
void main() {
  vec3 c = texture2D(tScreen, vUv).rgb;
  vec3 n = normalize(vN), v = normalize(vW - uCam), r = reflect(v, n);
  float fres = .04 + .96 * pow(1. - max(dot(-v, n), 0.), 5.);
  vec3 refl = env(r);
  refl = refl / (1. + refl);
  float band = smoothstep(.3, 1., sin((vUv.x * 1.2 + vUv.y * .8) * 2.6 + uSheen)) * .05;
  c += (1. - c) * (refl * (fres * .5 + .03) + band) * uGlass;
  float d = sdRR((vUv - .5) * uSize, uSize * .5, uRadius);
  float px = fwidth(d);
  gl_FragColor = vec4(c, 1. - smoothstep(-px, px, d));
}`;

// The icon at full resolution on top of the display (close up it is bigger than the screen texture).
const ICON_FRAG = /* glsl */ `
uniform sampler2D tIcon;
uniform float uRadius, uOn;
varying vec2 vUv;
float sdRR(vec2 p, vec2 b, float r) { vec2 q = abs(p) - b + r; return length(max(q, 0.)) + min(max(q.x, q.y), 0.) - r; }
void main() {
  float d = sdRR(vUv - .5, vec2(.5), uRadius);
  float px = fwidth(d);
  gl_FragColor = vec4(texture2D(tIcon, vUv).rgb, (1. - smoothstep(-px, px, d)) * uOn);
}`;

// What the phone shows (display colour): home screen with the icon, then the app growing out of it.
const CONTENT = /* glsl */ `
uniform sampler2D tIcon, tA, tB;
uniform vec3 uW1, uW2, uAccent;
uniform vec2 uIconC;
uniform float uIconH, uApp, uSwipe, uT;
${GLSL.noise}
${GLSL.sdf}
float px;
vec3 tile(vec2 p, vec2 c, float s, vec3 col) {
  float d = sdRoundRect(p - c, vec2(s * .5), s * .5 * ${ICON_R});
  return col * (1. - smoothstep(-px, px, d));
}
void main() {
  vec2 asp = vec2(${SCREEN_ASPECT}, 1.);
  vec2 p = vUv * asp;
  px = 1.5 / ${SCREEN_PX.h}.;
  // Wallpaper: slow brand-coloured light on deep blue.
  float n = fbm(vec3(p * 1.4, uT * .03));
  vec3 c = mix(vec3(.02, .025, .05), uW1 * .55, smoothstep(.25, .85, n) * (1. - vUv.y * .4));
  c = mix(c, uW2 * .7, smoothstep(.55, .95, fbm(vec3(p * 2.1 + 4., uT * .02))) * .7);
  c += vec3(.03, .035, .06) * (1. - vUv.y);
  // A clock widget and a dock of quiet icons around ours.
  float iconS = uIconH;
  vec2 ic = uIconC * asp;
  float a = 0.;
  for (int i = 0; i < 4; i++) {
    vec2 dc = vec2((float(i) + .5) / 4. * asp.x, .075);
    float d = sdRoundRect(p - dc, vec2(iconS * .36), iconS * .36 * ${ICON_R});
    c = mix(c, vec3(.9, .92, 1.) * (.28 + .1 * float(i)), (1. - smoothstep(-px, px, d)) * .55);
  }
  float dock = sdRoundRect(p - vec2(asp.x * .5, .075), vec2(asp.x * .46, .06), .045);
  c = mix(c, c * .6 + .08, (1. - smoothstep(-px, px, dock)) * .5);
  float w = sdRoundRect(p - vec2(asp.x * .5, .86), vec2(asp.x * .4, .075), .05);
  c = mix(c, c * .5 + .06, (1. - smoothstep(-px, px, w)) * .7);
  // Our icon (also drawn as its own layer at full resolution while large).
  float id = sdRoundRect(p - ic, vec2(iconS * .5), iconS * .5 * ${ICON_R});
  vec2 iuv = (p - ic) / iconS + .5;
  c = mix(c, texture(tIcon, iuv).rgb, 1. - smoothstep(-px, px, id));
  // Launch: a rounded window grows from the icon to the full screen.
  float open = uApp;
  if (open > 0.) {
    vec2 half_ = mix(vec2(iconS * .5), asp * .5, open);
    vec2 cen = mix(ic, asp * .5, open);
    float d = sdRoundRect(p - cen, half_, mix(iconS * .5 * ${ICON_R}, .055, open));
    float inside = 1. - smoothstep(-px, px, d);
    vec2 l = (p - cen) / (half_ * 2.) + .5;
    vec2 la = l + vec2(uSwipe, 0.), lb = l - vec2(1. - uSwipe, 0.);
    vec3 app = la.x < 1. ? texture(tA, la).rgb * (1. - .25 * uSwipe) : texture(tB, lb).rgb;
    app = mix(texture(tIcon, l).rgb, app, smoothstep(.15, .6, open));
    c = mix(c, app, inside);
  }
  o = vec4(c, 1.);
}`;

const ICON_DEFAULT = /* glsl */ `
uniform vec3 uA, uB;
${LOGO_GLSL}
void main() {
  vec3 c = mix(uB, uA, smoothstep(0., 1., vUv.y * .8 + vUv.x * .2));
  c += vec3(.25) * smoothstep(.45, 1., vUv.y) * .4;
  float d = logoSd(vUv);
  float px = fwidth(d);
  c = mix(c, c * .55, (1. - smoothstep(-.06, .08, d - .02)) * .35);
  c = mix(c, vec3(1.), 1. - smoothstep(-px, px, d));
  o = vec4(c, 1.);
}`;

const ICON_COPY = /* glsl */ `
uniform sampler2D tSrc;
uniform vec2 uC, uSize;
void main() { o = vec4(texture(tSrc, uC + (vUv - .5) * uSize).rgb, 1.); }`;

const BACKDROP = /* glsl */ `
uniform vec3 uA, uB;
uniform float uIn;
${GLSL.noise}
void main() {
  vec2 asp = vec2(uRes.x / uRes.y, 1.);
  vec2 p = (vUv - .5) * asp;
  vec3 c = mix(vec3(.003, .004, .008), vec3(.01, .012, .022), vUv.y);
  c += uA * .22 * exp(-length(p - vec2(.18, .05)) * 2.4);
  c += uB * .1 * exp(-length(p + vec2(.5, .3)) * 2.);
  float n = fbm(vec3(p * 2., uTime * .02));
  c *= .8 + .4 * n;
  o = vec4(c * uIn, 1.);
}`;

export function phoneReveal(opts: PhoneRevealOptions = {}): Scene {
  const defaults: Beat[] = [{ dur: 6.5, hold: 2 }, { dur: 6.5, hold: 2 }, { dur: 4, hold: 4 }];
  return {
    id: opts.id ?? "phone",
    title: opts.title ?? "In your pocket",
    enterWith: opts.enterWith,
    beats: beatsOf(defaults, opts),
    notes: opts.notes ?? [
      "The logo became an app icon. Pull back: it's a phone. Tap: the app opens.",
      "Everything you need, between two meetings.",
      "Available on iPhone and Android. Say where to get it.",
    ],
    create(ctx) {
      const { gfx, view } = ctx;
      const r = gfx.renderer;
      const pal = palette(ctx, opts.colors);
      const name = ctx.brand.name ?? "App";
      const copy = { launch: opts.copy?.launch ?? `${name}, in your pocket.`, end: opts.copy?.end ?? "On iPhone and Android." };
      const screensIn: PhoneScreen[] = opts.screens?.length ? opts.screens : [
        { caption: "Your day at a glance" }, { caption: "Every message, answered" }, { caption: "The numbers, live" },
      ];
      const textures: THREE.Texture[] = [];
      const logoU = logoUniforms();
      let sdf: LogoSdf | null = null;

      // ---- screen content and icon -------------------------------------------------------
      const screenRT = gfx.target({ w: SCREEN_PX.w, h: SCREEN_PX.h, mips: true, type: THREE.UnsignedByteType });
      const iconRT = gfx.target({ w: 512, h: 512, mips: true, type: THREE.UnsignedByteType });
      const iconC = new THREE.Vector2(ICON_UV.x, ICON_UV.y);
      const content = gfx.pass(CONTENT, {
        tIcon: iconRT.texture, tA: null, tB: null, uW1: display(pal.accent), uW2: display(pal.accent2), uAccent: display(pal.accent),
        uIconC: { value: iconC }, uIconH: ICON * SCREEN_W / SCREEN_H, uApp: 0, uSwipe: 0, uT: 0,
      }, { name: "phone/content.frag" });
      const iconPass = gfx.pass(ICON_DEFAULT, { ...logoU, uA: display(pal.accent), uB: display(pal.accent2) }, { name: "phone/icon.frag" });
      const iconCopy = gfx.pass(ICON_COPY, { tSrc: null, uC: { value: new THREE.Vector2() }, uSize: { value: new THREE.Vector2() } }, { name: "phone/icon-copy.frag" });
      const backdrop = gfx.pass(BACKDROP, { uA: linear(pal.accent), uB: linear(pal.accent2), uIn: 1 }, { name: "phone/backdrop.frag" });

      // ---- the phone ---------------------------------------------------------------------
      const uCam = { value: new THREE.Vector3() };
      const uKick = { value: linear(pal.accent) };
      const bevel = 0.013;
      const bodyGeo = new THREE.ExtrudeGeometry(roundedRectShape(BODY.w, BODY.h, BODY.r), {
        depth: BODY.d - 2 * bevel, bevelEnabled: true, bevelThickness: bevel, bevelSize: bevel * 0.85, bevelSegments: 8, curveSegments: 48,
      });
      bodyGeo.translate(0, 0, -(BODY.d - 2 * bevel) / 2);
      const bodyMat = new THREE.ShaderMaterial({ vertexShader: VERT, fragmentShader: BODY_FRAG, uniforms: { uCam, uKick } });
      const body = new THREE.Mesh(bodyGeo, bodyMat);
      for (const [side, y, len] of [[-1, 0.36, 0.06], [-1, 0.22, 0.11], [-1, 0.07, 0.11], [1, 0.25, 0.17]] as const) {
        const b = new THREE.Mesh(new THREE.BoxGeometry(0.012, len, 0.028), bodyMat);
        b.position.set(side * (BODY.w / 2 + 0.004), y * BODY.h * 0.66, 0);
        body.add(b);
      }
      const screenGeo = new THREE.ShapeGeometry(roundedRectShape(SCREEN_W, SCREEN_H, SCREEN_R), 48);
      const pos = screenGeo.attributes.position;
      const uvs = new Float32Array(pos.count * 2);
      for (let i = 0; i < pos.count; i++) {
        uvs[i * 2] = pos.getX(i) / SCREEN_W + 0.5;
        uvs[i * 2 + 1] = pos.getY(i) / SCREEN_H + 0.5;
      }
      screenGeo.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
      const displayU = {
        tScreen: { value: screenRT.texture }, uCam, uKick, uSize: { value: new THREE.Vector2(SCREEN_W, SCREEN_H) },
        uRadius: { value: SCREEN_R }, uGlass: { value: 0 }, uSheen: { value: 0 },
      };
      const screen = new THREE.Mesh(screenGeo, new THREE.ShaderMaterial({ vertexShader: VERT, fragmentShader: DISPLAY_FRAG, uniforms: displayU, transparent: true, depthTest: false, depthWrite: false }));
      screen.position.z = BODY.d / 2 + 0.001;
      screen.layers.set(1);
      const iconSide = ICON * SCREEN_W;
      const iconU = { tIcon: { value: iconRT.texture }, uRadius: { value: ICON_R * 0.5 }, uOn: { value: 1 } };
      const icon = new THREE.Mesh(new THREE.PlaneGeometry(iconSide, iconSide), new THREE.ShaderMaterial({ vertexShader: VERT, fragmentShader: ICON_FRAG, uniforms: iconU, transparent: true, depthTest: false, depthWrite: false }));
      icon.position.set((ICON_UV.x - 0.5) * SCREEN_W, (ICON_UV.y - 0.5) * SCREEN_H, screen.position.z + 0.0005);
      icon.layers.set(1);
      icon.renderOrder = 1;
      const phone = new THREE.Group();
      phone.add(body, screen, icon);
      const world = new THREE.Scene();
      world.add(phone);
      const camera = new THREE.PerspectiveCamera(FOV, 16 / 9, 0.005, 60);
      const hdr = gfx.target({ samples: 4, depth: true });

      // ---- words ---------------------------------------------------------------------------
      const overlay = ctx.overlay();
      const lineStyle = { font: "display" as const, weight: 800 as const, size: 84, valign: "bottom" as const, color: pal.ink, leading: 1.08, tracking: -0.02 };
      const launch = ctx.text(copy.launch, lineStyle);
      const end = ctx.text(copy.end, { ...lineStyle, size: 64, weight: 700 as const });
      const captions = screensIn.map((s) => ctx.text(s.caption ?? "", { font: "text", size: 48, color: "#c9d0de", valign: "top" }));
      overlay.add(launch, end, ...captions);
      const blur = { style: "blur" as RevealStyle, q: 0, stagger: 0.25 };
      const rise = { style: "rise" as RevealStyle, q: 0 };
      const capReveal = { style: "rise" as RevealStyle, q: 0, by: "line" as const };
      const cues = new Cues(ctx);

      // ---- layout ---------------------------------------------------------------------------
      const L = { dist: 4, x: 0, y: 0, portrait: false };
      const tanHalf = Math.tan((FOV * Math.PI) / 360);
      const relayout = () => {
        const portrait = (L.portrait = isPortrait(view));
        const aspect = view.aspect;
        camera.aspect = aspect;
        camera.updateProjectionMatrix();
        L.dist = portrait ? Math.max(BODY.w / 2 / 0.36 / (tanHalf * aspect), BODY.h / 2 / 0.5 / tanHalf) : BODY.h / 2 / 0.68 / tanHalf;
        const halfW = tanHalf * L.dist * aspect, halfH = tanHalf * L.dist;
        L.x = portrait ? 0 : halfW * 0.36;
        L.y = portrait ? halfH * 0.2 : 0;
        const s = portrait ? 1.9 : 1;
        const rtl = launch.dir === "rtl";
        const pad = portrait ? 110 : 150;
        const w = portrait ? view.x1 - view.x0 - 2 * pad : 820;
        const x = portrait ? (view.x0 + view.x1) / 2 : rtl ? view.x1 - pad : view.x0 + pad;
        const align = portrait ? "center" : "start";
        const y = portrait ? view.y1 - 330 : 560;
        launch.style({ size: 84 * s, maxWidth: w, x, y, align });
        end.style({ size: 64 * s, maxWidth: w, x, y, align });
        for (const c of captions) c.style({ size: 48 * s, maxWidth: w, x, y, align, valign: "bottom" });
      };
      relayout();

      const match = { on: false, c: new THREE.Vector2(0.5, 0.6), h: 0.34 * TILE };
      let iconReady = false;

      return {
        async init() {
          sdf = await logoSdf(opts.logoSvg ?? ctx.brand.logoSvg);
          bindLogo(logoU, sdf);
          logoU.uLogo.value.set(0.5, 0.5, 0.56 / Math.max(1, sdf.aspect), sdf.aspect);
          const drawn = defaultScreens(pal, name);
          for (let i = 0; i < screensIn.length; i++) {
            const s = screensIn[i];
            let t: THREE.Texture;
            if (s.image) t = await new THREE.TextureLoader().loadAsync(ctx.asset(s.image));
            else t = new THREE.CanvasTexture(s.canvas ?? drawn[i % drawn.length]);
            t.colorSpace = THREE.NoColorSpace;
            t.anisotropy = 4;
            t.minFilter = THREE.LinearMipmapLinearFilter;
            textures.push(t);
          }
          iconReady = false;
        },
        enter() {
          cues.reset();
          match.on = false;
          match.c.set(0.5, 0.6);
          iconReady = false;
        },
        resize: relayout,
        adoptFocus(src, c, h) {
          const side = h * TILE;
          iconCopy.u.tSrc.value = src;
          (iconCopy.u.uC.value as THREE.Vector2).set(c[0], c[1]);
          (iconCopy.u.uSize.value as THREE.Vector2).set(side / view.aspect, side);
          iconCopy.render(iconRT);
          iconReady = true;
          match.on = true;
          match.c.set(c[0], c[1]);
          match.h = side;
          return { half: side / 2, radius: (side / 2) * ICON_R };
        },
        update(f) {
          const t = f.t;
          // One curve for the pull-back: log distance, phone moving to its place with the distance.
          const pull = f.k(0, 0.5, 4.2, ease.inOutQuart);
          const app = f.k(0, 4.4, 5.5, ease.outCubic);
          const settle = f.k(2, 0, 3.5);
          let swipe = 0;
          for (const s of SWIPE_AT) swipe += f.k(1, s, s + 0.75);
          swipe = Math.min(swipe, textures.length - 1);
          const index = Math.min(Math.max(textures.length - 2, 0), Math.floor(swipe));
          const frac = swipe - index;
          cues.at(f, "pull", pull > 0.02, "whoosh", { gain: 0.4 });
          cues.at(f, "open", app > 0.03, "pop", { gain: 0.5 });
          for (let i = 0; i < SWIPE_AT.length; i++) cues.at(f, `swipe${i}`, f.at(1) > SWIPE_AT[i] && i < textures.length - 1, "swoosh", { gain: 0.3, pitch: 1.3 });
          cues.at(f, "end", settle > 0.05, "chime", { gain: 0.4 });

          content.u.uApp.value = app;
          content.u.uSwipe.value = textures.length > 1 ? frac : 0;
          content.u.tA.value = textures[app < 1 ? 0 : index] ?? null;
          content.u.tB.value = textures[Math.min(index + 1, textures.length - 1)] ?? null;
          content.u.uT.value = t;
          iconU.uOn.value = 1 - Math.min(1, app / 0.12);

          // Start so close that the icon is the adopted object, same place and size.
          const startH = match.on ? match.h : 0.34 * TILE;
          const c = match.c;
          const d0 = iconSide / (2 * tanHalf * startH);
          const visH0 = 2 * tanHalf * d0;
          const camD = Math.exp(THREE.MathUtils.lerp(Math.log(d0), Math.log(L.dist), pull));
          const w = (camD - d0) / (L.dist - d0);
          const lean = Math.sin(Math.min(swipe, 2) * Math.PI) * 0.05;
          const turn = w * (1 - settle);
          phone.rotation.set(
            (0.06 * Math.sin(t * 0.4) - 0.05) * turn + 0.1 * settle,
            (-0.32 + 0.08 * Math.sin(t * 0.33) - lean) * turn + (L.portrait ? -0.12 : -0.42) * settle,
            0.02 * Math.sin(t * 0.5) * w,
          );
          phone.position.set(L.x * w + (L.portrait ? 0 : -0.25 * settle * w), L.y * w + 0.025 * Math.sin(t * 0.8) * w, 0);
          // Camera offset so the icon sits at c at the start, easing to centred on the phone.
          const ix = icon.position.x, iy = icon.position.y;
          const ox = ix - (c.x - 0.5) * visH0 * view.aspect, oy = iy - (c.y - 0.5) * visH0;
          // Distances are measured from the icon's plane (the glass), so it matches size exactly.
          camera.position.set(ox * (1 - w), oy * (1 - w), camD + icon.position.z);
          camera.lookAt(ox * (1 - w), oy * (1 - w), 0);
          world.updateMatrixWorld();
          camera.updateMatrixWorld();
          uCam.value.copy(camera.position);
          displayU.uGlass.value = w;
          displayU.uSheen.value = t * 0.2 + phone.rotation.y * 3;
          backdrop.u.uIn.value = 0.6 + 0.4 * w;

          blur.q = f.k(1, 0, 0.6);
          launch.show(f.k(0, 5, 6.4, ease.linear), blur);
          rise.q = 0;
          end.show(f.k(2, 0.8, 2.4, ease.linear), rise);
          for (let i = 0; i < captions.length; i++) {
            const on = textures.length > 1 ? Math.max(0, 1 - Math.abs(swipe - i) * 2) : 1;
            captions[i].show(f.k(1, 0.2, 1, ease.linear) * on * (1 - f.k(2, 0, 0.6)), capReveal);
          }
        },
        render(out) {
          if (!iconReady) {
            iconPass.render(iconRT);
            iconReady = true;
          }
          content.render(screenRT);
          backdrop.render(hdr);
          r.setRenderTarget(hdr);
          r.clear(false, true, false);
          camera.layers.set(0);
          r.render(world, camera);
          gfx.post(hdr, out, { exposure: 1, bloom: 0.35, threshold: 1.2, radius: 0.5, vignette: 0.3, grain: 0.02, contrast: 1.04 });
          r.setRenderTarget(out);
          camera.layers.set(1);
          r.render(world, camera);
          camera.layers.set(0);
          overlay.render(out);
        },
        dispose() {
          for (const t of [screenRT, iconRT, hdr]) gfx.free(t);
          for (const p of [content, iconPass, iconCopy, backdrop]) p.dispose();
          for (const t of textures) t.dispose();
          for (const t of [launch, end, ...captions]) t.dispose();
          sdf?.texture.dispose();
        },
      };
    },
  };
}

export const meta: CatalogMeta = {
  kind: "scene",
  id: "phoneReveal",
  title: "Phone reveal",
  description: "The previous scene's focus object becomes an app icon; pull back to a realistic phone, the app launches, its screens swipe by.",
  tags: ["product", "mobile", "app", "launch", "3d", "match-cut-in"],
  options: {
    ...SCENE_BASE,
    screens: { type: "array", description: "App screens (9:19.5): image URL or canvas, with a caption.", items: { type: "object", description: "{ image?, canvas?, caption? }" } },
    copy: { type: "object", description: "On-screen words.", properties: { launch: str("After the app opens.", { default: "<brand>, in your pocket." }), end: str("Closing line.", { default: "On iPhone and Android." }) } },
    logoSvg: str("Icon art when not arriving by match cut.", { format: "svg", brand: "logoSvg" }),
    colors: COLORS,
  },
  beats: { count: 3, seconds: 17, summary: ["Icon held, pull back to the phone, app launches.", "Screens swipe by with captions.", "Phone settles, closing line."] },
  suggestedTransitions: ["cloudDive", "match"],
};
