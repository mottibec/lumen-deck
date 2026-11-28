import * as THREE from "three";

/** A glass card in design space: dark translucent fill, accent rim, accent bar on the reading side. */
export function glassCard(w: number, h: number, accent: string) {
  const c = new THREE.Color(accent);
  const u = {
    uSize: { value: new THREE.Vector2(w, h) },
    uAlpha: { value: 1 },
    uAccent: { value: new THREE.Vector3(c.r, c.g, c.b) },
    uBarRight: { value: 0 },
  };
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
uniform vec2 uSize; uniform float uAlpha, uBarRight; uniform vec3 uAccent;
in vec2 vUv; out vec4 o;
float sdRR(vec2 p, vec2 b, float r) { vec2 q = abs(p) - b + r; return length(max(q, 0.)) + min(max(q.x, q.y), 0.) - r; }
void main() {
  // The overlay is y down, so uv.y = 0 is the card's top edge on screen.
  vec2 p = (vUv - .5) * uSize;
  float d = sdRR(p, uSize * .5 - 1., 26.);
  float px = fwidth(d);
  float a = 1. - smoothstep(-px, px, d);
  float rim = (1. - smoothstep(0., 1.5 * px + 1., abs(d + 1.5))) * (.35 + .65 * (1. - vUv.y));
  float side = mix(p.x + uSize.x * .5, uSize.x * .5 - p.x, uBarRight);
  float bar = (1. - smoothstep(5., 5. + px, side)) * step(abs(p.y), uSize.y * .5 - 40.);
  vec3 fill = mix(vec3(.05, .06, .09), vec3(.09, .1, .15), 1. - vUv.y);
  vec3 col = mix(fill, uAccent, max(rim * .9, bar));
  float alpha = max(a * .78, max(rim, bar) * a);
  o = vec4(col * alpha, alpha) * uAlpha;
}`,
    }),
  );
  return { mesh, u };
}
