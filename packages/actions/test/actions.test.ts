// Actions over fixture decks: the starter template and the gallery, copied into temp dirs that
// share the monorepo's node_modules so `tsc --noEmit` can check every result.
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Readable } from "node:stream";
import { afterAll, describe, expect, it } from "vitest";
import { createActionsMiddleware, runAction, type ActionResult } from "../src/index.ts";

const REPO = resolve(import.meta.dirname, "../../..");
const TSC = join(REPO, "node_modules/.bin/tsc");
const made: string[] = [];

function fixture(kind: "starter" | "gallery"): string {
  const dir = mkdtempSync(join(tmpdir(), `actions-${kind}-`));
  made.push(dir);
  if (kind === "starter") {
    cpSync(join(REPO, "packages/cli/templates/starter"), dir, { recursive: true });
    const fill = (d: string) => {
      for (const e of readdirSync(d, { withFileTypes: true })) {
        const p = join(d, e.name);
        if (e.isDirectory()) fill(p);
        else writeFileSync(p, readFileSync(p, "utf8").replace(/\{\{title\}\}/g, "Fixture").replace(/\{\{name\}\}/g, "fixture").replace(/\{\{\w+\}\}/g, "*"));
      }
    };
    fill(dir);
  } else {
    cpSync(join(REPO, "examples/gallery/src"), join(dir, "src"), { recursive: true });
    cpSync(join(REPO, "examples/gallery/package.json"), join(dir, "package.json"));
    cpSync(join(REPO, "packages/cli/templates/starter/tsconfig.json"), join(dir, "tsconfig.json"));
  }
  symlinkSync(join(REPO, "node_modules"), join(dir, "node_modules"));
  // Only the deck's own sources: vite.config.ts pulls in the studio plugin, which is not ours to check.
  writeFileSync(join(dir, "tsconfig.check.json"), JSON.stringify({ extends: "./tsconfig.json", include: ["src"] }));
  return dir;
}

const read = (dir: string, f: string) => readFileSync(join(dir, f), "utf8");
const run = (dir: string, id: string, input: unknown, dryRun = false): Promise<ActionResult> => runAction(id, input, { projectRoot: dir, dryRun });

function typecheck(dir: string) {
  try {
    execFileSync(TSC, ["--noEmit", "-p", "tsconfig.check.json"], { cwd: dir, encoding: "utf8" });
  } catch (e) {
    throw new Error(`tsc failed in ${dir}:\n${(e as { stdout?: string }).stdout}`);
  }
}

/** Lines a diff removes / adds (without the +/- marker), ignoring file headers. */
function changes(diff: string) {
  const lines = diff.split("\n").filter((l) => !/^(---|\+\+\+) /.test(l));
  return { removed: lines.filter((l) => l.startsWith("-")).map((l) => l.slice(1)), added: lines.filter((l) => l.startsWith("+")).map((l) => l.slice(1)) };
}

afterAll(() => {
  for (const d of made) rmSync(d, { recursive: true, force: true });
});

describe("starter deck", () => {
  const dir = fixture("starter");
  const original = read(dir, "src/deck.ts");

  it("outlines the scenes with sources", async () => {
    const r = await run(dir, "deck.outline", {});
    const { scenes } = r.data as { scenes: { id: string; kind: string; source: string; definedIn: string; beats: { count: number } }[] };
    expect(scenes.map((s) => [s.id, s.kind, s.source])).toEqual([
      ["title", "scene", "src/deck.ts:7"],
      ["hero", "scene", "src/deck.ts:7"],
    ]);
    expect(scenes[0].definedIn).toMatch(/^src\/scenes\/title\.ts:\d+$/);
    expect(scenes[0].beats.count).toBe(2);
  });

  it("dry-runs addScene: a diff, nothing written", async () => {
    const r = await run(dir, "deck.addScene", { catalogId: "bigNumber", after: "title", options: { value: "42" } }, true);
    expect(r.dryRun).toBe(true);
    expect(r.changedFiles.sort()).toEqual(["package.json", "src/deck.ts"]);
    expect(changes(r.diff).added).toEqual([`    "@lumen-deck/scenes": "*",`, `import { bigNumber } from "@lumen-deck/scenes";`, `  scenes: [title, bigNumber({ id: "number", value: 42 }), hero],`]);
    expect(read(dir, "src/deck.ts")).toBe(original);
  });

  it("adds, transitions, grades, moves, ejects and removes, leaving valid TypeScript", async () => {
    await run(dir, "deck.addScene", { catalogId: "bigNumber", after: "title", options: { value: 42 } });
    const t = await run(dir, "deck.setTransition", { sceneId: "number", transition: "cloudDive" });
    expect(t.preview).toEqual({ scene: "number", transition: true });
    await run(dir, "deck.addScene", { catalogId: "kineticTitle", options: { headline: "Hello", background: "aurora", enterWith: "lightLeak" } });
    const post = await run(dir, "deck.applyPost", { sceneId: "all", preset: "cinematic" });
    const data = post.data as { applied: string[]; manual: { sceneId: string; file?: string; line?: number }[] };
    expect(data.applied).toEqual(["title-2"]);
    expect(data.manual.map((x) => x.sceneId)).toEqual(["title", "number", "hero"]);
    expect(data.manual[0]).toMatchObject({ file: "src/scenes/title.ts", line: expect.any(Number) });
    await run(dir, "deck.moveScene", { sceneId: "hero", after: 0 });
    await run(dir, "deck.setTransition", { sceneId: "title", transition: "wipe", dur: 1.2 });
    await run(dir, "deck.setSceneOptions", { sceneId: "number", options: { unit: "%", caption: "per week" } });
    await run(dir, "deck.setSceneOptions", { sceneId: "number", options: { caption: null } });
    const ej = await run(dir, "deck.ejectScene", { sceneId: "number" });
    expect(ej.changedFiles.sort()).toEqual(["src/deck.ts", "src/scenes/number.ts"]);
    expect(read(dir, "src/scenes/number.ts")).toMatch(/from "@lumen-deck\/scenes\/parts\/counter"/);
    expect(read(dir, "src/scenes/number.ts")).not.toMatch(/from "\.\.?\//);
    await run(dir, "deck.removeScene", { sceneId: "title-2" });

    expect(read(dir, "src/deck.ts")).toBe(`import { defineDeck } from "@lumen-deck/engine";
import { cloudDive, lightLeak } from "@lumen-deck/scenes";
import title from "./scenes/title";
import hero from "./scenes/hero";
import { bigNumber as numberScene } from "./scenes/number";

export default defineDeck({
  title: "Fixture",
  scenes: [
    hero,
    { ...title, enterWith: { name: "wipe", dur: 1.2 } },
    numberScene({ id: "number", value: 42, enterWith: "cloudDive", unit: "%" }),
  ],
  background: "#04050a",
  brand: { name: "Fixture", colors: { accent: "#7aa2ff", accent2: "#ffb36b", ink: "#eef1f6", paper: "#04050a" } },
  transitions: { cloudDive, lightLeak },
});
`);
    const outline = (await run(dir, "deck.outline", {})).data as { scenes: { id: string; kind: string; catalogId?: string; enterWith?: unknown; options?: unknown }[] };
    expect(outline.scenes.map((s) => [s.id, s.kind, s.catalogId, s.enterWith])).toEqual([
      ["hero", "scene", undefined, "dissolve"],
      ["title", "inline", undefined, { name: "wipe", dur: 1.2 }],
      ["number", "factory", "bigNumber", "cloudDive"],
    ]);
    expect(outline.scenes[2].options).toEqual({ id: "number", value: 42, enterWith: "cloudDive", unit: "%" });
    typecheck(dir);
  }, 60_000);

  it("saves a project scene to studio-library and adds it from there", async () => {
    const s = await run(dir, "library.saveFromProject", { file: "src/scenes/hero.ts", meta: { id: "heroShot", description: "Our hero.", tags: ["3d"] } });
    expect(s.changedFiles).toEqual(["studio-library/heroShot.json"]);
    const list = await run(dir, "library.list", { tag: "3d" });
    expect((list.data as { id: string; origin: string }[]).find((e) => e.id === "heroShot")?.origin).toBe("project");
    const a = await run(dir, "deck.addScene", { catalogId: "heroShot", after: 1 });
    expect(changes(a.diff).added).toEqual([`    { ...hero, id: "hero-2" },`]);
    typecheck(dir);
  }, 60_000);
});

describe("gallery deck (comments, multi-line options, sorted imports)", () => {
  const dir = fixture("gallery");

  it("inserts without touching anything else", async () => {
    const r = await run(dir, "deck.addScene", { catalogId: "globeFlight", after: "storm", options: { target: { lat: 32.08, lon: 34.78, label: "Tel Aviv" } } });
    const { removed, added } = changes(r.diff);
    expect(removed).toEqual([]);
    expect(added).toEqual([`    globeFlight({ id: "globe-2", target: { lat: 32.08, lon: 34.78, label: "Tel Aviv" } }),`]);
  });

  it("removes a multi-line scene and only its lines", async () => {
    const before = read(dir, "src/deck.ts");
    const r = await run(dir, "deck.removeScene", { sceneId: "hours" });
    const { removed, added } = changes(r.diff);
    // The scene's lines go, and its factory leaves the import since nothing else uses it.
    expect(added).toEqual([`import { globeFlight, hologramBuild, kineticTitle, phoneReveal, stormToLogo, transitions, workStorm } from "@lumen-deck/scenes";`]);
    expect(removed[0]).toMatch(/^import \{ bigNumber, globeFlight/);
    expect(removed[1]).toBe("    bigNumber({");
    expect(removed.at(-1)).toBe("    }),");
    expect(read(dir, "src/deck.ts")).not.toMatch(/\bbigNumber\b/);
    expect(before.split("\n").length - read(dir, "src/deck.ts").split("\n").length).toBe(removed.length - 1);
  });

  it("keeps the library transitions map as is", async () => {
    const r = await run(dir, "deck.setTransition", { sceneId: "globe-2", transition: "glitchCut" });
    expect(r.changedFiles).toEqual(["src/deck.ts"]);
    // Past the line width, the call breaks into one option per line.
    expect(changes(r.diff).added).toEqual([
      "    globeFlight({",
      `      id: "globe-2",`,
      `      target: { lat: 32.08, lon: 34.78, label: "Tel Aviv" },`,
      `      enterWith: "glitchCut",`,
      "    }),",
    ]);
  });

  it("applies a post preset to a library scene that takes one", async () => {
    const r = await run(dir, "deck.applyPost", { sceneId: "open", preset: "neon" });
    const { added } = changes(r.diff);
    expect(added).toContain(`      post: postPresets.neon,`);
    expect(added.some((l) => /import \{.*postPresets.*\} from "@lumen-deck\/scenes"/.test(l))).toBe(true);
    typecheck(dir);
  }, 60_000);
});

describe("validation and safety", () => {
  const dir = fixture("starter");

  it.each([
    [{ catalogId: "bigNumber", options: { value: 1, bogus: 2 } }, /bogus: unknown option/],
    [{ catalogId: "bigNumber", options: {} }, /value: required/],
    [{ catalogId: "bigNumber", options: { value: 1, decimals: 9 } }, /decimals: expected a value in 0\.\.3/],
    [{ catalogId: "kineticTitle", options: { headline: "x", background: "lava" } }, /background: expected one of/],
    [{ catalogId: "cloudDive" }, /not a scene in the library \(it is a transition\)/],
    [{ catalogId: "bigNumber", options: { value: 1 }, after: "nope" }, /no scene "nope"/],
  ])("rejects addScene %j", async (input, msg) => {
    await expect(run(dir, "deck.addScene", input)).rejects.toThrow(msg);
  });

  it("rejects unknown transitions and presets with the valid names", async () => {
    await expect(run(dir, "deck.setTransition", { sceneId: "title", transition: "spin" })).rejects.toThrow(/available: fade, dissolve, wipe, zoom, match, .*cloudDive/);
    await expect(run(dir, "deck.applyPost", { sceneId: "all", preset: "sepia" })).rejects.toThrow(/presets: cinematic/);
  });

  it("never writes outside the project", async () => {
    await run(dir, "deck.addScene", { catalogId: "bigNumber", options: { value: 1 } });
    await expect(run(dir, "deck.ejectScene", { sceneId: "number", file: "../escape.ts" })).rejects.toThrow(/outside the project root/);
    await expect(run(dir, "library.saveFromProject", { file: "/etc/hosts" })).rejects.toThrow(/outside the project root/);
    expect(existsSync(join(dir, "..", "escape.ts"))).toBe(false);
  });

  it("refuses options on scenes that are not factory calls", async () => {
    await expect(run(dir, "deck.setSceneOptions", { sceneId: "title", options: { x: 1 } })).rejects.toThrow(/not created by a factory call/);
  });
});

describe("library", () => {
  const dir = fixture("starter");

  it("lists and filters", async () => {
    const r = await run(dir, "library.list", { kind: "transition" });
    expect((r.data as { id: string }[]).map((e) => e.id)).toEqual(["cloudDive", "lightLeak", "inkWipe", "glitchCut"]);
    const t = await run(dir, "library.list", { text: "rolling drums" });
    expect((t.data as { id: string }[]).map((e) => e.id)).toContain("bigNumber");
  });

  it("describes with a preview and a usage snippet", async () => {
    const r = await run(dir, "library.describe", { id: "bigNumber" });
    const d = r.data as { preview: string; usage: string; options: Record<string, unknown> };
    expect(existsSync(d.preview)).toBe(true);
    expect(d.usage).toContain(`bigNumber({\n  value: 31.5,\n  decimals: 1,\n  unit: "hrs",`);
    expect(r.summary).toMatch(/value\*: number/);
  });
});

describe("HTTP middleware", () => {
  const dir = fixture("starter");
  const mw = createActionsMiddleware(dir);

  async function call(method: string, url: string, body?: unknown) {
    const req = Object.assign(Readable.from(body === undefined ? [] : [JSON.stringify(body)]), { method, url });
    let status = 0, text = "";
    const res = { statusCode: 0, setHeader() {}, end(t: string) { status = this.statusCode; text = t; } };
    let passed = false;
    await mw(req as never, res as never, () => void (passed = true));
    return { status, body: text ? JSON.parse(text) : undefined, passed };
  }

  it("lists actions with JSON schemas", async () => {
    const r = await call("GET", "/__studio/api/actions");
    expect(r.status).toBe(200);
    const add = r.body.actions.find((a: { id: string }) => a.id === "deck.addScene");
    expect(add.mutates).toBe(true);
    expect(add.input.properties.catalogId.type).toBe("string");
  });

  it("runs an action, dry by request, and reports errors as 400", async () => {
    const ok = await call("POST", "/__studio/api/actions/deck.addScene", { input: { catalogId: "bigNumber", options: { value: 7 } }, dryRun: true });
    expect(ok.status).toBe(200);
    expect(ok.body.diff).toContain(`bigNumber({ id: "number", value: 7 })`);
    expect(read(dir, "src/deck.ts")).not.toContain("bigNumber");
    const bad = await call("POST", "/__studio/api/actions/deck.addScene", { input: { catalogId: "nope" } });
    expect(bad.status).toBe(400);
    expect((await call("GET", "/other")).passed).toBe(true);
  });
});

describe("names", () => {
  const dir = fixture("starter");

  it("imports a library factory unaliased next to an ejected copy of it", async () => {
    await run(dir, "deck.addScene", { catalogId: "bigNumber", options: { value: 1 } });
    await run(dir, "deck.ejectScene", { sceneId: "number" });
    const r = await run(dir, "deck.addScene", { catalogId: "bigNumber", id: "again", options: { value: 2 } });
    expect(changes(r.diff).added).toContain(`import { bigNumber } from "@lumen-deck/scenes";`);
    typecheck(dir);
  }, 60_000);
});
