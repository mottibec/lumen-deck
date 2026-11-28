// Select mode (S): hover shows what's under the pointer (outline + label + source), click selects
// (shift adds), drag selects a region. Picking runs in the deck (`deck.pick` / `deck.pickRect`);
// the dev server maps the recorded call sites to project-relative file:line.
import type { PickItem, SourceLoc } from "@lumen-deck/engine";
import { h, replace } from "./dom";
import type { Studio } from "./studio";
import type { DeckView } from "./view";

export type Box = { x: number; y: number; w: number; h: number };

export interface Picked extends PickItem {
  /** Project-relative "file:line", once resolved. */
  src?: string;
}

const KIND: Record<PickItem["kind"], string> = { text: "Text", mesh: "Mesh", "3d": "3D" };

export function itemLabel(it: Picked): string {
  const l = it.label.length > 34 ? `${it.label.slice(0, 32)}…` : it.label;
  return `${KIND[it.kind]} ${it.kind === "text" ? `“${l}”` : l}`;
}

const sourceCache = new Map<string, Promise<string>>();
const locKey = (l: SourceLoc) => `${l.file}:${l.line}:${l.col}`;

/** Project-relative file:line for recorded call sites, batched through the dev server. */
export async function resolveSources(api: string, items: Picked[]): Promise<void> {
  const todo = items.filter((i) => i.source && !sourceCache.has(locKey(i.source)));
  if (todo.length) {
    const locs = todo.map((i) => i.source!);
    const all = fetch(`${api}/source`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ locs }) })
      .then((r) => r.json() as Promise<string[]>)
      .catch(() => locs.map((l) => `${l.file.replace(/^\//, "")}${l.line ? `:${l.line}` : ""}`));
    locs.forEach((l, i) => sourceCache.set(locKey(l), all.then((a) => a[i])));
  }
  await Promise.all(items.map(async (i) => i.source && (i.src = await sourceCache.get(locKey(i.source)))));
}

export class Select {
  armed = false;
  items: Picked[] = [];
  region: Box | null = null;
  /** The view the selection was made in (boxes are in its layout). */
  view: DeckView | null = null;
  onChange: () => void = () => {};
  onArm: (on: boolean) => void = () => {};
  private hover: HTMLElement;
  private drag: HTMLElement;
  private scene = "";
  private api: string;
  private wired = new WeakSet<DeckView>();

  constructor(private s: Studio) {
    this.api = `${s.env.path}/api`;
    this.hover = h("div", { class: "sel-hover hidden" }, h("span", { class: "sel-tag" }));
    this.drag = h("div", { class: "sel-region drag hidden" });
    s.on("pos", () => {
      const id = s.config?.scenes[s.current.scene]?.id ?? "";
      if (this.scene && id !== this.scene) this.clear();
    });
    s.on("reload", () => sourceCache.clear());
  }

  arm(on: boolean) {
    this.armed = on;
    document.body.classList.toggle("selecting", on);
    this.hover.classList.add("hidden");
    this.onArm(on);
  }

  clear() {
    this.items = [];
    this.region = null;
    this.view = null;
    this.changed();
  }

  remove(it: Picked) {
    this.items = this.items.filter((x) => x !== it);
    if (!this.items.length && !this.region) this.view = null;
    this.changed();
  }

  /** Design-space point / box of a pointer position over `v`. */
  toDesign(v: DeckView, clientX: number, clientY: number): [number, number] | null {
    const d = v.deck;
    if (!d) return null;
    const r = v.hit.getBoundingClientRect(), vw = d.view;
    return [vw.x0 + ((clientX - r.left) / r.width) * (vw.x1 - vw.x0), vw.y0 + ((clientY - r.top) / r.height) * (vw.y1 - vw.y0)];
  }

  /** CSS for a design-space box over `v`, as percentages of the frame. */
  css(v: DeckView, b: Box): string {
    const vw = v.deck!.view, W = vw.x1 - vw.x0, H = vw.y1 - vw.y0;
    return `left:${((b.x - vw.x0) / W) * 100}%;top:${((b.y - vw.y0) / H) * 100}%;width:${(b.w / W) * 100}%;height:${(b.h / H) * 100}%`;
  }

  /** Wire a view's hit layer; handlers run only while armed. */
  attach(v: DeckView) {
    if (this.wired.has(v)) return;
    this.wired.add(v);
    let start: [number, number] | null = null, startClient: [number, number] = [0, 0], dragging = false, raf = 0;
    v.hit.addEventListener("pointerdown", (e) => {
      if (!this.armed || e.button !== 0) return;
      e.preventDefault();
      v.hit.setPointerCapture(e.pointerId);
      start = this.toDesign(v, e.clientX, e.clientY);
      startClient = [e.clientX, e.clientY];
      dragging = false;
    });
    v.hit.addEventListener("pointermove", (e) => {
      if (!this.armed) return;
      const p = this.toDesign(v, e.clientX, e.clientY);
      if (!p) return;
      if (start && (dragging || Math.hypot(e.clientX - startClient[0], e.clientY - startClient[1]) > 4)) {
        dragging = true;
        this.hover.classList.add("hidden");
        if (!this.drag.isConnected) v.marks.append(this.drag);
        this.drag.classList.remove("hidden");
        this.drag.style.cssText = this.css(v, rect(start, p));
        return;
      }
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => void this.showHover(v, p));
    });
    v.hit.addEventListener("pointerleave", () => this.hover.classList.add("hidden"));
    v.hit.addEventListener("pointerup", async (e) => {
      if (!this.armed || !start) return;
      const p = this.toDesign(v, e.clientX, e.clientY) ?? start;
      const d = v.deck!;
      if (dragging) {
        this.drag.classList.add("hidden");
        const r = rect(start, p);
        this.view = v;
        this.region = r;
        this.items = d.pickRect(r.x, r.y, r.w, r.h);
      } else {
        const top = d.pick(p[0], p[1])[0];
        if (this.view !== v) this.items = [];
        this.view = v;
        if (!e.shiftKey) {
          this.items = top ? [top] : [];
          this.region = null;
        } else if (top) {
          const i = this.items.findIndex((x) => same(x, top));
          this.items = i >= 0 ? this.items.filter((_, j) => j !== i) : [...this.items, top];
        }
      }
      start = null;
      dragging = false;
      await resolveSources(this.api, this.items);
      this.changed();
    });
  }

  private async showHover(v: DeckView, [x, y]: [number, number]) {
    const top = v.deck?.pick(x, y)[0] as Picked | undefined;
    if (!top?.box) return this.hover.classList.add("hidden");
    await resolveSources(this.api, [top]);
    if (!this.armed) return;
    if (this.hover.parentElement !== v.marks) v.marks.append(this.hover);
    this.hover.classList.remove("hidden");
    this.hover.style.cssText = this.css(v, top.box);
    this.hover.firstElementChild!.textContent = `${itemLabel(top)}${top.src ? ` · ${top.src}` : ""}`;
  }

  private changed() {
    this.scene = this.items.length || this.region ? (this.s.config?.scenes[this.s.current.scene]?.id ?? "") : "";
    this.renderMarks();
    this.onChange();
  }

  /** Outlines of the selection on the view it was made in. */
  renderMarks() {
    for (const v of this.s.views) for (const m of v.marks.querySelectorAll(".sel-box, .sel-region:not(.drag)")) m.remove();
    const v = this.view;
    if (!v?.deck || !this.s.views.includes(v)) return;
    if (this.region) v.marks.append(h("div", { class: "sel-region", style: this.css(v, this.region) }));
    for (const it of this.items) if (it.box) v.marks.append(h("div", { class: "sel-box", style: this.css(v, it.box) }));
  }

  /** Union of the selection (region, else item boxes padded), design units. */
  bounds(): Box | null {
    if (this.region) return this.region;
    const boxes = this.items.map((i) => i.box).filter((b): b is Box => !!b);
    if (!boxes.length) return null;
    const x0 = Math.min(...boxes.map((b) => b.x)) - 24, y0 = Math.min(...boxes.map((b) => b.y)) - 24;
    const x1 = Math.max(...boxes.map((b) => b.x + b.w)) + 24, y1 = Math.max(...boxes.map((b) => b.y + b.h)) + 24;
    return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  }

  /** Chips for the selection, with remove buttons. */
  chips(el: HTMLElement) {
    replace(el, ...this.items.map((it) => h("span", { class: "chip item", title: it.src ?? "" },
      h("b", null, itemLabel(it)), it.src ? h("small", null, ` · ${it.src}`) : null,
      h("button", { class: "x", title: "Remove", onclick: () => this.remove(it) }, "×"))),
      this.region ? h("span", { class: "chip" }, `Region ${Math.round(this.region.w)}×${Math.round(this.region.h)}`, h("button", { class: "x", onclick: () => ((this.region = null), this.changed()) }, "×")) : null);
  }
}

const rect = (a: [number, number], b: [number, number]): Box => ({ x: Math.min(a[0], b[0]), y: Math.min(a[1], b[1]), w: Math.abs(a[0] - b[0]), h: Math.abs(a[1] - b[1]) });
const same = (a: PickItem, b: PickItem) => a.kind === b.kind && a.label === b.label && a.source?.line === b.source?.line && a.source?.file === b.source?.file;
