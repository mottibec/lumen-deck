---
name: presentation-builder
description: Assemble and ship a GPU-rendered presentation: scaffold a deck engine when there is none, order scenes and transitions, build a single offline HTML file, wire the presenter controls, notes and audio, run an optional live audience feed, and rehearse on the real screen. Use when starting a new GPU deck, building or packaging one for a talk, or preparing to present it.
---

# Presentation builder

The deliverable is one file that plays perfectly on the presenter's machine with no network.

## Starting a new deck

`npx studio new <dir> --title "…"` scaffolds a deck on `@lumen-deck/engine`: Vite + TS,
two starter scenes, single-file build, the studio at `/__studio` (`npx studio dev`), and a
`.mcp.json` that gives Claude the `deck_*` tools. `npx studio doctor` checks the machine
(GPU renderer, Chromium, ffmpeg). Then reach for `@lumen-deck/scenes` (storm-to-logo, phone
reveal, hologram build, work storm, kinetic title, big number, globe flight; brand-driven)
before writing a scene from scratch.

In a project with another engine, map it onto `../scene-builder/references/engine-contract.md`.

## Exporting

- `npx studio export --video talk.mp4 --fps 60 --size 1920x1080` renders frame by frame
  (deterministic, any machine, slower than real time). Audio is not exported yet.
- `--stills dir/` (one PNG per beat) and `--pdf handout.pdf` (still + presenter note per page,
  RTL notes supported) for people who were not in the room.

## Assembling

- Scenes in story order (from the `storyteller` table), each with `enterWith` naming the
  transition into it. One standalone entry per talk (e.g. `launch.html` → `--mode launch`),
  so each talk ships only its scenes.
- Fonts and images inlined (base64) and preloaded before `window.ready`; no CDN at showtime.
- Audio is synthesized or inlined. Browsers block autoplay until the first click or key, so
  either the first beat is silent or the deck opens on a "click to start" screen; tell the
  presenter which.
- Presenter notes: one per beat, shown in the presenter window (`p`) on the laptop screen.

## Live audience feed (optional)

A small LAN server: a QR code on screen opens a phone form; messages stream to the deck over
Server-Sent Events. Rate-limit per address, strip markup, cap length, and moderate (an approval
page on localhost) for any real audience. The deck must work identically when the server is
off. Stop the server after the talk; it listens on the LAN.

## Before the talk

- Build, then play the built file start to finish on **the presenting laptop and screen**:
  resolution, refresh rate, projector colour, sound through the venue.
- Run the `verifier` frame trace on the built file at the screen's resolution.
- Power: plugged in, battery saver off (it caps browsers at 30 fps), notifications off,
  display sleep off.
- Have a fallback: the same HTML on a second machine or USB, and a screen recording.
- Know the keys: → next, ← back, `b` black, `n` notes, `f` fullscreen, `a` autoplay.

## Sharing

The single HTML file is the artifact. Before sending it anywhere, check it contains no
private data (real patient or customer names, internal URLs) and that the user wants it
shared; publishing is the user's call.
