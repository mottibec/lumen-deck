import { describe, expect, it } from "vitest";
import { fuzzy, rank } from "../src/client/fuzzy";
import { Keymap, comboOf, displayCombo } from "../src/client/keys";
import { collect, fieldsFromOptions, fieldsFromSchema, rawOf, type OptionSpec } from "../src/client/fields";

describe("fuzzy ranking", () => {
  const items = [
    { id: "multi", title: "Toggle multi-view" },
    { id: "add.bigNumber", title: "Add scene: Big number", keywords: ["stat", "counter"] },
    { id: "snap", title: "Take a snapshot" },
    { id: "tr", title: "Transition → Ink wipe for 'orbit'" },
    { id: "go", title: "Go to orbit beat 2" },
  ];
  const ids = (q: string, recent: string[] = []) => rank(items, q, recent).map((r) => r.item.id);

  it("matches characters in order, case-insensitively, and drops non-matches", () => {
    expect(fuzzy("bgn", "Big number")).not.toBeNull();
    expect(fuzzy("ngb", "Big number")).toBeNull();
    expect(ids("zzz")).toEqual([]);
  });

  it("prefers word starts and runs over scattered letters", () => {
    expect(ids("bn")[0]).toBe("add.bigNumber");
    expect(ids("ink")[0]).toBe("tr");
    expect(ids("orbit 2")[0]).toBe("go");
    expect(fuzzy("mv", "Toggle multi-view")!.score).toBeGreaterThan(fuzzy("mv", "Some movie")!.score);
  });

  it("ranks a prefix above a later match", () => {
    expect(ids("to")[0]).toBe("multi");
    expect(fuzzy("take", "Take a snapshot")!.score).toBeGreaterThan(fuzzy("take", "Retake a snapshot")!.score);
  });

  it("searches keywords too, below titles", () => {
    expect(ids("counter")).toEqual(["add.bigNumber"]);
  });

  it("puts recent commands first with no query and boosts them in a search", () => {
    expect(ids("", ["go", "snap"]).slice(0, 2)).toEqual(["go", "snap"]);
    expect(ids("", [])).toEqual(items.map((i) => i.id));
    const two = [{ id: "a", title: "Open file" }, { id: "b", title: "Open folder" }];
    expect(rank(two, "open").map((r) => r.item.id)).toEqual(["a", "b"]);
    expect(rank(two, "open", ["b"]).map((r) => r.item.id)).toEqual(["b", "a"]);
  });

  it("returns the matched character positions for highlighting", () => {
    expect(fuzzy("bn", "Big number")!.hits).toEqual([0, 4]);
  });
});

describe("shortcuts", () => {
  it("turns key events into combos", () => {
    expect(comboOf({ key: "s" }, true)).toBe("s");
    expect(comboOf({ key: "S", shiftKey: true }, true)).toBe("shift+s");
    expect(comboOf({ key: "?", shiftKey: true }, true)).toBe("?");
    expect(comboOf({ key: "<", shiftKey: true }, true)).toBe("<");
    expect(comboOf({ key: "ArrowLeft", shiftKey: true }, true)).toBe("shift+left");
    expect(comboOf({ key: " " }, true)).toBe("space");
    expect(comboOf({ key: "k", metaKey: true }, true)).toBe("mod+k");
    expect(comboOf({ key: "k", ctrlKey: true }, false)).toBe("mod+k");
    expect(comboOf({ key: "˚", code: "KeyK", altKey: true }, true)).toBe("alt+k");
    expect(comboOf({ key: "Shift", shiftKey: true }, true)).toBeNull();
    expect(displayCombo("mod+shift+k", true)).toBe("⌘⇧K");
    expect(displayCombo("mod+k", false)).toBe("Ctrl+K");
    expect(displayCombo("+", true)).toBe("+");
  });

  const defaults = { play: ["space"], snapshot: ["shift+s"], select: ["s"], palette: ["mod+k"] };

  it("looks up commands, rebinds and flags conflicts", () => {
    const km = new Keymap(defaults);
    expect(km.lookup("s")).toEqual(["select"]);
    expect(km.conflicts().size).toBe(0);
    km.set("snapshot", ["s"]);
    expect(km.lookup("s").sort()).toEqual(["select", "snapshot"]);
    expect(km.conflicts()).toEqual(new Map([["s", ["snapshot", "select"]]]));
    km.set("select", ["x"]);
    expect(km.conflicts().size).toBe(0);
    expect(km.lookup("shift+s")).toEqual([]);
  });

  it("stores only what differs from the defaults, and round-trips through JSON", () => {
    const km = new Keymap(defaults);
    km.set("play", ["space"]);
    expect(km.export()).toEqual({});
    km.set("play", ["p", "space"]);
    km.set("select", []);
    const json = JSON.stringify({ bindings: km.export() });
    const other = new Keymap(defaults);
    expect(other.import(json)).toBe(2);
    expect(other.keysOf("play")).toEqual(["p", "space"]);
    expect(other.keysOf("select")).toEqual([]);
    expect(other.isDefault("select")).toBe(false);
    other.reset("select");
    expect(other.keysOf("select")).toEqual(["s"]);
    expect(new Keymap(defaults, { gone: ["q"], play: ["q"] } as never).keysOf("play")).toEqual(["q"]);
    expect(other.import(JSON.stringify({ nope: ["z"], play: [1] }))).toBe(0);
    expect(() => other.import("not json")).toThrow();
  });
});

describe("form fields", () => {
  const options: Record<string, OptionSpec> = {
    id: { type: "string", description: "Scene id." },
    enterWith: { type: "string", description: "Transition in." },
    notes: { type: "array", description: "Notes.", items: { type: "string", description: "A note." } },
    value: { type: "number", description: "The number.", required: true },
    decimals: { type: "integer", description: "Decimals.", default: 0, min: 0, max: 3 },
    count: { type: "number", description: "Seconds.", default: 2.8, min: 0.5, max: 10 },
    align: { type: "string", description: "Align.", enum: ["left", "center", "right"] },
    sparkline: { type: "array", description: "Values.", items: { type: "number", description: "Value." } },
    chart: { type: "object", description: "A chart." },
    big: { type: "boolean", description: "Big." },
    colors: { type: "object", description: "Colours.", properties: { accent: { type: "string", format: "color", brand: "accent", description: "Accent." }, ink: { type: "string", format: "color", brand: "ink", description: "Ink." } } },
  };
  const ctx = { brand: { colors: { accent: "#5b8cff" } }, transitions: ["fade", "inkWipe"] };
  const fields = fieldsFromOptions(options, ctx);
  const by = (k: string) => fields.find((f) => f.key === k)!;

  it("maps option specs to inputs", () => {
    expect(by("value")).toMatchObject({ kind: "number", required: true });
    expect(by("decimals")).toMatchObject({ kind: "slider", min: 0, max: 3, step: 1, integer: true });
    expect(by("count")).toMatchObject({ kind: "slider", min: 0.5, max: 10, step: 0.1 });
    expect(by("align")).toMatchObject({ kind: "enum", choices: [{ value: "left" }, { value: "center" }, { value: "right" }] });
    expect(by("sparkline")).toMatchObject({ kind: "list", item: "number" });
    expect(by("notes")).toMatchObject({ kind: "list", item: "string", advanced: true });
    expect(by("chart").kind).toBe("json");
    expect(by("big").kind).toBe("boolean");
    expect(by("enterWith")).toMatchObject({ kind: "enum", choices: [{ value: "fade" }, { value: "inkWipe" }] });
  });

  it("defaults colours to the brand", () => {
    expect(by("colors").kind).toBe("group");
    expect(by("colors").fields!.map((f) => [f.key, f.kind, f.default])).toEqual([["accent", "color", "#5b8cff"], ["ink", "color", undefined]]);
  });

  it("puts the shared scene options last, under More options", () => {
    expect(fields.slice(-3).map((f) => f.key)).toEqual(["id", "enterWith", "notes"]);
    expect(fields.findIndex((f) => f.advanced)).toBe(fields.length - 3);
  });

  it("collects only what was set, typed", () => {
    const r = collect(fields, { value: "42", decimals: 1, sparkline: ["1", "2.5", ""], align: "center", chart: '{"labels":["a"]}', colors: { accent: "#ff0000" }, big: true, id: "" });
    expect(r.errors).toEqual([]);
    expect(r.value).toEqual({ value: 42, decimals: 1, sparkline: [1, 2.5], align: "center", chart: { labels: ["a"] }, colors: { accent: "#ff0000" }, big: true });
  });

  it("reports bad values and missing required ones; null removes", () => {
    const r = collect(fields, { decimals: 1.5, sparkline: ["x"], chart: "{", count: null }, { requireAll: true });
    expect(r.errors).toEqual(["Value is required", "Decimals: a whole number", "Sparkline: numbers only", "Chart: not valid JSON"]);
    expect(r.value).toEqual({ count: null });
  });

  it("prefills from stored values, leaving code alone", () => {
    expect(rawOf(by("sparkline"), [1, 2])).toEqual(["1", "2"]);
    expect(rawOf(by("chart"), { a: 1 })).toBe('{\n "a": 1\n}');
    expect(rawOf(by("value"), { $code: "stats.total" })).toBeUndefined();
    expect(rawOf(by("colors"), { accent: "#fff", ink: { $code: "INK" } })).toEqual({ accent: "#fff" });
  });

  it("turns action schemas into fields with deck choices", () => {
    const schema = {
      type: "object",
      required: ["sceneId", "transition"],
      properties: {
        sceneId: { anyOf: [{ type: "string" }, { type: "integer" }, { const: "all" }] },
        transition: { type: "string" },
        dur: { type: "number", exclusiveMinimum: 0, maximum: 10 },
        after: { anyOf: [{ type: "string" }, { type: "integer" }] },
        options: { type: "object", additionalProperties: {} },
      },
    };
    const f = fieldsFromSchema(schema, { scenes: [{ id: "intro", title: "Intro" }, { id: "orbit" }], transitions: ["fade", "inkWipe"] });
    expect(f.map((x) => [x.key, x.kind, x.required])).toEqual([["sceneId", "enum", true], ["transition", "enum", true], ["dur", "slider", false], ["after", "enum", false], ["options", "json", false]]);
    expect(f[0].choices!.map((c) => c.value)).toEqual(["all", "intro", "orbit"]);
    expect(f[3].choices![0]).toEqual({ value: 0, label: "first" });
    expect(collect(f, { sceneId: "orbit", transition: "inkWipe", after: "0" }).value).toEqual({ sceneId: "orbit", transition: "inkWipe", after: 0 });
  });
});
