// Catalog tools: browse the scene library and edit the deck's source through @lumen-deck/actions.
// After an edit, an open deck reloads (Vite) and the tool returns a fresh shot of the affected scene.
import { existsSync, realpathSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { registry, runAction, type ActionResult } from "@lumen-deck/actions";
import type { Driver } from "@lumen-deck/driver";

type Content = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };

const MARK = "__dsActionPending";
const MAX_DIFF_LINES = 160;

function packageRoot(p: string): string {
  let d = existsSync(p) && statSync(p).isDirectory() ? p : dirname(p);
  for (; ; d = dirname(d)) {
    if (existsSync(join(d, "package.json"))) return d;
    if (dirname(d) === d) return p;
  }
}

const same = (a: string, b: string) => existsSync(a) && existsSync(b) && realpathSync(a) === realpathSync(b);

function clip(diff: string): string {
  const lines = diff.split("\n");
  return lines.length <= MAX_DIFF_LINES ? diff : `${lines.slice(0, MAX_DIFF_LINES).join("\n")}\n… ${lines.length - MAX_DIFF_LINES} more diff lines`;
}

function report(r: ActionResult): string {
  return [r.dryRun ? `(dry run, nothing written) ${r.summary}` : r.summary, ...(r.notes ?? []).map((n) => `note: ${n}`), r.diff && clip(r.diff)].filter(Boolean).join("\n");
}

const extras = {
  project: z.string().optional().describe("Project folder. Default: the open deck's project, else the working directory."),
};
const mutating = {
  ...extras,
  dryRun: z.boolean().optional().describe("Return the diff without writing."),
  shot: z.boolean().optional().describe("Default true: with a deck open, wait for its reload and return a shot. false skips that."),
};

/** Register the library_* and deck_* catalog tools. `deck()` is the currently open driver, if any. */
export function registerCatalogTools(server: McpServer, deck: () => Driver | null): void {
  const rootOf = (project?: string) => {
    if (project) return packageRoot(resolve(project));
    const d = deck();
    return d?.served.kind === "project" ? d.served.root : packageRoot(process.cwd());
  };

  const wrap = <A>(fn: (a: A) => Promise<Content[]>) => async (a: A) => {
    try {
      return { content: await fn(a) };
    } catch (e) {
      return { content: [{ type: "text" as const, text: `error: ${e instanceof Error ? e.message : String(e)}` }], isError: true };
    }
  };

  /** Shot of what the action changed, after the open deck has reloaded with the edit. */
  async function preview(d: Driver, r: ActionResult, marked: boolean): Promise<Content[]> {
    if (!r.preview) return [];
    const reloaded = marked && (await d.page.waitForFunction((m) => !(window as unknown as Record<string, unknown>)[m], MARK, { timeout: 10_000 }).then(() => true, () => false));
    if (!reloaded) await d.reload();
    await d.ready();
    const { scene, transition } = r.preview;
    const png = transition ? await d.transition({ to: scene, p: 0.5 }) : await d.shot({ scene });
    const errs = d.errors();
    const caption = `${transition ? `transition into ${scene} at p=0.5` : `#${scene} (last beat, end of motion)`} after ${reloaded ? "hot reload" : "a reload"}${errs.length ? ` · ${errs.length} error(s): call deck_errors` : ""} · pass shot: false to skip`;
    return [{ type: "image", data: png.toString("base64"), mimeType: "image/png" }, { type: "text", text: caption }];
  }

  function mutator(name: string, actionId: string, description: string) {
    const action = registry.get(actionId)!;
    server.registerTool(
      name,
      { description: `${description} Edits the deck's source and returns the diff (dryRun: true previews it). With a deck open, returns a fresh shot after it reloads (shot: false skips).`, inputSchema: { ...action.input.shape, ...mutating } },
      wrap(async (a: Record<string, unknown>) => {
        const { project, dryRun, shot, ...input } = a as { project?: string; dryRun?: boolean; shot?: boolean };
        const root = rootOf(project);
        const d = deck();
        // A project deck, or a dev-server URL opened from the project folder (its root is then the cwd).
        const live = !!d && !dryRun && shot !== false && d.served.kind !== "file" && same(d.served.root, root);
        const marked = live && (await d!.page.evaluate((m) => void ((window as unknown as Record<string, unknown>)[m] = true), MARK).then(() => true, () => false));
        const r = await runAction(actionId, input, { projectRoot: root, dryRun });
        const out: Content[] = [{ type: "text", text: report(r) }];
        if (live && r.changedFiles.length) out.push(...(await preview(d!, r, marked)));
        else if (!dryRun && shot !== false && !d && r.preview) out.push({ type: "text", text: "(open the deck with deck_open to get a shot after each edit)" });
        return out;
      }),
    );
  }

  server.registerTool(
    "library_list",
    {
      description: "Browse the scene library: scenes, transitions, post presets and parts, plus the project's own studio-library entries. Filter by kind, tag or text. Follow with library_describe for options and a preview.",
      inputSchema: { ...registry.get("library.list")!.input.shape, ...extras },
    },
    wrap(async (a: Record<string, unknown>) => {
      const { project, ...input } = a as { project?: string };
      return [{ type: "text", text: (await runAction("library.list", input, { projectRoot: rootOf(project) })).summary }];
    }),
  );

  server.registerTool(
    "library_describe",
    {
      description: "One library entry in full: option schema (types, defaults, ranges), beats, suggested transitions, a usage snippet, and its preview image.",
      inputSchema: { ...registry.get("library.describe")!.input.shape, ...extras },
    },
    wrap(async (a: Record<string, unknown>) => {
      const { project, ...input } = a as { project?: string };
      const r = await runAction("library.describe", input, { projectRoot: rootOf(project) });
      const file = (r.data as { preview?: string }).preview;
      const out: Content[] = [{ type: "text", text: r.summary }];
      if (file) out.unshift({ type: "image", data: (await readFile(file)).toString("base64"), mimeType: "image/png" });
      return out;
    }),
  );

  server.registerTool(
    "deck_outline",
    {
      description: "The deck as source: scenes in order with id, kind (library/factory/scene/inline), catalog id, file:line, transition in, beats; and the registered transitions. Read it before editing the deck.",
      inputSchema: extras,
    },
    wrap(async (a: { project?: string }) => [{ type: "text", text: (await runAction("deck.outline", {}, { projectRoot: rootOf(a.project) })).summary }]),
  );

  mutator("deck_add_scene", "deck.addScene", "Add a library scene (library_list kind=scene) with options validated against its schema, after a scene id or 1-based index (0 = first, default last).");
  mutator("deck_set_transition", "deck.setTransition", "Set the transition into a scene: a built-in (fade, dissolve, wipe, zoom, match) or a library one (cloudDive, lightLeak, inkWipe, glitchCut; registered automatically). The shot is the transition at p=0.5.");
  mutator("deck_apply_post", "deck.applyPost", 'Apply a post grade (cinematic, neon, film, clean, night, day, or none) to a scene or "all". Scenes without a post option get the exact code change to make (file:line and snippet).');
  mutator("deck_set_scene_options", "deck.setSceneOptions", "Merge options into a factory-created scene (validated against its catalog schema); null removes an option.");
  mutator("deck_move_scene", "deck.moveScene", "Move a scene after another (id or 1-based index; 0 = first, default last).");
  mutator("deck_remove_scene", "deck.removeScene", "Remove a scene from the deck (and its import if unused).");
  mutator("deck_eject_scene", "deck.ejectScene", "Copy a library scene's source into the project (src/scenes/<id>.ts) and point the scene at it, to customise its code.");
  mutator("library_save", "library.saveFromProject", "Save a scene from this project (factory or Scene export) as a project library entry in studio-library/, so library_list and deck_add_scene offer it.");
}
