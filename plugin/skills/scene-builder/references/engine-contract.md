# The minimal engine contract

What a GPU presentation engine needs so scenes stay seekable, smooth and verifiable. Written
from the deck these skills were developed on; any engine that provides these works.

## Deck

- An ordered list of **scenes**; each has an `id`, a `title`, **beats** and presenter notes.
- Routes `#<scene>-<beat>` (1-based) and optionally `@<seconds>`; the deck jumps straight there.
- Input: → / space / clicker next beat, ← back, Home/End, `f` fullscreen, `a` autoplay, `m`
  mute, `n` notes, `p` presenter window, `o` overview, `b` black screen.
- A render loop on `requestAnimationFrame` with automatic quality steps (render scale 1, .84,
  .7, .58) when frames are slow, exposed to scenes as `frame.q`.
- `window.ready = true` once fonts, assets and shaders are warm (the tools wait for it).

## Beat

```ts
{ dur: number; delay?: number; hold?: number; page?: string }
```

Progress `p[b]` runs 0→1 over `dur` once the beat is reached; earlier beats catch up quickly,
later beats rewind, so going back and forth never snaps.

## Frame (passed to update/render every frame)

```ts
t, dt, beat, n, p[],
k(beat, t0, t1, ease?)   // eased 0..1 over seconds t0..t1 of beat
at(beat)                 // seconds into beat
since(beat)              // wall-clock seconds since beat was reached
enter, exit              // incoming / outgoing transition progress (linked transitions)
dir                      // +1 forward, -1 back
q                        // quality factor
view                     // design space: x0,y0,x1,y1,w,h, scale, cam (ortho, y down), toClip/fromClip
```

## Scene instance

```ts
init?()                     // preload, compile shaders (render once offscreen)
enter?(frame) / exit?(frame)
resize?()
update(frame)               // all animation state from frame; no allocation
render(out, frame)          // 3D → HDR target → post → overlay → out
focus?() / focusSize?()     // for match cuts: point and size (uv) of the object to carry over
adoptFocus?(src, c, h)      // incoming side of a match cut
```

## Context (given to create())

- `gfx`: renderer, `target(opts)` (HDR render targets that follow resizes), `pass(frag,
  uniforms)` full-screen passes, `draw(scene, cam, target)`, `copy`, `post(src, out, opts)`
  (bloom, tone map, grade, grain, vignette).
- `text(runs, opts)` → text block (x, y, alpha, scale, width, height, `show(p, {style})`
  reveals, per-glyph `animate`, `in3D()`).
- `overlay()` → draws design-space items over a target.
- `sfx(name, opts)`, `audio.param(name, v)`: synthesized sound, unlocked on first input.
- `tweak(name, value, min, max)`: a live slider in the dev lab, a constant in the build.

## Transition

```ts
{ dur, create(ctx) → { start?(), render({ A, B, p, out, a, b, sa, sb, time }) } }
```

`A`/`B` are both scenes' finished frames; `a.inst`/`b.inst` give access to `focus()` etc.

## Dev lab

A page that holds one scene at a given beat and second, re-renders on every save, shows any
render target raw (colour, exposure, false colour, alpha), lists tweaks, and is scriptable
from the terminal (`shot <scene> <beat> <t> [--size WxH]`, `trans <scene> <p>`, `sheet`).
Without one, `scripts/shoot.mjs --eval` can seek the deck through whatever API it exposes.
