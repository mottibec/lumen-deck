// `?`: the cheat sheet, grouped by area, and where keys are rebound: click a binding (or +) and
// press the keys; ⌫ removes it, esc cancels. Conflicts are flagged. Bindings are the person's own
// (localStorage) and export / import as JSON.
import { h, replace, toast } from "./dom";
import { AREAS, type Commands } from "./commands";
import { comboOf, displayCombo } from "./keys";

export class ShortcutsSheet {
  private modal: HTMLElement | null = null;
  private body: HTMLElement | null = null;
  /** Command id and binding index being recorded (index = length: a new binding). */
  private recording: { id: string; i: number } | null = null;

  constructor(private commands: Commands) {}

  get open() {
    return !!this.modal;
  }

  toggle(on = !this.modal) {
    if (!on) return this.close();
    if (this.modal) return;
    this.body = h("div", { class: "keys-body" });
    const file = h("input", { type: "file", accept: "application/json,.json", class: "hidden", onchange: () => void this.importFile(file) });
    this.modal = h("div", { class: "modal", onclick: (e: Event) => e.target === this.modal && this.close() },
      h("div", { class: "help keys" },
        h("div", { class: "keys-head" }, h("h2", null, "Keyboard"), h("span", { class: "grow" }),
          h("button", { class: "mini", title: "Download your bindings as JSON", onclick: () => this.exportFile() }, "Export"),
          h("button", { class: "mini", title: "Load bindings from a JSON file", onclick: () => file.click() }, "Import"), file,
          h("button", { class: "mini", title: "Back to the default keys", onclick: () => {
            if (!confirm("Reset every shortcut to its default?")) return;
            this.commands.keymap.reset();
            this.commands.save();
            this.render();
          } }, "Reset all")),
        h("p", { class: "hint" }, "Click a key to rebind it, + to add one. While recording: press the keys, ⌫ to remove, esc to cancel."),
        this.body));
    document.body.append(this.modal);
    addEventListener("keydown", this.record, true);
    this.render();
  }

  close() {
    removeEventListener("keydown", this.record, true);
    this.modal?.remove();
    this.modal = this.body = null;
    this.recording = null;
  }

  private record = (e: KeyboardEvent) => {
    if (!this.recording) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    const { id, i } = this.recording;
    if (e.key === "Escape") return ((this.recording = null), this.render());
    const keys = [...this.commands.keysOf(id)];
    if (e.key === "Backspace" || e.key === "Delete") keys.splice(i, 1);
    else {
      const combo = comboOf(e);
      if (!combo) return;
      keys[i] = combo;
    }
    this.commands.keymap.set(id, keys.filter(Boolean));
    this.commands.save();
    this.recording = null;
    this.render();
    const clash = keys[i] ? this.commands.keymap.lookup(keys[i]).filter((x) => x !== id) : [];
    if (clash.length) toast(`${displayCombo(keys[i])} is also ${clash.map((c) => this.commands.get(c)!.title).join(", ")}`);
  };

  private render() {
    if (!this.body) return;
    const conflicts = this.commands.keymap.conflicts();
    const cmds = this.commands.list.filter((c) => this.commands.available(c));
    replace(this.body, ...AREAS.map((area) => {
      const list = cmds.filter((c) => c.area === area);
      if (!list.length) return null;
      return h("section", { class: "keys-area" }, h("h3", null, area), ...list.map((c) => {
        const keys = this.commands.keysOf(c.id);
        const rec = this.recording?.id === c.id ? this.recording.i : -1;
        const chip = (k: string | null, i: number) => {
          const clash = k ? conflicts.get(k)?.filter((x) => x !== c.id) : undefined;
          return h("button", {
            class: `kbd${rec === i ? " rec" : ""}${clash?.length ? " clash" : ""}${k ? "" : " add"}`,
            title: clash?.length ? `Also bound to: ${clash.map((x) => this.commands.get(x)!.title).join(", ")}` : k ? "Click, then press the new keys (⌫ removes)" : "Add a key",
            onclick: () => ((this.recording = { id: c.id, i }), this.render()),
          }, rec === i ? "press keys…" : k ? displayCombo(k) : "+");
        };
        return h("div", { class: `keys-row${this.commands.keymap.isDefault(c.id) ? "" : " custom"}`, "data-cmd": c.id },
          h("span", { class: "keys-title" }, c.title),
          h("span", { class: "keys-keys" }, ...keys.map((k, i) => chip(k, i)), chip(null, keys.length),
            this.commands.keymap.isDefault(c.id) ? null : h("button", { class: "icon", title: "Back to the default", onclick: () => {
              this.commands.keymap.reset(c.id);
              this.commands.save();
              this.render();
            } }, "↺")));
      }));
    }));
  }

  private exportFile() {
    const blob = new Blob([JSON.stringify({ app: "lumen-deck", bindings: this.commands.keymap.export() }, null, 2)], { type: "application/json" });
    const a = h("a", { href: URL.createObjectURL(blob), download: "lumen-deck-keys.json" });
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  private async importFile(input: HTMLInputElement) {
    const f = input.files?.[0];
    if (!f) return;
    try {
      const n = this.commands.keymap.import(await f.text());
      this.commands.save();
      this.render();
      toast(`Imported ${n} binding${n === 1 ? "" : "s"}`);
    } catch (e) {
      toast(`Not a bindings file: ${e instanceof Error ? e.message : e}`);
    }
    input.value = "";
  }
}
