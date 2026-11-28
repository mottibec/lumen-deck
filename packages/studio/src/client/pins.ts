// Comment threads: notes dropped on the frame at (deck, scene, beat, t, x, y), with replies,
// resolve / reopen, @mentions of people and @claude (which asks Claude about that spot), and a
// thumbnail of the frame. They live in the project's shared Yjs document, so everyone in the
// studio sees them at once; the dev server mirrors them to `.studio/pins.json` for tools.
import * as Y from "yjs";
import { fmt, h, replace, toast } from "./dom";
import { locate, timeOf } from "./model";
import type { Studio } from "./studio";
import type { DeckView } from "./view";
import type { Me } from "./collab";
import type { Pin, Reply } from "../plugin";

export type { Pin };

type Filter = "open" | "resolved" | "mine" | "all";

const rid = () => Math.random().toString(36).slice(2, 10);
const MENTION = /@([\p{L}\p{N}_.-]+)/gu;
const ago = (iso: string) => {
  const s = (Date.now() - Date.parse(iso)) / 1000;
  return s < 60 ? "now" : s < 3600 ? `${Math.floor(s / 60)} min` : s < 86400 ? `${Math.floor(s / 3600)} h` : new Date(iso).toLocaleDateString();
};
const first = (name: string) => name.split(/\s+/)[0].toLowerCase();

/** Does `text` mention @claude? */
export const mentionsClaude = (text: string) => /(^|\s)@claude\b/i.test(text);

export class Pins {
  readonly panel: HTMLElement;
  list: Pin[] = [];
  armed = false;
  onChange: (pins: Pin[]) => void = () => {};
  onArm: (on: boolean) => void = () => {};
  /** Set when Claude is on and you may start agents: a note or reply with @claude becomes a request at the pin's spot. */
  onAsk: ((pin: Pin, view: DeckView, text: string) => void) | null = null;
  /** Names to offer after "@". */
  names: () => string[] = () => [];
  private map: Y.Map<Y.Map<unknown>>;
  private body: HTMLElement;
  private filterBar: HTMLElement;
  private editor: HTMLElement | null = null;
  private filter: Filter = "open";
  private open = new Set<string>();
  /** Threads started from this page: a viewer may resolve or delete only these (the server enforces it). */
  private created = new Set<string>();

  constructor(private s: Studio, private doc: Y.Doc, private me: () => Me) {
    this.map = doc.getMap("pins");
    this.body = h("div", { class: "pinlist" });
    this.filterBar = h("div", { class: "filters" });
    this.panel = h("div", { class: "pane" },
      h("div", { class: "pane-head" }, h("span", null, "Comments"), h("button", { class: "mini", title: "Drop a comment on the frame (P)", onclick: () => this.arm(!this.armed) }, "+ Comment")),
      this.filterBar,
      this.body);
    this.map.observeDeep((events, tr) => {
      this.load();
      if (!tr.local) this.notify(events);
    });
    s.on("pos", () => this.renderMarks());
    s.on("views", () => this.renderMarks());
    s.on("deck", () => this.load());
    s.on("layout", () => this.render());
    this.load();
  }

  load() {
    const all: Pin[] = [];
    this.map.forEach((m) => m instanceof Y.Map && all.push(m.toJSON() as Pin));
    const main = this.s.env.decks?.[0]?.id;
    this.list = all.filter((p) => (p.deck ?? main) === this.s.deckId).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    this.render();
  }

  /** Toast when someone else mentions you. */
  private notify(events: Y.YEvent<Y.AbstractType<unknown>>[]) {
    const me = first(this.me().name);
    for (const e of events) {
      const texts: { by: string; text: string }[] = [];
      if (e.target === this.map) {
        for (const [k, c] of e.changes.keys) {
          const m = c.action === "add" ? this.map.get(k) : undefined;
          if (m) texts.push({ by: String(m.get("author") ?? "someone"), text: String(m.get("note") ?? "") });
        }
      } else if (e.target instanceof Y.Array) {
        for (const d of e.changes.delta) for (const r of (d.insert as Reply[] | undefined) ?? []) texts.push({ by: r.author, text: r.text });
      }
      for (const t of texts) if ([...t.text.matchAll(MENTION)].some((m) => m[1].toLowerCase() === me)) toast(`${t.by} mentioned you: “${t.text.slice(0, 60)}”`);
    }
  }

  arm(on: boolean) {
    this.armed = on;
    document.body.classList.toggle("pinning", on);
    this.onArm(on);
    if (!on) this.closeEditor();
  }

  /** A textarea that offers names after "@"; ⏎ submits. */
  private composer(placeholder: string, rows: number, submit: (text: string) => void, cancel: () => void): HTMLElement {
    const ta = h("textarea", { placeholder, rows });
    const pop = h("div", { class: "mention-pop hidden" });
    ta.addEventListener("input", () => {
      const m = /@([\p{L}\p{N}_.-]*)$/u.exec(ta.value.slice(0, ta.selectionStart));
      const names = [...new Set(["claude", ...this.names()])].filter((n) => m && n.toLowerCase().startsWith(m[1].toLowerCase()));
      pop.classList.toggle("hidden", !m || !names.length);
      if (!m) return;
      replace(pop, ...names.slice(0, 6).map((n) => h("button", { class: "mini", onmousedown: (e: Event) => {
        e.preventDefault();
        const at = ta.selectionStart - m[1].length;
        ta.value = `${ta.value.slice(0, at)}${n.split(/\s+/)[0]} ${ta.value.slice(ta.selectionStart)}`;
        pop.classList.add("hidden");
        ta.focus();
      } }, `@${n}`)));
    });
    ta.addEventListener("keydown", (ev) => {
      ev.stopPropagation();
      if (ev.key === "Enter" && !ev.shiftKey) {
        ev.preventDefault();
        const text = ta.value.trim();
        if (text) {
          ta.value = "";
          submit(text);
        }
      } else if (ev.key === "Escape") cancel();
    });
    return h("div", { class: "composer-box" }, ta, pop);
  }

  /** Click on a view while armed: open the note editor at that spot. */
  place(view: DeckView, e: PointerEvent) {
    const L = this.s.L, cfg = this.s.config;
    if (!L || !cfg) return;
    const r = view.hit.getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height;
    const p = locate(L, this.s.T);
    const scene = p.kind === "beat" ? p.scene : p.to;
    const beat = p.kind === "beat" ? p.beat : 0;
    const b = L.scenes[scene].beats[beat];
    const t = Math.max(0, this.s.T - b.start - b.delay);
    this.closeEditor();
    const toClaude = h("input", { type: "checkbox" });
    const save = async (note: string) => {
      const me = this.me();
      const pin: Pin = {
        id: rid(), deck: this.s.deckId, scene: cfg.scenes[scene].id, beat, t: +t.toFixed(3), x: +x.toFixed(4), y: +y.toFixed(4), note,
        view: `${view.preset.w}x${view.preset.h}`, author: me.name, color: me.color, createdAt: new Date().toISOString(), thumb: await this.thumb(view),
      };
      this.created.add(pin.id);
      this.doc.transact(() => this.map.set(pin.id, pinMap(pin)));
      if (this.onAsk && (toClaude.checked || mentionsClaude(note))) this.onAsk(pin, view, note);
      this.closeEditor();
      this.arm(false);
      this.open.add(pin.id);
      this.render();
      toast("Comment added");
    };
    const box = this.composer("Comment on this frame…  @name to mention, @claude to ask Claude  (⏎ save · ⇧⏎ newline · esc)", 3, (v) => void save(v), () => this.arm(false));
    const ta = box.querySelector("textarea")!;
    this.editor = h("div", { class: "pin-editor", style: `left:${x * 100}%;top:${y * 100}%` }, box,
      h("div", { class: "row" },
        this.onAsk ? h("label", { class: "ask", title: "Also send this note to Claude as a request about this spot" }, toClaude, "@claude") : null,
        h("button", { class: "mini", onclick: () => this.arm(false) }, "Cancel"), h("button", { class: "mini primary", onclick: () => ta.value.trim() && void save(ta.value.trim()) }, "Comment")));
    view.marks.append(this.editor);
    ta.focus();
  }

  private async thumb(view: DeckView): Promise<string | undefined> {
    try {
      const c = await view.capture(this.s.isLive);
      const k = 200 / Math.max(c.width, c.height);
      const out = Object.assign(document.createElement("canvas"), { width: Math.round(c.width * k), height: Math.round(c.height * k) });
      out.getContext("2d")!.drawImage(c, 0, 0, out.width, out.height);
      return out.toDataURL("image/jpeg", 0.7);
    } catch {
      return undefined;
    }
  }

  private closeEditor() {
    this.editor?.remove();
    this.editor = null;
  }

  private reply(p: Pin, text: string) {
    const me = this.me();
    (this.map.get(p.id)?.get("replies") as Y.Array<Reply> | undefined)?.push([{ id: rid(), author: me.name, color: me.color, text, at: new Date().toISOString() }]);
    if (this.onAsk && mentionsClaude(text)) {
      const v = this.s.views.find((x) => `${x.preset.w}x${x.preset.h}` === p.view) ?? this.s.primary;
      if (v) {
        this.seekTo(p);
        this.onAsk(p, v, `${text}\n\n(Comment thread: “${p.note}”${(p.replies ?? []).map((r) => ` / ${r.author}: ${r.text}`).join("")})`);
      }
    }
  }

  private seekTo(p: Pin) {
    const L = this.s.L, cfg = this.s.config;
    const i = cfg?.scenes.findIndex((x) => x.id === p.scene) ?? -1;
    if (L && i >= 0) this.s.seek(timeOf(L, i, p.beat, p.t));
  }

  private shown(): Pin[] {
    const me = this.me().name;
    const mine = (p: Pin) => p.author === me || (p.replies ?? []).some((r) => r.author === me)
      || [...`${p.note} ${(p.replies ?? []).map((r) => r.text).join(" ")}`.matchAll(MENTION)].some((m) => m[1].toLowerCase() === first(me));
    return this.list.filter((p) => (this.filter === "all" ? true : this.filter === "open" ? !p.resolved : this.filter === "resolved" ? !!p.resolved : mine(p)));
  }

  private text(t: string): Node {
    const el = h("span");
    let at = 0;
    for (const m of t.matchAll(MENTION)) {
      el.append(t.slice(at, m.index));
      el.append(h("b", { class: `mention${m[1].toLowerCase() === "claude" ? " claude" : ""}` }, m[0]));
      at = m.index! + m[0].length;
    }
    el.append(t.slice(at));
    return el;
  }

  render() {
    const cfg = this.s.config;
    const n = (k: Filter) => (k === "open" ? this.list.filter((p) => !p.resolved).length : k === "resolved" ? this.list.filter((p) => p.resolved).length : null);
    replace(this.filterBar, ...(["open", "resolved", "mine", "all"] as Filter[]).map((k) =>
      h("button", { class: `seg${this.filter === k ? " on" : ""}`, "data-filter": k, onclick: () => ((this.filter = k), this.render()) }, k[0].toUpperCase() + k.slice(1), n(k) !== null ? h("small", null, ` ${n(k)}`) : null)));
    const index = new Map(this.list.map((p, i) => [p.id, i + 1]));
    const shown = this.shown();
    const canManage = this.s.env.role !== "viewer";
    // Keep a reply being typed across re-renders caused by other people's edits.
    const typing = this.body.querySelector<HTMLTextAreaElement>(".replies textarea");
    const draft = typing ? { id: typing.closest<HTMLElement>("[data-pin]")?.dataset.pin, value: typing.value, focus: document.activeElement === typing } : null;
    replace(this.body, ...(shown.length ? shown.map((p) => {
      const title = cfg?.scenes.find((x) => x.id === p.scene)?.title ?? p.scene;
      const isOpen = this.open.has(p.id);
      const replies = p.replies ?? [];
      return h("div", { class: `pin-item cthread${p.resolved ? " resolved" : ""}${isOpen ? " open" : ""}`, "data-pin": p.id },
        h("div", { class: "thead", onclick: () => {
          this.seekTo(p);
          if (isOpen) this.open.delete(p.id);
          else this.open.add(p.id);
          this.render();
        } },
          p.thumb ? h("img", { class: "pthumb", src: p.thumb, alt: "" }) : null,
          h("div", { class: "pin-main" },
            h("div", { class: "pin-meta" }, h("b", { class: "pin-num sm", style: p.color ? `--c:${p.color}` : "" }, String(index.get(p.id))), " ", h("b", { class: "who", style: p.color ? `color:${p.color}` : "" }, p.author ?? "someone"), ` · ${title} · beat ${p.beat + 1} · ${fmt(p.t)}s${p.view ? ` · ${p.view}` : ""} · ${ago(p.createdAt)}`),
            h("div", { class: "pin-note" }, this.text(p.note)),
            replies.length && !isOpen ? h("div", { class: "pin-meta" }, `${replies.length} repl${replies.length > 1 ? "ies" : "y"}`) : null),
          h("div", { class: "pin-actions" },
            canManage || this.created.has(p.id) ? h("button", { class: "icon", title: p.resolved ? "Reopen" : "Resolve", onclick: (e: Event) => (e.stopPropagation(), this.map.get(p.id)?.set("resolved", !p.resolved)) }, p.resolved ? "↺" : "✓") : null,
            canManage || this.created.has(p.id) ? h("button", { class: "icon", title: "Delete the thread", onclick: (e: Event) => (e.stopPropagation(), this.map.delete(p.id)) }, "×") : null)),
        isOpen ? h("div", { class: "replies" },
          ...replies.map((r) => h("div", { class: "reply" }, h("b", { class: "who", style: r.color ? `color:${r.color}` : "" }, r.author), h("small", null, ` ${ago(r.at)}`), h("div", null, this.text(r.text)))),
          this.composer("Reply…  @name, @claude  (⏎ send)", 2, (t) => this.reply(p, t), () => (this.open.delete(p.id), this.render()))) : null);
    }) : [h("p", { class: "empty" }, this.list.length ? `No ${this.filter} comments.` : "No comments yet. Press P, then click the frame.")]));
    if (draft?.id) {
      const ta = this.body.querySelector<HTMLTextAreaElement>(`[data-pin="${draft.id}"] .replies textarea`);
      if (ta) {
        ta.value = draft.value;
        if (draft.focus) ta.focus();
      }
    }
    this.renderMarks();
    this.onChange(this.list);
  }

  /** Markers on the frames for comments on the beat being shown. */
  renderMarks() {
    const cfg = this.s.config;
    if (!cfg) return;
    const { scene, beat } = this.s.current;
    const id = cfg.scenes[scene]?.id;
    for (const v of this.s.views) {
      for (const m of v.marks.querySelectorAll(".pin-mark")) m.remove();
      this.list.forEach((p, n) => {
        if (p.scene !== id || p.beat !== beat) return;
        v.marks.append(h("div", { class: `pin-mark${p.resolved ? " resolved" : ""}`, style: `left:${p.x * 100}%;top:${p.y * 100}%;${p.color ? `--c:${p.color}` : ""}`, title: `${p.author ?? ""}: ${p.note}` }, String(n + 1)));
      });
    }
  }
}

/** A pin as a Y.Map, replies in a Y.Array (the shape the server writes too). */
export function pinMap(p: Pin): Y.Map<unknown> {
  const m = new Y.Map<unknown>();
  for (const [k, v] of Object.entries(p)) if (k !== "replies" && v !== undefined) m.set(k, v);
  const replies = new Y.Array<Reply>();
  replies.push(p.replies ?? []);
  m.set("replies", replies);
  return m;
}
