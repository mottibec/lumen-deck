# lumen-deck

A workspace for GPU-rendered presentations: WebGL keynotes that look like film and play at
120 Hz on stage, built with Claude.

- **Engine** (`packages/engine`): seekable beats and eased ramps, HDR rendering with bloom and
  grading, crisp Canvas2D text (RTL too), synthesized audio, presenter controls, pixel-matched
  cuts, deterministic frames for export.
- **Studio** (`packages/studio`): a Vite plugin serving `/__studio`: timeline with thumbnails,
  multi-view, tweaks, perf HUD, snapshots, a scene library, ⌘K, and Claude in the studio
  (select something on the frame and ask for a change). `--share` makes it a collaborative
  workspace for several people and agents, with a git branch per agent and host review.
- **Scenes** (`packages/scenes`): a catalog of scenes, transitions and post presets you add to
  a deck as code.
- **Any deck** (`packages/protocol`, `packages/adapters`): open reveal.js, impress.js, Slidev or a
  custom engine in the studio.
- **Import** (`packages/importer`): PowerPoint, PDF or HTML in; audit, upgrade plan, port, and a
  before/after sheet out.
- **Automation** (`packages/driver`, `packages/mcp`, `packages/cli`): real-GPU screenshots, frame
  traces, video/PDF export and rehearsal, as the `studio` CLI and an MCP server.
- **Claude Code plugin** (`plugin/`): director, storyteller, scene-builder, gpu-writer, verifier,
  presentation-builder and upgrade skills, plus a verifier agent.

## Quick start

```sh
git clone https://github.com/mottibec/lumen-deck && cd lumen-deck
npm install && npx playwright install chromium
npx studio new ~/my-talk && cd ~/my-talk && npm install && npx studio dev
```

Open the printed URL and add `/__studio`. `npx studio doctor` checks the GPU setup.

## Plugin

```
/plugin marketplace add mottibec/lumen-deck
/plugin install lumen-deck@lumen-deck
```

See `plugin/README.md`, `packages/studio/README.md` and `docs/protocol.md`.

## Development

```sh
npm run typecheck
npm test
npm run dev -w @lumen-deck/example-hello   # http://localhost:5300/__studio
```
