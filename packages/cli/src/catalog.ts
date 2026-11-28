// `studio library|outline|add|remove|move|transition|post|eject`: the catalog actions from
// @lumen-deck/actions, editing the deck's source in the current project.
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { runAction, type ActionResult } from "@lumen-deck/actions";
import { num, parseArgs, str, type Args } from "./args.ts";

export const CATALOG_HELP = `
  studio library [list] [text] [--kind scene|transition|post|part] [--tag t]
  studio library describe <id>                  options, beats, usage and preview of one entry
  studio outline                                the deck's scenes as source (ids, file:line, transitions)
  studio add <catalogId> [--after id|n] [--id id] [--opt key=value …] [--options '{json}']
  studio remove <sceneId>   studio move <sceneId> --after id|n
  studio transition <sceneId> <name> [--dur s]
  studio post <sceneId|all> <preset|none>
  studio eject <sceneId> [--file src/scenes/x.ts]
                                                deck edits take --project dir, --dry-run (diff only), --json`;

function projectRoot(a: Args): string {
  let d = resolve(str(a, "project") ?? ".");
  for (; !existsSync(join(d, "package.json")); d = dirname(d)) if (dirname(d) === d) return resolve(str(a, "project") ?? ".");
  return d;
}

/** `--opt k=v` may repeat, which the shared parser collapses: read them from argv. */
function optionsFrom(a: Args): Record<string, unknown> {
  const out: Record<string, unknown> = str(a, "options") ? JSON.parse(str(a, "options")!) : {};
  const argv = process.argv;
  for (let i = 0; i < argv.length; i++) {
    const kv = argv[i] === "--opt" ? argv[++i] : argv[i].startsWith("--opt=") ? argv[i].slice(6) : undefined;
    if (kv === undefined) continue;
    const eq = kv.indexOf("=");
    if (eq < 1) throw new Error(`--opt expects key=value, got "${kv}"`);
    out[kv.slice(0, eq)] = kv.slice(eq + 1);
  }
  return out;
}

const ref = (v: string | undefined) => (v !== undefined && /^\d+$/.test(v) ? Number(v) : v);

async function run(a: Args, id: string, input: Record<string, unknown>) {
  const r: ActionResult = await runAction(id, input, { projectRoot: projectRoot(a), dryRun: a.flags["dry-run"] === true });
  if (a.flags.json) return void console.log(JSON.stringify(r, null, 1));
  if (r.diff) console.log(r.diff.trimEnd());
  console.log(r.dryRun ? `${r.summary}  (dry run: nothing written)` : r.summary);
  for (const n of r.notes ?? []) console.log(`note: ${n}`);
}

function need(v: string | undefined, usage: string): string {
  if (!v) throw new Error(`usage: ${usage}`);
  return v;
}

/** `--dry-run <positional>` makes the shared parser swallow the positional: parse again without it. */
function fixDryRun(a: Args): Args {
  if (typeof a.flags["dry-run"] !== "string") return a;
  const b = parseArgs(process.argv.slice(2).filter((x) => x !== "--dry-run"));
  return { ...b, flags: { ...b.flags, "dry-run": true } };
}

const commands: Record<string, (a: Args) => Promise<void>> = {
  async library(a) {
    const [, sub, ...rest] = a.pos;
    if (sub === "describe") return run(a, "library.describe", { id: need(rest[0], "studio library describe <id>") });
    const text = (sub === "list" ? rest : a.pos.slice(1)).join(" ") || undefined;
    return run(a, "library.list", { kind: str(a, "kind"), tag: str(a, "tag"), text });
  },
  async outline(a) {
    return run(a, "deck.outline", {});
  },
  async add(a) {
    const catalogId = need(a.pos[1], "studio add <catalogId> [--after id] [--opt key=value]");
    return run(a, "deck.addScene", { catalogId, options: optionsFrom(a), after: ref(str(a, "after")), id: str(a, "id") });
  },
  async remove(a) {
    return run(a, "deck.removeScene", { sceneId: ref(need(a.pos[1], "studio remove <sceneId>")) });
  },
  async move(a) {
    return run(a, "deck.moveScene", { sceneId: ref(need(a.pos[1], "studio move <sceneId> --after id|n")), after: ref(str(a, "after")) });
  },
  async transition(a) {
    const usage = "studio transition <sceneId> <name> [--dur s]";
    return run(a, "deck.setTransition", { sceneId: ref(need(a.pos[1], usage)), transition: need(a.pos[2], usage), dur: num(a, "dur") });
  },
  async post(a) {
    const usage = "studio post <sceneId|all> <preset|none>";
    return run(a, "deck.applyPost", { sceneId: ref(need(a.pos[1], usage)), preset: need(a.pos[2], usage) });
  },
  async eject(a) {
    return run(a, "deck.ejectScene", { sceneId: ref(need(a.pos[1], "studio eject <sceneId>")), file: str(a, "file") });
  },
};

export const catalogCommands: Record<string, (a: Args) => Promise<void>> = Object.fromEntries(Object.entries(commands).map(([k, fn]) => [k, (a: Args) => fn(fixDryRun(a))]));
