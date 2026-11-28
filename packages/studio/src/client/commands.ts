// Every studio command in one registry: its title and area (for the palette and the cheat sheet),
// its default keys, whether it can run now (and why not), and what it does. The keyboard, the
// ⌘K palette and the shortcuts sheet all read it; people rebind keys over the defaults.
import { store, toast } from "./dom";
import { Keymap, comboOf, displayCombo, type Bindings } from "./keys";

export interface Command {
  id: string;
  title: string;
  area: string;
  keys?: string[];
  keywords?: string[];
  run(): unknown;
  /** Why it can't run now (shown greyed out with the reason), or null. */
  disabled?(): string | null;
  /** Not offered at all (a feature that is off, or a role that never has it). */
  hidden?(): boolean;
  /** Keyboard only: not listed in the palette. */
  keyOnly?: boolean;
  /** Also fires while typing in a text field (the palette). */
  global?: boolean;
}

export const AREAS = ["Playback", "Navigate", "View", "Panels", "Tools", "Library", "Studio"];

export class Commands {
  readonly list: Command[] = [];
  keymap = new Keymap({});
  private saved = store<Bindings>("lumen-deck:keys", {});

  add(...cmds: Command[]) {
    this.list.push(...cmds);
    this.keymap = new Keymap(Object.fromEntries(this.list.map((c) => [c.id, c.keys ?? []])), this.saved.get());
  }

  get(id: string) {
    return this.list.find((c) => c.id === id);
  }

  available(c: Command) {
    return !c.hidden?.();
  }

  keysOf(id: string) {
    return this.keymap.keysOf(id);
  }

  /** "⌘K" for the first binding, for hints. */
  hint(id: string) {
    const k = this.keysOf(id)[0];
    return k ? displayCombo(k) : "";
  }

  save() {
    this.saved.set(this.keymap.export());
  }

  /** Run a command, or say why it can't run. */
  run(c: Command): boolean {
    const why = c.disabled?.();
    if (why) {
      toast(why);
      return false;
    }
    void c.run();
    return true;
  }

  /** The keyboard: run what a key is bound to. True when the event was ours. */
  handle(e: KeyboardEvent): boolean {
    const combo = comboOf(e);
    if (!combo) return false;
    const t = e.target as HTMLElement;
    const typing = t.tagName === "TEXTAREA" || t.isContentEditable || (t.tagName === "INPUT" && (t as HTMLInputElement).type !== "range") || t.tagName === "SELECT";
    const c = this.keymap.lookup(combo).map((id) => this.get(id)!).find((x) => this.available(x) && (!typing || x.global));
    if (!c) return false;
    e.preventDefault();
    this.run(c);
    return true;
  }
}
