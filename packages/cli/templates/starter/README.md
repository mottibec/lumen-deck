# {{title}}

A GPU-rendered presentation built with lumen-deck: three.js scenes,
HDR post, crisp text and transitions, delivered as one offline HTML file.

## Run

```sh
npm install
npx playwright install chromium   # once, for shots, traces and export
npm run dev                       # Vite + the studio at /__studio
```

Keys while presenting: → / space next, ← back, `n` notes, `p` presenter window, `o` overview,
`a` autoplay, `f` fullscreen, `b` black, `?` help. Routes jump straight to a moment:
`#hero-2@1.5` is scene `hero`, beat 2, 1.5 s in.

## Build and deliver

```sh
npm run build                     # dist/index.html, fully self-contained
npx studio rehearse dist/index.html
npx studio export dist/index.html --video talk.mp4 --pdf handout.pdf
```

## Tools

| Command | What it does |
|---|---|
| `studio shoot <target> --scene hero --beat 2` | PNG of an exact moment on the real GPU |
| `studio sheet <target> --scene hero` | contact sheet across a scene or beat |
| `studio trace <target> --scene hero --secs 8` | frame times, hitches, JS per frame |
| `studio diff a.png b.png` | mean / max pixel difference |
| `studio export <target> --video out.mp4 --stills dir/ --pdf out.pdf` | video, stills, handout |
| `studio doctor` | checks Node, Chromium, GPU, ffmpeg |

`<target>` is this folder (starts the dev server), `dist/index.html`, or a URL.

## Layout

- `src/deck.ts` — the deck: title, scene order, brand colours.
- `src/scenes/*.ts` — one file per scene: beats, notes, `create(ctx)` → `update` / `render`.
- `.mcp.json` — registers the `lumen-deck-mcp` server so Claude can open, look at and measure the deck.
