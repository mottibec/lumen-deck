---
name: upgrade
description: Turn an existing presentation (PowerPoint, Keynote exported to PPTX/PDF, a PDF, a reveal.js/Slidev/impress.js HTML deck, or a custom WebGL deck) into a GPU-rendered lumen-deck deck, without losing anything that was in it. Import it to a Deck IR, audit it, write an upgrade plan (original slide → scene, why, options from the slide's real content, transition, placeholders) for human approval, then port it or upgrade it in place and verify. Use when someone hands over a deck and asks to "make it amazing", "upgrade", "modernise", "port", "convert" or "redo" it.
---

# Upgrade an existing deck

You are the director (see `director`) taking over someone's deck. Two promises:

1. **Nothing is lost.** Every line, number, chart value, image and note of the original is in the
   new deck: on screen, in a reveal, or in the presenter notes. Cutting is a decision the human
   approves in the plan, never a side effect.
2. **The human approves before you build.** The plan is cheap to change; a built deck is not.

## 1. Import and look

```sh
studio import <deck.pptx | deck.pdf | deck.html | folder | URL> --out <work>/ir
studio audit <work>/ir            # audit.json + audit.md, plus a frame trace for live decks
```

or the MCP tools `deck_import`, `deck_audit`, `ir_slide`. The IR (`deck.ir.json`) has, per
slide: blocks (text with runs, roles title/subtitle/heading/body/caption, bullet levels; images
in `assets/`; charts with categories and series; tables), boxes in 1920×1080 design units,
background, notes, transitions, builds, timing, and `kpis` (numbers that could be heroes, scored).
`reference/<n>.png` is a render of the original slide; `reference/sheet.png` all of them.

**Read before you plan:** the contact sheet, `audit.md`, and `ir_slide` (or the IR JSON plus
`reference/<n>.png`) for every slide. Note what the importer could not carry (`warnings`): a PDF
has no notes or chart data; a custom engine gives renders only. What the render shows but the IR
lacks, you transcribe from the render, and say so in the plan.

## 2. Find the story in it (storyteller rules)

The audit's arc line (`problem → turn → proof → payoff`) is a heuristic; decide yourself.

- **One idea per scene.** A slide with three ideas becomes three beats or three scenes; three
  slides with one idea become one scene.
- **Open on a feeling, not on the logo.** The title slide usually becomes the opener *after* the
  problem, or a short brand moment (stormToLogo) that earns the name.
- **Agenda slides become chapters**, not a list: a `kineticTitle` per chapter (kicker
  "01 · The problem"), or drop the agenda and let the chapters carry it (say so in the plan).
- **Numbers are heroes.** A KPI buried in a bullet (`kpis` with score ≥ 0.8: %, money, ×) gets
  its own `bigNumber` with the *real* value, unit, and the bullet's sentence as caption.
  Supporting facts (14 ports, 3 countries) go into the caption, kicker or notes.
- **Show the abstract concretely.** A screenshot stays a screenshot (framed, revealed); a
  process becomes cards (workStorm); a place becomes a flight (globeFlight); a space a hologram.
- **Charts keep every value.** Few points rising: `bigNumber` with `sparkline` (the series) and
  the categories in the caption, *or* `slideScene` with `chart` (bars that grow, every label and
  value kept, growth ×). Pick the one that tells the story; never redraw data you don't have.
- **End on the payoff or the ask**, not on "Thank you / Questions?". Keep the thanks and the
  contact as the last beat or the notes.
- **≤ 12 words on screen at once, body ≥ 40 px.** Overflow goes to the next beat or the notes.

## 3. Map slides to scenes

`library_list` / `studio library` shows the catalog; `library_describe <id>` the options and a
preview. Fill options **from the slide's real content** — its words, numbers, images
(`assets/…` paths; port copies them), notes. Typical mappings:

| original | scene | options from the slide |
|---|---|---|
| title slide | `kineticTitle` (aurora/grid/ink) or `stormToLogo` | headline = deck title, subline/tagline = subtitle, brand name |
| agenda | `kineticTitle` chapters, one per section | kicker "0n · …", headline = the section's real question |
| problem bullets | `kineticTitle` (the problem as a statement) + `bigNumber` for its number | the bullet's words; the % as value |
| KPI in a bullet | `bigNumber` | value, unit, decimals, caption = the sentence, kicker |
| chart | `bigNumber` + `sparkline`, or `slideScene` `chart` | values, labels, prefix/unit from the title ("$K") |
| screenshot | `slideScene` `image` (or `phoneReveal` for a phone UI) | `src: "assets/…"`, caption, aspect from `px` |
| comparison / columns | `slideScene` `columns` + `emphasis` on the winning column | headings and every item |
| table | `slideScene` `table` | rows |
| anything else | `slideScene` (bullets, body, caption) | all of its text; it upgrades layout and motion, drops nothing |
| thank you / questions | last beat of the payoff scene, or `kineticTitle` | contact line as subline or caption |

Custom scenes (written with `scene-builder` + `gpu-writer`) are for the one impossible thing per
deck that no catalog entry does; plan them as `catalogId: "custom"` with a description and build
them after port.

**Cuts.** Plan transitions with intent: a **match cut** (`cloudDive`) where an object recurs
(the logo becomes the app icon: stormToLogo → phoneReveal); `lightLeak` for warm chapter changes;
`inkWipe` for a change of mood (problem → turn); `glitchCut` for energy, once; `fade` by default.
Not every cut needs a transition; the same one everywhere is the old deck again.

**Brand.** Take colours from the IR theme or the original's palette, then make them work on a
dark GPU stage (accent bright enough to bloom, paper near black). Write an SVG logo only if the
company is invented or the human provides one; otherwise mark it as a placeholder.

## 4. Write the plan and stop

Write `upgrade-plan.json` (source of truth) next to the IR:

```json
{
  "version": 1,
  "title": "…",
  "brief": "One sentence the audience should leave with.",
  "brand": { "name": "…", "colors": { "accent": "#…", "accent2": "#…", "ink": "#…", "paper": "#…" }, "logoSvg": "<svg …>" },
  "post": "cinematic",
  "scenes": [
    { "from": [5], "catalogId": "bigNumber", "id": "idle-time",
      "options": { "value": 37, "unit": "%", "kicker": "Berth idle time", "caption": "…" },
      "transition": "lightLeak", "why": "The number customers quote back to us, alone on screen.",
      "notes": ["What to say on beat 1", "beat 2"], "placeholder": [] }
  ],
  "dropped": [{ "slide": 2, "why": "Agenda becomes the chapter titles." }]
}
```

- `from` lists the original slides a scene carries (several may merge; a slide may feed several
  scenes). `notes` defaults to the originals' notes; write per-beat notes when you restructure.
- `placeholder` lists everything invented or unconfirmed (logo, colours, a number you inferred).
- Render the human view: `studio plan-md <ir> upgrade-plan.json > upgrade-plan.md`. It has the
  table (original slide → scene, why, options, transition, placeholder) and a **"Nothing lost?"**
  section: words carried, slides not in the plan, lines and chart values not found in any scene.
  Fix every "not carried" line (put it on screen or in notes) or move the slide to `dropped`
  with a reason.

Show the plan and the contact sheet to the human. **Do not port until they approve.**

## 5a. Port (a new lumen-deck deck)

```sh
studio port <ir>/deck.ir.json --plan upgrade-plan.json --out <deck> [--install]
cd <deck> && npm install && npx vite build
```

(MCP: `deck_port`.) Port scaffolds the starter, sets the brand, copies `assets/` to
`public/import/`, and runs the same catalog actions the studio uses (`deck.addScene`,
`deck.setTransition`, `deck.applyPost`), so every step is an ordinary, reviewable source edit.
Then verify like any deck (`verifier`): shoot every scene at 1920×1080 and 390×844 and read
them, `studio trace` for frame times, and the before → after sheet:

```sh
studio compare <ir>/deck.ir.json <deck>/dist/index.html --plan upgrade-plan.json --out before-after.png
```

Look at it critically: is each "after" clearly better *and* carrying everything its "before"
had? Iterate (options with `deck_set_scene_options`, transitions, a different scene) until it is.

## 5b. In place (HTML and custom decks)

When the human wants to keep their project (a reveal.js deck, a custom WebGL engine), work in it
with the same loop instead of porting:

- Open it through the adapter (`deck_open <folder|file.html>`, `studio open`) and check it first
  (`studio check`): you need its scenes, beats and notes to address moments.
- **Keep its look**: fonts, colours, layout grid. Upgrade motion (eased fragments, staggered
  reveals, auto-animate between related slides), transitions (match objects that recur), density
  (split walls of text into fragments, move overflow to notes) and numbers (make the hero big).
- **Never break its build**: change files the way its own authors do, run its own build/dev
  command after each change, and keep diffs small and reviewable.
- Verify with the same tools: `deck_shot` per slide and fragment at 1920×1080 and 390×844,
  `deck_trace` (autoplay) for frame times, and `studio import` again to get fresh renders for a
  before → after sheet against the first import's `reference/`.

## Report

The plan table, the before → after sheet path, shots you read, frame-trace numbers, the
coverage line ("100% of words carried; nothing dropped" or what was dropped and why), and every
placeholder still waiting on the human.
