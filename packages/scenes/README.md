# @lumen-deck/scenes

Cinematic, brand-parameterised scenes, transitions, post presets and parts for
[`@lumen-deck/engine`](../engine). Every scene is a factory `fooScene(options) → Scene`: colours
default to `ctx.brand`, copy and timing are options, and right-to-left copy mirrors the layout.

```ts
import { defineDeck } from "@lumen-deck/engine";
import { stormToLogo, phoneReveal, workStorm, bigNumber, transitions } from "@lumen-deck/scenes";

export default defineDeck({
  title: "Launch",
  brand: { name: "Northwind", colors: { accent: "#5b8cff", accent2: "#ffb25e" }, logoSvg },
  transitions,
  scenes: [
    stormToLogo({ copy: { tagline: "Calm, at any scale." } }),
    phoneReveal({ enterWith: "cloudDive" }),           // the logo becomes the app icon
    workStorm({ total: 1284, enterWith: "glitchCut" }),
    bigNumber({ value: 31.5, decimals: 1, unit: "hrs", sparkline: [3, 6, 9, 14, 31.5] }),
  ],
});
```

`examples/gallery` tells a short story with all of them (one chapter in Hebrew):
`npm run dev -w @lumen-deck/example-gallery` (port 5302). Everything is also described as data
in `catalog` (see [Catalog](#catalog)).

## Scenes

### `stormToLogo` — storm to logo
Rain and lightning under a perspective cloud ceiling; the clouds part, one cloud condenses into the
logo (a distance field of `brand.logoSvg`), the sun rises behind it, the headline arrives.
Exposes `focus()` / `focusSize()` on the logo for a match cut out.
Options: `logoSvg`, `copy { storm, clear, headline, tagline }`, `logoHeight`, `strikes`, `colors`.

![stormToLogo](previews/stormToLogo.png)

### `phoneReveal` — phone reveal
`adoptFocus` copies the previous scene's focus object into the app icon, the camera starts so close
the icon is that object in place and size, then pulls back on a log scale to a realistic phone
(extruded titanium, glass, studio reflections), launches the app out of its icon and swipes its
screens. Options: `screens [{ image | canvas, caption }]` (placeholders in the brand's colours by
default), `copy { launch, end }`, `logoSvg`, `colors`. Portrait has its own layout.

![phoneReveal](previews/phoneReveal.png)

### `hologramBuild` — hologram build
A space described as boxes (`{ at, size, color }`, metres) as a blueprint hologram: additive edges
nudged toward the camera, glass faces, an fwidth floor grid woken by a scan ring; boxes drop in and
assemble, then everything turns solid and lit with contact shadows, on one ramp.

![hologramBuild](previews/hologramBuild.png)

### `workStorm` — agents at work
Named agents (`{ name, color }`); one thread told in full as glass task cards (linked to the agent
working them, ticked done by a badge drawn in the shader); then the storm: every other task
streaks from its agent into the stack while a rolling counter lands on `total`. RTL copy mirrors
the whole layout.

![workStorm](previews/workStorm.png)

### `kineticTitle` — headline over a living background
`background: "aurora" | "ink" | "grid" | "particles"`, word and line reveals, `kicker`, `align`,
`post` overrides (e.g. a preset).

![kineticTitle](previews/kineticTitle.png)

### `bigNumber` — a number with a physical count
Rolling drums: the low digit spins blurred, higher digits click over with a little overshoot,
leading digits fade in and the number glides to stay centred; `unit`, `caption`, `kicker`, and an
optional `sparkline` drawn on as a glowing line that blooms.

![bigNumber](previews/bigNumber.png)

### `globeFlight` — orbit to street
A stylised Earth at night (a hand-made coarse land mask, procedural terrain and clouds), city
lights on a per-pixel grid level so they sparkle instead of smearing, a soft terminator sweeping
into day, and one flight from orbit down to `target { lat, lon, label }`, distance in log space.

![globeFlight](previews/globeFlight.png)

## Transitions

Register with `transitions` (`{ cloudDive, lightLeak, inkWipe, glitchCut }`). Each is exactly the
outgoing frame at p = 0 and the incoming one at p = 1.

| | |
|---|---|
| `cloudDive` — match cut: keep the focus object, dissolve the world corners-inward along a cloudy front ![](previews/cloudDive.png) | `lightLeak` — linked; a warm anamorphic leak, scenes cross under its peak ![](previews/lightLeak.png) |
| `inkWipe` — ink blooms from a few points with a dark fringe ![](previews/inkWipe.png) | `glitchCut` — 0.55 s of slices, block swaps and colour split ![](previews/glitchCut.png) |

## Post presets

`postPresets.cinematic | neon | film | clean | night | day` are `PostOptions` for
`ctx.gfx.post(src, out, preset)` (spread and override). Previews: `previews/post.<name>.png`.

## Parts

- `GlassCard` — overlay glass panel: rounded-rect SDF, lit edge, shadow, accent rim and bar on the
  reading side, animated done badge (`place(x, y, w, h, alpha, done, glow)`).
- `Streaks`, `Links` — instanced glowing segments in design space, refilled per frame without
  allocation (`begin`, `add`, `end`).
- `Counter` — rolling-digit counter from a digit atlas (no text re-raster while counting).
- `logoSdf(svg)` — rasterise an SVG to a signed distance field (exact EDT); `LOGO_GLSL` and
  `logoUniforms()` place it in a pass (`logoSd(uv)` in logo heights).
- `skyGradient` — GLSL `skyGradient(dir, sun)` and `sunDisc(dir, sun)`, night through sunrise to day.
- `shot`, `orbitCamera`, `sway`, `flight(a, b)` — camera shots and one-curve flights with log
  distance and the target following the distance.
- `landMask()` — the globe's coarse equirectangular land mask.

Subpath exports `@lumen-deck/scenes/util`, `/meta` and `/parts/*` expose the helpers the scenes
themselves use, so a scene ejected into a project (`studio eject <sceneId>`) keeps compiling.

## Catalog

`catalog` lists every scene, transition, post preset and part with `{ kind, id, title,
description, tags, options (JSON-Schema-like; colours have format "color" and a brand key),
beats, suggestedTransitions, example }`. `create(id, options)` builds a scene, transition or post
preset from data. `npm run catalog -w @lumen-deck/scenes` rebuilds the gallery and renders, from its `?catalog`
deck in one real-GPU browser, a still `previews/<id>.png` (1280×720) and four hover frames
`previews/<id>-<n>.png` (480×270) per entry, which the studio's Library cycles on hover
(`-- --frames-only`, `-- --only bigNumber,inkWipe`, `-- --no-build`).

## Development

`npm test -w @lumen-deck/scenes` (pure helpers: logo SDF sizing and the distance transform,
flights, counter drums, storm timing, sparkline, catalog), `npm run typecheck -w @lumen-deck/scenes`.
