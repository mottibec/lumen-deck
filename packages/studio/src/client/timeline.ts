// Bottom timeline: transport row, ruler, scenes on alternating A/B lanes so transitions show as
// overlaps, beats as segments (hold lighter), thumbnails, pins, scrubbing and hover previews.
import { fmt, h, replace, timecode } from "./dom";
import { locate, timeOf, type Pos } from "./model";
import { SPEEDS, type Studio } from "./studio";
import { initials } from "./collab";
import type { Pin } from "./pins";

const PAD = 12;

/** Library drags carry the entry's kind in their type, so drop targets can show while dragging. */
export const DRAG_TYPE = "application/x-deck-library-";
export type DropKind = "scene" | "transition" | "post";

export class Timeline {
  readonly el: HTMLElement;
  private scroll: HTMLElement;
  private inner: HTMLElement;
  private ruler: HTMLElement;
  private lanes: HTMLElement;
  private playhead: HTMLElement;
  private pinRow: HTMLElement;
  private peopleRow: HTMLElement;
  private people: { id: number; name: string; color: string; T: number; following: boolean; presenting: boolean }[] = [];
  /** Click on someone's avatar. */
  onFollow: (id: number) => void = () => {};
  private stepBtns: HTMLButtonElement[] = [];
  private tc: HTMLElement;
  private where: HTMLElement;
  private playBtn: HTMLButtonElement;
  private loopBtn: HTMLButtonElement;
  private rateEl: HTMLElement;
  private speedSel: HTMLSelectElement;
  private tip: HTMLElement;
  private tipImg: HTMLImageElement;
  private tipText: HTMLElement;
  private pps = 20;
  private fit = true;
  private pins: Pin[] = [];
  private thumbEls = new Map<number, HTMLImageElement>();
  private dropInd: HTMLElement;
  /** A library entry dropped on the timeline: a scene between two scenes (`after`: scenes before it), a transition on the gap into scene `to`, a post preset on scene `on`. */
  onDrop: (id: string, kind: DropKind, at: { after: number; to: number; on: number }) => void = () => {};

  constructor(private s: Studio) {
    const btn = (label: string, title: string, fn: () => void, cls = "") => h("button", { class: `tbtn ${cls}`, title, "data-title": title, onclick: fn }, label);
    this.playBtn = btn("▶", "Play / pause (space)", () => s.toggle(), "play");
    this.loopBtn = btn("⟲", "Loop the current beat (shift+L)", () => s.setLoop(!s.loop));
    this.speedSel = h("select", { class: "speed", title: "Playback speed", onchange: () => s.setSpeed(Number(this.speedSel.value)) },
      ...SPEEDS.map((v) => h("option", { value: String(v) }, `${v}×`)));
    this.tc = h("span", { class: "tc" });
    this.where = h("span", { class: "where" });
    this.rateEl = h("span", { class: "rate" });
    const transport = h("div", { class: "transport" },
      btn("⏮", "Start (home)", () => s.seek(0)),
      btn("⇤", "Previous beat (←)", () => this.jumpBeat(-1)),
      this.stepBtns[0] = btn("◂", "Back one frame (,)", () => s.stepFrames(-1)),
      this.playBtn,
      this.stepBtns[1] = btn("▸", "Forward one frame (.)", () => s.stepFrames(1)),
      btn("⇥", "Next beat (→)", () => this.jumpBeat(1)),
      btn("⏭", "End (end)", () => s.seek(s.L?.total ?? 0)),
      h("span", { class: "sep" }),
      this.tc, this.rateEl, this.where,
      h("span", { class: "grow" }),
      this.loopBtn, this.speedSel,
      btn("Fit", "Fit the timeline to the width", () => this.zoomFit()),
    );
    this.ruler = h("div", { class: "ruler" });
    this.pinRow = h("div", { class: "pinrow" });
    this.peopleRow = h("div", { class: "peoplerow" });
    this.lanes = h("div", { class: "lanes" });
    this.playhead = h("div", { class: "playhead" }, h("i"));
    this.dropInd = h("div", { class: "drop-ind hidden" });
    this.inner = h("div", { class: "tl-inner" }, this.ruler, this.pinRow, this.peopleRow, this.lanes, this.playhead, this.dropInd);
    this.scroll = h("div", { class: "tl-scroll" }, this.inner);
    this.tipImg = h("img", { alt: "" });
    this.tipText = h("div");
    this.tip = h("div", { class: "tl-tip" }, this.tipImg, this.tipText);
    this.el = h("div", { class: "timeline" }, transport, this.scroll, this.tip);

    this.bindScrub();
    this.bindDrop();
    this.scroll.addEventListener("wheel", (e) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      const x = e.clientX - this.inner.getBoundingClientRect().left;
      const T = (x - PAD) / this.pps;
      this.fit = false;
      this.pps = Math.min(400, Math.max(this.fitPps() * 0.5, this.pps * Math.exp(-e.deltaY * 0.01)));
      this.render();
      this.scroll.scrollLeft = T * this.pps + PAD - (e.clientX - this.scroll.getBoundingClientRect().left);
    }, { passive: false });
    new ResizeObserver(() => this.fit && this.render()).observe(this.scroll);
    s.on("layout", () => this.render());
    s.on("time", () => this.update());
    s.on("pos", () => this.update());
    s.on("play", () => this.update());
    s.thumbs.onInvalidate = () => this.loadThumbs();
  }

  /** Where everyone else is: an avatar on the axis per person. */
  setPeople(list: Timeline["people"]) {
    this.people = list;
    this.renderPeople();
  }

  private renderPeople() {
    replace(this.peopleRow, ...this.people.map((p) => h("button", {
      class: `tl-avatar${p.following ? " on" : ""}${p.presenting ? " presenting" : ""}`,
      style: `left:${this.x(p.T)}px;--c:${p.color}`,
      title: `${p.name}${p.presenting ? " (presenting)" : ""}: click to ${p.following ? "stop following" : "follow"}`,
      onclick: (e: Event) => (e.stopPropagation(), this.onFollow(p.id)),
    }, initials(p.name))));
  }

  /** Grey out what the deck can't do (Studio Protocol capabilities). */
  setCaps(step: boolean) {
    for (const b of this.stepBtns) {
      b.disabled = !step;
      b.title = step ? b.dataset.title ?? b.title : "This deck can't step frame by frame (capabilities: step false)";
    }
  }

  setPins(pins: Pin[]) {
    this.pins = pins;
    this.renderPins();
  }

  jumpBeat(dir: 1 | -1) {
    const L = this.s.L;
    if (!L) return;
    const starts = L.scenes.flatMap((x) => x.beats.map((b) => b.start + b.delay));
    const T = this.s.T;
    const target = dir > 0 ? starts.find((t) => t > T + 1e-3) : [...starts].reverse().find((t) => t < T - 0.05);
    this.s.seek(target ?? (dir > 0 ? L.total : 0));
  }

  jumpScene(dir: 1 | -1) {
    const L = this.s.L;
    if (!L) return;
    const starts = L.scenes.map((x) => x.start);
    const T = this.s.T;
    const target = dir > 0 ? starts.find((t) => t > T + 1e-3) : [...starts].reverse().find((t) => t < T - 0.05);
    this.s.seek(target ?? (dir > 0 ? L.total : 0));
  }

  zoom(f: number) {
    this.fit = false;
    this.pps = Math.min(400, Math.max(this.fitPps() * 0.5, this.pps * f));
    this.render();
    this.reveal();
  }

  zoomFit() {
    this.fit = true;
    this.render();
  }

  private fitPps() {
    const L = this.s.L;
    return L ? Math.max(1, (this.scroll.clientWidth - PAD * 2) / L.total) : 20;
  }

  private x(T: number) {
    return PAD + T * this.pps;
  }

  private render() {
    const L = this.s.L;
    if (!L) return;
    if (this.fit) this.pps = this.fitPps();
    this.inner.style.width = `${this.x(L.total) + PAD}px`;

    // Ruler: pick a tick step that keeps labels ~70px apart.
    const steps = [0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120];
    const step = steps.find((v) => v * this.pps >= 70) ?? 300;
    const ticks: HTMLElement[] = [];
    for (let t = 0; t <= L.total + 1e-6; t += step) ticks.push(h("span", { class: "tick", style: `left:${this.x(t)}px` }, step < 1 ? fmt(t, 2) : timecode(t).slice(0, 5)));
    for (let t = step / 5; t <= L.total; t += step / 5) ticks.push(h("i", { class: "minor", style: `left:${this.x(t)}px` }));
    replace(this.ruler, ...ticks);

    this.thumbEls.clear();
    const blocks = L.scenes.map((sc) => {
      const left = this.x(sc.blockStart), width = (sc.blockEnd - sc.blockStart) * this.pps;
      const segs = sc.beats.map((b) => {
        const active = (b.delay + b.dur) * this.pps, hold = b.hold * this.pps;
        return h("div", { class: "beat", style: `left:${(b.start - sc.blockStart) * this.pps}px;width:${active + hold}px`, title: `Beat ${b.beat + 1}: delay ${fmt(b.delay)}s · dur ${fmt(b.dur)}s · hold ${fmt(b.hold)}s` },
          b.delay > 0 ? h("i", { class: "delay", style: `width:${b.delay * this.pps}px` }) : null,
          h("i", { class: "act", style: `left:${b.delay * this.pps}px;width:${b.dur * this.pps}px` }),
          h("i", { class: "hold", style: `left:${active}px;width:${hold}px` }),
          active > 14 ? h("b", null, String(b.beat + 1)) : null);
      });
      const ramps: HTMLElement[] = [];
      const tin = L.transitions.find((t) => t.to === sc.index);
      const tout = L.transitions.find((t) => t.to === sc.index + 1);
      if (tin) ramps.push(h("i", { class: "ramp in", style: `left:0;width:${(tin.end - tin.start) * this.pps}px` }));
      if (tout) ramps.push(h("i", { class: "ramp out", style: `right:0;width:${(tout.end - tout.start) * this.pps}px` }));
      const img = h("img", { class: "thumb", alt: "" });
      this.thumbEls.set(sc.index, img);
      return h("div", { class: `block lane${sc.index % 2}`, style: `left:${left}px;width:${width}px`, "data-scene": sc.index },
        img, ...ramps,
        h("div", { class: "btitle" }, h("b", null, String(sc.index + 1)), " ", sc.title, h("small", null, sc.id)),
        h("div", { class: "beats" }, ...segs));
    });
    const trs = L.transitions.map((t) =>
      h("div", { class: `trans${t.linked ? " linked" : ""}`, style: `left:${this.x(t.start)}px;width:${(t.end - t.start) * this.pps}px`, title: `${t.name}${t.linked ? " (linked)" : ""} · ${fmt(t.end - t.start)}s` },
        h("span", null, t.name)));
    replace(this.lanes, ...blocks, h("div", { class: "trlane" }, ...trs));
    this.renderPins();
    this.renderPeople();
    this.loadThumbs();
    this.update();
  }

  private loadThumbs() {
    const L = this.s.L;
    if (!L) return;
    for (const [i, img] of this.thumbEls) {
      const sc = L.scenes[i];
      const last = sc.beats[sc.beats.length - 1];
      const pos = { kind: "beat", scene: i, beat: last.beat, t: last.dur } as const;
      img.onerror = () => {
        img.onerror = null;
        img.src = this.s.thumbs.blank(pos);
      };
      this.s.thumbs.get(`scene${i}`, pos, (url) => (img.src = url));
    }
  }

  private renderPins() {
    const L = this.s.L, cfg = this.s.config;
    if (!L || !cfg) return;
    replace(this.pinRow, ...this.pins.map((p, n) => {
      const i = cfg.scenes.findIndex((x) => x.id === p.scene);
      if (i < 0) return null;
      const T = timeOf(L, i, p.beat, p.t);
      return h("button", { class: `pinmark${p.resolved ? " resolved" : ""}`, style: `left:${this.x(T)}px`, title: p.note, onclick: () => this.s.seek(T) }, String(n + 1));
    }));
  }

  update() {
    const s = this.s, L = s.L;
    if (!L) return;
    const x = this.x(s.T);
    this.playhead.style.transform = `translateX(${x}px)`;
    this.tc.textContent = `${timecode(s.T)} / ${timecode(L.total)}`;
    this.where.textContent = this.label(locate(L, s.T));
    this.playBtn.textContent = s.playing ? "❚❚" : "▶";
    this.playBtn.classList.toggle("on", s.playing);
    this.loopBtn.classList.toggle("on", s.loop);
    this.rateEl.textContent = s.playing && s.rate !== 1 ? `${s.rate > 0 ? "▸" : "◂"} ${Math.abs(s.rate)}×` : "";
    this.speedSel.value = String(s.speed);
    const { scene } = s.current;
    for (const b of this.lanes.querySelectorAll<HTMLElement>(".block")) b.classList.toggle("on", Number(b.dataset.scene) === scene);
    if (s.playing) this.reveal();
  }

  private reveal() {
    const x = this.x(this.s.T), sc = this.scroll;
    if (x < sc.scrollLeft + 40 || x > sc.scrollLeft + sc.clientWidth - 40) sc.scrollLeft = x - sc.clientWidth * 0.3;
  }

  private label(p: Pos): string {
    const cfg = this.s.config!;
    if (p.kind === "transition") return `→ ${cfg.scenes[p.to].title}  ·  transition ${Math.round(p.p * 100)}%`;
    const sc = cfg.scenes[p.scene];
    return `${p.scene + 1}. ${sc.title}  ·  beat ${p.beat + 1}/${sc.beats.length}  ·  ${fmt(p.t)}s`;
  }

  /** Highlight a scene's block for a moment (after a change to it). */
  flash(scene: number) {
    const b = this.lanes.querySelector<HTMLElement>(`.block[data-scene="${scene}"]`);
    if (!b) return;
    b.classList.remove("flash");
    void b.offsetWidth;
    b.classList.add("flash");
    setTimeout(() => b.classList.remove("flash"), 1800);
    const x = this.x(this.s.L!.scenes[scene].start), sc = this.scroll;
    if (x < sc.scrollLeft || x > sc.scrollLeft + sc.clientWidth - 40) sc.scrollLeft = x - sc.clientWidth * 0.3;
  }

  /** Boundaries between scenes, in time: before the first, between each pair (mid-transition), after the last. */
  private gaps(): number[] {
    const L = this.s.L!;
    return [L.scenes[0].blockStart, ...L.scenes.slice(1).map((sc) => {
      const t = L.transitions.find((x) => x.to === sc.index);
      return t ? (t.start + t.end) / 2 : sc.start;
    }), L.total];
  }

  private bindDrop() {
    const kindOf = (e: DragEvent): DropKind | null => {
      const t = [...(e.dataTransfer?.types ?? [])].find((x) => x.startsWith(DRAG_TYPE));
      return (t?.slice(DRAG_TYPE.length) as DropKind | undefined) ?? null;
    };
    /** Where a drop at clientX lands for this kind. */
    const target = (kind: DropKind, clientX: number) => {
      const L = this.s.L!, T = this.tAt(clientX);
      if (kind === "post") {
        const on = L.scenes.findIndex((sc) => T >= sc.blockStart && T < sc.blockEnd);
        return { after: 0, to: 0, on: on < 0 ? L.scenes.length - 1 : on };
      }
      const gaps = this.gaps();
      // Scenes go in any gap (0..N); transitions only between two scenes (1..N-1).
      const allowed = kind === "scene" ? gaps.map((_, i) => i) : gaps.slice(1, -1).map((_, i) => i + 1);
      const i = allowed.reduce((best, g) => (Math.abs(gaps[g] - T) < Math.abs(gaps[best] - T) ? g : best), allowed[0]);
      return { after: i, to: i, on: 0 };
    };
    const show = (kind: DropKind, at: { after: number; to: number; on: number }) => {
      const L = this.s.L!;
      const d = this.dropInd;
      d.className = `drop-ind ${kind}`;
      if (kind === "post") {
        const sc = L.scenes[at.on];
        d.style.left = `${this.x(sc.blockStart)}px`;
        d.style.width = `${(sc.blockEnd - sc.blockStart) * this.pps}px`;
        d.dataset.label = `Post on ${sc.title}`;
      } else if (kind === "transition") {
        const tr = L.transitions.find((t) => t.to === at.to);
        const a = tr ? tr.start : L.scenes[at.to].start - 0.3, b = tr ? tr.end : L.scenes[at.to].start + 0.3;
        d.style.left = `${this.x(a)}px`;
        d.style.width = `${Math.max(8, (b - a) * this.pps)}px`;
        d.dataset.label = `Into ${L.scenes[at.to].title}`;
      } else {
        d.style.left = `${this.x(this.gaps()[at.after]) - 2}px`;
        d.style.width = "4px";
        d.dataset.label = at.after === 0 ? "First" : `After ${L.scenes[at.after - 1].title}`;
      }
    };
    const hide = () => this.dropInd.classList.add("hidden");
    this.inner.addEventListener("dragover", (e) => {
      const kind = kindOf(e);
      if (!kind || !this.s.L) return;
      e.preventDefault();
      e.dataTransfer!.dropEffect = "copy";
      show(kind, target(kind, e.clientX));
    });
    this.inner.addEventListener("dragleave", (e) => {
      if (!this.inner.contains(e.relatedTarget as Node | null)) hide();
    });
    this.inner.addEventListener("drop", (e) => {
      const kind = kindOf(e);
      hide();
      if (!kind || !this.s.L) return;
      e.preventDefault();
      this.onDrop(e.dataTransfer!.getData(`${DRAG_TYPE}${kind}`), kind, target(kind, e.clientX));
    });
  }

  private tAt(clientX: number) {
    return (clientX - this.inner.getBoundingClientRect().left - PAD) / this.pps;
  }

  private bindScrub() {
    let down = false;
    this.inner.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 || (e.target as HTMLElement).closest(".pinmark, .tl-avatar")) return;
      down = true;
      this.inner.setPointerCapture(e.pointerId);
      this.s.seek(this.tAt(e.clientX));
      this.tip.classList.remove("on");
    });
    this.inner.addEventListener("pointermove", (e) => {
      const T = this.tAt(e.clientX);
      if (down) return this.s.seek(T);
      const L = this.s.L;
      if (!L || T < 0 || T > L.total) return this.tip.classList.remove("on");
      const pos = locate(L, T);
      this.tipText.textContent = `${timecode(T)}  ${this.label(pos)}`;
      const r = this.el.getBoundingClientRect();
      this.tip.style.left = `${Math.min(Math.max(e.clientX - r.left - 110, 4), r.width - 224)}px`;
      this.tip.classList.add("on");
      this.s.thumbs.preview(pos, (url) => (this.tipImg.src = url));
    });
    const up = () => (down = false);
    this.inner.addEventListener("pointerup", up);
    this.inner.addEventListener("pointercancel", up);
    this.inner.addEventListener("pointerleave", () => this.tip.classList.remove("on"));
  }
}
