/**
 * GLSL: `vec3 skyGradient(vec3 dir, vec3 sun)`: linear HDR sky radiance for a view direction
 * (y up) and a sun direction, from night (sun well below the horizon) through blue hour and a warm
 * sunrise band to a pale day sky. Cheap analytic fit, no tone mapping. Also
 * `vec3 sunDisc(vec3 dir, vec3 sun)` for the disc and its halo.
 */
export const skyGradient = /* glsl */ `
vec3 skyGradient(vec3 dir, vec3 sun) {
  float h = sun.y;
  float day = smoothstep(-.18, .3, h);
  float golden = exp(-pow((h + .02) / .13, 2.));
  float y = clamp(dir.y, -1., 1.);
  float up = pow(clamp(y, 0., 1.), .42);
  vec3 zen = mix(vec3(.0015, .0025, .008), vec3(.06, .16, .5), day);
  vec3 hor = mix(vec3(.004, .006, .016), vec3(.42, .58, .85), day);
  vec3 c = mix(hor, zen, up);
  float mu = dot(normalize(dir), sun);
  float toward = pow(mu * .5 + .5, 3.);
  // Sunrise: a warm band along the horizon, strongest toward the sun, rose higher up.
  c += vec3(1.25, .42, .14) * golden * exp(-max(y, 0.) * 6.) * (.25 + .75 * toward);
  c += vec3(.35, .16, .3) * golden * exp(-max(y, 0.) * 2.2) * .35;
  // Blue hour: a cool lift opposite the sun while it is just below the horizon.
  c += vec3(.03, .05, .12) * smoothstep(-.25, -.05, h) * (1. - day) * (1. - up);
  // Below the horizon: dark ground taking a little sky colour.
  vec3 ground = hor * .18 + vec3(.004, .004, .006);
  return mix(c, ground, smoothstep(0., -.04, y));
}
vec3 sunDisc(vec3 dir, vec3 sun) {
  float mu = max(dot(normalize(dir), sun), 0.);
  float warm = smoothstep(.35, -.02, sun.y);
  vec3 col = mix(vec3(2.4, 2.2, 1.9), vec3(3., 1.6, .7), warm);
  return col * (smoothstep(.99985, .99993, mu) * 30. + pow(mu, 900.) * 3. + pow(mu, 40.) * .35);
}
`;
