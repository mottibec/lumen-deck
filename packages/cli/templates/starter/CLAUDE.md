# {{title}}

A lumen-deck presentation: GPU-rendered scenes (three.js / WebGL2) in `src/scenes/`, assembled
in `src/deck.ts`, built into one offline HTML file by `npm run build`.

## How to work here

- Use the **lumen-deck plugin skills**: `director` for the whole loop (brief → story → scenes →
  verify → rehearse), `storyteller` for the arc and copy, `scene-builder` for beats, cameras,
  overlays and transitions, `gpu-writer` for shaders and looks, `verifier` for checking on the
  real GPU, `presentation-builder` for delivery. If they are missing, install the plugin:
  `/plugin install lumen-deck@lumen-deck`.
- Scenes are pure functions of time: everything on screen derives from the beat and the seconds
  into it (`frame.k`, `frame.at`, `frame.t`). No hidden state, no `Date.now()`.
- **Look before you claim.** The `lumen-deck` MCP server (`.mcp.json`) opens this project in
  real-GPU Chromium: `deck_open`, `deck_info`, `deck_shot` (scene, 1-based beat, t),
  `deck_transition`, `deck_sheet`, `deck_diff`, `deck_trace`, `deck_tweaks` / `deck_set_tweak`,
  `deck_errors`, `deck_reload`, `deck_eval`. Shots are saved in `shots/`. After every visual
  change, shoot the affected beats and read the images; check `deck_errors`.
- Live values: `ctx.tweak("name", value, min, max)` shows a slider in the studio
  (`npm run dev` → `/__studio`); once a value is settled, write it back into the scene.
- Performance: `deck_trace` (or `npx studio trace .`) — keep p95 inside the budget of the
  presentation screen (8.3 ms at 120 Hz).
