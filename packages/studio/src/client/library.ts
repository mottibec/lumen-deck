// The Library: every catalog entry (scenes, transitions, post presets, parts, the project's own
// studio-library/ entries) as a grid with previews that play on hover; search and kind / tag
// filters; details; and the catalog actions behind them: add a scene (a form from its option
// schema with a live dry-run diff), set a transition, apply a post preset, and edit, eject, move
// or remove a library-made scene from the Inspector. The host's changes go into the working tree;
// an editor's go to the review queue as an agent-free job; viewers browse.
import { h, replace, toast } from "./dom";
import { formatHash } from "./control";
import { fieldsFromOptions, fieldsFromSchema, type Field, type FieldContext, type OptionSpec } from "./fields";
import { openActionDialog, renderDiff, renderForm, type ActionResult, type ActionRunner } from "./form";
import { collect } from "./fields";
import { timeOf, timeOfTransition } from "./model";
import { DRAG_TYPE, type DropKind, type Timeline } from "./timeline";
import type { Studio } from "./studio";

export interface Entry {
  kind: "scene" | "transition" | "post" | "part";
  id: string;
  title: string;
  description: string;
  tags: string[];
  options: Record<string, OptionSpec>;
  beats?: { count: number; seconds: number; summary: string[] };
  duration?: number;
  linked?: boolean;
  suggestedTransitions?: string[];
  example?: Record<string, unknown>;
  origin: "library" | "project";
  preview?: string;
  frames: string[];
}

export interface OutlineScene {
  index: number;
  id: string;
  title?: string;
  kind: "library" | "factory" | "scene" | "inline" | "expression";
  catalogId?: string;
  source: string;
  enterWith?: string | { name: string; dur?: number };
  options?: Record<string, unknown>;
}

const BUILTIN_TRANSITIONS = ["fade", "dissolve", "wipe", "zoom", "match"];
const KINDS: [Entry["kind"] | "all", string][] = [["all", "All"], ["scene", "Scenes"], ["transition", "Transitions"], ["post", "Post"], ["part", "Parts"]];

/** Cycle an image through `frames` while the pointer is over `host`. */
function hoverPlay(host: HTMLElement, img: HTMLImageElement, still: string | undefined, frames: string[]) {
  if (!frames.length) return;
  let timer = 0, n = 0;
  host.addEventListener("pointerenter", () => {
    for (const f of frames) new Image().src = f;
    clearInterval(timer);
    timer = window.setInterval(() => (img.src = frames[(n = (n + 1) % frames.length)]), 420);
    img.src = frames[0];
    host.classList.add("playing");
  });
  host.addEventListener("pointerleave", () => {
    clearInterval(timer);
    if (still) img.src = still;
    host.classList.remove("playing");
  });
}

export class Library implements ActionRunner {
  readonly panel: HTMLElement;
  /** The Inspector's section for a library-made scene. */
  readonly editor: HTMLElement;
  entries: Entry[] = [];
  outline: OutlineScene[] = [];
  transitionsInDeck: string[] = [];
  /** Editors' changes go through review (agent-free jobs). */
  review = false;
  /** Show another tab (Agents after sending a change for review). */
  showTab: (id: string) => void = () => {};
  private api: string;
  private grid: HTMLElement;
  private detail: HTMLElement;
  private kindBar: HTMLElement;
  private tagSel: HTMLSelectElement;
  private search: HTMLInputElement;
  private kind: Entry["kind"] | "all" = "all";
  private tag = "";
  private editorKey = "";
  private loaded: Promise<void>;

  constructor(private s: Studio, private timeline: Timeline, private me: () => { name: string }) {
    this.api = `${s.env.path}/api`;
    this.search = h("input", { class: "lib-search", placeholder: "Search the library…", spellcheck: false, oninput: () => this.renderGrid() });
    this.search.addEventListener("keydown", (e) => e.key !== "Escape" && e.stopPropagation());
    this.kindBar = h("div", { class: "filters" });
    this.tagSel = h("select", { class: "mini", title: "Tag", onchange: () => ((this.tag = this.tagSel.value), this.renderGrid()) });
    this.grid = h("div", { class: "lib-grid" });
    this.detail = h("div", { class: "lib-detail hidden" });
    this.panel = h("div", { class: "pane library" },
      h("div", { class: "pane-head" }, h("span", null, "Library"), h("small", { class: "dim" }, this.roleNote())),
      this.search, h("div", { class: "lib-filters" }, this.kindBar, this.tagSel), this.grid, this.detail);
    this.editor = h("div", { class: "lib-editor hidden" });
    timeline.onDrop = (id, kind, at) => void this.dropped(id, kind, at);
    s.on("layout", () => void this.refreshOutline());
    s.on("pos", () => this.renderEditor());
    s.on("version", () => this.renderEditor());
    this.loaded = this.load();
  }

  private roleNote() {
    const r = this.s.env.role ?? "host";
    return r === "viewer" ? "browse only" : r === "editor" ? "changes go to review" : "changes edit the project";
  }

  async load() {
    try {
      const r = (await (await fetch(`${this.api}/library`)).json()) as { entries: Entry[]; review: boolean };
      this.entries = r.entries;
      this.review = r.review;
    } catch (e) {
      replace(this.grid, h("p", { class: "cerr" }, `The library isn't available: ${e instanceof Error ? e.message : e}`));
      return;
    }
    this.renderGrid();
    this.renderEditor();
  }

  ready() {
    return this.loaded;
  }

  get(id: string) {
    return this.entries.find((e) => e.id === id);
  }

  // ------------------------------------------------------------ actions (ActionRunner)

  private async post(action: string, input: unknown, dryRun: boolean): Promise<ActionResult> {
    const r = await fetch(`${this.api}/actions/${action}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ input, dryRun }) });
    const body = await r.json().catch(() => ({ error: `HTTP ${r.status}` }));
    if (!r.ok) throw new Error(body.error ?? `HTTP ${r.status}`);
    return body as ActionResult;
  }

  dryRun(action: string, input: Record<string, unknown>) {
    return this.post(action, input, true);
  }

  blocked(): string | null {
    if (this.s.env.role === "viewer") return "Viewers can browse the library but not change the deck";
    if (this.s.version) return "You're looking at an agent's version: switch to main to change the deck";
    return null;
  }

  applyLabel() {
    return this.review ? "Send for review" : "Apply";
  }

  /** Apply (host, or an editor without a review queue) or send for review (editor); then show the result. */
  async apply(action: string, input: Record<string, unknown>, title: string): Promise<boolean> {
    const why = this.blocked();
    if (why) return toast(why), false;
    try {
      if (this.review) {
        const r = await fetch(`${this.api}/library/jobs`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action, input, title, author: this.me().name, context: this.context() }) });
        const body = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(body.error ?? `HTTP ${r.status}`);
        toast(`Sent for review: ${title}`);
        this.showTab("agents");
        return true;
      }
      const reloaded = this.s.once("reload", 12000);
      const r = await this.post(action, input, false);
      toast(r.summary.split("\n")[0]);
      if (r.changedFiles.length && r.preview) void this.reveal(r.preview, reloaded);
      return true;
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e));
      return false;
    }
  }

  /** After a change: wait for the hot reload, go to the scene (or the transition into it) and flash it. */
  private async reveal(p: { scene: string; transition?: boolean }, reloaded: Promise<boolean>) {
    await reloaded;
    const i = this.s.config?.scenes.findIndex((x) => x.id === p.scene) ?? -1;
    const L = this.s.L;
    if (i < 0 || !L) return;
    const b = L.scenes[i].beats[0];
    this.s.seek(p.transition && i > 0 ? timeOfTransition(L, i, 0.5) : timeOf(L, i, 0, b.dur));
    this.timeline.flash(i);
  }

  /** What a review job records about where it was asked from. */
  private context() {
    const cfg = this.s.config!, { scene, beat } = this.s.current, sc = cfg.scenes[scene], v = this.s.primary!.preset;
    return { route: formatHash(this.s), scene: { id: sc.id, title: sc.title, index: scene }, beat, beats: sc.beats.length, t: 0, view: { w: v.w, h: v.h, label: v.label } };
  }

  // ------------------------------------------------------------ deck facts

  async refreshOutline() {
    if (this.s.version) return;
    try {
      const r = await this.post("deck.outline", {}, false);
      const d = r.data as { scenes: OutlineScene[]; transitions: string[] };
      this.outline = d.scenes;
      this.transitionsInDeck = d.transitions;
    } catch {
      this.outline = [];
    }
    this.editorKey = "";
    this.renderEditor();
    if (!this.detail.classList.contains("hidden") && this.shown) this.showDetail(this.shown);
  }

  transitions(): string[] {
    return [...new Set([...BUILTIN_TRANSITIONS, ...this.transitionsInDeck, ...this.entries.filter((e) => e.kind === "transition").map((e) => e.id)])];
  }

  presets(): string[] {
    return this.entries.filter((e) => e.kind === "post").map((e) => e.id.replace(/^post\./, ""));
  }

  fieldContext(): FieldContext {
    const cfg = this.s.config;
    return {
      brand: cfg?.brand as FieldContext["brand"],
      scenes: (this.outline.length ? this.outline : (cfg?.scenes ?? []).map((x) => ({ id: x.id, title: x.title }))).map((x) => ({ id: x.id, title: x.title })),
      transitions: this.transitions(),
      presets: this.presets(),
      catalogScenes: this.entries.filter((e) => e.kind === "scene").map((e) => ({ id: e.id, title: e.title })),
    };
  }

  /** Scenes of this deck that use an entry. */
  usedIn(e: Entry): OutlineScene[] {
    const name = (w: OutlineScene["enterWith"]) => (typeof w === "string" ? w : w?.name);
    if (e.kind === "scene") return this.outline.filter((x) => x.catalogId === e.id);
    if (e.kind === "transition") return this.outline.filter((x) => name(x.enterWith) === e.id);
    if (e.kind === "post") return this.outline.filter((x) => JSON.stringify(x.options?.post ?? "").includes(`.${e.id.slice(5)}`));
    return [];
  }

  private sceneLabel(i: number) {
    const sc = this.s.config?.scenes[i];
    return sc ? `'${sc.id}'` : `scene ${i + 1}`;
  }

  // ------------------------------------------------------------ the grid

  private renderGrid() {
    const words = this.search.value.toLowerCase().split(/\s+/).filter(Boolean);
    const ofKind = this.entries.filter((e) => this.kind === "all" || e.kind === this.kind);
    const tags = [...new Set(ofKind.flatMap((e) => e.tags))].sort();
    if (this.tag && !tags.includes(this.tag)) this.tag = "";
    replace(this.tagSel, h("option", { value: "" }, "Any tag"), ...tags.map((t) => h("option", { value: t, selected: t === this.tag }, t)));
    replace(this.kindBar, ...KINDS.map(([k, label]) => h("button", { class: `seg${this.kind === k ? " on" : ""}`, "data-kind": k, onclick: () => ((this.kind = k), this.renderGrid()) }, label)));
    const hits = ofKind.filter((e) => {
      const hay = `${e.id} ${e.title} ${e.description} ${e.tags.join(" ")}`.toLowerCase();
      return (!this.tag || e.tags.includes(this.tag)) && words.every((w) => hay.includes(w));
    });
    replace(this.grid, ...(hits.length ? hits.map((e) => this.card(e)) : [h("p", { class: "empty" }, "Nothing matches.")]));
  }

  private card(e: Entry): HTMLElement {
    const img = h("img", { src: e.preview ?? "", alt: "", loading: "lazy", draggable: false });
    const thumb = h("div", { class: "lib-thumb" }, e.preview ? img : h("span", null, e.title), e.frames.length ? h("i", { class: "lib-play" }) : null);
    const used = this.usedIn(e).length;
    const card = h("div", {
      class: `lib-card k-${e.kind}`, "data-id": e.id, draggable: e.kind !== "part" && !this.blocked(),
      title: `${e.description}${e.kind !== "part" ? "\n\nDrag onto the timeline, or click for details." : ""}`,
      onclick: () => this.showDetail(e),
    }, thumb, h("div", { class: "lib-name" }, h("span", null, e.title), used ? h("small", { class: "lib-used", title: "Used in this deck" }, `×${used}`) : null, h("small", { class: `kind k-${e.kind}` }, e.origin === "project" ? "project" : e.kind)));
    card.addEventListener("dragstart", (ev) => {
      ev.dataTransfer!.setData(`${DRAG_TYPE}${e.kind}`, e.id);
      ev.dataTransfer!.setData("text/plain", e.id);
      ev.dataTransfer!.effectAllowed = "copy";
      if (e.preview) ev.dataTransfer!.setDragImage(img, 40, 24);
      document.body.classList.add("dragging-lib");
    });
    card.addEventListener("dragend", () => document.body.classList.remove("dragging-lib"));
    hoverPlay(card, img, e.preview, e.frames);
    return card;
  }

  // ------------------------------------------------------------ details

  private shown: Entry | null = null;
  private detailTimer = 0;

  showDetail(e: Entry) {
    this.shown = e;
    clearInterval(this.detailTimer);
    this.grid.classList.add("hidden");
    this.detail.classList.remove("hidden");
    const img = h("img", { class: "lib-big", src: e.frames[0] ?? e.preview ?? "", alt: "" });
    let n = 0;
    if (e.frames.length > 1) this.detailTimer = window.setInterval(() => (img.src = e.frames[(n = (n + 1) % e.frames.length)]), 450);
    const blocked = this.blocked();
    const act = (label: string, title: string, fn: () => void, primary = false) => h("button", { class: `mini${primary ? " primary" : ""}`, title: blocked ?? title, disabled: !!blocked, onclick: fn }, label);
    const cur = this.s.current.scene;
    const used = this.usedIn(e);
    const base = new Set(["id", "title", "enterWith", "beats", "notes"]);
    const opts = Object.entries(e.options).sort(([a], [b]) => Number(base.has(a)) - Number(base.has(b)));
    replace(this.detail,
      h("div", { class: "lib-dhead" }, h("button", { class: "mini", onclick: () => this.back() }, "← Library"), h("span", { class: "grow" }), h("small", { class: `kind k-${e.kind}` }, e.kind)),
      img,
      h("h3", null, e.title, " ", h("code", { class: "dim" }, e.id)),
      h("p", null, e.description),
      h("div", { class: "lib-tags" }, ...e.tags.map((t) => h("button", { class: "chip", onclick: () => ((this.tag = t), (this.kind = e.kind), this.back()) }, t))),
      h("div", { class: "lib-actions" },
        e.kind === "scene" ? act("Add after current scene", `Insert after ${this.sceneLabel(cur)} (or drag the card onto the timeline)`, () => void this.openAdd(e, cur + 1), true) : null,
        e.kind === "transition" ? act(`Into ${this.sceneLabel(Math.max(1, cur))}`, "Set the transition into the current scene (or drop the card on a gap in the timeline)", () => void this.openTransition(e, Math.max(1, cur)), true) : null,
        e.kind === "post" ? act(`On ${this.sceneLabel(cur)}`, "Apply this grade to the current scene", () => void this.openPost(e, this.s.config?.scenes[cur]?.id ?? 1), true) : null,
        e.kind === "post" ? act("On all scenes", "Apply this grade to every scene", () => void this.openPost(e, "all")) : null,
        e.kind === "part" ? h("span", { class: "hint" }, "A building block for your own scenes: see its options below.") : null),
      e.beats ? h("div", null, h("div", { class: "pane-head" }, h("span", null, `Beats · ${e.beats.count} · ${e.beats.seconds}s`)), h("ol", { class: "lib-beats" }, ...e.beats.summary.map((b) => h("li", null, b)))) : null,
      e.duration !== undefined ? h("div", { class: "kv" }, h("span", null, "duration"), h("b", null, `${e.duration}s${e.linked ? " · linked" : ""}`)) : null,
      e.suggestedTransitions?.length ? h("div", null, h("div", { class: "pane-head" }, h("span", null, "Suggested transitions")), h("div", { class: "lib-tags" }, ...e.suggestedTransitions.map((t) => {
        const te = this.get(t);
        return h("button", { class: "chip", onclick: () => (te ? this.showDetail(te) : undefined) }, t);
      }))) : null,
      opts.length ? h("div", null, h("div", { class: "pane-head" }, h("span", null, "Options")),
        h("div", { class: "lib-opts" }, ...opts.map(([k, o]) => h("div", { class: "lib-opt" },
          h("code", null, k, o.required ? "*" : ""), h("small", { class: "dim" }, ` ${o.enum ? o.enum.join(" | ") : o.format ?? o.type}${o.default !== undefined ? ` = ${JSON.stringify(o.default)}` : o.brand ? ` = brand.${o.brand}` : ""}${o.min !== undefined || o.max !== undefined ? ` [${o.min ?? ""}..${o.max ?? ""}]` : ""}`),
          h("div", { class: "hint" }, o.description))))) : null,
      e.kind !== "part" ? h("div", null, h("div", { class: "pane-head" }, h("span", null, "Used in this deck")),
        used.length ? h("div", { class: "lib-usedlist" }, ...used.map((u) => h("button", { class: "chip", title: u.source, onclick: () => this.goScene(u.id) }, `${u.index}. ${u.title ?? u.id}`))) : h("p", { class: "empty" }, "Not used yet.")) : null);
  }

  private back() {
    clearInterval(this.detailTimer);
    this.shown = null;
    this.detail.classList.add("hidden");
    this.grid.classList.remove("hidden");
    this.renderGrid();
  }

  private goScene(id: string) {
    const i = this.s.config?.scenes.findIndex((x) => x.id === id) ?? -1;
    if (i >= 0 && this.s.L) {
      this.s.seek(timeOf(this.s.L, i, 0, this.s.L.scenes[i].beats[0].dur));
      this.timeline.flash(i);
    }
  }

  // ------------------------------------------------------------ dialogs

  /** Add a scene from the library: its options as a form, `after` scenes before it (0: first). */
  openAdd(e: Entry, after: number) {
    const ctx = this.fieldContext();
    const place: Field = { key: "__after", label: "Position", kind: "enum", required: true, choices: [{ value: 0, label: "first" }, ...(ctx.scenes ?? []).map((sc, i) => ({ value: i + 1, label: `after ${i + 1}. ${sc.title ?? sc.id}` }))] };
    const fields = [place, ...fieldsFromOptions(e.options, ctx)];
    return openActionDialog({
      title: `Add ${e.title}`,
      subtitle: e.description,
      images: e.frames.length ? e.frames : e.preview ? [e.preview] : [],
      fields,
      values: { ...(e.example ?? {}), __after: after },
      emptyAsNull: true,
      build: ({ __after, id, ...options }) => {
        const pos = __after ?? after;
        return { action: "deck.addScene", input: { catalogId: e.id, after: pos, options, ...(id ? { id } : {}) }, title: `Add ${e.title} ${pos === 0 ? "first" : `after ${(ctx.scenes ?? [])[Number(pos) - 1]?.id ?? pos}`}` };
      },
    }, this.withExample(e));
  }

  /** The form starts from the entry's example; those values count as set. */
  private withExample(e: Entry): ActionRunner {
    const ex = e.example ?? {};
    // null: the person emptied an example value, so it is left out.
    const merge = (input: Record<string, unknown>) => ({ ...input, options: Object.fromEntries(Object.entries({ ...ex, ...(input.options as object) }).filter(([, v]) => v !== null)) });
    return {
      dryRun: (a, input) => this.dryRun(a, merge(input)),
      apply: (a, input, title) => this.apply(a, merge(input), title),
      blocked: () => this.blocked(),
      applyLabel: () => this.applyLabel(),
    };
  }

  /** The transition into scene `to` (0-based). */
  openTransition(e: Entry | string, to: number) {
    const name = typeof e === "string" ? e : e.id;
    const entry = typeof e === "string" ? this.get(e) : e;
    const fields = fieldsFromSchema({
      type: "object", required: ["sceneId", "transition"],
      properties: { sceneId: { type: "string" }, transition: { type: "string" }, dur: { type: "number", minimum: 0.1, maximum: 4, description: "Seconds; default: the transition's own." } },
    }, { ...this.fieldContext(), scenes: this.fieldContext().scenes?.slice(1) });
    const id = this.s.config?.scenes[to]?.id;
    return openActionDialog({
      title: `Transition: ${entry?.title ?? name}`,
      subtitle: entry?.description,
      images: entry ? (entry.frames.length ? entry.frames : entry.preview ? [entry.preview] : []) : [],
      fields,
      values: { sceneId: id, transition: name },
      build: (v) => ({ action: "deck.setTransition", input: { sceneId: v.sceneId ?? id, transition: v.transition ?? name, ...(v.dur ? { dur: v.dur } : {}) }, title: `Transition ${v.transition ?? name} into ${v.sceneId ?? id}` }),
    }, this);
  }

  openPost(e: Entry | string, sceneId: string | number) {
    const preset = typeof e === "string" ? e : e.id.replace(/^post\./, "");
    const entry = this.get(`post.${preset}`);
    const fields = fieldsFromSchema({ type: "object", required: ["sceneId", "preset"], properties: { sceneId: { anyOf: [{ type: "string" }, { const: "all" }] }, preset: { type: "string" } } }, this.fieldContext());
    return openActionDialog({
      title: `Post: ${entry?.title ?? preset}`,
      subtitle: entry?.description,
      images: entry ? (entry.frames.length ? entry.frames : entry.preview ? [entry.preview] : []) : [],
      fields,
      values: { sceneId, preset },
      build: (v) => ({ action: "deck.applyPost", input: { sceneId: v.sceneId ?? sceneId, preset: v.preset ?? preset }, title: `Post ${v.preset ?? preset} on ${v.sceneId ?? sceneId}` }),
    }, this);
  }

  /** Any catalog action, its input as a form (the palette's generic commands). */
  openAction(a: { id: string; title: string; description: string; input: Parameters<typeof fieldsFromSchema>[0] }, values: Record<string, unknown> = {}) {
    const cur = this.s.config?.scenes[this.s.current.scene]?.id;
    return openActionDialog({
      title: a.title,
      subtitle: a.description,
      fields: fieldsFromSchema(a.input, this.fieldContext()),
      values: { ...(cur && "sceneId" in (a.input.properties ?? {}) ? { sceneId: cur } : {}), ...values },
      build: (v) => ({ action: a.id, input: v, title: a.title }),
    }, this);
  }

  private async dropped(id: string, kind: DropKind, at: { after: number; to: number; on: number }) {
    const e = this.get(id);
    if (!e) return;
    if (kind === "scene") await this.openAdd(e, at.after);
    else if (kind === "transition") await this.openTransition(e, at.to);
    else await this.openPost(e, this.s.config?.scenes[at.on]?.id ?? at.on + 1);
  }

  // ------------------------------------------------------------ the Inspector's section

  /** The outline entry of the scene at the playhead. */
  current(): OutlineScene | undefined {
    const { scene } = this.s.current;
    const id = this.s.config?.scenes[scene]?.id;
    return this.outline.find((x) => x.id === id) ?? this.outline[scene];
  }

  renderEditor() {
    const o = this.current();
    const meta = o?.catalogId ? this.get(o.catalogId) : undefined;
    const ok = !this.s.version && o && (o.kind === "library" || o.kind === "factory") && meta && meta.kind === "scene";
    const key = ok ? `${o!.id}:${JSON.stringify(o!.options)}:${this.entries.length}` : "";
    if (key === this.editorKey) return;
    this.editorKey = key;
    this.editor.classList.toggle("hidden", !ok);
    if (!ok) return replace(this.editor);
    const sc = o!, e = meta!;
    const fields = fieldsFromOptions(e.options, this.fieldContext());
    const form = renderForm(fields, { values: sc.options ?? {}, edit: true });
    const blocked = this.blocked();
    const status = h("div", { class: "ad-status" });
    const diff = h("div", { class: "lib-ediff" });
    const applyBtn = h("button", { class: "mini primary", disabled: true, title: blocked ?? "", onclick: () => void save() }, this.applyLabel());
    const value = () => collect(fields, form.raw());
    let debounce = 0, seq = 0;
    form.onChange = () => {
      clearTimeout(debounce);
      debounce = window.setTimeout(async () => {
        const n = ++seq;
        const { value: v, errors } = value();
        applyBtn.disabled = !!blocked || !!errors.length || !Object.keys(v).length;
        if (errors.length) return replace(status, h("div", { class: "cerr" }, errors.join("\n")));
        if (!Object.keys(v).length) return replace(status), replace(diff);
        try {
          const r = await this.dryRun("deck.setSceneOptions", { sceneId: sc.id, options: v });
          if (n === seq) (replace(status, h("small", { class: "dim" }, r.summary)), replace(diff, renderDiff(r.diff)));
        } catch (err) {
          if (n === seq) (replace(status, h("div", { class: "cerr" }, err instanceof Error ? err.message : String(err))), replace(diff));
        }
      }, 250);
    };
    const save = async () => {
      const { value: v } = value();
      applyBtn.disabled = true;
      if (!(await this.apply("deck.setSceneOptions", { sceneId: sc.id, options: v }, `Change ${Object.keys(v).join(", ")} of ${sc.id}`))) applyBtn.disabled = false;
    };
    const ctx = this.fieldContext();
    const moveSel = h("select", { class: "mini", title: "Move to" },
      h("option", { value: "0" }, "to first"),
      ...(ctx.scenes ?? []).map((x, i) => (x.id === sc.id ? null : h("option", { value: String(i + 1), selected: i + 1 === sc.index - 1 }, `after ${i + 1}. ${x.title ?? x.id}`))));
    const btn = (label: string, title: string, fn: () => void, cls = "") => h("button", { class: `mini ${cls}`, title: blocked ?? title, disabled: !!blocked, onclick: fn }, label);
    replace(this.editor,
      h("div", { class: "pane-head" }, h("span", null, `${sc.kind === "library" ? "Library" : "Ejected"} scene · ${e.title}`), h("span", null, h("code", { class: "dim", title: sc.source }, sc.source))),
      form.el,
      h("div", { class: "lib-erow" }, applyBtn, h("span", { class: "grow" }),
        sc.kind === "library" ? btn("Eject to customise", "Copy the scene's source into the project and point this scene at the copy", () => {
          if (confirm(`Eject ${sc.id}? Its source is copied to src/scenes/${sc.id}.ts and this scene uses the copy.`)) void this.apply("deck.ejectScene", { sceneId: sc.id }, `Eject ${sc.id}`);
        }) : null,
        btn("Remove", "Remove this scene from the deck", () => {
          if (confirm(`Remove scene ${sc.id} from the deck?`)) void this.apply("deck.removeScene", { sceneId: sc.id }, `Remove ${sc.id}`);
        }, "danger")),
      h("div", { class: "lib-erow" }, h("span", { class: "dim" }, "Move"), moveSel, btn("Move", "Move this scene", () => void this.apply("deck.moveScene", { sceneId: sc.id, after: Number(moveSel.value) }, `Move ${sc.id}`))),
      status, diff);
  }
}
