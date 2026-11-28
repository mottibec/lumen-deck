// The Claude tab: ask Claude about the frame (with the selection, the frame and a crop of it
// attached), watch it work (text, tool activity, diffs, approvals), and see the result as a
// before/after compare once the deck has hot-reloaded. Threads live in .studio/claude/ on the
// dev server; a thread continues one Claude session.
import { h, replace, store, toast } from "./dom";
import { formatHash, parseHash, routeTime } from "./control";
import { errorText } from "./errors";
import { markdown } from "./md";
import { itemLabel, resolveSources, type Box, type Picked, type Select } from "./select";
import type { Snapshots } from "./snapshots";
import type { Studio } from "./studio";
import type { DeckView } from "./view";
import type { Approval, ClaudeMessage, ClaudeRequest, Job, JobEvent, JobSummary, StudioContext } from "../server/claude/types";
import type { Pin } from "../plugin";
import type { Me } from "./collab";

interface JobView {
  job: Job;
  el: HTMLElement;
  body: HTMLElement;
  pill: HTMLElement;
  foot: HTMLElement;
  stream: HTMLElement | null;
  approvals: Map<string, HTMLElement>;
}

interface Ask {
  text: string;
  view: DeckView;
  items: Picked[];
  region: Box | null;
  pin?: StudioContext["pin"];
}

const MAX_FRAME = 1920;
const ACTIVE = new Set(["queued", "running"]);
const b64 = (c: HTMLCanvasElement) => c.toDataURL("image/png").split(",")[1];
const time = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
const nextFrames = (n: number) => new Promise<void>((r) => { const f = () => (--n <= 0 ? r() : requestAnimationFrame(f)); requestAnimationFrame(f); });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function scaled(src: HTMLCanvasElement, max: number, crop?: { x: number; y: number; w: number; h: number }): HTMLCanvasElement {
  const c = crop ?? { x: 0, y: 0, w: src.width, h: src.height };
  const k = Math.min(1, max / Math.max(c.w, c.h));
  const out = Object.assign(document.createElement("canvas"), { width: Math.max(1, Math.round(c.w * k)), height: Math.max(1, Math.round(c.h * k)) });
  out.getContext("2d")!.drawImage(src, c.x, c.y, c.w, c.h, 0, 0, out.width, out.height);
  return out;
}

const loadCanvas = (url: string) => new Promise<HTMLCanvasElement>((resolve, reject) => {
  const img = new Image();
  img.onload = () => {
    const c = Object.assign(document.createElement("canvas"), { width: img.naturalWidth, height: img.naturalHeight });
    c.getContext("2d")!.drawImage(img, 0, 0);
    resolve(c);
  };
  img.onerror = reject;
  img.src = url;
});

export class ClaudePanel {
  readonly panel: HTMLElement;
  readonly badge: HTMLElement;
  onShow: () => void = () => {};
  private api: string;
  private log: HTMLElement;
  private threadSel: HTMLSelectElement;
  private input: HTMLTextAreaElement;
  private attach: HTMLElement;
  private chips: HTMLElement;
  private stopBtn: HTMLButtonElement;
  private jobs: JobSummary[] = [];
  private views = new Map<string, JobView>();
  private loading = new Set<string>();
  /** Requests made from this page: the frame before, to compare with after. */
  private mine = new Map<string, { before: HTMLCanvasElement; preset: string; generation: number }>();
  private thread: ReturnType<typeof store<string | null>>;
  private use = { frame: true, note: true, errors: true };
  private thumb = { url: "", key: "" };

  private who: HTMLElement;
  /** The host's queue of approvals from jobs in other threads (everyone's agents ask the host). */
  private pending: HTMLElement;

  constructor(private s: Studio, private select: Select, private snaps: Snapshots, private me: () => Me) {
    this.api = `${s.env.path}/api/claude`;
    this.thread = store(`lumen-deck:${s.env.project}:claude-thread`, null);
    this.badge = h("span", { class: "dot" });
    this.threadSel = h("select", { class: "mini thread", title: "Thread", onchange: () => this.openThread(this.threadSel.value || null) });
    this.log = h("div", { class: "clog" });
    this.pending = h("div", { class: "cpending" });
    this.attach = h("div", { class: "cattach" });
    this.chips = h("div", { class: "cchips" });
    this.input = h("textarea", { class: "cinput", rows: 3, placeholder: "Ask Claude about this frame…  (⏎ send · ⇧⏎ newline)" });
    this.input.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        void this.send();
      } else if (e.key === "Escape") this.input.blur();
    });
    const viewer = s.env.role === "viewer";
    if (viewer) {
      this.input.disabled = true;
      this.input.placeholder = "Viewers can watch and comment. Only editors and the host can ask Claude.";
    }
    this.who = h("span", { class: "who", title: "Your name on requests (click your avatar in the top bar to change it)" });
    this.stopBtn = h("button", { class: "mini danger hidden", title: "Stop Claude", onclick: () => void this.stop() }, "Stop");
    this.panel = h("div", { class: "pane claude" },
      h("div", { class: "pane-head" }, h("span", null, "Claude"),
        h("span", null, this.threadSel, h("button", { class: "mini", title: "Start a new thread", onclick: () => this.openThread(null) }, "+ New"))),
      this.pending,
      this.log,
      h("div", { class: "composer" }, this.attach, this.chips, this.input,
        h("div", { class: "crow" },
          this.who,
          h("span", { class: "grow" }), this.stopBtn,
          h("button", { class: "mini primary send", title: viewer ? "Viewers can't start agents" : s.env.agents ? "Send (⏎): runs as its own agent, on its own branch" : "Send (⏎)", disabled: viewer, onclick: () => void this.send() }, "Ask Claude"))));
    this.renderWho();
    select.onChange = () => this.renderAttach();
    for (const ev of ["pos", "layout", "error", "views"] as const) s.on(ev, () => this.renderAttach());
    s.on("time", () => !s.playing && this.renderAttachSoon());
    void this.load();
  }

  focus() {
    this.onShow();
    this.renderAttach();
    this.input.focus();
  }

  async load() {
    try {
      const r = await (await fetch(this.api)).json();
      // Library changes sent for review are jobs too, but not Claude's: they live on the Agents board only.
      this.jobs = ((r.jobs ?? []) as JobSummary[]).filter((j) => j.kind !== "library");
    } catch {
      this.jobs = [];
    }
    for (const j of this.jobs) if (j.waiting) void this.renderPending(j);
    const t = this.thread.get();
    // Your own last thread, else a new one: in a shared studio the latest thread may be someone else's.
    await this.openThread(t && this.jobs.some((j) => j.threadId === t) ? t : null);
  }

  // ------------------------------------------------------------ threads

  private renderThreads() {
    const seen = new Map<string, JobSummary[]>();
    for (const j of this.jobs) seen.set(j.threadId, [...(seen.get(j.threadId) ?? []), j]);
    const cur = this.thread.get();
    replace(this.threadSel,
      h("option", { value: "", selected: !cur }, "New thread"),
      ...[...seen].reverse().map(([id, js]) => h("option", { value: id, selected: id === cur }, `${js[0].title.slice(0, 36)}${js.length > 1 ? ` (${js.length})` : ""}`)));
    const active = this.jobs.some((j) => j.threadId === cur && ACTIVE.has(j.status));
    this.stopBtn.classList.toggle("hidden", !active);
    this.badge.classList.toggle("on", this.jobs.some((j) => ACTIVE.has(j.status)));
  }

  async openThread(id: string | null) {
    this.thread.set(id);
    this.views.clear();
    replace(this.log);
    this.renderThreads();
    if (!id) {
      this.log.append(h("p", { class: "empty" }, "Ask about the frame: select items with S (click, shift-click, or drag a region), then type here. Claude sees the frame, a crop of the selection, and where each item comes from."));
      return;
    }
    for (const j of this.jobs.filter((x) => x.threadId === id)) await this.ensure(j.id);
  }

  private async ensure(id: string) {
    if (this.views.has(id) || this.loading.has(id)) return;
    this.loading.add(id);
    try {
      const job = (await (await fetch(`${this.api}/jobs/${id}`)).json()) as Job;
      if (job.threadId === this.thread.get()) this.render(job);
    } finally {
      this.loading.delete(id);
    }
  }

  renderWho() {
    this.who.textContent = `as ${this.me().name} (${this.s.env.role ?? "host"})`;
  }

  // ------------------------------------------------------------ events

  onMessage(msg: ClaudeMessage | { type: string }) {
    const m = msg as ClaudeMessage;
    if (m.type === "claude-job") {
      if (m.job.kind === "library") return;
      const i = this.jobs.findIndex((j) => j.id === m.job.id);
      if (i < 0) this.jobs.push(m.job);
      else this.jobs[i] = m.job;
      this.renderThreads();
      if (m.job.threadId === this.thread.get()) void this.ensure(m.job.id);
      void this.renderPending(m.job);
    } else if (m.type === "claude") {
      const v = this.views.get(m.jobId);
      if (!v) return;
      if (m.n < v.job.events.length) return;
      if (m.n > v.job.events.length) {
        // Missed one: reload the job.
        v.el.remove();
        this.views.delete(m.jobId);
        return void this.ensure(m.jobId);
      }
      v.job.events.push(m.event);
      this.apply(v, m.event, true);
    } else if (m.type === "claude-delta") {
      const v = this.views.get(m.jobId);
      if (!v) return;
      v.stream ??= v.body.appendChild(h("div", { class: "cstream" }));
      v.stream.textContent += m.text;
      this.scroll();
    }
  }

  private render(job: Job) {
    const file = (name: string) => `${this.api}/jobs/${job.id}/${name}`;
    const pill = h("span", { class: `pill ${job.status}` }, job.status);
    const body = h("div", { class: "cbody" });
    const foot = h("div", { class: "cfoot" });
    const items = job.context.items ?? [];
    const el = h("div", { class: "cjob" },
      h("div", { class: "chead" }, h("b", null, job.author), h("small", null, time(job.createdAt)),
        h("code", { title: "Go to this frame", onclick: () => this.goTo(job.context.route) }, job.context.route), h("span", { class: "grow" }), pill),
      h("div", { class: "cq" }, job.text),
      job.files.length || items.length ? h("div", { class: "catt" },
        ...job.files.filter((f) => f !== "after.png").map((f) => h("img", { src: file(f), title: f, onclick: () => window.open(file(f)) })),
        ...items.map((it) => h("span", { class: "chip item" }, h("b", null, `${it.kind === "text" ? "Text" : it.kind === "3d" ? "3D" : "Mesh"} ${it.label.slice(0, 28)}`), it.source ? h("small", null, ` · ${it.source}`) : null))) : null,
      body, foot);
    const v: JobView = { job: { ...job, events: [...job.events] }, el, body, pill, foot, stream: null, approvals: new Map() };
    this.views.set(job.id, v);
    const sorted = [...this.log.querySelectorAll<HTMLElement>(".cjob")].find((x) => (x.dataset.at ?? "") > job.createdAt);
    el.dataset.at = job.createdAt;
    this.log.querySelector(".empty")?.remove();
    this.log.insertBefore(el, sorted ?? null);
    for (const e of job.events) this.apply(v, e, false);
    this.renderFoot(v);
    this.scroll();
  }

  private apply(v: JobView, e: JobEvent, live: boolean) {
    const { body } = v;
    const endStream = () => {
      v.stream?.remove();
      v.stream = null;
    };
    switch (e.kind) {
      case "status":
        v.job.status = e.status;
        v.pill.className = `pill ${e.status}`;
        v.pill.textContent = e.status;
        if (!ACTIVE.has(e.status)) {
          endStream();
          for (const card of v.approvals.values()) if (!card.classList.contains("answered")) this.answered(card, "expired");
          this.renderFoot(v);
          if (live && e.status === "done") void this.afterFor(v);
        }
        break;
      case "log":
        body.append(h("div", { class: "cline dim" }, e.text));
        break;
      case "text":
        endStream();
        body.append(markdown(e.text));
        break;
      case "tool":
        endStream();
        body.append(h("div", { class: "cline tool", title: e.name }, e.summary));
        break;
      case "diff": {
        if (!v.job.changed.includes(e.file)) v.job.changed.push(e.file);
        const lines = [...(e.before ? e.before.split("\n").map((l) => ["del", `- ${l}`]) : []), ...e.after.split("\n").map((l) => ["add", `+ ${l}`])];
        body.append(h("details", { class: "cdiff" },
          h("summary", null, h("code", null, e.file), h("small", null, ` −${e.before ? e.before.split("\n").length : 0} +${e.after.split("\n").length}`)),
          h("pre", null, ...lines.map(([c, t]) => h("span", { class: c }, `${t}\n`)))));
        break;
      }
      case "approval": {
        const btn = (label: string, d: Approval, cls = "") => h("button", { class: `mini ${cls}`, onclick: () => void this.approve(v.job.id, e.id, d) }, label);
        // Only the host answers: everyone else sees that it waits for them.
        const host = (this.s.env.role ?? "host") === "host";
        const card = h("div", { class: "capprove" },
          h("div", { class: "ctitle" }, e.title),
          h("pre", null, e.detail),
          host ? h("div", { class: "crow" }, btn("Deny", "deny"), h("span", { class: "grow" }), btn("Always for this session", "always"), btn("Approve", "allow", "primary"))
            : h("div", { class: "crow cline warn" }, "Waiting for the host to approve"));
        v.approvals.set(e.id, card);
        body.append(card);
        if (live && host) {
          this.onShow();
          toast("Claude is asking for permission");
        }
        break;
      }
      case "approved": {
        const card = v.approvals.get(e.id);
        if (card) this.answered(card, e.decision === "deny" ? "denied" : e.decision === "always" ? "approved for this session" : "approved");
        break;
      }
      case "result": {
        endStream();
        const last = [...v.job.events].reverse().find((x) => x.kind === "text") as { text: string } | undefined;
        if (e.text && e.text.trim() !== last?.text.trim()) body.append(markdown(e.text));
        if (e.error) body.append(h("div", { class: "cerr" }, e.error));
        const meta = [e.turns ? `${e.turns} turns` : "", e.ms ? `${Math.round(e.ms / 1000)} s` : "", e.cost ? `$${e.cost.toFixed(2)}` : ""].filter(Boolean).join(" · ");
        if (meta) body.append(h("div", { class: "cline dim" }, meta));
        break;
      }
    }
    if (live) this.scroll();
  }

  /** Host only: approvals waiting in jobs outside the open thread, answered right here. */
  private async renderPending(sum: JobSummary) {
    if ((this.s.env.role ?? "host") !== "host") return;
    for (const el of this.pending.querySelectorAll(`[data-job="${sum.id}"]`)) el.remove();
    if (!sum.waiting || sum.threadId === this.thread.get()) return;
    const job = (await (await fetch(`${this.api}/jobs/${sum.id}`)).json()) as Job;
    const done = new Set(job.events.flatMap((e) => (e.kind === "approved" ? [e.id] : [])));
    for (const e of job.events) {
      if (e.kind !== "approval" || done.has(e.id) || this.pending.querySelector(`[data-approval="${e.id}"]`)) continue;
      const btn = (label: string, d: Approval, cls = "") => h("button", { class: `mini ${cls}`, onclick: () => void this.approve(job.id, e.id, d) }, label);
      this.pending.append(h("div", { class: "capprove", "data-job": job.id, "data-approval": e.id },
        h("div", { class: "ctitle" }, `${job.author}'s agent: ${e.title}`, h("small", { class: "dim" }, `  “${job.text.slice(0, 60)}”`)),
        h("pre", null, e.detail),
        h("div", { class: "crow" }, btn("Deny", "deny"), h("span", { class: "grow" }), btn("Always for this session", "always"), btn("Approve", "allow", "primary"))));
      this.onShow();
      toast(`${job.author}'s agent is asking for permission`);
    }
  }

  private answered(card: HTMLElement, label: string) {
    card.classList.add("answered");
    card.querySelector(".crow")?.replaceWith(h("div", { class: `cline ${label === "denied" ? "bad" : "dim"}` }, label));
  }

  private renderFoot(v: JobView) {
    const has = v.job.files.includes("after.png") || this.mine.has(v.job.id);
    replace(v.foot,
      v.job.changed.length ? h("span", { class: "cline dim" }, `Changed ${v.job.changed.join(", ")}`) : null,
      v.job.status === "done" && v.job.changed.length && has ? h("button", { class: "mini", onclick: () => void this.compare(v) }, "Before / after") : null);
  }

  scroll() {
    this.log.scrollTop = this.log.scrollHeight;
  }

  private async approve(jobId: string, id: string, decision: Approval) {
    const r = await fetch(`${this.api}/jobs/${jobId}/approve`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ approvalId: id, decision }) });
    if (!r.ok) toast("That request is no longer waiting");
  }

  private async stop() {
    const cur = this.thread.get();
    for (const j of this.jobs.filter((x) => x.threadId === cur && ACTIVE.has(x.status))) await fetch(`${this.api}/jobs/${j.id}/stop`, { method: "POST" });
  }

  private goTo(route: string) {
    const r = parseHash(route).route;
    const T = r ? routeTime(this.s, r) : null;
    if (T !== null) this.s.seek(T);
  }

  // ------------------------------------------------------------ composer

  private renderAttachSoon = (() => {
    let t = 0;
    return () => {
      clearTimeout(t);
      t = window.setTimeout(() => this.renderAttach(), 250);
    };
  })();

  private renderAttach() {
    const v = this.select.view ?? this.s.primary;
    if (!this.s.config || !this.s.L || !v) return;
    const ctx = this.context(v, this.select.items, this.select.bounds());
    const toggle = (key: keyof typeof this.use, label: Node | string, title: string) =>
      h("button", { class: `chip toggle${this.use[key] ? " on" : ""}`, title, onclick: () => ((this.use[key] = !this.use[key]), this.renderAttach()) }, label);
    const errs = this.s.errors.length;
    replace(this.attach,
      toggle("frame", h("span", null, this.thumb.url ? h("img", { src: this.thumb.url }) : null, `Frame ${ctx.route}`), `The current frame (${ctx.view.label} ${ctx.view.w}×${ctx.view.h}) as a PNG`),
      this.select.bounds() ? h("span", { class: "chip on" }, "Crop of selection") : null,
      ctx.note ? toggle("note", "Note", "The presenter note of this beat") : null,
      errs ? toggle("errors", `Errors (${errs})`, "Open errors") : null);
    this.select.chips(this.chips);
    void this.refreshThumb();
  }

  private async refreshThumb() {
    const v = this.select.view ?? this.s.primary;
    if (!v?.deck || this.s.playing) return;
    const key = `${formatHash(this.s)}|${v.preset.id}|${v.generation}`;
    if (key === this.thumb.key) return;
    this.thumb.key = key;
    const c = scaled(await v.capture(false), 96);
    this.thumb.url = c.toDataURL("image/png");
    const img = this.attach.querySelector("img");
    if (img) img.src = this.thumb.url;
    else this.renderAttach();
  }

  private context(v: DeckView, items: Picked[], region: Box | null, pin?: StudioContext["pin"]): StudioContext {
    const s = this.s, cfg = s.config!, L = s.L!, p = s.pos!;
    const { scene, beat } = s.current;
    const sc = cfg.scenes[scene];
    const b = L.scenes[scene].beats[beat];
    const vw = v.deck?.view;
    return {
      route: formatHash(s).split("&")[0],
      scene: { id: sc.id, title: sc.title, index: scene },
      beat,
      beats: sc.beats.length,
      t: p.kind === "beat" ? +Math.max(0, s.T - b.start - b.delay).toFixed(3) : 0,
      transition: p.kind === "transition" ? { to: cfg.scenes[p.to].id, p: +p.p.toFixed(3) } : null,
      view: { w: v.preset.w, h: v.preset.h, label: v.preset.label },
      design: vw ? { w: vw.w, h: vw.h, x0: vw.x0, y0: vw.y0, x1: vw.x1, y1: vw.y1 } : undefined,
      items: items.map((it) => ({ kind: it.kind, label: it.label, source: it.src, box: it.box })),
      region,
      pin,
      note: this.use.note ? sc.notes?.[beat] : undefined,
      errors: this.use.errors ? s.errors.map((e) => errorText(e)) : [],
    };
  }

  private async send() {
    const text = this.input.value.trim();
    if (!text) return this.input.focus();
    const v = this.select.view ?? this.s.primary;
    if (!v?.deck) return toast("The deck isn't ready");
    const ok = await this.ask({ text, view: v, items: this.select.items, region: this.select.bounds() });
    if (ok) {
      this.input.value = "";
      this.select.clear();
      this.select.arm(false);
    }
  }

  /** A pin with "@claude": the note is the request, the pin's spot the selection. */
  async askPin(pin: Pin, v: DeckView, text = pin.note) {
    const d = v.deck;
    if (!d) return;
    const vw = d.view;
    const x = vw.x0 + pin.x * (vw.x1 - vw.x0), y = vw.y0 + pin.y * (vw.y1 - vw.y0);
    const items: Picked[] = d.pick(x, y).slice(0, 3);
    await resolveSources(`${this.s.env.path}/api`, items);
    const w = (vw.x1 - vw.x0) * 0.3, hh = (vw.y1 - vw.y0) * 0.3;
    this.onShow();
    await this.ask({ text: text.replace(/(^|\s)@claude\b/gi, "$1").trim() || pin.note, view: v, items, region: { x: x - w / 2, y: y - hh / 2, w, h: hh }, pin: { x: pin.x, y: pin.y, id: pin.id } });
  }

  private async ask(a: Ask): Promise<boolean> {
    if (!this.s.config) return false;
    const full = await a.view.capture(this.s.isLive);
    const ctx = this.context(a.view, a.items, a.region, a.pin);
    let crop: HTMLCanvasElement | null = null;
    const vw = a.view.deck!.view;
    if (a.region) {
      const k = full.width / (vw.x1 - vw.x0);
      const x = Math.max(0, (a.region.x - vw.x0) * k), y = Math.max(0, (a.region.y - vw.y0) * k);
      const w = Math.min(full.width - x, a.region.w * k), hgt = Math.min(full.height - y, a.region.h * k);
      if (w > 4 && hgt > 4) crop = scaled(full, MAX_FRAME, { x, y, w, h: hgt });
    }
    const req: ClaudeRequest = {
      text: a.text,
      author: this.me().name,
      threadId: this.thread.get() ?? undefined,
      context: ctx,
      frame: this.use.frame ? b64(scaled(full, MAX_FRAME)) : undefined,
      crop: this.use.frame && crop ? b64(crop) : undefined,
    };
    const r = await fetch(`${this.api}/jobs`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(req) });
    if (!r.ok) {
      toast(`Claude: ${(await r.json().catch(() => ({}))).error ?? r.status}`);
      return false;
    }
    const job = (await r.json()) as Job;
    this.mine.set(job.id, { before: full, preset: a.view.preset.id, generation: a.view.generation });
    if (!this.jobs.some((j) => j.id === job.id)) this.jobs.push({ id: job.id, threadId: job.threadId, author: job.author, title: job.text.slice(0, 80), createdAt: job.createdAt, status: job.status, branch: job.wt?.branch, wtState: job.wt?.state });
    if (this.thread.get() !== job.threadId) await this.openThread(job.threadId);
    else {
      this.renderThreads();
      if (!this.views.has(job.id)) this.render(job);
    }
    return true;
  }

  // ------------------------------------------------------------ before / after

  /** After a finished edit: wait for the hot reload, return to the request's moment, capture, compare. */
  private async afterFor(v: JobView) {
    const m = this.mine.get(v.job.id);
    if (!m || !v.job.changed.length) return;
    if (v.job.wt) {
      // The agent worked in its own worktree: compare main with its version at the request's moment.
      this.goTo(v.job.context.route);
      await nextFrames(3);
      try {
        const after = await this.s.captureVersion(v.job.wt.slug);
        (m as { after?: HTMLCanvasElement }).after = after;
        await fetch(`${this.api}/jobs/${v.job.id}/after`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ png: b64(scaled(after, MAX_FRAME)) }) });
        v.job.files.push("after.png");
        this.renderFoot(v);
        this.snaps.openCompare({ canvas: m.before, label: "main (before)" }, { canvas: after, label: `${v.job.wt.branch} · ${v.job.changed.join(", ")}` }, "Before / after");
      } catch (e) {
        toast(e instanceof Error ? e.message : String(e));
      }
      return;
    }
    const view = () => this.s.views.find((x) => x.preset.id === m.preset) ?? this.s.primary;
    for (let i = 0; i < 30 && view()?.generation === m.generation; i++) await sleep(100);
    for (let i = 0; i < 100 && !view()?.deck; i++) await sleep(100);
    const target = view();
    if (!target?.deck) return;
    this.goTo(v.job.context.route);
    await nextFrames(3);
    await sleep(250);
    const after = await target.capture(false);
    (m as { after?: HTMLCanvasElement }).after = after;
    await fetch(`${this.api}/jobs/${v.job.id}/after`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ png: b64(scaled(after, MAX_FRAME)) }) });
    v.job.files.push("after.png");
    this.renderFoot(v);
    this.snaps.openCompare({ canvas: m.before, label: "Before" }, { canvas: after, label: `After · ${v.job.changed.join(", ")}` }, "Before / after");
  }

  private async compare(v: JobView) {
    const m = this.mine.get(v.job.id) as { before: HTMLCanvasElement; after?: HTMLCanvasElement } | undefined;
    try {
      const before = m?.before ?? (await loadCanvas(`${this.api}/jobs/${v.job.id}/frame.png`));
      const after = m?.after ?? (await loadCanvas(`${this.api}/jobs/${v.job.id}/after.png`));
      this.snaps.openCompare({ canvas: before, label: "Before" }, { canvas: after, label: `After · ${v.job.changed.join(", ")}` }, "Before / after");
    } catch {
      toast("No after frame saved for this request");
    }
  }
}
