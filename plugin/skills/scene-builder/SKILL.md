---
name: scene-builder
description: Structure and time scenes and transitions in a GPU-rendered (three.js / WebGL) presentation engine: beats, eased ramps, camera paths, overlays and text in design space, linked transitions and pixel-matched cuts between scenes. Use when adding or changing a scene or transition, when motion feels unnatural or a cut between scenes jumps, or when setting up a new deck engine.
---

# Scene builder

Structure first, look second (`gpu-writer`). A scene is a pure function of time: given the
beat and the seconds into it, every value on screen is determined. That is what makes it
seekable, verifiable and smooth.

The engine contract this plugin assumes is in `references/engine-contract.md`. If the
project already has an engine, map its API onto those ideas; if it has none, build that
minimal contract first (the `presentation-builder` skill has the scaffold steps).

## Timing

- Drive everything from ramps: `k(beat, t0, t1, ease)` → 0..1 over seconds `t0..t1` of a
  beat, already eased. Compose them: `closeIn = k(1, 0, 2.2) * (1 - k(2, 0, 2.6))`.
- **Never switch on time** (`if (t > 3)`) for anything visible. Every change crosses a ramp.
- One timeline per scene: `T = OFFSET[beat] + at(beat)` when motion spans beats, so a long
  camera flight is one curve, not pieces glued at beat boundaries.
- Keep one-shot state (sounds, queues, spawned cards) in `enter()` resets; seeking replays a
  beat from its start.
- Sounds only when moving forward in real time (`dir > 0 && dt > 0`).

## Camera

- One smooth function per flight. For huge scale changes (street → orbit), interpolate the
  **log of distance** and blend look-targets with smooth weights such as
  `1 - exp(-(L - d0) / d1)`; linear lerps over 4 orders of magnitude feel like a jump.
- Piecewise eases that meet with different slopes are the #1 cause of "it jumps". Sample the
  camera position over time and check the velocity has no step (the `verifier` skill has the
  check).
- Separate the orbit (slow, sinusoidal, always on) from the story moves; add them.

## Layers and overlay

- 3D renders to a linear HDR target, then post (bloom, tone map, grade), then the overlay.
- Overlay = orthographic camera over a fixed design space (1920×1080, y down), fitted
  (contain) to the window; wider windows extend it. Position UI in design units, read the
  visible rect for edges, and give portrait (phones) its own layout branch.
- Flat stacked layers (ground, roads, water): explicit `renderOrder`, `depthWrite: false`, no
  depth offsets.
- Text: the engine's text blocks (crisp at any scale, per-glyph reveal). Right-to-left text is
  right-aligned and anchored by its right edge.

## Transitions and cuts, from cheapest to best

1. **Dissolve / wipe**: fine between chapters.
2. **Linked**: the next scene is already playing during the transition (`frame.enter`), the
   outgoing scene fades its words on `frame.exit`; motion never stops.
3. **Match cut**: an object in A becomes the same object in B. A exposes `focus()` (uv) and
   `focusSize()`; B's `adoptFocus(src, c, h)` copies A's pixels of that object into its own
   version and starts its camera so it matches in place and size. The transition then
   dissolves only outside the object. Verify at p = 0, 0.02, 0.5, 0.98, 1: the ends must
   equal the neighbouring scenes' frames exactly.

## Checklist per scene

- Hero frame of every beat shot at landscape and portrait.
- Seek to the middle of every beat: it looks right without having played up to it.
- Every value continuous across beat boundaries (shots at the end of beat n and start of n+1).
- No allocation in `update`/`render` (hoist vectors, colours, arrays).
- Presenter notes for every beat.
