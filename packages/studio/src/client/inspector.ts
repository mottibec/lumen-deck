// Right-hand inspector: the scene and beat at the playhead, its presenter note (editable here
// only; "copy" puts it on the clipboard), and the deck's tweaks as sliders.
import type { Tweak } from "@lumen-deck/engine";
import { copyText, fmt, h, replace } from "./dom";
import { transitionOf } from "./model";
import type { Studio } from "./studio";

const num = (v: number) => String(+v.toFixed(4));

export function tweakCode(t: Tweak, value = t.value): string {
  const args = [JSON.stringify(t.name), num(value), num(t.min), num(t.max)];
  if (Math.abs(t.step - (t.max - t.min) / 100) > 1e-9) args.push(num(t.step));
  return `ctx.tweak(${args.join(", ")});`;
}

export class Inspector {
  readonly panel: HTMLElement;
  private info: HTMLElement;
  private note: HTMLTextAreaElement;
  private noteHead: HTMLElement;
  private tweaksEl: HTMLElement;
  private edits = new Map<string, string>();
  private noteKey = "";
  private sliders = new Map<string, { input: HTMLInputElement; out: HTMLInputElement; row: HTMLElement }>();

  constructor(private s: Studio) {
    this.info = h("div", { class: "info" });
    this.noteHead = h("div", { class: "pane-head" });
    this.note = h("textarea", { class: "note", rows: 5, spellcheck: false, oninput: () => this.edits.set(this.noteKey, this.note.value) });
    this.tweaksEl = h("div", { class: "tweaks" });
    this.panel = h("div", { class: "pane" },
      this.info,
      this.noteHead, this.note,
      h("div", { class: "pane-head" }, h("span", null, "Tweaks"),
        h("span", null,
          h("button", { class: "mini", title: "Reset every tweak to its default", onclick: () => s.resetTweaks() }, "Reset"),
          h("button", { class: "mini", title: "Copy the changed tweaks as ctx.tweak(...) lines", onclick: () => this.copyTweaks() }, "Copy as code"))),
      this.tweaksEl);
    s.on("pos", () => this.render());
    s.on("time", () => s.pos?.kind === "transition" && this.render());
    s.on("layout", () => {
      this.buildTweaks();
      this.render();
    });
    s.on("tweaks", () => this.syncTweaks());
  }

  private render() {
    const cfg = this.s.config, L = this.s.L;
    if (!cfg || !L) return;
    const p = this.s.pos!;
    const { scene, beat } = this.s.current;
    const sc = cfg.scenes[scene], span = L.scenes[scene].beats[beat];
    const tr = scene > 0 ? transitionOf(sc, cfg, scene, this.s.transitions) : null;
    const row = (k: string, v: string | Node) => h("div", { class: "kv" }, h("span", null, k), h("b", null, v));
    replace(this.info,
      h("div", { class: "scene-title" }, h("small", null, `Scene ${scene + 1} / ${cfg.scenes.length}`), sc.title),
      row("id", h("code", null, sc.id)),
      p.kind === "transition" ? row("transition", `${tr!.name} · ${Math.round(p.p * 100)}%`) : row("beat", `${beat + 1} / ${sc.beats.length}`),
      row("timing", `delay ${fmt(span.delay)} · dur ${fmt(span.dur)} · hold ${fmt(span.hold)}`),
      tr ? row("enter with", `${tr.name} ${fmt(tr.dur)}s${tr.linked ? " · linked" : ""}`) : null);
    const key = `${sc.id}/${beat}`;
    if (key !== this.noteKey) {
      this.noteKey = key;
      this.note.value = this.edits.get(key) ?? sc.notes?.[beat] ?? "";
    }
    replace(this.noteHead, h("span", null, `Note · beat ${beat + 1}`),
      h("span", null,
        h("button", { class: "mini", title: "Copy this note", onclick: () => copyText(this.note.value, "Note copied") }, "Copy"),
        h("button", { class: "mini", title: "Copy this scene's notes array, with edits, as code", onclick: () => this.copyNotes(scene) }, "Copy notes[]")));
    for (const [name, sl] of this.sliders) sl.row.classList.toggle("here", name.startsWith(`${sc.id}.`));
  }

  private copyNotes(scene: number) {
    const sc = this.s.config!.scenes[scene];
    const notes = sc.beats.map((_, i) => this.edits.get(`${sc.id}/${i}`) ?? sc.notes?.[i] ?? "");
    void copyText(`notes: [\n${notes.map((n) => `  ${JSON.stringify(n)},`).join("\n")}\n],`, "Notes copied");
  }

  private tweaks(): Tweak[] {
    return this.s.primary?.deck?.tweaks.list() ?? [];
  }

  private buildTweaks() {
    this.sliders.clear();
    const list = this.tweaks();
    if (!list.length) {
      replace(this.tweaksEl, h("p", { class: "empty" }, "No tweaks. Register one in a scene with ", h("code", null, 'ctx.tweak("name", 1, 0, 2)'), "."));
      return;
    }
    replace(this.tweaksEl, ...list.map((t) => {
      const input = h("input", { type: "range", min: String(t.min), max: String(t.max), step: String(t.step), value: String(t.value) });
      const out = h("input", { class: "num", type: "number", step: String(t.step), value: num(t.value) });
      input.addEventListener("input", () => this.s.setTweak(t.name, Number(input.value)));
      out.addEventListener("change", () => this.s.setTweak(t.name, Number(out.value)));
      out.addEventListener("keydown", (e) => e.stopPropagation());
      const row = h("div", { class: "tweak" },
        h("label", { title: `${t.name}  (default ${num(t.default)}; double-click to reset)`, ondblclick: () => this.s.setTweak(t.name, t.default) }, t.name),
        input, out,
        h("button", { class: "icon", title: "Reset", onclick: () => this.s.setTweak(t.name, t.default) }, "↺"));
      this.sliders.set(t.name, { input, out, row });
      return row;
    }));
    this.syncTweaks();
  }

  private syncTweaks() {
    for (const t of this.tweaks()) {
      const sl = this.sliders.get(t.name);
      if (!sl) continue;
      if (document.activeElement !== sl.input) sl.input.value = String(t.value);
      if (document.activeElement !== sl.out) sl.out.value = num(t.value);
      sl.row.classList.toggle("changed", Math.abs(t.value - t.default) > 1e-9);
    }
  }

  private copyTweaks() {
    const list = this.tweaks();
    const changed = list.filter((t) => Math.abs(t.value - t.default) > 1e-9);
    void copyText((changed.length ? changed : list).map((t) => tweakCode(t)).join("\n"), changed.length ? `${changed.length} changed tweak(s) copied` : "All tweaks copied");
  }
}
