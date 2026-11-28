// lumen-deck: the studio page. Builds the shell (top bar, stage, inspector, timeline), wires the
// panels to the Studio clock, joins the shared session (presence and comment threads over Yjs),
// and owns the keyboard.
import { h, replace, toast, copyText } from "./dom";
import { AgentsBoard } from "./agents";
import { askProfile, People, Provider } from "./collab";
import { applyGo, connect, formatHash, parseHash, routeTime } from "./control";
import { ClaudePanel } from "./claude";
import { Select } from "./select";
import { Errors } from "./errors";
import { Inspector } from "./inspector";
import { Perf } from "./perf";
import { Pins } from "./pins";
import { Snapshots } from "./snapshots";
import { Studio, type StudioEnv } from "./studio";
import { Timeline } from "./timeline";
import { PRESETS } from "./view";
import { Commands, type Command } from "./commands";
import { Library } from "./library";
import { Palette, type PaletteItem } from "./palette";
import { ShortcutsSheet } from "./shortcuts";
import { timeOf } from "./model";
import type { JsonSchema } from "./fields";

declare global {
  interface Window {
    __STUDIO__: StudioEnv;
    studio?: Studio;
  }
}

const s = new Studio(window.__STUDIO__);
window.studio = s;
const initial = parseHash(location.hash);
if (initial.view) s.presetId = initial.view;
if (initial.multi && initial.multi.length >= 2) {
  s.multi = initial.multi;
  s.multiOn = true;
}

const role = s.env.role ?? "host";
const canAgents = role !== "viewer";
const me = await askProfile();
const provider = new Provider(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}${s.env.path}/api/collab/project`);
let wasConnected = false;
provider.onStatus = (on) => {
  if (on && wasConnected) toast("Reconnected");
  else if (!on) toast("Lost the connection to the studio; reconnecting…");
  wasConnected ||= on;
};

const timeline = new Timeline(s);
const inspector = new Inspector(s);
const errors = new Errors(s);
const perf = new Perf(s);
const snaps = new Snapshots(s);
const select = new Select(s);
const hooks = { setView, setMulti };
const people = new People(s, provider, me, hooks);
const pins = new Pins(s, provider.doc, () => people.me);
pins.names = () => [...people.others.values()].map((p) => p.user.name);
const claude = s.env.claude ? new ClaudePanel(s, select, snaps, () => people.me) : null;
const board = s.env.claude ? new AgentsBoard(s, snaps) : null;
const library = new Library(s, timeline, () => people.me);
const commands = new Commands();
const palette = new Palette(commands);
const sheet = new ShortcutsSheet(commands);

// ---------------------------------------------------------------- shell

const btn = (label: string | Node, title: string, fn: () => void, cls = "") => h("button", { class: `tool ${cls}`, title, onclick: fn }, label);
const presetBar = h("div", { class: "presets" });
const multiBtn = btn("Multi-view", "Show 2–4 sizes side by side, in sync (M)", () => setMulti(s.multiOn ? false : s.multi));
const pinBtn = btn("Comment", "Drop a comment on the frame (P)", () => armPins(!pins.armed));
const selBtn = btn("Select", "Select items on the frame: click, shift-click, drag a region (S)", () => armSelect(!select.armed));
const askBtn = claude ? btn("Ask Claude", canAgents ? "Ask Claude about this frame and the selection (C)" : "Viewers can't start agents", () => claude.focus(), "claude") : null;
if (askBtn && !canAgents) askBtn.classList.add("off");
const deckSel = (s.env.decks?.length ?? 1) > 1
  ? h("select", { class: "mini decksel", title: "Deck", onchange: () => s.setDeck(deckSel!.value) }, ...s.env.decks!.map((d) => h("option", { value: d.id, selected: d.id === s.deckId }, d.id)))
  : null;
const presentBtn = role === "host" ? btn("Present", "Everyone follows your playhead and view", () => {
  people.setPresenting(!people.presenting);
  presentBtn!.classList.toggle("on", people.presenting);
}) : null;
const shareBtn = role === "host" && s.env.share ? btn("Share", "Invite links and QR codes", () => void shareDialog(), "share") : null;
const roleTag = role !== "host" ? h("span", { class: `roletag ${role}`, title: role === "viewer" ? "You can watch, comment and pin; you can't start or accept agents" : "You can comment and start agents; the host approves their actions and accepts their work" }, role) : null;
const hudBtn = btn("Perf", "Perf HUD (H)", () => {
  perf.show(!perf.visible);
  hudBtn.classList.toggle("on", perf.visible);
});
hudBtn.classList.toggle("on", perf.visible);
const titleEl = h("span", { class: "deck-title" }, "connecting…");
const top = h("header", { class: "top" },
  h("span", { class: "brand" }, h("i"), "lumen-deck"),
  deckSel,
  titleEl,
  board?.versionBar ?? null,
  h("span", { class: "grow" }),
  people.people, roleTag, presentBtn, shareBtn,
  h("span", { class: "sep" }),
  presetBar, multiBtn,
  h("span", { class: "sep" }),
  selBtn, pinBtn, askBtn,
  h("span", { class: "sep" }),
  btn("Snapshot", "Capture the frame as PNG (⇧S)", () => void snaps.take()),
  btn("Compare", "A/B compare two snapshots (⇧C)", () => snaps.compare()),
  hudBtn,
  btn("⌘K", "Command palette: every command, action and library entry (⌘K)", () => palette.toggle(), "palbtn"),
  btn("?", "Keyboard shortcuts (?)", () => sheet.toggle()));

const viewsEl = h("div", { class: "views" });
const stage = h("section", { class: "stage" }, viewsEl, perf.el, people.banner);

inspector.panel.insertBefore(library.editor, inspector.panel.children[1]);
const tabs = [
  { id: "inspect", label: "Inspect", el: inspector.panel },
  { id: "library", label: "Library", el: library.panel },
  { id: "pins", label: "Comments", el: pins.panel },
  ...(board ? [{ id: "agents", label: "Agents", el: board.panel, extra: board.badge }] : []),
  { id: "errors", label: "Errors", el: errors.panel, extra: errors.badge },
  ...(claude ? [{ id: "claude", label: "Claude", el: claude.panel, extra: claude.badge }] : []),
];
const pinCount = h("span", { class: "count" });
const tabBar = h("div", { class: "tabs" }, ...tabs.map((t) => h("button", { class: "tab", "data-tab": t.id, onclick: () => showTab(t.id) }, t.label, t.id === "pins" ? pinCount : null, t.extra ?? null)));
const side = h("aside", { class: "side" }, tabBar, ...tabs.map((t) => t.el));
const mid = h("div", { class: "mid" }, stage, side);
document.body.append(top, mid, snaps.strip, timeline.el);
document.body.className = "studio";

function showTab(id: string) {
  for (const t of tabs) t.el.classList.toggle("hidden", t.id !== id);
  for (const b of tabBar.querySelectorAll<HTMLElement>(".tab")) b.classList.toggle("on", b.dataset.tab === id);
  if (id === "claude") claude?.scroll();
}
showTab("inspect");
library.showTab = showTab;

pins.onChange = (list) => {
  timeline.setPins(list);
  const open = list.filter((p) => !p.resolved).length;
  pinCount.textContent = open ? String(open) : "";
};
const renderPeople = () => timeline.setPeople(people.playheads());
people.onPeople = renderPeople;
s.on("layout", renderPeople);
timeline.onFollow = (id) => people.follow(people.following === id ? null : id);
pins.onArm = (on) => pinBtn.classList.toggle("on", on);
select.onArm = (on) => selBtn.classList.toggle("on", on);
if (claude) {
  claude.onShow = () => showTab("claude");
  if (canAgents) pins.onAsk = (pin, v, text) => void claude.askPin(pin, v, text);
  const prev = select.onChange;
  select.onChange = () => {
    prev();
    const boxes = select.region ? [select.region] : select.items.flatMap((i) => (i.box ? [i.box] : []));
    people.setSelection(boxes);
  };
}

/** What the deck can't do is greyed out, with the reason (Studio Protocol capabilities). */
function gate(el: HTMLElement | null, ok: boolean, title: string, why: string) {
  if (!el) return;
  (el as HTMLButtonElement).disabled = !ok;
  el.classList.toggle("off", !ok);
  el.title = ok ? title : why;
}
s.on("layout", () => {
  const c = s.caps;
  gate(selBtn, c.pick, "Select items on the frame: click, shift-click, drag a region (S)", "This deck can't report what's under the pointer (capabilities: pick false)");
  timeline.setCaps(c.step);
  inspector.panel.classList.toggle("no-tweaks", !c.tweaks);
  inspector.panel.classList.toggle("no-notes", !c.notes);
});

async function shareDialog() {
  const r = await fetch(`${s.env.path}/api/share`);
  if (!r.ok) return toast("Only the host sees the invite links");
  const info = (await r.json()) as { lan: { origin: string; editor: string; viewer: string }[]; tunnel: { origin: string; editor: string; viewer: string } | null; tunnelNote: string; qr: { editor: string; viewer: string }; warning: string };
  const row = (label: string, url: string) => h("div", { class: "share-row" }, h("b", null, label), h("code", null, url), h("button", { class: "mini", onclick: () => void copyText(url, `${label} link copied`) }, "Copy"));
  const qr = (svg: string, label: string) => {
    const box = h("div", { class: "qr" });
    box.innerHTML = svg;
    box.append(h("small", null, label));
    return box;
  };
  const modal = h("div", { class: "modal", onclick: (e: Event) => e.target === modal && modal.remove() },
    h("div", { class: "help share-dlg" },
      h("h2", null, "Invite people"),
      h("p", { class: "warnbox" }, info.warning),
      ...(info.tunnel ? [h("h3", null, "Remote (encrypted tunnel)"), row("Editor", info.tunnel.editor), row("Viewer", info.tunnel.viewer)] : []),
      info.tunnelNote ? h("p", { class: "hint" }, info.tunnelNote) : null,
      ...info.lan.slice(0, 1).flatMap((l) => [h("h3", null, `Same network · ${l.origin}`), row("Editor", l.editor), row("Viewer", l.viewer)]),
      info.lan.length > 1 ? h("details", null, h("summary", { class: "hint" }, `${info.lan.length - 1} more network addresses (VPNs, VMs, other adapters)`),
        ...info.lan.slice(1).flatMap((l) => [h("h3", null, l.origin), row("Editor", l.editor), row("Viewer", l.viewer)])) : null,
      h("div", { class: "qrs" }, qr(info.qr.editor, "editor"), qr(info.qr.viewer, "viewer")),
      h("p", { class: "hint" }, "Editors can comment and start agents; viewers can watch, pin and comment. You approve agents' actions and accept their work. The links stop working when the studio stops.")));
  document.body.append(modal);
}

function armPins(on: boolean) {
  if (on) select.arm(false);
  pins.arm(on);
}

function armSelect(on: boolean) {
  if (on) pins.arm(false);
  select.arm(on);
}

// ---------------------------------------------------------------- views and presets

function renderPresets() {
  const active = s.multiOn ? s.multi : [s.presetId];
  replace(presetBar, ...PRESETS.map((p, i) => h("button", {
    class: `seg${active.includes(p.id) ? " on" : ""}`,
    title: `${p.w}×${p.h}${s.multiOn ? " (toggle in multi-view)" : ""} (${i + 1})`,
    onclick: () => (s.multiOn ? toggleMulti(p.id) : setView(p.id)),
  }, p.label)));
  multiBtn.classList.toggle("on", s.multiOn);
}

function setView(id: string) {
  if (s.multiOn) return toggleMulti(id);
  s.presetId = id;
  rebuild();
}

function toggleMulti(id: string) {
  const has = s.multi.includes(id);
  if (has && s.multi.length <= 2) return;
  if (!has && s.multi.length >= 4) s.multi.shift();
  s.multi = has ? s.multi.filter((x) => x !== id) : [...s.multi, id];
  rebuild();
}

function setMulti(ids: string[] | false) {
  s.multiOn = !!ids && ids.length >= 2;
  if (ids && s.multiOn) s.multi = ids.slice(0, 4);
  rebuild();
}

function rebuild() {
  const ids = s.multiOn ? s.multi : [s.presetId];
  s.setViews(ids);
  // Re-inserting an iframe reloads it: only touch the DOM when the set of views changed.
  const els = s.views.map((v) => v.el);
  for (const el of [...viewsEl.children]) if (!els.includes(el as HTMLElement)) el.remove();
  els.forEach((el, i) => viewsEl.children[i] !== el && viewsEl.insertBefore(el, viewsEl.children[i] ?? null));
  viewsEl.classList.toggle("multi", s.multiOn);
  for (const v of s.views) {
    v.hit.onpointerdown = (e) => {
      if (pins.armed) {
        e.preventDefault();
        pins.place(v, e);
      }
    };
    select.attach(v);
    people.attach(v);
  }
  renderPresets();
  fitViews();
  pins.renderMarks();
  select.renderMarks();
  people.renderMarks();
  writeHash();
}

function fitViews() {
  const r = stage.getBoundingClientRect();
  const W = r.width - 48, H = r.height - 64, gap = 24;
  const vs = s.views;
  const aspect = vs.reduce((n, v) => n + v.preset.w / v.preset.h, 0);
  const Hd = Math.max(40, Math.min(H, (W - gap * (vs.length - 1)) / aspect));
  for (const v of vs) v.fit(Hd / v.preset.h);
}
new ResizeObserver(fitViews).observe(stage);

// ---------------------------------------------------------------- hash and title

let hashTimer = 0;
function writeHash() {
  clearTimeout(hashTimer);
  hashTimer = window.setTimeout(() => {
    const next = formatHash(s);
    if (next !== location.hash) history.replaceState(null, "", next);
  }, 200);
}
s.on("time", () => !s.playing && writeHash());
s.on("play", writeHash);
s.on("pos", writeHash);

let restored = false;
s.on("layout", () => {
  titleEl.textContent = s.config?.title ?? "";
  document.title = `${s.config?.title ?? "deck"} · lumen-deck`;
  if (!restored) {
    restored = true;
    const T = initial.route ? routeTime(s, initial.route) : null;
    if (T !== null) s.seek(T);
  }
});
addEventListener("hashchange", () => {
  const st = parseHash(location.hash);
  if (st.route) {
    const T = routeTime(s, st.route);
    if (T !== null && Math.abs(T - s.T) > 1e-3) s.seek(T);
  }
});

// ---------------------------------------------------------------- commands and keys

const tool = (id: string, title: string, keys: string[], run: () => unknown, more: Partial<Command> = {}): Command => ({ id, title, keys, run, area: "Tools", ...more });
const noDeck = () => (s.ready ? null : "The deck isn't ready yet");
const canEdit = () => library.blocked();
commands.add(
  { id: "play", title: "Play / pause", area: "Playback", keys: ["space"], run: () => s.toggle(), disabled: noDeck },
  { id: "frame.back", title: "Back one frame", area: "Playback", keys: [","], run: () => s.stepFrames(-1) },
  { id: "frame.forward", title: "Forward one frame", area: "Playback", keys: ["."], run: () => s.stepFrames(1) },
  { id: "frame.back10", title: "Back 10 frames", area: "Playback", keys: ["<"], run: () => s.stepFrames(-10) },
  { id: "frame.forward10", title: "Forward 10 frames", area: "Playback", keys: [">"], run: () => s.stepFrames(10) },
  { id: "shuttle.reverse", title: "Shuttle reverse (repeat: faster)", area: "Playback", keys: ["j"], run: () => s.shuttleKey("j") },
  { id: "shuttle.stop", title: "Shuttle stop", area: "Playback", keys: ["k"], run: () => s.shuttleKey("k") },
  { id: "shuttle.forward", title: "Shuttle forward (repeat: faster)", area: "Playback", keys: ["l"], run: () => s.shuttleKey("l") },
  { id: "loop", title: "Loop the current beat", area: "Playback", keys: ["shift+l"], run: () => s.setLoop(!s.loop) },
  { id: "speed.down", title: "Slower playback", area: "Playback", keys: ["["], run: () => stepSpeed(-1) },
  { id: "speed.up", title: "Faster playback", area: "Playback", keys: ["]"], run: () => stepSpeed(1) },
  { id: "beat.prev", title: "Previous beat", area: "Navigate", keys: ["left"], run: () => timeline.jumpBeat(-1) },
  { id: "beat.next", title: "Next beat", area: "Navigate", keys: ["right"], run: () => timeline.jumpBeat(1) },
  { id: "scene.prev", title: "Previous scene", area: "Navigate", keys: ["shift+left"], run: () => timeline.jumpScene(-1) },
  { id: "scene.next", title: "Next scene", area: "Navigate", keys: ["shift+right"], run: () => timeline.jumpScene(1) },
  { id: "start", title: "Go to the start", area: "Navigate", keys: ["home"], run: () => s.seek(0) },
  { id: "end", title: "Go to the end", area: "Navigate", keys: ["end"], run: () => s.seek(s.L?.total ?? 0) },
  ...PRESETS.map((p, i): Command => ({ id: `view.${p.id}`, title: `View ${p.label} (${p.w}×${p.h})`, area: "View", keys: [String(i + 1)], keywords: ["viewport", "size", p.id], run: () => setView(p.id) })),
  { id: "multi", title: "Toggle multi-view", area: "View", keys: ["m"], keywords: ["side by side", "sizes"], run: () => setMulti(s.multiOn ? false : s.multi) },
  { id: "zoom.in", title: "Zoom the timeline in", area: "View", keys: ["=", "+"], run: () => timeline.zoom(1.4) },
  { id: "zoom.out", title: "Zoom the timeline out", area: "View", keys: ["-"], run: () => timeline.zoom(1 / 1.4) },
  { id: "zoom.fit", title: "Fit the timeline", area: "View", keys: ["0"], run: () => timeline.zoomFit() },
  { id: "perf", title: "Toggle the perf HUD", area: "View", keys: ["h"], keywords: ["fps", "frame time"], run: () => hudBtn.click() },
  ...tabs.map((t): Command => ({ id: `panel.${t.id}`, title: `Show ${t.label}`, area: "Panels", keys: ({ inspect: ["i"], library: ["g"], errors: ["e"] } as Record<string, string[]>)[t.id] ?? [], run: () => showTab(t.id) })),
  tool("select", "Select items on the frame", ["s"], () => armSelect(!select.armed), { disabled: () => (s.caps.pick ? null : "This deck can't report what's under the pointer") }),
  tool("comment", "Drop a comment on the frame", ["p"], () => armPins(!pins.armed), { keywords: ["pin", "note"] }),
  tool("claude.ask", "Ask Claude…", ["c"], () => claude!.focus(), { hidden: () => !claude, disabled: () => (canAgents ? null : "Viewers can't start agents") }),
  tool("snapshot", "Take a snapshot", ["shift+s"], () => void snaps.take(), { keywords: ["png", "capture"], disabled: noDeck }),
  tool("compare", "Compare snapshots", claude ? ["shift+c"] : ["shift+c", "c"], () => snaps.compare(), { keywords: ["a/b", "diff"] }),
  { id: "palette", title: "Command palette", area: "Studio", keys: ["mod+k"], global: true, keyOnly: true, run: () => palette.toggle() },
  { id: "shortcuts", title: "Keyboard shortcuts", area: "Studio", keys: ["?"], keywords: ["keys", "bindings", "cheat sheet"], run: () => sheet.toggle() },
  { id: "share", title: "Share…", area: "Studio", keywords: ["invite", "link", "qr"], run: () => void shareDialog(), hidden: () => !shareBtn },
  { id: "present", title: "Present (everyone follows you)", area: "Studio", keywords: ["follow"], run: () => presentBtn!.click(), hidden: () => !presentBtn },
  { id: "cancel", title: "Cancel / close", area: "Studio", keys: ["esc"], keyOnly: true, run: () => cancel() },
);

function stepSpeed(dir: 1 | -1) {
  const sp = [0.25, 0.5, 1, 1.5, 2];
  const i = sp.indexOf(s.speed);
  s.setSpeed(sp[Math.min(sp.length - 1, Math.max(0, (i < 0 ? 2 : i) + dir))]);
}

function cancel() {
  if (sheet.open) sheet.close();
  else if (snaps.open) snaps.close();
  else if (board?.open) board.close();
  else if (people.following !== null) people.follow(null);
  else if (pins.armed) pins.arm(false);
  else if (select.armed) select.arm(false);
  else if (select.items.length || select.region) select.clear();
}

addEventListener("keydown", (e) => {
  if (palette.open && !((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k")) return;
  commands.handle(e);
});

// The palette also offers the catalog actions, the library and the deck's scenes and beats.
let actionList: { id: string; title: string; description: string; keywords: string[]; mutates: boolean; input: JsonSchema }[] = [];
void fetch(`${s.env.path}/api/actions`).then((r) => r.json()).then((r) => (actionList = r.actions ?? [])).catch(() => {});
const sceneName = (i: number) => s.config?.scenes[i]?.id ?? String(i + 1);
palette.sources.push(
  () => actionList.map((a): PaletteItem => ({
    id: `action.${a.id}`, title: a.mutates ? a.title : `${a.title} (read)`, area: "Deck", keywords: [a.id, ...a.keywords],
    disabled: a.mutates ? canEdit() : null,
    run: () => (a.mutates ? library.openAction(a) : a.id === "deck.outline" ? showOutline() : showTab("library")),
  })),
  () => library.entries.flatMap((e): PaletteItem[] => {
    const at = s.current.scene;
    if (e.kind === "scene") return [{ id: `add.${e.id}`, title: `Add scene: ${e.title}`, area: "Library", keywords: e.tags, disabled: canEdit(), run: () => library.openAdd(e, at + 1) }];
    if (e.kind === "transition") return (s.config?.scenes ?? []).slice(1).map((_, k): PaletteItem => ({ id: `tr.${e.id}.${k + 1}`, title: `Transition → ${e.title} for '${sceneName(k + 1)}'`, area: "Library", keywords: [e.id], disabled: canEdit(), run: () => library.openTransition(e, k + 1) }));
    if (e.kind === "post") return [
      { id: `post.${e.id}.all`, title: `Post → ${e.title} (all)`, area: "Library", keywords: ["grade", "look"], disabled: canEdit(), run: () => library.openPost(e, "all") },
      ...(s.config?.scenes ?? []).map((sc): PaletteItem => ({ id: `post.${e.id}.${sc.id}`, title: `Post → ${e.title} for '${sc.id}'`, area: "Library", keywords: ["grade", "look"], disabled: canEdit(), run: () => library.openPost(e, sc.id) })),
    ];
    return [];
  }),
  () => library.entries.map((e): PaletteItem => ({ id: `lib.${e.id}`, title: `Library: ${e.title}`, area: "Library", keywords: [e.kind, ...e.tags], run: () => (showTab("library"), library.showDetail(e)) })),
  () => {
    const cfg = s.config, L = s.L;
    if (!cfg || !L) return [];
    return cfg.scenes.flatMap((sc, i) => sc.beats.map((_, b): PaletteItem => ({ id: `go.${sc.id}.${b}`, title: `Go to ${sc.id} beat ${b + 1}`, area: "Navigate", keywords: [sc.title], run: () => s.seek(timeOf(L, i, b, 0)) })));
  },
);

async function showOutline() {
  try {
    const r = await library.dryRun("deck.outline", {});
    const modal = h("div", { class: "modal", onclick: (e: Event) => e.target === modal && modal.remove() }, h("div", { class: "help outline" }, h("h2", null, "Deck outline"), h("pre", null, r.summary)));
    document.body.append(modal);
  } catch (e) {
    toast(e instanceof Error ? e.message : String(e));
  }
}

// ---------------------------------------------------------------- go

connect(s, hooks, () => {}, (msg) => {
  claude?.onMessage(msg);
  board?.onMessage(msg);
});
// Scripting hook for tests and tools on the same page: `studio.go({ scene: "orbit", beat: 1 })`.
Object.assign(s, { go: (cmd: Parameters<typeof applyGo>[2]) => applyGo(s, hooks, cmd), snapshot: () => snaps.take(), compare: () => snaps.compare() });
s.on("error", () => {
  if (s.errors.length && s.errors[0].count === 1 && Date.now() - s.errors[0].at < 50) showTab("errors");
});
rebuild();
