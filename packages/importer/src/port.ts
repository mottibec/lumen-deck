// `studio port <ir> --plan upgrade-plan.json --out <dir>`: scaffold a deck from the starter
// template and build the plan into it with the catalog actions, the same edits a person makes in
// the studio. Imported assets are served from public/import/, notes come along.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { copyFile, mkdir, readFile, rm, rmdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { runAction, type ActionResult } from "@lumen-deck/actions";
import { readIr } from "./import.ts";
import { coverage, parsePlan, planActions, planAssets, planMarkdown, PUBLIC_ASSETS, type Coverage, type UpgradePlan } from "./plan.ts";

export type Scaffold = (dir: string, o: { title?: string }) => Promise<{ dir: string }>;

export interface PortOptions {
  out: string;
  /** Defaults to the starter template of @lumen-deck/cli (`studio new`). */
  scaffold?: Scaffold;
  /** Run npm install in the new deck. */
  install?: boolean;
  log?: (line: string) => void;
}

export interface PortResult {
  dir: string;
  scenes: string[];
  steps: { action: string; summary: string }[];
  notes: string[];
  coverage: Coverage;
}

async function starterScaffold(): Promise<Scaffold> {
  const pkg = createRequire(import.meta.url).resolve("@lumen-deck/cli/package.json");
  const mod = (await import(pathToFileURL(join(dirname(pkg), "src", "new.ts")).href)) as { scaffold: Scaffold };
  return mod.scaffold;
}

const tsString = (s: string) => JSON.stringify(s);

/** The starter's one-line `brand: { … }` → the plan's brand. */
function withBrand(deck: string, plan: UpgradePlan): string {
  if (!plan.brand) return deck;
  const c = plan.brand.colors ?? {};
  const colors = Object.entries(c).map(([k, v]) => `${k}: ${tsString(v!)}`).join(", ");
  const parts = [`name: ${tsString(plan.brand.name ?? plan.title)}`, ...(colors ? [`colors: { ${colors} }`] : []), ...(plan.brand.logoSvg ? [`logoSvg: ${tsString(plan.brand.logoSvg)}`] : [])];
  let out = deck.replace(/brand: \{[^\n]*\},/, `brand: { ${parts.join(", ")} },`);
  if (c.paper) out = out.replace(/background: "[^"]*"/, `background: ${tsString(c.paper)}`);
  return out;
}

function npmInstall(dir: string): Promise<void> {
  return new Promise((done, fail) => {
    const p = spawn(process.platform === "win32" ? "npm.cmd" : "npm", ["install", "--no-audit", "--no-fund"], { cwd: dir, stdio: "inherit" });
    p.on("close", (c) => (c ? fail(new Error(`npm install exited ${c}`)) : done()));
  });
}

export async function port(irPath: string, planInput: UpgradePlan | string, o: PortOptions): Promise<PortResult> {
  const log = o.log ?? (() => {});
  const { ir, dir: irDir } = await readIr(irPath);
  const plan = typeof planInput === "string" ? parsePlan(JSON.parse(await readFile(planInput, "utf8"))) : parsePlan(planInput);
  const calls = planActions(plan, ir);
  const dir = resolve(o.out);

  await (o.scaffold ?? (await starterScaffold()))(dir, { title: plan.title });
  log(`scaffolded ${dir}`);
  const steps: PortResult["steps"] = [];
  const notes: string[] = [];
  const act = async (id: string, input: Record<string, unknown>) => {
    const r: ActionResult = await runAction(id, input, { projectRoot: dir });
    steps.push({ action: id, summary: r.summary });
    notes.push(...(r.notes ?? []));
    log(`${id}: ${r.summary}`);
    return r;
  };

  // The starter's own scenes go (a fresh scaffold, so its text is known); the plan's take their place.
  const deckFile = join(dir, "src", "deck.ts");
  let deck = await readFile(deckFile, "utf8");
  deck = deck.replace(/scenes: \[[^\]]*\]/, "scenes: []");
  for (const name of ["title", "hero"]) {
    deck = deck.replace(new RegExp(`^import ${name} from "\\./scenes/${name}";\\n`, "m"), "");
    await rm(join(dir, "src", "scenes", `${name}.ts`), { force: true });
  }
  await rmdir(join(dir, "src", "scenes")).catch(() => {});
  await writeFile(deckFile, withBrand(deck, plan));

  for (const a of planAssets(plan)) {
    const src = join(irDir, a);
    if (!existsSync(src)) throw new Error(`plan references ${a}, which is not in ${irDir}`);
    const dst = join(dir, "public", PUBLIC_ASSETS, a.slice("assets/".length));
    await mkdir(dirname(dst), { recursive: true });
    await copyFile(src, dst);
  }

  for (const c of calls) await act(c.id, c.input);
  await writeFile(join(dir, "upgrade-plan.json"), `${JSON.stringify(plan, null, 1)}\n`);
  await writeFile(join(dir, "upgrade-plan.md"), planMarkdown(plan, ir));
  if (o.install) await npmInstall(dir);

  const final = (await runAction("deck.outline", {}, { projectRoot: dir })).data as { scenes: { id: string }[] };
  return { dir, scenes: final.scenes.map((s) => s.id), steps, notes: [...new Set(notes)], coverage: coverage(plan, ir) };
}
