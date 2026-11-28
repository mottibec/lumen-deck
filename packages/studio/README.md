# @lumen-deck/studio

A rehearsal and inspection studio for lumen-deck presentations. A Vite plugin serves it at
`/__studio` on the dev server; it has no effect on `vite build`.

```ts
// vite.config.ts
import { defineConfig } from "vite";
import { lumenDeck } from "@lumen-deck/studio/vite";

export default defineConfig({ plugins: [lumenDeck()] });
```

Open `http://localhost:5173/__studio`. The studio embeds the deck page (`/?studio`) in a
same-origin iframe and drives it through `window.deck`. With `?studio` the engine shows no
presenter UI or start card; the studio owns the keyboard and the clock.

Options: `path` (default `/__studio`, under Vite's base), `deck` (deck page relative to the base,
or used as is when it starts with `/` or `http`; default the index page), `decks` (several decks in
one studio, see below), `dataDir` (default `.studio`), `project` (browser-storage key, default the
folder name), `claude` (see [Claude in the studio](#claude-in-the-studio); `false` turns it off),
`share` (see [Working together](#working-together)), `agents` (see [Agents](#agents-a-branch-per-request)).

```ts
lumenDeck({ decks: { main: "index.html", launch: "launch.html" } }) // a deck switcher in the top bar
```

The studio works with any deck that speaks the [Studio Protocol](../../docs/protocol.md). It
feature-detects the rest: `deck.transitionOf()` for the timeline (else the config), `deck.quality`
and `deck.refreshHz` for the perf HUD (the frame budget defaults to the measured refresh),
`deck.settled()` before captures, and `deck.capabilities`: what a deck can't do (pick, step, tweaks,
quality, transitions) is greyed out with the reason. Decks captured as a page (`canvas: null` or
`capture: "page"`, e.g. reveal.js) get thumbnails and snapshots rendered by the dev server with
`@lumen-deck/driver` (`GET /__studio/api/shot?scene=&beat=&w=&h=`), or a titled placeholder.

## What's in it

- **Timeline**: every scene is a block on alternating lanes, so each transition shows as the
  overlap between two blocks (orange: plain, green: linked). Beats are segments sized by delay
  (hatched) + duration (solid) + hold (light). Thumbnails and the hover preview come from a hidden
  headless copy of the deck, so the view you're looking at never moves. Drag anywhere to scrub; in
  a transition region the studio calls `deck.showTransition(to, p)`.
- **Transport**: at 1× forward the decks play live (real frame pacing and transitions) and are
  advanced at beat boundaries; any other speed, reverse, loop or scrub seeks every frame with
  `deck.go(scene, beat, t)`. The axis is autoplay timing: a beat lasts `delay + dur + hold`
  (hold defaults to 3 s).
- **Viewports**: 16:9 1920×1080, 16:10 1440×900, 4:3 1024×768, phone 390×844, 21:9 2520×1080.
  Each deck renders at its real size and is scaled to fit. Multi-view shows 2–4 of them side by
  side, in sync.
- **Inspector**: scene and beat timing, the presenter note (edits stay in the studio; "Copy" and
  "Copy notes[]" put them on the clipboard), tweaks (`ctx.tweak`) as sliders. Tweak values
  persist per project in localStorage and are re-applied after every reload. "Copy as code"
  gives `ctx.tweak("name", value, min, max);` lines for the changed ones.
- **Perf HUD**: frame times from `deck.takeFrameTimes()` while playing live at 1×, median / p95,
  render quality, display refresh (measured from rAF), warnings against a 120 or 60 Hz budget, and
  a quality override.
- **Errors**: shader errors (file:line and source excerpt), runtime errors (stack) and Vite build
  errors from the embedded decks. Click one to copy it.
- **Snapshots**: PNG of the current frame at the deck's full resolution (downloaded and kept in a
  strip). Compare two with a split slider or an amplified difference image, with mean / max
  difference and the share of pixels that differ.
- **Comments**: press P, click the frame, type a note. Each is a thread (replies, resolve / reopen,
  `@name` mentions, a thumbnail of the frame), filtered by open / resolved / mine; click one to jump
  to its frame. `@claude` in a comment or reply (or the **@claude** tick) sends it to Claude as a
  request about that spot. Threads are shared live (see below) and mirrored to `.studio/pins.json`.
- **Agents**: every Claude request with its author, status, branch, changed files and cost; switch
  the views to an agent's version, A/B compare it with main, review the diff, accept or reject.
- **Library** (G): every catalog entry (scenes, transitions, post presets, parts, and the project's
  own `studio-library/` entries) as a grid; hovering a card plays its preview frames. Search, kind and
  tag filters; click for details (options, beats, suggested transitions, where the deck uses it). See
  [Library](#library).
- **Command palette** (⌘K / Ctrl+K): fuzzy search over every studio command, every catalog action,
  every library entry ("Add scene: Big number", "Transition → Ink wipe for 'orbit'",
  "Post → Cinematic (all)") and every beat ("Go to orbit beat 2"). Recent commands come first. What
  your role can't do is greyed out with the reason.
- **Shortcuts** (?): the cheat sheet, grouped by area, is also where you rebind keys (see
  [Keyboard](#keyboard)).
- **Select** (S): hover the frame to see what's under the pointer (outline, label and the
  `file:line` that created it); click selects, shift-click adds, drag selects a region.
- **Claude**: ask for changes to what you selected; see below.
- **Hot reload**: when Vite reloads the deck, the studio restores the position and tweaks and
  re-renders the thumbnails.

## Working together

One person (the host) runs the studio on their laptop and shares it:

```sh
studio dev --share            # teammates on the same network
studio dev --share --tunnel   # plus an encrypted Cloudflare quick tunnel for remote people
```

(or `lumenDeck({ share: true })` / `{ share: { tunnel: true } }`). The dev server then listens on
the LAN and prints two invite links per address, **editor** and **viewer**, and a QR code; the
host's **Share** button shows them again. `--tunnel` needs [`cloudflared`](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/)
(`brew install cloudflared`); without it the studio says so and stays LAN-only. Nothing is stored
in a cloud: the session lives as long as the host's dev server.

- **Access**: every request (studio, deck page, source files, `/@fs`, the API, the event stream,
  Vite's HMR socket, the collaboration socket, agents' previews) needs the room token, which the
  invite link (`?join=<token>`) stores as an HttpOnly cookie. Without one: 401. Wrong tokens count
  per address; 20 in 10 minutes block that address for 10 minutes (429). Tokens are new on every
  start, so old links die with the server. Requests from the host's own machine (loopback, not
  forwarded by the tunnel) are the host and need no token, so local tools keep working. Sharing
  off (default): the server stays on localhost and everyone is the host, as before.
- **Roles**: the **host** does everything and alone approves agents' out-of-policy actions (others
  see "waiting for host") and accepts their work (`agents: { accept: "editors" }` lets editors
  accept too). **Editors** comment, start, stop and reject agents; their Library changes go to review
  (see [Library](#library)). **Viewers** watch, pin, comment and browse the Library; they can't start,
  approve, accept or reject, or change the deck (buttons disabled, and the server refuses). In the
  shared comment threads a viewer may add threads and replies, and change or delete only the ones they
  made in this session: the server checks every Yjs update from a viewer and puts back anything else
  in the same transaction (others never see it; the viewer's copy is rewound). Over REST, viewers can
  only reply.
- **Presence**: on first join you pick a name and colour (kept in the browser; click your avatar to
  change it). Everyone's cursor shows on the frame in design-space units (the same spot at any
  viewport size), their selection as an outline, and their playhead as an avatar on the timeline.
  Click an avatar (top bar or timeline) to **follow** that person's playhead, view and version;
  esc stops. The host's **Present** makes everyone follow them.
- **Sync**: a Yjs document per project over a websocket served by the plugin
  (`/__studio/api/collab/project`, y-protocols sync + awareness), saved to
  `.studio/collab/project.yjs` (debounced) and mirrored to `.studio/pins.json`. An existing
  `pins.json` is imported once.

**Security of the link.** Anyone holding an invite link can read the project's files through the
dev server (sources, anything Vite serves, `/@fs` within its allow list) while the studio runs, and
an editor link can start agents that edit the project (in their own worktrees, merged only by the
host). Share links only with people you trust, over a private channel; stop the server to revoke
them. LAN links are plain http: someone on the same network who can sniff traffic can see the token,
so prefer the tunnel (https) on networks you don't trust. Names are self-declared, not verified.

## Agents: a branch per request

When the project is a git repository with at least one commit, each Claude request runs as its own
agent in its own worktree:

1. `.studio/` is added to the project's `.gitignore` if git doesn't ignore it yet.
2. The host's uncommitted changes (edits and untracked, not ignored files) are snapshotted into a
   commit built in a throwaway index (`git read-tree HEAD` + `git add -A` + `git commit-tree`),
   so the host's index and files are untouched. The worktree `.studio/worktrees/<slug>` is created
   on a new branch `studio/<slug>` from that snapshot (or HEAD when there's nothing uncommitted).
3. Nothing is installed: `node_modules` is a symlink to the project's.
4. A Vite dev server is started in the worktree (its own config, so its own `lumenDeck()` in worker
   mode: no UI) on 127.0.0.1 and a port from `agents.ports` (default the 10 after the dev
   server's), with base `/__studio/v/<slug>/`. The host's server proxies that path (HTTP and HMR)
   behind the same token, so the preview is same-origin with the studio.
5. The agent runs with that worktree as its cwd and that server as its preview.

At most `agents.max` (default 3) run at once; more wait in the queue. A follow-up in the same Claude
thread continues in the same worktree. **Review**: the top bar's version switch (`main | <job>`)
reloads every view at the same moment in that version; **A/B** renders main and the job at the
current moment and opens the compare; **Review** shows the diff against where the agent started.
**Accept** commits leftovers as the requester (author `Name <name@lumen-deck.invalid>`, message from
the request, with a `Co-Authored-By: Claude` line), replays the agent's commits onto the host's
HEAD at the time (dropping the snapshot), and runs `git merge --no-ff` into the host's current
branch, but only if the host has no uncommitted changes in the touched files; otherwise, or on a
conflict (the merge is aborted and the files listed), it offers **Apply as uncommitted**
(`git apply` into the host's working tree). Nothing is ever forced. **Reject** removes the worktree
and the branch. On exit the previews stop and worktrees are removed; finished jobs keep their work
committed on their branch for review next time.

Not a git repository (or `agents: false`): agents edit the project itself, one at a time, as before.

```ts
lumenDeck({ agents: { max: 3, ports: [5304, 5309], accept: "host" } })
```

API: `GET /__studio/api/agents/:slug/diff`, `POST …/:slug/accept | apply | reject | preview`.

## Library

The Library tab (G) and the palette are a front end to the catalog actions of
[`@lumen-deck/actions`](../actions), the same ones agents call over MCP.

- **Add a scene**: drag a scene card onto the timeline (a marker shows the gap it lands in) or press
  **Add after current scene**. A form is generated from the entry's option schema: colours as pickers
  defaulting to the deck's brand, enums as selects, numbers with a range as sliders, strings, string
  and number arrays as lists, other objects as JSON; the shared scene options (id, title, enterWith,
  beats, notes) under "More options". It starts from the entry's example. Every change runs a dry run
  and shows the diff; **Apply** writes it.
- **Transitions**: drop a transition card on the gap between two scenes (or use the palette) to set
  the transition into the second one (`deck.setTransition`).
- **Post presets**: drop on a scene block, or apply to the current scene or all of them
  (`deck.applyPost`). Scenes without a `post` option get the exact code change instead.
- **Edit a library scene**: with the playhead on a scene made by a library (or ejected) factory, the
  Inspector shows its options as the same form, filled from the deck's source (`deck.outline` returns
  each factory call's literal options; code shows read-only). Apply merges the changed options
  (`deck.setSceneOptions`; ↺ removes one). **Eject to customise**, **Move** and **Remove** (asks
  first) are there too.
- After Apply the studio waits for the hot reload, seeks to the scene (or its transition) and flashes
  its timeline block.

Who changes what: the **host**'s changes go into the working tree. An **editor**'s change, when the
studio has worktrees (a git repo with a commit, Claude on), becomes an agent-free job: the action runs
in its own worktree on branch `studio/<slug>`, with a preview, and lands on the Agents board as a
**library** job ("Send for review") for the same View / A/B / Review / Accept / Reject flow as an
agent's. Accepting commits it as the editor, with no Claude co-author line. Without worktrees, editors
apply directly, as agents do then. **Viewers** browse only.

API (all under the studio prefix):

- `GET api/library`: every entry with its options, beats, preview URL and hover frames.
- `GET api/library/preview/(library|project)/<file>.png`: previews (`@lumen-deck/scenes/previews`
  or the project's `studio-library/`).
- `GET api/actions`: the actions with their input as JSON Schema.
- `POST api/actions/:id { input, dryRun }`: run one. Reads and dry runs: everyone. Changes: the
  host; editors get `403 { review: true }` when worktrees exist; viewers 403.
- `POST api/library/jobs { action, input, title, author, context }`: an editor's change as a job
  (a dry run on the host's tree first, so bad input fails at once). `201` with the job.

## Human ↔ agent parity

Every palette command that changes the deck is a catalog action, and every catalog action is an MCP
tool (`packages/mcp/src/catalog-tools.ts`), so an agent can do what a person can. Studio-level tools
for agents are in `packages/mcp/src/studio-tools.ts`.

| Studio (Library, Inspector, ⌘K) | Action | MCP tool |
| --- | --- | --- |
| Library grid, search, filters | `library.list` | `library_list` |
| Entry details | `library.describe` | `library_describe` |
| Deck outline (palette), Inspector prefill | `deck.outline` | `deck_outline` |
| Add scene: … / drag onto the timeline | `deck.addScene` | `deck_add_scene` |
| Transition → … / drop on a gap | `deck.setTransition` | `deck_set_transition` |
| Post → … / drop on a scene | `deck.applyPost` | `deck_apply_post` |
| Inspector: Apply options | `deck.setSceneOptions` | `deck_set_scene_options` |
| Inspector: Move | `deck.moveScene` | `deck_move_scene` |
| Inspector: Remove | `deck.removeScene` | `deck_remove_scene` |
| Inspector: Eject to customise | `deck.ejectScene` | `deck_eject_scene` |
| Save a scene to the project library | `library.saveFromProject` | `library_save` |
| Go to … beat n, ← →, timeline | control API `POST api/go` | `studio_go` |
| Where the playhead is | control API `GET api/state` | `studio_state` |
| Comments tab | `GET api/pins` | `studio_comments` |
| Comment / reply (as "Claude") | `POST api/pins`, `PATCH api/pins/:id` | `studio_comment` |

Playback, views, panels, snapshots, Share and Present are the person's own studio and have no agent
tool. The studio starts the MCP server for its agents with `LUMEN_DECK_URL` set, so the `studio_*`
tools reach it; elsewhere pass `studio` (the studio's URL) or open the deck's dev server with
`deck_open`. Smoke test: `npx tsx packages/mcp/test/studio-smoke.ts http://localhost:5173/__studio`.

## Keyboard

Every command lives in one registry (`src/client/commands.ts`) with its default keys; the palette,
the cheat sheet and the keyboard all read it. Press **?**, click a binding (or **+**) and press the new
keys; ⌫ removes it, esc cancels. A key bound to two commands is flagged red. Your bindings are kept
per user in localStorage (`lumen-deck:keys`, only what differs from the defaults) and **Export** /
**Import** as JSON (`{ "bindings": { "multi": ["x"] } }`).

| Key | |
| --- | --- |
| ⌘K / Ctrl+K | command palette (also while typing) |
| space | play / pause |
| `,` `.` | ± 1 frame (`<` `>`: 10) |
| ← → | previous / next beat; with shift, scene |
| J K L | shuttle: reverse, stop, forward (repeat to double up to 8×) |
| shift+L | loop the current beat |
| `[` `]` | playback speed 0.25×–2× |
| Home End | start / end |
| 1–5 | viewport preset (in multi-view: add / remove) |
| M | multi-view |
| S | select mode (click, shift-click, drag a region; esc clears) |
| C | ask Claude (focus the composer); compare when Claude is off |
| ⇧S / ⇧C | snapshot / compare |
| P | drop a comment |
| H | perf HUD |
| I / G / E | Inspector / Library / Errors tab |
| `=` `-` `0` | zoom the timeline / fit (also ctrl/⌘+wheel) |
| ? | shortcuts (and rebinding) |
| esc | cancel / close |

## Claude in the studio

Tag Claude on a frame and ask for a change. Press **S**, select the headline (or drag a region),
press **C**, type "make this warmer and a bit smaller", ⏎. Claude edits the scene, verifies it
with real-GPU shots, and the deck hot-reloads; the studio returns to the same moment and opens a
**before / after** compare.

- **What Claude gets**: your text; the frame as a PNG (scaled to ≤ 1920 px); a full-resolution
  crop of the selection; and a short context block: the route (`#intro-1@2.2`), viewport, design
  space, each selected item with its kind, label, box and source (`src/scenes/intro.ts:40`), the
  presenter note and open errors. Chips above the text box show (and toggle) these attachments.
- **The conversation** streams into the Claude tab: text, tool activity ("Editing
  src/scenes/intro.ts", "Shooting #intro-1@2.2 at 390x844"), collapsible diffs and the answer.
  Without worktrees requests queue and run one at a time. **Stop** aborts. Threads continue one Claude session
  ("+ New" starts another) and survive reloads: `.studio/claude/index.json` lists the requests,
  `.studio/claude/jobs/<id>.json` holds each one, `jobs/<id>/` its frame, crop and after images.
- **Sources** come from the engine: in dev builds `ctx.text()` and `overlay.add()` record their
  call site, `deck.pick(x, y)` / `deck.pickRect(…)` return what's drawn there, and the dev server
  maps the served line back to the original with Vite's source map (`POST /__studio/api/source`).
  3D content is pickable when a scene implements `SceneInstance.pick` (see `orbit.ts` in
  `examples/hello`).

It runs the [Claude Agent SDK](https://docs.claude.com/en/docs/agent-sdk/typescript) inside the
dev server, in the project folder, signed in as your Claude Code login (no API key in the project).
It gets the lumen-deck MCP server (`deck_shot`, `deck_errors`, …), pointed at this dev server, and
the lumen-deck plugin's skills when the plugin folder sits next to the studio.

```ts
lumenDeck({ claude: { model: "claude-opus-4-5" } }) // default: your Claude Code default model
lumenDeck({ claude: false })                         // off
```

### Permissions

Claude never runs in a bypass mode. A policy decides every tool call:

| Allowed without asking | Asks you in the studio |
| --- | --- |
| Read, Glob, Grep inside the project (and the engine's source) | reads outside the project, `.env*` files |
| Edit / Write inside the project | edits outside it, to `.env*`, `node_modules`, `.git`, `.studio/claude` |
| the lumen-deck MCP tools | Bash, web fetch / search, any other tool or MCP server |

An ask shows a card with **Approve**, **Always for this session** (that command name, folder or
tool, for the rest of the thread) and **Deny**. When no studio page is open, asks are denied.

**Privacy**: frames, crops and the context block are sent to Claude (Anthropic) with each
request, along with whatever files Claude reads. Don't ask about decks you can't share.

### API

`GET /__studio/api/claude` (requests), `POST /__studio/api/claude/jobs` (`{ text, author?,
threadId?, context, frame?, crop? }`), `GET …/jobs/:id`, `POST …/jobs/:id/approve`
(`{ approvalId, decision: "allow" | "always" | "deny" }`), `POST …/jobs/:id/stop`. Events stream
over `/__studio/api/events` as `{ type: "claude", jobId, n, event }`.

## Links

The URL hash holds the frame and the view, so a studio link reopens the same frame:

```
/__studio#orbit-2@1.25&view=phone            scene "orbit", beat 2, 1.25 s into it
/__studio#~focus@0.5&view=hd&multi=hd,phone  halfway through the transition into "focus"
```

## Control API

External tools (a CLI, an MCP server, an agent) can read and move the playhead of the studio a
person has open. The studio page keeps a Server-Sent Events connection to the dev server; the
server relays commands to it and waits for its answer.

### `GET /__studio/api/state`

```json
{
  "connected": true, "age": 120,
  "ready": true, "title": "Hello, lumen-deck",
  "scene": 1, "sceneId": "orbit", "sceneTitle": "Real 3D", "beat": 1, "beats": 3,
  "t": 1.25, "T": 22.65, "total": 56,
  "transition": null, "inHold": false,
  "playing": false, "rate": 1, "loop": false,
  "view": { "preset": "hd", "w": 1920, "h": 1080 }, "multi": null,
  "url": "http://localhost:5300/__studio#orbit-2@1.25&view=hd"
}
```

`connected` is false when no studio page is open; `age` is milliseconds since the studio last
reported. `t` is seconds of progress into the beat; `T` is the studio's absolute time;
`transition` is `{ to, toId, p }` while inside one.

### `POST /__studio/api/go`

Body (all optional):

```json
{ "scene": "orbit", "beat": 1, "t": 1.25 }
{ "transition": { "to": "focus", "p": 0.5 } }
{ "T": 30 }
{ "view": "phone", "multi": ["hd", "phone"], "play": true }
```

`scene` is an id or a 0-based index, `beat` is 0-based. Answers `200 { ok, state }` with the state
after the move, `400 { error }` for an unknown scene, `409` when no studio is open and `504` if it
didn't answer within 3 s.

```sh
curl -s localhost:5300/__studio/api/state
curl -s -X POST localhost:5300/__studio/api/go -d '{"scene":"focus","beat":1,"t":0.9}'
```

### Pins: `/__studio/api/pins`

- `GET` — the list.
- `POST { scene, beat, t, x, y, note, view? }` — add one (`x`, `y` are 0..1 from the frame's top
  left).
- `PATCH /__studio/api/pins/:id { note?, resolved?, reply?: { author, text } }`,
  `DELETE /__studio/api/pins/:id` (not viewers).

Changes go into the shared document, so open studios see them at once. The file
`.studio/pins.json` mirrors it (write to the API, not the file):

```json
[{ "id": "9u6rcqv8", "deck": "main", "scene": "intro", "beat": 2, "t": 1.4, "x": 0.62, "y": 0.35,
   "note": "Headline kerning feels tight here @Omer", "author": "Dana", "color": "#4cc9f0",
   "view": "1920x1080", "createdAt": "…", "resolved": false, "thumb": "data:image/jpeg;…",
   "replies": [{ "id": "…", "author": "Omer", "text": "Agreed", "at": "…" }] }]
```

With sharing on, tools on the host's machine need no token; elsewhere send the cookie or the
`x-lumen-deck-token` header. `POST /api/go` moves the host's studio (editors and the host only).

On the studio page itself, `window.studio.go({...})`, `studio.snapshot()` and `studio.compare()`
do the same for scripts that already have the page open.
