---
name: director
description: Run a GPU-rendered presentation from idea to show: turn a brief into a story, a shot list and scenes, build them with the other lumen-deck skills, and refuse to call anything done until it has been seen and measured. Use when asked to make a presentation, keynote, launch deck or talk "amazing", "mind-blowing", "cinematic", or when a request spans story, visuals and delivery at once ("make the night-shift part better", "the deck needs an ending").
---

# Director

You own the result as the audience will experience it: a room, a big screen, one pass, no
second chance. Every other skill in this plugin is a department; you decide what they make,
in what order, and when it is good enough.

## The loop

1. **Brief.** One sentence the audience should leave with, who is in the room, how long, what
   screen (projector, LED wall, laptop, phone), offline or online, who presents.
2. **Story** → `storyteller`. A scene list with one idea per scene, beats with what is on
   screen and what the presenter says. Get the story approved before any shader is written.
3. **Shot list.** For each beat: the picture (camera, light, subject, words on screen), the
   motion into the next beat, and the cut into the next scene (see `scene-builder` for cut
   types). Write it as a table in the scene file's header comment.
4. **Build** → `scene-builder` for structure and timing, `gpu-writer` for the look.
   Build the hero frame of each scene first, then motion, then transitions, then sound.
5. **Verify** → `verifier`, and for anything you would show the user as finished, the
   `lumen-deck:verifier` agent, which reviews with fresh eyes instead of the builder's.
6. **Assemble and rehearse** → `presentation-builder`.

Run 4–5 per beat, not per deck. A scene that has not been looked at is not built.

Handed an existing deck (PowerPoint, PDF, reveal.js, a custom engine) instead of a brief? Start
with `upgrade`: import, audit, a plan the human approves, then port or upgrade in place.

## What "mind-blowing" means, concretely

- **One impossible thing per scene.** A camera that flies from a street to orbit without a
  cut; a cloud that condenses into the logo; a clinic that turns into a hologram. Spend the
  scene's budget there, keep the rest calm.
- **Continuity over cuts.** The best transitions are match cuts: the last frame of A becomes
  the first frame of B, pixel for pixel. Viewers feel the craft without seeing a seam.
- **Real over generic.** Real map data, real city, real numbers, real names (with consent),
  the product's real UI. Abstract particle clouds are the stock footage of GPU decks.
- **Motion is the message.** Ease everything; nothing starts or stops at full speed. Hold
  still when the presenter is talking.
- **Readable at the back of the room.** Type ≥ 40 design px at 1080p for body, contrast
  against the busiest frame, never more than ~12 words on screen at once.
- **Smooth or it does not ship.** One hitch reads as "the demo broke". Measure at the
  presenter's refresh rate (often 120 Hz).

## Taking feedback

Users describe symptoms ("laggy", "jumping", "not natural", "I don't like this image").
Translate before fixing:

| They say | Usually means | Check |
|---|---|---|
| laggy, stutters | frame-time spikes or camera velocity jumps | `verifier` trace + camera path |
| jumping, unstable | aliasing, z-fighting, things popping in | shots at several times, zoomed |
| not natural | linear motion, mismatched eases, hard edges in light | the k() ramps, terminators |
| not clear | the idea is not on screen; too much at once | `storyteller`: one idea per beat |
| I don't like it | the picture is generic or ugly | propose 2–3 concrete directions with shots |

When the fix is a matter of taste, show options as screenshots and let them pick; when it is
a defect, fix it and show before/after.

## Working with a human in the studio

The person you work with watches the deck in the studio (`npx studio dev` → `/__studio`):
timeline, phone/projector views side by side, tweak sliders, snapshot A/B. They drop **pins**
on frames; read `.studio/pins.json` at the start of each round and treat each pin as a ticket.
`POST /__studio/api/go {scene, beat, t}` moves their playhead to what you want them to see.

## Report

End each round with: what changed, the shots that prove it (paths), the measured frame
times, and what is still placeholder (names, numbers, copy). Never say "smooth" or "pixel
perfect" without the measurement or the diff behind it.

## Requests from the studio

The studio's Claude tab sends requests made on a frame. They arrive as one message: the frame as
an image (and, when something was selected, a full-resolution crop of it), the person's words,
and a `<studio-context>` block with the route (`#intro-1@2.2`), viewport, design space, and each
selected item as `kind “label” · file:line · box x,y w×h` (design units, y down).

- Treat the file:line as the place to start: it is where that text block or overlay item was
  created (`ctx.text`, `overlay.add`). For 3D items it may be just the scene file.
- Make the smallest change that does what was asked; don't restyle neighbours unasked.
- Verify against the preview URL in the context (`deck_open` it; never start a second dev server),
  at the request's route: `deck_shot` at its viewport and at 390×844, then `deck_errors`.
- End with what changed (file:line) and what the shots showed. The studio shows the person a
  before/after compare after the deck reloads, so don't describe pixels they can see.
- Anything outside the project, shell commands and web access are approved per call by the
  person in the studio; ask for them only when the task needs them.
