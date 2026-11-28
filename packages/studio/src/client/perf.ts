// Perf HUD: the primary deck's frame times (only sampled while it plays live), median / p95,
// render quality, the display's refresh rate (from the studio's own rAF) and budget warnings.
import { fmt, h, store } from "./dom";
import type { Studio } from "./studio";

const RATES = [30, 48, 50, 60, 75, 90, 100, 120, 144, 165, 240];

const pct = (xs: number[], q: number) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(q * s.length))];
};

export class Perf {
  readonly el: HTMLElement;
  private cv: HTMLCanvasElement;
  private stats: HTMLElement;
  private warn: HTMLElement;
  private budgetBtn: HTMLButtonElement;
  private qualitySel: HTMLSelectElement;
  private samples: number[] = [];
  private lastLive = -1e9;
  private budgetHz: number;
  private pref = store<{ budget?: number; on?: boolean }>("lumen-deck:perf", {});
  visible: boolean;

  constructor(private s: Studio) {
    // Until chosen, the budget follows the display (the deck's measured refresh, else the studio's).
    this.budgetHz = this.pref.get().budget ?? 0;
    this.visible = this.pref.get().on ?? true;
    this.cv = h("canvas", { width: 480, height: 120 });
    this.stats = h("div", { class: "pstats" });
    this.warn = h("div", { class: "pwarn" });
    this.budgetBtn = h("button", { class: "mini", title: "Frame budget to warn against (click: 120 / 60 Hz / the display's refresh)", onclick: () => this.setBudget(this.budgetHz === 0 ? 120 : this.budgetHz === 120 ? 60 : 0) });
    this.qualitySel = h("select", { class: "mini", title: "Render quality (auto lowers it when frames are slow)", onchange: () => this.setQuality() },
      ...["auto", "1", "0.75", "0.5"].map((q) => h("option", { value: q }, q === "auto" ? "q auto" : `q ${q}`)));
    this.el = h("div", { class: "perf" }, h("div", { class: "phead" }, h("b", null, "Perf"), this.qualitySel, this.budgetBtn), this.cv, this.stats, this.warn);
    this.setBudget(this.budgetHz);
    this.show(this.visible);
    s.on("layout", () => {
      const ok = s.caps.quality && !s.pageDeck;
      this.qualitySel.disabled = !ok;
      this.qualitySel.title = ok ? "Render quality (auto lowers it when frames are slow)" : "This deck doesn't support a render-quality setting (its capabilities say quality: false)";
    });
    setInterval(() => this.poll(), 100);
  }

  show(on: boolean) {
    this.visible = on;
    this.el.classList.toggle("hidden", !on);
    this.pref.set({ ...this.pref.get(), on });
  }

  private setBudget(hz: number) {
    this.budgetHz = hz;
    this.budgetBtn.textContent = hz ? `budget ${hz} Hz` : `budget display${this.refreshHz() ? ` ${this.refreshHz()} Hz` : ""}`;
    this.pref.set({ ...this.pref.get(), budget: hz || undefined });
  }

  /** The budget in Hz: chosen, or the display's refresh (60 until measured). */
  private get hz() {
    return this.budgetHz || this.refreshHz() || 60;
  }

  private setQuality() {
    const v = this.qualitySel.value;
    for (const view of this.s.views) view.deck?.setQuality(v === "auto" ? "auto" : Number(v));
  }

  private refreshHz(): number {
    const own = this.s.primary?.deck?.refreshHz;
    if (typeof own === "number" && own > 0) return Math.round(own);
    const med = pct(this.s.rafTimes.slice(-120), 0.5);
    if (!med) return 0;
    const hz = 1000 / med;
    return RATES.reduce((a, b) => (Math.abs(b - hz) < Math.abs(a - hz) ? b : a));
  }

  private poll() {
    const d = this.s.primary?.deck;
    // Samples taken while the studio isn't playing are boot or reload frames, not the show.
    const fresh = d ? d.takeFrameTimes().filter(() => this.s.playing) : [];
    // The first sample after play() can be negative (rAF timestamps precede play()).
    for (const t of fresh) if (t > 0) this.samples.push(t);
    if (this.samples.length > 240) this.samples.splice(0, this.samples.length - 240);
    if (!this.visible) return;
    if (fresh.length) this.lastLive = performance.now();
    const live = performance.now() - this.lastLive < 1000;
    const recent = live ? this.samples.slice(-120) : [];
    const budget = 1000 / this.hz;
    if (!this.budgetHz) this.budgetBtn.textContent = `budget display ${this.hz} Hz`;
    const med = pct(recent, 0.5), p95 = pct(recent, 0.95);
    const hz = this.refreshHz();
    const q = this.s.primary?.quality() ?? null;
    this.stats.innerHTML = "";
    const cell = (k: string, v: string, bad = false) => h("span", { class: bad ? "bad" : "" }, h("small", null, k), v);
    this.stats.append(
      cell("median", recent.length ? `${fmt(med, 1)} ms` : "—", med > budget * 1.05),
      cell("p95", recent.length ? `${fmt(p95, 1)} ms` : "—", p95 > budget * 1.05),
      cell("quality", q === null ? "—" : fmt(q, 2), q !== null && q < 0.99),
      cell("display", hz ? `${hz} Hz` : "—"),
    );
    const over = recent.filter((t) => t > budget * 1.25).length;
    this.warn.textContent = !live
      ? "Not sampling: frame times come from live 1× playback."
      : over
        ? `${over} of ${recent.length} frames over the ${fmt(budget, 1)} ms budget (${this.hz} Hz)`
        : "";
    this.warn.classList.toggle("bad", live && over > 0);
    this.draw(budget);
  }

  private draw(budget: number) {
    const g = this.cv.getContext("2d")!;
    const W = this.cv.width, H = this.cv.height;
    const max = Math.max(budget * 2.2, 1000 / 30);
    const y = (ms: number) => H - (Math.min(ms, max) / max) * (H - 6) - 2;
    g.clearRect(0, 0, W, H);
    g.lineWidth = 2;
    for (const [ms, c] of [[1000 / 120, "rgba(122,162,255,.45)"], [1000 / 60, "rgba(255,180,90,.45)"]] as const) {
      g.strokeStyle = c;
      g.setLineDash([6, 6]);
      g.beginPath();
      g.moveTo(0, y(ms));
      g.lineTo(W, y(ms));
      g.stroke();
    }
    g.setLineDash([]);
    const xs = this.samples, bw = W / 240;
    xs.forEach((ms, i) => {
      g.fillStyle = ms > budget * 1.25 ? "#ff6b7a" : ms > budget * 1.05 ? "#ffb45a" : "#5fd3a0";
      const top = y(ms);
      g.fillRect(W - (xs.length - i) * bw, top, Math.max(1, bw - 0.5), H - top);
    });
  }
}
