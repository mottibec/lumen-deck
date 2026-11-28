# lumen-deck

A Claude Code plugin for making GPU-rendered presentations (three.js / WebGL keynotes) that
look like film and play perfectly on stage. It gives Claude a crew:

| Skill | Role |
|---|---|
| `director` | Runs the whole thing: brief → story → shot list → build → verify → rehearse. Translates feedback ("laggy", "not natural") into fixes. |
| `storyteller` | The arc, one idea per scene, beats, headlines, on-screen copy (incl. RTL), presenter notes, making abstract things visible. |
| `scene-builder` | Beats, eased ramps, camera flights, overlays, linked transitions and pixel-matched cuts. Includes the minimal engine contract. |
| `gpu-writer` | Shaders and looks: light and time of day, anti-aliasing, holograms, glass UI, the 120 Hz budget. |
| `verifier` | Screenshots on the real GPU, transition endpoints, camera smoothness, frame times. Plus a `verifier` agent for independent review. |
| `presentation-builder` | Scaffolding an engine, assembling a talk into one offline HTML file, audio, presenter controls, live audience feed, the pre-talk checklist. |
| `upgrade` | Takes over an existing deck (PowerPoint, PDF, reveal.js, a custom engine): import to a Deck IR, audit, an upgrade plan for approval, then port or upgrade in place without losing anything. |

Tools in `scripts/` (Node + the project's Playwright):

```sh
node scripts/shoot.mjs <url | page.html#route> [--size 390x844] [--wait 2] [--eval js] [--frames 6 --every .5] [--out f.png]
node scripts/frame-trace.mjs <url | page.html#route> [--secs 8] [--budget 8.3] [--probe js] [--eval js]
```

Both launch Chromium on the real GPU (Metal / D3D11 / Vulkan); plain headless Chromium
renders WebGL in software and hides both the look and the performance.

## Install

The `lumen-deck` repo is the marketplace (`.claude-plugin/marketplace.json` at its root):

```
/plugin marketplace add <path or git URL of lumen-deck>
/plugin install lumen-deck@lumen-deck
```

Projects need `npm i -D playwright && npx playwright install chromium` for the tools.

Once the repo is on a git host, this in a project's `.claude/settings.json` makes Claude Code
offer the plugin to everyone who opens it:

```json
{
  "extraKnownMarketplaces": { "lumen-deck": { "source": { "source": "git", "url": "<git URL>" } } },
  "enabledPlugins": { "lumen-deck@lumen-deck": true }
}
```

## Use

Ask in plain words ("make the opening mind-blowing", "the cut into the phone jumps", "is the
night-shift scene smooth at 120 Hz?"); the right skill loads itself. `/lumen-deck:director`
starts the full loop.

## Update

Bump `version` in `.claude-plugin/plugin.json` and in the marketplace entry, commit, then
`/plugin marketplace update lumen-deck`.
