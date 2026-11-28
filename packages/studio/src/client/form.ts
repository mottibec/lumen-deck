// Generated forms (fields.ts → inputs) and the action dialog: a form whose value becomes a catalog
// action's input, with a live dry-run diff of what Apply would change.
import { h, replace } from "./dom";
import { collect, rawOf, type Field } from "./fields";

export interface FormView {
  el: HTMLElement;
  /** Raw values of the fields the person changed (null: reset, i.e. remove the option). */
  raw(): Record<string, unknown>;
  onChange: () => void;
}

/** A stored value that is code, not data (`{ $code }` from deck.outline). */
const codeOf = (v: unknown) => (v && typeof v === "object" && "$code" in v ? String((v as { $code: string }).$code) : null);

/**
 * Inputs for `fields`. `values` prefill them (an edit of existing options; code stays read-only);
 * `edit` adds a reset button that removes an option. Only fields the person touches are returned.
 */
export function renderForm(fields: Field[], o: { values?: Record<string, unknown>; edit?: boolean } = {}): FormView {
  const touched: Record<string, unknown> = {};
  const view: FormView = { el: h("div", { class: "form" }), raw: () => structuredClone(touched), onChange: () => {} };
  const changed = () => view.onChange();

  const row = (f: Field, stored: unknown, set: (v: unknown) => void): HTMLElement => {
    const code = codeOf(stored);
    const initial = rawOf(f, stored);
    const label = h("label", { class: "f-label", title: f.description ?? "" }, f.label, f.required ? h("i", { class: "req" }, "*") : null);
    const hint = f.description ? h("small", { class: "f-hint" }, f.description) : null;
    if (code !== null) return h("div", { class: "f-row code" }, label, h("code", { class: "f-code", title: "Set in code: edit the source to change it" }, code), hint);
    const input = control(f, initial, (v) => {
      set(v);
      el.classList.add("set");
      changed();
    });
    const reset = o.edit && initial !== undefined ? h("button", { class: "icon f-reset", title: "Remove this option (back to its default)", onclick: () => {
      set(null);
      el.classList.add("removed");
      changed();
    } }, "↺") : null;
    const el = h("div", { class: `f-row fk-${f.kind}` }, label, input, reset, hint);
    return el;
  };

  const groupRow = (f: Field, stored: unknown): HTMLElement => {
    const inner = (stored && typeof stored === "object" ? stored : {}) as Record<string, unknown>;
    return h("fieldset", { class: "f-group" }, h("legend", { title: f.description ?? "" }, f.label),
      ...(f.fields ?? []).map((x) => row(x, inner[x.key], (v) => {
        // A group is written whole (nested options are replaced, not merged): start from what's stored.
        const g = (touched[f.key] ??= { ...(rawOf(f, stored) as object | undefined) }) as Record<string, unknown>;
        if (v === null) delete g[x.key];
        else g[x.key] = v;
      })));
  };

  const build = (list: Field[]) => list.map((f) => (f.kind === "group" ? groupRow(f, o.values?.[f.key]) : row(f, o.values?.[f.key], (v) => (touched[f.key] = v))));
  const main = fields.filter((f) => !f.advanced), more = fields.filter((f) => f.advanced);
  view.el.append(...build(main));
  if (more.length) view.el.append(h("details", { class: "f-more" }, h("summary", null, "More options"), ...build(more)));
  // Typing in the form must not drive the studio (arrows on a slider, letters in a text box).
  view.el.addEventListener("keydown", (e) => e.key !== "Escape" && e.stopPropagation());
  return view;
}

function control(f: Field, initial: unknown, set: (v: unknown) => void): HTMLElement {
  const ph = f.default !== undefined ? String(typeof f.default === "object" ? JSON.stringify(f.default) : f.default) : "";
  switch (f.kind) {
    case "color": {
      const start = String(initial ?? f.default ?? "#7aa2ff");
      const text = h("input", { class: "f-in mono", value: initial === undefined ? "" : start, placeholder: f.default ? `${f.default} (brand)` : "default", spellcheck: false });
      const pick = h("input", { type: "color", value: /^#[0-9a-f]{6}$/i.test(start) ? start : "#7aa2ff" });
      pick.oninput = () => ((text.value = pick.value), set(pick.value));
      text.oninput = () => {
        if (/^#[0-9a-f]{6}$/i.test(text.value)) pick.value = text.value;
        set(text.value.trim());
      };
      return h("span", { class: "f-color" }, pick, text);
    }
    case "enum": {
      const sel = h("select", { class: "f-in", onchange: () => set(sel.value) },
        f.required && initial === undefined && f.default === undefined ? h("option", { value: "", disabled: true, selected: true }, "choose…") : null,
        !f.required || f.default !== undefined ? h("option", { value: "" }, f.default !== undefined ? `default (${f.default})` : "default") : null,
        ...(f.choices ?? []).map((c) => h("option", { value: String(c.value), selected: initial !== undefined && String(c.value) === String(initial) }, c.label)));
      if (initial === undefined && f.default !== undefined) sel.value = "";
      return sel;
    }
    case "slider": {
      const v = Number(initial ?? f.default ?? f.min ?? 0);
      const range = h("input", { type: "range", min: String(f.min), max: String(f.max), step: String(f.step ?? "any"), value: String(v) });
      const num = h("input", { class: "f-in num", type: "number", min: String(f.min), max: String(f.max), step: String(f.step ?? "any"), value: initial === undefined ? "" : String(v), placeholder: ph });
      range.oninput = () => ((num.value = range.value), set(Number(range.value)));
      num.oninput = () => {
        if (num.value !== "") range.value = num.value;
        set(num.value === "" ? undefined : Number(num.value));
      };
      return h("span", { class: "f-slider" }, range, num);
    }
    case "number": {
      const num = h("input", { class: "f-in", type: "number", step: f.integer ? "1" : "any", value: initial === undefined ? "" : String(initial), placeholder: ph || (f.required ? "required" : "") });
      num.oninput = () => set(num.value === "" ? undefined : num.value);
      return num;
    }
    case "boolean": {
      const box = h("input", { type: "checkbox", checked: Boolean(initial ?? f.default) });
      box.onchange = () => set(box.checked);
      return box;
    }
    case "list": {
      const items = h("div", { class: "f-list" });
      const read = () => set([...items.querySelectorAll<HTMLInputElement>("input")].map((i) => i.value));
      const add = (v = "") => {
        const i = h("input", { class: "f-in", value: v, type: f.item === "number" ? "number" : "text", step: "any", oninput: read });
        items.append(h("div", { class: "f-item" }, i, h("button", { class: "icon", title: "Remove", onclick: (e: Event) => ((e.currentTarget as HTMLElement).parentElement!.remove(), read()) }, "×")));
        return i;
      };
      for (const v of (initial as string[] | undefined) ?? []) add(v);
      return h("div", null, items, h("button", { class: "mini", onclick: () => add().focus() }, "+ Add"));
    }
    case "json":
    case "text": {
      const ta = h("textarea", { class: `f-in${f.kind === "json" ? " mono" : ""}`, rows: f.kind === "json" ? 3 : 2, spellcheck: false, placeholder: ph });
      ta.value = initial === undefined ? "" : String(initial);
      ta.oninput = () => set(ta.value);
      return ta;
    }
    default: {
      const i = h("input", { class: "f-in", value: initial === undefined ? "" : String(initial), placeholder: ph || (f.required ? "required" : ""), spellcheck: false });
      i.oninput = () => set(i.value);
      return i;
    }
  }
}

// ---------------------------------------------------------------- diffs

export function renderDiff(diff: string): HTMLElement {
  const lines = diff.split("\n").filter((l) => !/^(Index:|={3,}|diff --git|index )/.test(l));
  return h("pre", { class: "diff" }, ...lines.map((l) => h("span", { class: l.startsWith("+++") || l.startsWith("---") ? "file" : l.startsWith("+") ? "add" : l.startsWith("-") ? "del" : l.startsWith("@@") ? "hunk" : "" }, `${l}\n`)));
}

// ---------------------------------------------------------------- the action dialog

export interface ActionResult {
  changedFiles: string[];
  summary: string;
  diff: string;
  data?: unknown;
  preview?: { scene: string; transition?: boolean };
  notes?: string[];
}

export interface ActionRunner {
  dryRun(action: string, input: Record<string, unknown>): Promise<ActionResult>;
  /** Apply (or send for review); false when it didn't happen. */
  apply(action: string, input: Record<string, unknown>, title: string): Promise<boolean>;
  /** Why this person can't apply (shown on the button), or null. */
  blocked(): string | null;
  applyLabel(): string;
}

export interface DialogOptions {
  title: string;
  subtitle?: string;
  /** Preview frames to cycle (or one still). */
  images?: string[];
  fields: Field[];
  values?: Record<string, unknown>;
  /** A prefilled field the person empties becomes null ("drop this value") instead of being left out. */
  emptyAsNull?: boolean;
  /** The form's value as an action call, or an error to show. */
  build(value: Record<string, unknown>): { action: string; input: Record<string, unknown>; title: string } | { error: string };
}

/** A modal with the form, a live dry-run diff and Apply. Resolves when it closes. */
export function openActionDialog(o: DialogOptions, runner: ActionRunner): Promise<boolean> {
  return new Promise((done) => {
    const form = renderForm(o.fields, { values: o.values });
    const status = h("div", { class: "ad-status" });
    const diffBox = h("div", { class: "ad-diff" }, h("p", { class: "empty" }, "The change shows here."));
    const blocked = runner.blocked();
    const applyBtn = h("button", { class: "mini primary", disabled: !!blocked, title: blocked ?? "", onclick: () => void apply() }, runner.applyLabel());
    let img: HTMLImageElement | null = null;
    let timer = 0;
    if (o.images?.length) {
      img = h("img", { class: "ad-img", src: o.images[0], alt: "" });
      let n = 0;
      timer = window.setInterval(() => o.images!.length > 1 && img && (img.src = o.images![(n = (n + 1) % o.images!.length)]), 450);
    }
    const close = (ok: boolean) => {
      clearInterval(timer);
      modal.remove();
      removeEventListener("keydown", onKey, true);
      done(ok);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopImmediatePropagation();
        close(false);
      } else if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
        e.stopImmediatePropagation();
        void apply();
      }
    };
    addEventListener("keydown", onKey, true);
    const modal = h("div", { class: "modal", onclick: (e: Event) => e.target === modal && close(false) },
      h("div", { class: "ad" },
        h("div", { class: "ad-head" }, h("b", null, o.title), o.subtitle ? h("span", { class: "dim" }, o.subtitle) : null, h("span", { class: "grow" }), h("button", { class: "mini", onclick: () => close(false) }, "Cancel  esc"), applyBtn),
        h("div", { class: "ad-body" },
          h("div", { class: "ad-form" }, form.el),
          h("div", { class: "ad-side" }, img, status, diffBox))));
    document.body.append(modal);

    let seq = 0;
    const raw = () => {
      const r = form.raw();
      if (o.emptyAsNull) for (const [k, v] of Object.entries(r)) if (v === "" && o.values?.[k] !== undefined) r[k] = null;
      return r;
    };
    const call = () => {
      const { value, errors } = collect(o.fields, raw());
      if (errors.length) return { error: errors.join("\n") };
      return o.build(value);
    };
    const preview = async () => {
      const n = ++seq;
      const c = call();
      if ("error" in c) {
        replace(status, h("div", { class: "cerr" }, c.error));
        return;
      }
      replace(status, h("span", { class: "dim" }, "Dry run…"));
      try {
        const r = await runner.dryRun(c.action, c.input);
        if (n !== seq) return;
        replace(status, h("div", { class: "ad-sum" }, r.summary), ...(r.notes ?? []).map((x) => h("div", { class: "hint" }, x)));
        replace(diffBox, r.diff ? renderDiff(r.diff) : h("p", { class: "empty" }, "No change."));
      } catch (e) {
        if (n !== seq) return;
        replace(status, h("div", { class: "cerr" }, e instanceof Error ? e.message : String(e)));
        replace(diffBox);
      }
    };
    let debounce = 0;
    form.onChange = () => {
      clearTimeout(debounce);
      debounce = window.setTimeout(() => void preview(), 250);
    };
    async function apply() {
      if (blocked) return;
      const r = raw();
      const missing = o.fields.filter((f) => f.required && f.default === undefined && (r[f.key] === null || (r[f.key] === undefined && o.values?.[f.key] === undefined))).map((f) => `${f.label} is required`);
      const errors = [...missing, ...collect(o.fields, r).errors];
      const c = errors.length ? { error: errors.join("\n") } : call();
      if ("error" in c) return replace(status, h("div", { class: "cerr" }, c.error));
      applyBtn.disabled = true;
      if (await runner.apply(c.action, c.input, c.title)) close(true);
      else applyBtn.disabled = false;
    }
    void preview();
    (form.el.querySelector("input:not([type=range]):not([type=color]), select, textarea") as HTMLElement | null)?.focus();
  });
}
