// Errors from the embedded decks: shader compile errors (file:line, excerpt), runtime errors
// (stack) and Vite build errors. Repeats are folded; click one to copy it.
import { copyText, h, replace } from "./dom";
import type { Studio } from "./studio";
import type { StudioError } from "./view";

export function errorText(e: StudioError): string {
  const where = e.file ? `${e.file}${e.line ? `:${e.line}` : ""}` : "";
  return [
    `[${e.kind}${e.stage ? ` ${e.stage}` : ""}]${e.scene ? ` scene "${e.scene}"` : ""}${where ? ` ${where}` : ""}`,
    e.message,
    e.excerpt,
    e.stack,
  ].filter(Boolean).join("\n");
}

export class Errors {
  readonly panel: HTMLElement;
  readonly badge: HTMLElement;
  private body: HTMLElement;

  constructor(private s: Studio) {
    this.badge = h("span", { class: "badge" });
    this.body = h("div", { class: "errlist" });
    this.panel = h("div", { class: "pane" },
      h("div", { class: "pane-head" }, h("span", null, "Errors"),
        h("span", null,
          h("button", { class: "mini", onclick: () => copyText(s.errors.map(errorText).join("\n\n"), "All errors copied") }, "Copy all"),
          h("button", { class: "mini", onclick: () => ((s.errors.length = 0), s.emit("error")) }, "Clear"))),
      this.body);
    s.on("error", () => this.render());
    this.render();
  }

  private render() {
    const list = this.s.errors;
    this.badge.textContent = list.length ? String(list.reduce((n, e) => n + e.count, 0)) : "";
    this.badge.classList.toggle("on", list.length > 0);
    replace(this.body, ...(list.length ? list.map((e) =>
      h("div", { class: `err ${e.kind}`, title: "Click to copy", onclick: () => copyText(errorText(e), "Error copied") },
        h("div", { class: "err-head" },
          h("span", { class: "kind" }, e.kind),
          e.file ? h("code", null, `${e.file}${e.line ? `:${e.line}` : ""}`) : null,
          e.scene ? h("small", null, e.scene) : null,
          e.count > 1 ? h("small", { class: "count" }, `×${e.count}`) : null),
        h("div", { class: "err-msg" }, e.message),
        e.excerpt ? h("pre", null, e.excerpt) : null,
        e.stack ? h("pre", { class: "stack" }, e.stack.split("\n").slice(0, 8).join("\n")) : null))
      : [h("p", { class: "empty" }, "No errors.")]));
  }
}
