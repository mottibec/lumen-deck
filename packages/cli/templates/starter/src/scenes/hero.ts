import * as THREE from "three";
import { ease, lerp, type Scene } from "@lumen-deck/engine";

/** A rounded glass card in design space (premultiplied alpha). */
function card(w: number, h: number, accent: THREE.Color) {
  const u = { uSize: { value: new THREE.Vector2(w, h) }, uAlpha: { value: 0 }, uAccent: { value: accent } };
  const mesh = new THREE.Mesh(
    new THREE.PlaneGeometry(w, h),
    new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3,
      transparent: true,
      premultipliedAlpha: true,
      uniforms: u,
      vertexShader: /* glsl */ `precision highp float;
in vec3 position; in vec2 uv;
uniform mat4 modelViewMatrix, projectionMatrix;
out vec2 vUv;
void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }`,
      fragmentShader: /* glsl */ `precision highp float;
in vec2 vUv;
out vec4 o;
uniform vec2 uSize;
uniform float uAlpha;
uniform vec3 uAccent;
void main() {
  vec2 p = (vUv - .5) * uSize, q = abs(p) - uSize * .5 + 24.;
  float d = length(max(q, 0.)) + min(max(q.x, q.y), 0.) - 24.;
  float px = fwidth(d), a = 1. - smoothstep(-px, px, d);
  float rim = 1. - smoothstep(0., 1.5 * px + 1., abs(d + 1.5));
  vec3 col = mix(vec3(.05, .06, .1), uAccent, rim * .8);
  float alpha = max(a * .75, rim * a);
  o = vec4(col * alpha, alpha) * uAlpha;
}`,
    }),
  );
  return { mesh, u };
}

export default {
  id: "hero",
  title: "Hero object",
  enterWith: "dissolve",
  beats: [{ dur: 2.5 }, { dur: 2, hold: 3 }],
  notes: [
    "A lit three.js object turns in the dark; its emissive ring blooms.",
    "The camera eases in and a card slides up with the key point.",
  ],
  create(ctx) {
    const { gfx, view } = ctx;
    const accent = new THREE.Color(ctx.brand.colors?.accent ?? "#7aa2ff");
    const warm = new THREE.Color(ctx.brand.colors?.accent2 ?? "#ffb36b");
    const hdr = gfx.target({ depth: true, samples: 4 });

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(36, 16 / 9, 0.1, 100);
    const gem = new THREE.Mesh(new THREE.IcosahedronGeometry(1.3, 1), new THREE.MeshStandardMaterial({ color: 0xc8d2ec, metalness: 0.35, roughness: 0.3, flatShading: true }));
    gem.position.y = 1.5;
    const ringMat = new THREE.MeshStandardMaterial({ color: 0, emissive: accent, emissiveIntensity: 0 });
    const ring = new THREE.Mesh(new THREE.TorusGeometry(2.2, 0.02, 12, 160), ringMat);
    ring.position.y = 1.5;
    ring.rotation.x = Math.PI / 2;
    const floor = new THREE.Mesh(new THREE.CircleGeometry(10, 80), new THREE.MeshStandardMaterial({ color: 0x0a0d15, metalness: 0.5, roughness: 0.5 }));
    floor.rotation.x = -Math.PI / 2;
    const key = new THREE.PointLight(warm, 30, 12, 1.6);
    key.position.set(3, 4, 2);
    const sun = new THREE.DirectionalLight(0xffffff, 1.4);
    sun.position.set(-4, 7, 5);
    scene.add(gem, ring, floor, key, sun, new THREE.HemisphereLight(0x8aa0ff, 0x05050a, 0.6));

    const overlay = ctx.overlay();
    const panel = new THREE.Group();
    const box = card(640, 220, accent);
    const heading = ctx.text("One idea per scene", { font: "display", weight: 800, size: 48 });
    const body = ctx.text("Every frame is a pure function of the beat and the seconds into it.", { font: "text", size: 26, color: "#c4cbe0", maxWidth: 560, leading: 1.4 });
    heading.x = body.x = -280;
    heading.y = -70;
    body.y = 0;
    panel.add(box.mesh, heading.mesh, body.mesh);
    heading.mesh.renderOrder = body.mesh.renderOrder = 1;
    overlay.add(panel);
    const target = new THREE.Vector3(0, 1.3, 0);

    return {
      update(f) {
        const t = f.t;
        const push = f.k(1, 0, 2, ease.inOutCubic);
        const angle = 0.6 + t * 0.15;
        const radius = lerp(9, 6.5, push);
        camera.position.set(Math.cos(angle) * radius, lerp(2.8, 2.2, push), Math.sin(angle) * radius);
        camera.lookAt(target);
        camera.aspect = gfx.aspect;
        camera.updateProjectionMatrix();
        gem.rotation.set(t * 0.3, t * 0.45, 0);
        ringMat.emissiveIntensity = 6 * f.k(0, 0.3, 2) * f.enter;

        const slide = f.k(1, 0.3, 1.5, ease.outCubic);
        panel.position.set(view.x0 + 120 + 320, view.y1 - 120 - 110 + (1 - slide) * 60, 0);
        box.u.uAlpha.value = slide;
        heading.alpha = body.alpha = slide;
        heading.show(f.k(1, 0.4, 1.4));
        body.show(f.k(1, 0.6, 2, ease.linear), { style: "fade", by: "line" });
      },
      render(out) {
        gfx.draw(scene, camera, hdr, { color: 0x020308 });
        gfx.post(hdr, out, { bloom: 0.8, threshold: 1, radius: 0.55, exposure: 1.1, vignette: 0.3, grain: 0.02 });
        overlay.render(out);
      },
      dispose() {
        gfx.free(hdr);
        heading.dispose();
        body.dispose();
      },
    };
  },
} satisfies Scene;
