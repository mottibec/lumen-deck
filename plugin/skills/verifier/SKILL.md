---
name: verifier
description: Prove a GPU-rendered presentation looks and moves right: screenshots on the real GPU at any beat and size, contact strips across time, transition endpoints compared pixel for pixel, camera paths checked for velocity jumps, and frame times measured against a 120 Hz budget. Use after any visual change, before saying something is done, smooth or pixel-perfect, and when the user reports flicker, stutter, jumps or a seam between scenes.
---

# Verifier

Nothing is done until it has been looked at and measured. Claims need evidence: a screenshot
path, a diff number, a frame-time percentile.

## Tools, best first

1. **lumen-deck MCP tools** (in a lumen-deck project): `deck_open` (project dir, built
   `.html` or URL), `deck_info`, `deck_shot` (scene, beat 1-based, t, size) → the image itself,
   `deck_transition` (to, p), `deck_sheet`, `deck_diff`, `deck_trace`, `deck_tweaks` /
   `deck_set_tweak`, `deck_errors`, `deck_reload`, `deck_eval`. Shots are exact: paused,
   seeked, rendered at the requested moment.
2. **`studio` CLI** (same engine, from a shell): `npx studio shoot|sheet|trace|diff|rehearse|doctor`.
   `studio rehearse dist/index.html` plays the build in a headed browser on the real display
   (the only way to see 120 Hz cadence).
3. **Any other WebGL page**: this plugin's scripts,
   `node "${CLAUDE_PLUGIN_ROOT}/scripts/shoot.mjs" <page#route> --size 390x844 --eval "<seek js>"`
   and `frame-trace.mjs`.

Look at every image you capture; a screenshot nobody looked at proves nothing. Humans leave
feedback as pins in the studio: read `.studio/pins.json` (scene, beat, t, x, y, text) and
shoot each pinned moment before and after the fix.

## What to check

1. **Every beat's hero frame**, landscape (1920×1080) and phone portrait (390×844).
2. **Seek correctness**: the middle of each beat, reached by jumping, looks like the same
   moment reached by playing.
3. **Continuity**: end of beat n vs start of beat n+1; nothing jumps.
4. **Transitions**: frames at p = 0, 0.02, 0.25, 0.5, 0.75, 0.98, 1. The ends must match the
   neighbouring scenes. For match cuts compare pixels, e.g. with a small script over the two
   PNGs (mean and max channel difference inside the object's rect); report the numbers.
5. **Stability**: two frames 1/60 s apart, zoomed on fine detail (windows, lights, grids,
   text edges). Anything that changes without moving is aliasing or z-fighting.
6. **Camera smoothness**: sample the camera position every 1/120 s across the move (in the
   page or by porting the camera function to a script); compute speed and its change per
   step. A step in speed or a spike in acceleration is a visible jolt; report where.
7. **Frame time**: median, p95, p99, max, hitches over the budget. 120 Hz screens need
   p99 ≤ ~8.3 ms of work; headless Chromium paces at 60 Hz, so also confirm in the
   presenter's real browser (a rAF delta loop in the console, or via a browser tool). A
   steady ~33 ms everywhere means the browser is capped (battery saver), not the deck.
8. **Console**: zero errors and shader warnings.

## Reporting

```
scene-3 (night shift), built deck, 1920×1080 + 390×844
  ✓ 5 beats shot: shots/s3-b1.png … (looked at each)
  ✓ match cut storm→pocket: mean Δ 0.4/255 inside the logo rect, max 3
  ✗ beat 4 at 2.1 s: camera speed steps from 3.1 to 5.4 u/s (piecewise ease) → fix in scene-builder
  frame time p50 8.2 p95 8.6 p99 11.9 max 24 ms, 2 hitches at 5.03 s
```

Report failures as plainly as passes. If something could not be checked (no GPU, no
browser), say so; never imply it was.

For an independent review, use the `lumen-deck:verifier` agent: it gets the files and the
claims, not the builder's reasoning.
