// Key combos and the keymap: every studio command's default keys, the person's own bindings over
// them (kept in localStorage, exportable as JSON), and conflicts. No DOM here.

export interface KeyLike {
  key: string;
  code?: string;
  shiftKey?: boolean;
  metaKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
}

const NAMED: Record<string, string> = {
  " ": "space", ArrowLeft: "left", ArrowRight: "right", ArrowUp: "up", ArrowDown: "down", Escape: "esc", Enter: "enter",
  Backspace: "backspace", Delete: "delete", Tab: "tab", Home: "home", End: "end", PageUp: "pageup", PageDown: "pagedown",
};
const MODIFIERS = new Set(["Shift", "Meta", "Control", "Alt", "AltGraph", "CapsLock", "Fn", "OS"]);

export const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

/**
 * A key event as a combo: "mod+k", "shift+s", "left", "?", ",". `mod` is ⌘ on macOS and ctrl
 * elsewhere. Letters carry shift explicitly; other printable keys are the character typed
 * ("?" not "shift+/"). Null for a lone modifier.
 */
export function comboOf(e: KeyLike, mac = isMac): string | null {
  if (MODIFIERS.has(e.key)) return null;
  const mods: string[] = [];
  if (mac ? e.metaKey : e.ctrlKey) mods.push("mod");
  if (mac && e.ctrlKey) mods.push("ctrl");
  if (!mac && e.metaKey) mods.push("meta");
  if (e.altKey) mods.push("alt");
  let base = NAMED[e.key];
  if (!base) {
    // With alt (macOS) or ctrl the character is mangled: read letters and digits from the physical key.
    const fromCode = /^Key([A-Z])$|^Digit(\d)$/.exec(e.code ?? "");
    const k = (e.altKey || mods.includes("mod")) && fromCode ? (fromCode[1] ?? fromCode[2]).toLowerCase() : e.key;
    if (k.length !== 1) base = k.toLowerCase();
    else if (/[a-z]/i.test(k)) {
      base = k.toLowerCase();
      if (e.shiftKey || k !== base) mods.push("shift");
    } else base = k;
  } else if (e.shiftKey) mods.push("shift");
  return [...mods, base].join("+");
}

const GLYPH: Record<string, string> = { left: "←", right: "→", up: "↑", down: "↓", space: "space", esc: "esc", enter: "⏎", backspace: "⌫", delete: "⌦", tab: "⇥", home: "Home", end: "End" };

/** "mod+shift+k" → "⌘⇧K" (macOS) or "Ctrl+Shift+K". */
export function displayCombo(c: string, mac = isMac): string {
  const parts = c === "+" ? ["+"] : c.split(/\+(?!$)/);
  const base = parts.pop()!;
  const b = GLYPH[base] ?? (base.length === 1 ? base.toUpperCase() : base);
  const sym: Record<string, string> = mac ? { mod: "⌘", ctrl: "⌃", alt: "⌥", shift: "⇧", meta: "⌘" } : { mod: "Ctrl+", ctrl: "Ctrl+", alt: "Alt+", shift: "Shift+", meta: "Win+" };
  return parts.map((m) => sym[m] ?? `${m}+`).join("") + b;
}

export type Bindings = Record<string, string[]>;

export class Keymap {
  private overrides: Bindings;

  constructor(
    private defaults: Bindings,
    overrides: Bindings = {},
  ) {
    this.overrides = Object.fromEntries(Object.entries(overrides).filter(([id, keys]) => id in defaults && Array.isArray(keys)));
  }

  keysOf(id: string): string[] {
    return this.overrides[id] ?? this.defaults[id] ?? [];
  }

  isDefault(id: string): boolean {
    return !(id in this.overrides);
  }

  /** Commands bound to a combo (more than one is a conflict). */
  lookup(combo: string): string[] {
    return Object.keys(this.defaults).filter((id) => this.keysOf(id).includes(combo));
  }

  /** Combos bound to more than one command. */
  conflicts(): Map<string, string[]> {
    const by = new Map<string, string[]>();
    for (const id of Object.keys(this.defaults)) for (const k of this.keysOf(id)) by.set(k, [...(by.get(k) ?? []), id]);
    return new Map([...by].filter(([, ids]) => ids.length > 1));
  }

  /** Replace a command's keys (empty: unbound). */
  set(id: string, keys: string[]) {
    if (!(id in this.defaults)) throw new Error(`unknown command ${id}`);
    const uniq = [...new Set(keys)];
    if (uniq.join(" ") === (this.defaults[id] ?? []).join(" ")) delete this.overrides[id];
    else this.overrides[id] = uniq;
  }

  reset(id?: string) {
    if (id) delete this.overrides[id];
    else this.overrides = {};
  }

  /** The person's own bindings (what is stored and exported). */
  export(): Bindings {
    return structuredClone(this.overrides);
  }

  /** Take bindings from JSON (an export); unknown commands are skipped. Returns how many were taken. */
  import(json: string): number {
    const data = JSON.parse(json) as unknown;
    const b = (data && typeof data === "object" && "bindings" in data ? (data as { bindings: unknown }).bindings : data) as Record<string, unknown>;
    if (!b || typeof b !== "object") throw new Error("expected { command: [keys] }");
    let n = 0;
    for (const [id, keys] of Object.entries(b)) {
      if (!(id in this.defaults) || !Array.isArray(keys) || !keys.every((k) => typeof k === "string")) continue;
      this.set(id, keys as string[]);
      n++;
    }
    return n;
  }
}
