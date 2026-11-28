# The Studio Protocol (version 1)

lumen-deck's tools (the studio at `/__studio`, the `studio` CLI, the driver and the MCP server)
never call into a presentation engine directly. They talk to one object on the page,
`window.deck`, and they wait for `window.ready === true`. Anything that puts a conforming object
there can be rehearsed, scrubbed, screenshotted, traced and exported, whatever renders it.

- `@lumen-deck/engine` implements the whole protocol natively.
- `@lumen-deck/adapters` implements it for decks that know nothing about lumen-deck: reveal.js,
  Slidev, impress.js, and any animated page through a virtual clock.
- Your own engine can implement it with an adapter of about a hundred lines (see the template
  at the end).

Types live in `@lumen-deck/protocol` (types only, no runtime). The conformance checker is
`checkDeck(page)` from `@lumen-deck/protocol/check`. You can also run it as `studio check <target>`
or through the MCP tool `deck_check`.

## The model

A deck is a list of **scenes**. A scene has one or more **beats** (the steps a presenter clicks
through) and optionally a **transition** into it. The tools put everything on one time axis, laid
out as autoplay would play it:

```
| transition into 1 | scene 1: beat 1 (delay, dur, hold) | beat 2 … | transition into 2 | scene 2 …
```

- `beat.delay`: seconds before the beat's motion starts.
- `beat.dur`: seconds the motion takes. This is the beat's "t" range.
- `beat.hold`: seconds autoplay lingers after the motion. The default is 3.
- `transition.dur`: seconds of the transition. A **linked** transition overlaps the incoming
  scene, which is already playing.

A position is `(scene, beat, t)`, where `t` is the number of seconds of motion into the beat, or
`(transition into scene, p)` with `p` from 0 to 1. Routes write a position as `#intro-2@1.25`
(1-based beat).

## `window.deck`

```ts
interface DeckHandle {
  readonly protocol: 1;
  readonly capabilities: Capabilities;
  readonly adapter?: string;            // "engine", "reveal", "virtual-clock", …
  readonly config: DeckConfig;          // title, scenes, transitions
  readonly scene: number;               // 0-based; the incoming scene during a transition
  readonly beat: number;                // 0-based
  readonly ready: boolean;
  next(): void;
  prev(): void;
  go(scene: number | string, beat?: number, t?: number): void;
  pause(): void;
  play(): void;
  step(dt: number): void;               // paused: advance dt seconds and render; step(0) re-renders
  showTransition(to: number | string, p: number): void;
  setQuality(q: number | "auto"): void;
  takeFrameTimes(): number[];           // ms, since the last call
  readonly canvas: HTMLCanvasElement | null;
  readonly view: View;                  // design space as fitted: x0 y0 x1 y1 w h aspect ppu
  pick(x: number, y: number): PickItem[];
  pickRect(x: number, y: number, w: number, h: number): PickItem[];
  readonly tweaks: { list(): Tweak[]; set(name: string, value: number): void };
  on(event: "beat" | "scene" | "ready" | "error", fn: (info: unknown) => void): () => void;
  settled?(): Promise<void>;            // async decks: resolves when the last command is on screen
}

interface DeckConfig {
  title: string;
  scenes: { id: string; title: string; beats: { dur: number; delay?: number; hold?: number }[];
            enterWith?: string | { name: string; dur?: number }; notes?: string[] }[];
  transitions?: Record<string, { dur: number; linked?: boolean }>;
}
```

Set `window.ready = true` only once `window.deck` can answer every call. Tools wait for both.

### The rules that matter

1. **`go` is synchronous and lands exactly.** After `go(s, b, t)` returns, `scene === s`,
   `beat === b`, and the next render shows that moment. If your navigation is asynchronous (a
   router or a framework render), implement `settled()`. Tools await it before they capture.
2. **Paused means paused.** After `pause()`, nothing moves on its own: no requestAnimationFrame
   progress, no CSS animation, no video. `step(dt)` advances by exactly `dt`, and `step(0)`
   renders the same frame again.
3. **Render in the same task.** Tools read `deck.canvas` right after `step(0)` or `go()`, in the
   same task. A WebGL canvas therefore works without `preserveDrawingBuffer`.
4. **Same moment, same pixels.** Rendering `(s, b, t)` twice, with any other position in between,
   gives the same image. `checkDeck` verifies this.
5. **Events:** emit `"beat"` whenever the beat changes, and `"scene"` as well when the scene
   changes. Emit `"error"` with `{ kind, message, file?, line? }` for errors the studio should
   list.

### Capabilities

A deck says what it can do so that tools adapt instead of failing.

| field | values | meaning |
| --- | --- | --- |
| `seek` | `exact` · `slide` · `none` | `exact`: any `(scene, beat, t)`. `slide`: scenes and beats, with `t` only for the motion a beat starts. `none`: `next`/`prev` only. |
| `step` | boolean | `pause` + `step(dt)` are deterministic. |
| `transitions` | boolean | `showTransition(to, p)` renders any point of a transition. |
| `tweaks` | boolean | `tweaks.list/set` expose live parameters. |
| `pick` | boolean | `pick`/`pickRect` report what is drawn at a point. |
| `notes` | boolean | `config.scenes[i].notes` holds presenter notes, one per beat. |
| `export` | `frame-exact` · `realtime` · `none` | Whether stepping can produce video frames. |
| `quality` | boolean | `setQuality` changes render scale. Otherwise it is a no-op. |
| `capture` | `canvas` (default) · `page` | `page`: the picture includes DOM. Tools screenshot the page instead of reading `canvas`. |

A method the deck can't support may be absent, or it may throw `Unsupported` (`code: "UNSUPPORTED"`).
`defineAdapter()` and `complete()` fill in the missing parts. Query methods (`pick`, `pickRect`,
`takeFrameTimes`, `tweaks.list`) return empty results. `setQuality` does nothing. Commands
(`step`, `showTransition`, `tweaks.set`) throw `Unsupported`.

A deck without `protocol` (an engine build from before version 1) is treated as having every
capability (`capabilitiesOf()`).

## Writing an adapter

```ts
import { defineAdapter } from "@lumen-deck/protocol";

export const myAdapter = defineAdapter({
  name: "my-slides",
  detect: () => !!window.mySlides,               // called after the page has loaded
  install: async () => {
    const s = window.mySlides!;
    await s.ready;
    return {
      config: { title: document.title, scenes: s.slides.map((x) => ({ id: x.id, title: x.title, beats: [{ dur: 0.5 }] })) },
      capabilities: { seek: "slide", step: false, notes: false },
      get scene() { return s.index; },
      beat: 0,
      ready: true,
      next: () => s.next(),
      prev: () => s.prev(),
      go: (scene) => s.goTo(typeof scene === "number" ? scene : s.indexOf(scene)),
      pause() {},
      play() {},
    };
  },
});
```

`install()` gets a completed handle: `protocol`, `adapter`, `on`, the stubs, and capabilities
filled with `false`/`none`. Put it on the page yourself:

```ts
window.deck = await myAdapter.install();
window.ready = true;
```

### The virtual clock: making any animation steppable

Most engines can't stop their own time. `VirtualClock` (from `@lumen-deck/adapters`) stops it
for them. Install it **before the page's scripts run**. It replaces `requestAnimationFrame`,
`cancelAnimationFrame`, `setTimeout`/`setInterval` (scheduled on virtual time),
`performance.now`, `Date.now` and `new Date()`. It also drives CSS animations and transitions and
Web Animations through `document.getAnimations()` (paused, with `currentTime` set), and
`<video>`/`<audio>` `currentTime`. three.js `Clock`/`Timer` follow `performance.now`, so they need
nothing extra.

- Until `claim()`, everything passes straight through.
- While claimed and playing, time follows the real clock, so the page behaves as usual.
- `pause()` freezes time. `step(dt)` fires due timers in order (each one sees its own due time as
  "now"), then runs one animation frame.
- `seek(ms, fps)`: forward seeks run every frame in between, so pages that integrate per-frame
  deltas arrive in the same state as when playing. The cost is O(Δt × fps) frames: 30 s at 60 fps
  is 1,800 renders. `ffps=0` jumps instead. Backward seeks jump. That is exact for pages that are
  a function of time and approximate for stateful ones. The `seek=replay` option instead reloads
  the page and fast-forwards from 0.
- `track()` / `adoptNew(ms)` / `settle()` let framework adapters hold one transition at any
  point. Mark what is already running, trigger the framework's own navigation, then put only the
  new animations `ms` in. This is how the reveal.js adapter renders a mid-transition frame
  exactly.
- `release()` hands everything back. Pending callbacks and timers move to the real functions.
  The injected bundle does this when it finds a native engine deck.

### Shipping an adapter without changing the deck

`studio open <target>` and the driver serve the deck through a proxy. The proxy puts the
adapter bundle (`/__lumen-deck/adapter.js`) into every HTML page as the first script, so the
clock is in place before the page's code runs. After `load`, the bundle picks an adapter:

1. a native lumen-deck deck already on `window.deck`: hands time back and stays out of the way;
2. reveal.js, then Slidev, then impress.js, by `detect()` (polled for 1.5 s, because frameworks
   start asynchronously);
3. otherwise the virtual clock alone: the page becomes one "timeline" scene, or one scene per
   chapter.

Override the choice with `?adapter=engine|reveal|slidev|impress|virtual|none`, `studio open
--adapter`, or `deck_open { adapter }`. The virtual clock reads `?chapters=0,12.5:Build,30`,
`?duration=40`, `?ffps=60` and `?seek=replay`. It also reads a JSON sidecar next to the deck:
`<page>.deck.json` or `lumen-deck.json`, for example
`{ "duration": 12, "chapters": [{ "t": 0, "title": "Arrival" }, { "t": 4, "title": "Drift" }] }`.

To ship your own adapter, call it from your app's dev entry (the template's `expose()`). You can
also add it to the bundle's adapter list in `packages/adapters/src/select.ts`.

## Conformance

```ts
import { checkDeck, formatCheck } from "@lumen-deck/protocol/check";
console.log(formatCheck(await checkDeck(page)));   // a Playwright Page with the deck loaded
```

The checks cover:

- the protocol version and capability shapes;
- the config: unique ids, finite timings, resolvable transitions, one note per beat;
- `go` by index and by id;
- `next`/`prev` with their events;
- `step` while paused;
- `showTransition` (or a typed `Unsupported`);
- the query methods;
- determinism. A canvas deck's pixels are hashed in the page. A page-captured deck is
  screenshotted when the page supports it.

`studio check <target> [--adapter x]` prints the same report.

## Template: wrapping a custom engine

`packages/adapters/templates/custom-engine.ts` is a commented starting point. It maps your
runner's slides and steps to scenes and beats, maps its clock to `pause`/`play`/`step`, and puts
`go` on its seek. The TODOs mark the decisions only you can make, chiefly how to put your engine at
an exact `(scene, beat, t)` and render it synchronously. If your engine can't seek, report
`seek: "slide"`. Then either let the virtual clock do the time-keeping (claim it before your engine
starts, and the template's `step` becomes `clock.step`), or report `step: false`.
