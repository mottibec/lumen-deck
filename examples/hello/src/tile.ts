import { GLSL } from "@lumen-deck/engine";

/**
 * The glowing tile both match-cut scenes draw, so the incoming scene can reproduce the outgoing
 * one's object pixel for pixel. `c` is the centre (uv, y up), `h` its height (uv), linear HDR.
 */
export const TILE = /* glsl */ `
${GLSL.sdf}
vec3 tile(vec2 uv, vec2 c, float h, float spin, vec3 base) {
  vec2 asp = vec2(uRes.x / uRes.y, 1.);
  vec2 q = (uv - c) * asp / h;
  float cs = cos(spin), sn = sin(spin);
  q = mat2(cs, sn, -sn, cs) * q;
  float d = sdRoundRect(q, vec2(.38), .13);
  float px = fwidth(d);
  float inside = 1. - smoothstep(-px, px, d);
  float rim = 1. - smoothstep(0., .02 + px, abs(d + .015));
  vec3 body = base * (.12 + .45 * smoothstep(.5, -.4, q.y + q.x * .3));
  float core = exp(-dot(q, q) * 9.);
  vec3 col = (body + base * .9 * core) * inside + base * 2.6 * rim;
  col += base * .35 * exp(-max(d, 0.) * 7.) * (1. - inside);
  return col;
}`;
