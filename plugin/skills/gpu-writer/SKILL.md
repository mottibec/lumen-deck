---
name: gpu-writer
description: Write the look of a GPU-rendered presentation: GLSL shaders, three.js materials, procedural cities, terrain, sky, water, clouds, light, holograms, glass UI, bloom and grading, with anti-aliasing and a per-frame budget that holds at 120 Hz. Use when writing or fixing a shader, when something flickers, shimmers, looks flat, generic or "cardboard", or when a scene is too slow.
---

# GPU writer

Make the frame beautiful, stable and cheap. Structure and timing belong to `scene-builder`;
proof belongs to `verifier`. Look at a screenshot after every shader change.

## Light and colour

- Render **linear HDR**, tone map once at the end (AgX/ACES), grade there. Never tone map in
  material shaders.
- Light tells the time: night = few bright point lights on near-black, cool fill; blue hour =
  desaturated blue land with lights still on; sunrise = a soft, wide, slightly tilted
  terminator with a warm band; day = pale materials, lights off, thin cool haze.
- A **terminator** (day/night line) is never a hard edge: blend over ~1–2 % of the map, tilt
  it, add a warm band just inside the lit side and let city lights linger in the dark side.
- Bloom on emissive things only (threshold ~1), with a small radius; huge bloom = 2012.
- Real data beats noise: satellite imagery, OSM roads and buildings, real coastlines. Keep
  sources and attribution in the repo.

## Anti-aliasing (the cause of "flicker" and "jumping")

- Every procedural edge uses `fwidth`: `smoothstep(-px, px, d)` with `px = fwidth(d)`.
- Thin repeated detail (windows, stripes, grids) fades to its average as it gets smaller than
  a pixel: `mix(pattern, average, smoothstep(.3, 1., fwidth(uv) * freq))`.
- Fields of point lights: pick the grid level per pixel like a mip level,
  `lv = max(log2(length(fwidth(p)) * k), 0.)`, draw points on that grid and cross-fade levels.
  A flat average of lights turns into a beige glare from far away.
- Coplanar layers: render order + `depthWrite: false`, or discard where a layer is covered
  (`if (inside(footprint)) discard;`), never polygon offset fights.
- Things that appear must fade in (`uVis` alpha), never pop.

## Budget

At 120 Hz a frame is 8.3 ms for everything. Rules of thumb:

- No allocation per frame in JS (`new Vector3`, array literals, closures in the loop).
- Full-screen passes are the cost: count them; half-resolution blur/bloom chains.
- Texture taps in loops are the shader cost: one sample where 5 were a blur, mipmaps instead
  of manual averaging.
- Big instanced or merged geometry beats many meshes; frustum-cull what can leave the frame.
- Respect the engine's quality factor (`frame.q`): heavy effects scale with it.
- Compile everything in `init()` (render once offscreen) so the first frame of a scene does
  not hitch.

## Looks that work on stage

- **Hologram / blueprint**: edges only (`EdgesGeometry`), additive, pushed slightly toward
  the camera, a scan front sweeping through, a fine floor grid with fwidth fade, dark glass
  faces at low alpha.
- **Glass cards**: rounded-rect SDF panel, dark translucent fill, a rim in the accent colour,
  an accent bar on the reading side; text from the engine, not textures.
- **Streaks of work**: additive points in design space with a soft core, coloured by agent.
- **Logo from the world**: render the logo as a signed-distance field and let the scene's
  material (cloud, light, water) fill it, so it belongs to the picture.

## When stuck on "make it better"

Propose 2–3 directions, each with a reference look and a screenshot of a quick prototype.
Do not polish a direction the user has not chosen.
