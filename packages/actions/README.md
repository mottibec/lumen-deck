# @lumen-deck/actions

The catalog actions: one set of operations that humans (the studio's Library panel and ⌘K
palette, the `studio` CLI) and agents (MCP) all use to browse the scene library and to add or change
scenes, transitions and post effects in a deck. Every change is an edit to the deck's source,
returned as a unified diff. There is no hidden state.

```ts
import { registry, runAction } from "@lumen-deck/actions";

const r = await runAction("deck.addScene", { catalogId: "bigNumber", after: "title", options: { value: 42 } }, { projectRoot, dryRun: true });
r.diff;          // unified diff of src/deck.ts (and package.json when @lumen-deck/scenes is new)
r.changedFiles;  // ["package.json", "src/deck.ts"]
```

## Actions

Each entry in `registry` is `{ id, title, description, keywords, mutates, input (zod), run }`, and
`runAction(id, input, { projectRoot, dryRun })` resolves to `{ changedFiles, summary, diff, data?,
preview?: { scene, transition? }, notes?, dryRun? }`. A dry run returns the diff and writes nothing.
Read-only actions return `data` and an empty diff. Scene refs are ids or 1-based indexes. `after`
takes a scene id or a 1-based index, where `0` means first and leaving it out means last.

| id | input | what it does |
|---|---|---|
| `library.list` | `kind?, tag?, text?` | library entries, plus the project's own entries from `studio-library/*.json` |
| `library.describe` | `id` | meta (options schema, beats, suggested transitions, example), usage snippet, preview path |
| `library.saveFromProject` | `file, export = "default", meta?` | writes `studio-library/<id>.json`, so the entry shows up in the list and in `addScene` |
| `deck.outline` | none | scenes in order: id, kind, catalog id, `file:line`, enterWith, beats; registered transitions |
| `deck.addScene` | `catalogId, options = {}, after?, id?` | imports the factory (merging into an existing import) and inserts `factory({ id, ...options })`. Options are validated against the meta and the id is made unique |
| `deck.removeScene` | `sceneId` | removes the element, plus any `@lumen-deck/scenes` imports nothing uses any more |
| `deck.moveScene` | `sceneId, after?` | moves the element's text, comments included |
| `deck.setSceneOptions` | `sceneId, options` | merges into a factory call's options. `null` removes a key. Validated when the catalog id is known |
| `deck.setTransition` | `sceneId, transition, dur?` | sets `enterWith`. Library transitions are imported and registered in `transitions` |
| `deck.applyPost` | `sceneId \| "all", preset \| "none"` | sets `post: postPresets.<preset>` where the scene takes a `post` option. For other scenes it returns `file:line` and the exact `gfx.post(…)` replacement |
| `deck.ejectScene` | `sceneId, file?` | copies the scene's source to `src/scenes/<id>.ts`, rewrites relative imports to `@lumen-deck/scenes/{util,meta,parts/*}`, and points that scene at the copy |

Scene kinds in the outline:

- `library`: a call to an `@lumen-deck/scenes` factory.
- `factory`: a call to a project factory. An ejected scene keeps its catalog id and option schema.
- `scene`: a reference to a Scene object.
- `inline`: an object literal.
- `expression`: anything else.

Only `library` and `factory` take options. To set `enterWith` on any other kind, the action wraps the
scene as `{ ...scene, enterWith }`.

## Source model

The deck file is the one named by `lumen-deck.json` `{ "deckFile": "src/deck.ts" }` when that file
exists. Otherwise it is the single file under `src/` that calls `defineDeck`/`mount` with a literal
`scenes` array; when several do, a file named `deck.*` wins. Scene ids come from literal `id`
options, from the scene object's own source (followed through imports), or from the library
factory's default.

Edits use **ts-morph** for parsing only. Every edit is a text splice at node positions, followed by a
re-parse. So code an action doesn't touch stays byte-for-byte as written: comments, quotes,
trailing commas, and long lines the author chose to keep. New code follows the file's indentation and
quote style. A list stays on one line while it fits in 110 columns, and goes one item per line after
that.

Why ts-morph over magicast/recast: recast reprints every node it touches, which reflows arrays and
objects. ts-morph gives exact positions, comment ranges and the full TypeScript grammar
(`satisfies`, generics), so the diffs stay minimal.

The library is loaded with Vite's `runnerImport` (`@lumen-deck/scenes` imports fonts with `?inline` and
uses `import.meta.env`), resolved from the project first, then from this package. Writes are staged in
a `Workspace`, which refuses any path that resolves outside the project root, symlinks included.

## HTTP (for the studio)

`createActionsMiddleware(projectRoot)` is connect-style middleware, so mounting it in the studio's
Vite plugin is one line:

```ts
configureServer(server) {
  server.middlewares.use(createActionsMiddleware(server.config.root));
}
```

It matches the paths with or without a mount prefix and calls `next()` for anything else. The studio
serves the same routes itself, so it can check roles per call (dry runs for everyone, changes by
role, editors' changes as review jobs; see the studio's README).

**`GET /__studio/api/actions`**: `200 { actions: [{ id, title, description, keywords, mutates, input }] }`,
where `input` is the JSON Schema of the action's input. The palette can fuzzy-match on `title` and
`keywords` and render forms from `input`.

**`POST /__studio/api/actions/:id`**: the body is `{ input?: object, dryRun?: boolean }` (JSON). Responses:

- `200`: an `ActionResult`, `{ changedFiles, summary, diff, data?, preview?, notes?, dryRun? }`.
- `400 { error }`: invalid input, an unknown scene or catalog id, a path outside the project, or a
  deck that cannot be found.
- `404 { error }`: an unknown action.
- `405`: the wrong method.
- `500 { error }`: anything else.

A typical palette flow: `POST` with `dryRun: true` to show the diff, then post again without it to
apply. Vite's file watcher reloads the deck. `preview.scene` (with `preview.transition`) says what to
show afterwards.

## Also exposed through

- MCP (`packages/mcp/src/catalog-tools.ts`): `library_list`, `library_describe` (returns the preview
  image), `deck_outline`, `deck_add_scene`, `deck_set_transition`, `deck_apply_post`,
  `deck_set_scene_options`, `deck_move_scene`, `deck_remove_scene`, `deck_eject_scene`,
  `library_save`. When a deck is open, a mutating tool waits for the reload and returns a shot of the
  affected scene, or the transition at p = 0.5. `shot: false` skips that.
- CLI (`packages/cli/src/catalog.ts`): `studio library [list|describe]`, `studio outline`,
  `studio add <catalogId> [--after id] [--opt key=value…]`, `studio remove`, `studio move`,
  `studio transition <sceneId> <name>`, `studio post <sceneId|all> <preset>`,
  `studio eject <sceneId>`. Each takes `--project`, `--dry-run` and `--json`.

## Development

Run `npm test -w @lumen-deck/actions`. The tests copy the starter template and the gallery into
temp dirs and run `tsc --noEmit` on the results. Typecheck with
`npm run typecheck -w @lumen-deck/actions`.
