// ⌘K: fuzzy search over every studio command, every catalog action and the library ("Add scene:
// Big number", "Transition → Ink wipe for 'orbit'", "Post → Cinematic (all)", "Go to orbit beat 2").
// Recent commands first; what this person can't do is greyed out with the reason.
import { h, replace, store } from "./dom";
import { rank } from "./fuzzy";
import { displayCombo } from "./keys";
import type { Commands } from "./commands";

export interface PaletteItem {
  id: string;
  title: string;
  area: string;
  keywords?: string[];
  keys?: string[];
  /** Why it can't run (shown, and Enter does nothing), or null. */
  disabled?: string | null;
  run(): unknown;
}

const MAX = 60;

export class Palette {
  private modal: HTMLElement | null = null;
  private recent = store<string[]>("lumen-deck:recent-commands", []);
  /** More items each time it opens (actions, the library, the deck's scenes). */
  sources: (() => PaletteItem[])[] = [];

  constructor(private commands: Commands) {}

  get open() {
    return !!this.modal;
  }

  items(): PaletteItem[] {
    const cmds = this.commands.list.filter((c) => !c.keyOnly && this.commands.available(c)).map((c) => ({
      id: c.id, title: c.title, area: c.area, keywords: c.keywords, keys: this.commands.keysOf(c.id), disabled: c.disabled?.() ?? null, run: () => c.run(),
    }));
    return [...cmds, ...this.sources.flatMap((f) => f())];
  }

  close() {
    this.modal?.remove();
    this.modal = null;
  }

  toggle() {
    if (this.modal) this.close();
    else this.show();
  }

  show(query = "") {
    this.close();
    const all = this.items();
    const input = h("input", { class: "pal-in", placeholder: "Type a command, a scene, a library entry…", spellcheck: false, value: query });
    const list = h("div", { class: "pal-list" });
    let shown: PaletteItem[] = [];
    let sel = 0;
    const render = () => {
      const ranked = rank(all, input.value, this.recent.get()).slice(0, MAX);
      shown = ranked.map((r) => r.item);
      sel = Math.min(sel, Math.max(0, shown.length - 1));
      const recent = new Set(this.recent.get());
      replace(list, ...(shown.length ? ranked.map(({ item, match }, i) => {
        const title = h("span", { class: "pal-title" });
        let at = 0;
        for (const hit of match.hits) {
          if (hit > at) title.append(item.title.slice(at, hit));
          title.append(h("b", null, item.title[hit]));
          at = hit + 1;
        }
        title.append(item.title.slice(at));
        return h("div", {
          class: `pal-item${i === sel ? " on" : ""}${item.disabled ? " off" : ""}`, "data-id": item.id, title: item.disabled ?? "",
          onpointermove: () => { if (sel !== i) { sel = i; mark(); } },
          onclick: () => go(item),
        }, title,
        item.disabled ? h("small", { class: "pal-why" }, item.disabled) : null,
        h("span", { class: "grow" }),
        !input.value && recent.has(item.id) ? h("small", { class: "pal-area" }, "recent") : h("small", { class: "pal-area" }, item.area),
        ...(item.keys ?? []).slice(0, 2).map((k) => h("kbd", null, displayCombo(k))));
      }) : [h("p", { class: "empty" }, "No matching command.")]));
    };
    const mark = () => list.querySelectorAll(".pal-item").forEach((el, i) => el.classList.toggle("on", i === sel));
    const go = (item: PaletteItem) => {
      if (item.disabled) return;
      this.close();
      this.recent.set([item.id, ...this.recent.get().filter((x) => x !== item.id)].slice(0, 12));
      void item.run();
    };
    input.addEventListener("input", () => ((sel = 0), render()));
    input.addEventListener("keydown", (e) => {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        sel = (sel + (e.key === "ArrowDown" ? 1 : -1) + shown.length) % Math.max(1, shown.length);
        mark();
        list.querySelector(".pal-item.on")?.scrollIntoView({ block: "nearest" });
      } else if (e.key === "Enter") {
        e.preventDefault();
        if (shown[sel]) go(shown[sel]);
      } else if (e.key === "Escape") {
        e.preventDefault();
        this.close();
      } else if (!((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k")) e.stopPropagation();
    });
    this.modal = h("div", { class: "modal pal-modal", onclick: (e: Event) => e.target === this.modal && this.close() },
      h("div", { class: "pal" }, input, list, h("div", { class: "pal-foot" }, "↑↓ choose · ⏎ run · esc close · recent first")));
    document.body.append(this.modal);
    render();
    input.focus();
  }
}
