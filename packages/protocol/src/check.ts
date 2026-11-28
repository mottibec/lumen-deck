// Conformance: run the protocol's checks against a page that has a deck on `window.deck`.
// Works with a Playwright `Page` (or anything with the same `evaluate` / `screenshot`).
import type { Capabilities } from "./index";

export interface PageLike {
  evaluate<R>(expression: string): Promise<R>;
  screenshot?(o?: { type?: "png" }): Promise<Uint8Array>;
}

export interface Check {
  name: string;
  ok: boolean;
  /** "error" fails conformance; "warn" is advice. */
  level: "error" | "warn";
  detail?: string;
}

export interface CheckResult {
  ok: boolean;
  adapter: string | null;
  protocol: number | null;
  capabilities: Capabilities | null;
  checks: Check[];
}

// Plain JS, evaluated as a string so no bundler or loader helpers leak into the page.
const IN_PAGE = String.raw`(async () => {
  const out = [];
  const add = (name, ok, detail, level = "error") => out.push({ name, ok: !!ok, level, detail: detail === undefined ? undefined : String(detail) });
  const tryIt = (name, fn, level = "error") => { try { const r = fn(); add(name, r !== false, typeof r === "string" ? r : undefined, level); } catch (e) { add(name, false, e && e.message || e, level); } };
  const d = window.deck;
  if (!d) return { checks: [{ name: "window.deck exists", ok: false, level: "error" }] };
  add("window.deck exists", true);
  add("window.ready is true", window.ready === true && d.ready === true, "ready=" + window.ready + " deck.ready=" + d.ready);
  add("protocol is 1", d.protocol === 1, d.protocol === undefined ? "absent: treated as a legacy engine deck" : d.protocol, d.protocol === undefined ? "warn" : "error");
  const caps = Object.assign({ seek: "exact", step: true, transitions: true, tweaks: true, pick: true, notes: true, export: "frame-exact", quality: true, capture: "canvas" }, d.protocol ? d.capabilities : {});
  const enums = { seek: ["exact", "slide", "none"], export: ["frame-exact", "realtime", "none"], capture: ["canvas", "page"] };
  tryIt("capabilities are well-formed", () => {
    if (d.protocol && (!d.capabilities || typeof d.capabilities !== "object")) return false;
    for (const [k, vs] of Object.entries(enums)) if (!vs.includes(caps[k])) throw new Error(k + "=" + caps[k]);
    for (const k of ["step", "transitions", "tweaks", "pick", "notes", "quality"]) if (typeof caps[k] !== "boolean") throw new Error(k + " is not boolean");
  });
  const cfg = d.config;
  let scenes = [];
  tryIt("config has a title and scenes", () => {
    if (typeof cfg.title !== "string") throw new Error("title is not a string");
    if (!Array.isArray(cfg.scenes) || !cfg.scenes.length) throw new Error("no scenes");
    scenes = cfg.scenes;
  });
  if (!scenes.length) return { caps, checks: out };
  tryIt("scene ids are unique strings", () => {
    const ids = scenes.map((s) => s.id);
    if (ids.some((x) => typeof x !== "string" || !x)) throw new Error("empty or non-string id");
    if (new Set(ids).size !== ids.length) throw new Error("duplicate ids: " + ids.join(","));
  });
  tryIt("every scene has beats with finite timing", () => {
    for (const s of scenes) {
      if (!Array.isArray(s.beats) || !s.beats.length) throw new Error(s.id + " has no beats");
      for (const b of s.beats) if (!(b.dur >= 0 && isFinite(b.dur)) || (b.delay !== undefined && !(b.delay >= 0)) || (b.hold !== undefined && !(b.hold >= 0))) throw new Error(s.id + ": bad beat " + JSON.stringify(b));
    }
  });
  tryIt("transitions resolve", () => {
    for (const s of scenes.slice(1)) {
      const spec = s.enterWith;
      if (!spec) continue;
      const name = typeof spec === "string" ? spec : spec.name;
      const known = (cfg.transitions && cfg.transitions[name]) || ["fade", "dissolve", "wipe", "zoom", "match", "cut"].includes(name);
      if (!known) throw new Error(s.id + " enters with unknown transition " + name);
      if (typeof spec === "object" && spec.dur !== undefined && !(spec.dur >= 0)) throw new Error(s.id + ": bad transition dur");
    }
  }, "warn");
  if (caps.notes) tryIt("notes are one string per beat", () => {
    for (const s of scenes) if (s.notes && (!Array.isArray(s.notes) || s.notes.length > s.beats.length || s.notes.some((n) => typeof n !== "string"))) throw new Error(s.id);
  }, "warn");
  const last = scenes.length - 1, lastBeat = scenes[last].beats.length - 1;
  tryIt("pause() / play()", () => { d.play(); d.pause(); });
  tryIt("go(index, beat) lands there", () => {
    d.go(last, lastBeat, 0);
    if (d.scene !== last || d.beat !== lastBeat) throw new Error("at " + d.scene + "/" + d.beat + ", wanted " + last + "/" + lastBeat);
  });
  tryIt("go(id) lands there", () => {
    d.go(scenes[0].id, 0, 0);
    if (d.scene !== 0 || d.beat !== 0) throw new Error("at " + d.scene + "/" + d.beat);
  });
  const beats = scenes.reduce((n, s) => n + s.beats.length, 0);
  if (beats > 1) {
    tryIt("next() advances and emits", () => {
      let fired = 0;
      const offs = ["beat", "scene"].map((ev) => d.on(ev, () => fired++));
      d.go(0, 0, 0);
      d.next();
      for (const off of offs) if (typeof off !== "function") throw new Error("on() must return an unsubscribe function");
      for (const off of offs) off();
      const moved = d.scene > 0 || d.beat > 0;
      if (!moved) throw new Error("still at 0/0");
      return fired ? true : "moved, but no beat/scene event";
    });
    tryIt("prev() goes back", () => {
      d.prev();
      if (d.scene !== 0 || d.beat !== 0) throw new Error("at " + d.scene + "/" + d.beat);
    });
  }
  if (caps.step) tryIt("step(0) and step(dt) while paused", () => { d.pause(); d.go(0, 0, 0); d.step(0); d.step(1 / 60); });
  else tryIt("step() is absent or Unsupported", () => { try { d.step(0); } catch (e) { if (e.code !== "UNSUPPORTED") throw e; } }, "warn");
  if (caps.transitions && scenes.length > 1) tryIt("showTransition(1, 0.5)", () => { d.pause(); d.showTransition(1, 0.5); if (d.scene !== 1 && d.scene !== 0) throw new Error("scene " + d.scene); });
  else if (scenes.length > 1) tryIt("showTransition() throws Unsupported", () => { try { d.showTransition(1, 0.5); return "did not throw (fine if it renders)"; } catch (e) { if (e.code !== "UNSUPPORTED") throw e; } }, "warn");
  tryIt("takeFrameTimes() returns numbers", () => { const t = d.takeFrameTimes(); if (!Array.isArray(t) || t.some((x) => typeof x !== "number")) throw new Error(typeof t); });
  tryIt("tweaks.list() returns an array", () => { if (!Array.isArray(d.tweaks.list())) throw new Error("not an array"); });
  tryIt("view is numeric", () => { const v = d.view; for (const k of ["x0", "y0", "x1", "y1", "w", "h", "aspect", "ppu"]) if (typeof v[k] !== "number" || !isFinite(v[k])) throw new Error(k + "=" + v[k]); });
  if (caps.pick) tryIt("pick() / pickRect() return arrays", () => {
    const v = d.view;
    if (!Array.isArray(d.pick((v.x0 + v.x1) / 2, (v.y0 + v.y1) / 2)) || !Array.isArray(d.pickRect(v.x0, v.y0, v.x1 - v.x0, v.y1 - v.y0))) throw new Error("not arrays");
  });
  if (caps.capture === "canvas") tryIt("canvas is present", () => d.canvas instanceof HTMLCanvasElement);
  let det = null;
  if (caps.seek === "exact" && caps.step && caps.capture === "canvas" && d.canvas) {
    const s = scenes[0], b = s.beats[0], t = Math.min(b.dur, 0.5);
    const hash = () => {
      d.step(0);
      const c = document.createElement("canvas");
      c.width = 96; c.height = 54;
      const g = c.getContext("2d");
      g.drawImage(d.canvas, 0, 0, 96, 54);
      const px = g.getImageData(0, 0, 96, 54).data;
      let h = 2166136261;
      for (let i = 0; i < px.length; i++) h = Math.imul(h ^ px[i], 16777619);
      return h >>> 0;
    };
    tryIt("same moment renders the same pixels", () => {
      d.pause();
      d.go(0, 0, t); const a = hash();
      d.go(last, lastBeat, 0); hash();
      d.go(0, 0, t); const b2 = hash();
      if (a !== b2) throw new Error("hash " + a + " vs " + b2);
    });
  } else if (caps.seek === "exact" && caps.step) det = { scene: 0, t: Math.min(scenes[0].beats[0].dur, 0.5), far: [last, lastBeat] };
  d.go(0, 0, 0);
  d.pause();
  return { caps, checks: out, det };
})()`;

const bytesEqual = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);

export async function checkDeck(page: PageLike): Promise<CheckResult> {
  const r = await page.evaluate<{ caps?: Capabilities; checks: Check[]; det?: { scene: number; t: number; far: [number, number] } | null }>(IN_PAGE);
  const meta = await page.evaluate<{ adapter: string | null; protocol: number | null }>(
    `({ adapter: (window.deck && window.deck.adapter) || (window.deck && window.deck.protocol ? null : "engine (legacy)"), protocol: (window.deck && window.deck.protocol) || null })`,
  );
  // Page-captured decks: compare two screenshots of the same moment, with a different one between.
  if (r.det && page.screenshot) {
    const shoot = async (scene: number, beat: number, t: number) => {
      await page.evaluate(`(() => { const d = window.deck; d.pause(); d.go(${scene}, ${beat}, ${t}); d.step(0); })()`);
      return page.screenshot!({ type: "png" });
    };
    const a = await shoot(r.det.scene, 0, r.det.t);
    await shoot(r.det.far[0], r.det.far[1], 0);
    const b = await shoot(r.det.scene, 0, r.det.t);
    await page.evaluate(`(() => { window.deck.go(0, 0, 0); window.deck.pause(); })()`);
    r.checks.push({ name: "same moment renders the same pixels (screenshots)", ok: bytesEqual(a, b), level: "error", detail: bytesEqual(a, b) ? undefined : "screenshots differ" });
  }
  return { ok: r.checks.every((c) => c.ok || c.level === "warn"), adapter: meta.adapter, protocol: meta.protocol, capabilities: r.caps ?? null, checks: r.checks };
}

export function formatCheck(r: CheckResult): string {
  const lines = [`${r.ok ? "PASS" : "FAIL"}  adapter ${r.adapter ?? "?"}  protocol ${r.protocol ?? "none"}`];
  if (r.capabilities) lines.push(`  capabilities ${Object.entries(r.capabilities).map(([k, v]) => `${k}=${v}`).join(" ")}`);
  for (const c of r.checks) lines.push(`  ${c.ok ? "ok  " : c.level === "warn" ? "warn" : "FAIL"} ${c.name}${c.detail ? ` — ${c.detail}` : ""}`);
  return lines.join("\n");
}
