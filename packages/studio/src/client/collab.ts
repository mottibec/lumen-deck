// Live collaboration in the studio: a Yjs document synced over the dev server's websocket
// (y-protocols sync + awareness, as y-websocket speaks them) and presence on top of it. Each
// person publishes their name and colour, where their playhead is, their view, their cursor on the
// frame (in design-space units, so it lands on the same spot at any viewport size) and their
// selection. Others show as cursors and outlines on the frame and avatars on the timeline; click
// an avatar to follow that person; the host can present, which makes everyone follow them.
import * as Y from "yjs";
import * as sync from "y-protocols/sync";
import * as awarenessProtocol from "y-protocols/awareness";
import * as encoding from "lib0/encoding";
import * as decoding from "lib0/decoding";
import { h, replace, store, toast } from "./dom";
import { locate, timeOf, timeOfTransition } from "./model";
import type { Studio } from "./studio";
import type { DeckView } from "./view";
import type { Box } from "./select";

const MSG_SYNC = 0;
const MSG_AWARENESS = 1;

export const COLORS = ["#ff7a59", "#ffb547", "#5fd3a0", "#4cc9f0", "#7aa2ff", "#b28dff", "#ff6bb5", "#e6e6e6"];

export interface Me {
  name: string;
  color: string;
}

export interface Presence {
  user: Me & { role: string };
  at?: { deck: string; version: string | null; scene: string; beat: number; t: number; transition?: { to: string; p: number } | null; playing: boolean };
  view?: { preset: string; multi: string[] | null };
  cursor?: { x: number; y: number } | null;
  sel?: { boxes: Box[] } | null;
  presenting?: boolean;
}

/** A y-websocket-compatible connection that reconnects by itself. */
export class Provider {
  readonly doc = new Y.Doc();
  readonly awareness = new awarenessProtocol.Awareness(this.doc);
  connected = false;
  synced = false;
  onStatus: (connected: boolean) => void = () => {};
  private ws: WebSocket | null = null;
  private backoff = 500;

  constructor(private url: string) {
    this.doc.on("update", (u: Uint8Array, origin: unknown) => {
      if (origin === this) return;
      const e = encoding.createEncoder();
      encoding.writeVarUint(e, MSG_SYNC);
      sync.writeUpdate(e, u);
      this.send(encoding.toUint8Array(e));
    });
    this.awareness.on("update", ({ added, updated, removed }: { added: number[]; updated: number[]; removed: number[] }, origin: unknown) => {
      if (origin !== "local") return;
      this.sendAwareness([...added, ...updated, ...removed]);
    });
    addEventListener("pagehide", () => {
      awarenessProtocol.removeAwarenessStates(this.awareness, [this.doc.clientID], "local");
    });
    this.connect();
  }

  private sendAwareness(ids: number[]) {
    const e = encoding.createEncoder();
    encoding.writeVarUint(e, MSG_AWARENESS);
    encoding.writeVarUint8Array(e, awarenessProtocol.encodeAwarenessUpdate(this.awareness, ids));
    this.send(encoding.toUint8Array(e));
  }

  private send(msg: Uint8Array) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(msg);
  }

  private connect() {
    const ws = new WebSocket(this.url);
    ws.binaryType = "arraybuffer";
    this.ws = ws;
    ws.onopen = () => {
      this.backoff = 500;
      this.connected = true;
      this.onStatus(true);
      const e = encoding.createEncoder();
      encoding.writeVarUint(e, MSG_SYNC);
      sync.writeSyncStep1(e, this.doc);
      this.send(encoding.toUint8Array(e));
      if (this.awareness.getLocalState()) this.sendAwareness([this.doc.clientID]);
    };
    ws.onmessage = (ev) => {
      const d = decoding.createDecoder(new Uint8Array(ev.data as ArrayBuffer));
      const type = decoding.readVarUint(d);
      if (type === MSG_SYNC) {
        const e = encoding.createEncoder();
        encoding.writeVarUint(e, MSG_SYNC);
        const kind = sync.readSyncMessage(d, e, this.doc, this);
        if (kind === sync.messageYjsSyncStep2) this.synced = true;
        if (encoding.length(e) > 1) this.send(encoding.toUint8Array(e));
      } else if (type === MSG_AWARENESS) awarenessProtocol.applyAwarenessUpdate(this.awareness, decoding.readVarUint8Array(d), this);
    };
    ws.onclose = () => {
      const was = this.connected;
      this.connected = false;
      this.ws = null;
      const others = [...this.awareness.getStates().keys()].filter((id) => id !== this.doc.clientID);
      awarenessProtocol.removeAwarenessStates(this.awareness, others, this);
      if (was) this.onStatus(false);
      setTimeout(() => this.connect(), this.backoff);
      this.backoff = Math.min(this.backoff * 2, 8000);
    };
  }
}

const profile = store<Me | null>("lumen-deck:me", null);

/** Your name and colour: asked once (on first join) and kept in this browser. */
export function askProfile(force = false): Promise<Me> {
  const have = profile.get();
  if (have?.name && !force) return Promise.resolve(have);
  return new Promise((resolve) => {
    let color = have?.color ?? COLORS[Math.floor(Math.random() * COLORS.length)];
    const input = h("input", { class: "pname", placeholder: "Your name", maxlength: 40, value: have?.name ?? "" });
    const swatches = h("div", { class: "swatches" });
    const paint = () => replace(swatches, ...COLORS.map((c) => h("button", { class: `sw${c === color ? " on" : ""}`, style: `background:${c}`, title: c, onclick: () => ((color = c), paint()) })));
    paint();
    const done = () => {
      const name = input.value.trim();
      if (!name) return input.focus();
      const me = { name, color };
      profile.set(me);
      modal.remove();
      resolve(me);
    };
    input.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Enter") done();
    });
    const modal = h("div", { class: "modal profile" },
      h("div", { class: "help" }, h("h2", null, "Who are you?"), h("p", { class: "hint" }, "Your name and colour show on your cursor, comments and agent requests."), input, swatches,
        h("div", { class: "crow" }, h("span", { class: "grow" }), h("button", { class: "mini primary", onclick: done }, "Join"))));
    document.body.append(modal);
    input.focus();
  });
}

export const initials = (name: string) => (name.match(/[\p{L}\p{N}]+/gu) ?? ["?"]).map((w) => w[0]).join("").slice(0, 2).toUpperCase();

export class People {
  readonly people: HTMLElement;
  readonly banner: HTMLElement;
  /** Others, by awareness client id. */
  others = new Map<number, Presence>();
  following: number | null = null;
  presenting = false;
  onPeople: (list: { id: number; p: Presence }[]) => void = () => {};
  private left = new Set<number>();
  private pending = 0;
  private sel: Box[] = [];
  private wired = new WeakSet<DeckView>();

  constructor(
    private s: Studio,
    private p: Provider,
    public me: Me,
    private hooks: { setView(id: string): void; setMulti(ids: string[] | false): void },
  ) {
    this.people = h("div", { class: "people" });
    this.banner = h("div", { class: "follow-banner hidden" });
    p.awareness.on("change", () => this.changed());
    for (const ev of ["time", "pos", "play", "views", "version", "deck", "layout"] as const) s.on(ev, () => this.publish());
    s.on("pos", () => this.renderMarks());
    s.on("views", () => this.renderMarks());
    this.publish(true);
  }

  get id() {
    return this.p.doc.clientID;
  }

  rename(me: Me) {
    this.me = me;
    this.publish(true);
  }

  /** Track the pointer over a view as a design-space point. */
  attach(v: DeckView) {
    if (this.wired.has(v)) return;
    this.wired.add(v);
    v.hit.addEventListener("pointermove", (e) => {
      const d = v.deck;
      if (!d) return;
      const r = v.hit.getBoundingClientRect(), vw = d.view;
      this.cursor = { x: vw.x0 + ((e.clientX - r.left) / r.width) * (vw.x1 - vw.x0), y: vw.y0 + ((e.clientY - r.top) / r.height) * (vw.y1 - vw.y0) };
      this.publish();
    });
    v.hit.addEventListener("pointerleave", () => {
      this.cursor = null;
      this.publish();
    });
  }
  private cursor: { x: number; y: number } | null = null;

  setSelection(boxes: Box[]) {
    this.sel = boxes;
    this.publish();
  }

  setPresenting(on: boolean) {
    this.presenting = on;
    this.publish(true);
    toast(on ? "Presenting: everyone follows you" : "Stopped presenting");
  }

  private state(): Presence {
    const s = this.s, cfg = s.config, L = s.L;
    let at: Presence["at"];
    if (cfg && L) {
      const p = locate(L, s.T);
      const { scene, beat } = s.current;
      const b = L.scenes[scene].beats[beat];
      at = {
        deck: s.deckId, version: s.version, scene: cfg.scenes[scene].id, beat,
        t: p.kind === "beat" ? +(s.T - b.start - b.delay).toFixed(3) : 0,
        transition: p.kind === "transition" ? { to: cfg.scenes[p.to].id, p: +p.p.toFixed(4) } : null,
        playing: s.playing,
      };
    }
    return {
      user: { ...this.me, role: s.env.role ?? "host" },
      at,
      view: { preset: s.presetId, multi: s.multiOn ? s.multi : null },
      cursor: this.cursor,
      sel: this.sel.length ? { boxes: this.sel } : null,
      presenting: this.presenting,
    };
  }

  /** Publish at most ~15 times a second. */
  publish(now = false) {
    if (now) {
      clearTimeout(this.pending);
      this.pending = 0;
      return this.p.awareness.setLocalState(this.state());
    }
    if (this.pending) return;
    this.pending = window.setTimeout(() => {
      this.pending = 0;
      this.p.awareness.setLocalState(this.state());
    }, 66);
  }

  private changed() {
    this.others.clear();
    for (const [id, st] of this.p.awareness.getStates()) if (id !== this.id && (st as Presence)?.user) this.others.set(id, st as Presence);
    if (this.following !== null && !this.others.has(this.following)) this.follow(null);
    const presenter = [...this.others].find(([, p]) => p.presenting)?.[0] ?? null;
    if (presenter !== null && this.following === null && !this.left.has(presenter) && !this.presenting) this.follow(presenter, true);
    if (presenter === null && this.following !== null && this.others.get(this.following) && this.followedPresenter) {
      this.followedPresenter = false;
      this.follow(null);
    }
    if (this.following !== null) this.track(this.others.get(this.following)!);
    this.renderPeople();
    this.renderMarks();
    this.onPeople([...this.others].map(([id, p]) => ({ id, p })));
  }
  private followedPresenter = false;

  /** Follow someone's playhead and view (null: stop). */
  follow(id: number | null, presenter = false) {
    if (id === null && this.following !== null && this.others.get(this.following)?.presenting) this.left.add(this.following);
    this.following = id;
    this.followedPresenter = presenter;
    const p = id !== null ? this.others.get(id) : null;
    this.banner.classList.toggle("hidden", !p);
    if (p) {
      replace(this.banner, h("i", { style: `background:${p.user.color}` }), `Following ${p.user.name}${p.presenting ? " (presenting)" : ""}`,
        h("button", { class: "mini", onclick: () => this.follow(null) }, p.presenting ? "Leave" : "Stop"));
      this.track(p);
    }
    this.renderPeople();
  }

  private track(p: Presence) {
    const s = this.s, a = p.at;
    if (!a) return;
    if (a.deck !== s.deckId) return s.setDeck(a.deck);
    if (a.version !== s.version) s.setVersion(a.version);
    if (p.view) {
      if (p.view.multi && p.view.multi.join() !== (s.multiOn ? s.multi.join() : "")) this.hooks.setMulti(p.view.multi);
      else if (!p.view.multi && (s.multiOn || s.presetId !== p.view.preset)) {
        if (s.multiOn) this.hooks.setMulti(false);
        this.hooks.setView(p.view.preset);
      }
    }
    const T = this.timeOf(a);
    if (T === null) return;
    if (a.playing) {
      if (!s.playing || Math.abs(s.T - T) > 0.35) {
        s.seek(T);
        s.play(1);
      }
    } else if (s.playing || Math.abs(s.T - T) > 1e-3) s.seek(T);
  }

  private timeOf(a: NonNullable<Presence["at"]>): number | null {
    const L = this.s.L, cfg = this.s.config;
    if (!L || !cfg) return null;
    if (a.transition) {
      const to = cfg.scenes.findIndex((x) => x.id === a.transition!.to);
      return to > 0 ? timeOfTransition(L, to, a.transition.p) : null;
    }
    const i = cfg.scenes.findIndex((x) => x.id === a.scene);
    return i >= 0 ? timeOf(L, i, a.beat, a.t) : null;
  }

  /** Others' playheads on the axis, for the timeline. */
  playheads(): { id: number; name: string; color: string; T: number; following: boolean; presenting: boolean }[] {
    const out = [];
    for (const [id, p] of this.others) {
      if (!p.at || p.at.deck !== this.s.deckId) continue;
      const T = this.timeOf(p.at);
      if (T !== null) out.push({ id, name: p.user.name, color: p.user.color, T, following: this.following === id, presenting: !!p.presenting });
    }
    return out;
  }

  private renderPeople() {
    const me = h("span", { class: "avatar me", style: `--c:${this.me.color}`, title: `You (${this.me.name}, ${this.s.env.role ?? "host"}) · click to rename` }, initials(this.me.name));
    me.onclick = () => void askProfile(true).then((m) => this.rename(m));
    replace(this.people, me, ...[...this.others].map(([id, p]) =>
      h("button", {
        class: `avatar${this.following === id ? " on" : ""}${p.presenting ? " presenting" : ""}`,
        style: `--c:${p.user.color}`,
        title: `${p.user.name} (${p.user.role})${p.at ? ` · ${p.at.scene} beat ${p.at.beat + 1}${p.at.version ? ` · version ${p.at.version}` : ""}` : ""} · click to ${this.following === id ? "stop following" : "follow"}`,
        onclick: () => this.follow(this.following === id ? null : id),
      }, initials(p.user.name))));
  }

  /** Others' cursors and selections, on every view showing the same deck. */
  renderMarks() {
    for (const v of this.s.views) {
      for (const m of v.marks.querySelectorAll(".rcursor, .rsel")) m.remove();
      const vw = v.deck?.view;
      if (!vw) continue;
      const W = vw.x1 - vw.x0, H = vw.y1 - vw.y0;
      for (const [, p] of this.others) {
        if (p.at?.deck !== this.s.deckId) continue;
        if (p.cursor) {
          const x = (p.cursor.x - vw.x0) / W, y = (p.cursor.y - vw.y0) / H;
          if (x >= -0.02 && x <= 1.02 && y >= -0.02 && y <= 1.02) v.marks.append(h("div", { class: "rcursor", style: `left:${x * 100}%;top:${y * 100}%;--c:${p.user.color}` }, h("span", null, p.user.name)));
        }
        for (const b of p.sel?.boxes ?? []) v.marks.append(h("div", { class: "rsel", style: `left:${((b.x - vw.x0) / W) * 100}%;top:${((b.y - vw.y0) / H) * 100}%;width:${(b.w / W) * 100}%;height:${(b.h / H) * 100}%;--c:${p.user.color}`, title: `${p.user.name}'s selection` }));
      }
    }
  }
}
