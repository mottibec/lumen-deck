// The presenter's DOM layer: start card, notes, help, overview, toasts and the presenter window.
import type { DeckConfig } from "./types";

const CSS = `
.dk-ui{position:absolute;inset:0;pointer-events:none;font:15px/1.45 Inter,system-ui,sans-serif;color:#eef1f6;z-index:2}
.dk-ui *{box-sizing:border-box}
.dk-start{position:absolute;inset:0;display:grid;place-items:center;pointer-events:auto;cursor:pointer;
  background:radial-gradient(120% 90% at 50% 40%,#151a24 0%,#07090d 70%);transition:opacity .6s ease}
.dk-start.out{opacity:0;pointer-events:none}
.dk-start h1{margin:0;font-weight:800;font-size:clamp(28px,5.2vw,76px);letter-spacing:-.025em;text-align:center;padding:0 24px}
.dk-start p{margin:22px 0 0;text-align:center;font-size:13px;letter-spacing:.24em;text-transform:uppercase;color:#8a93a6}
.dk-start .bar{width:56px;height:2px;margin:26px auto 0;background:var(--dk-accent,#7aa2ff);border-radius:2px;animation:dk-pulse 2.4s ease-in-out infinite}
@keyframes dk-pulse{50%{opacity:.25;transform:scaleX(.6)}}
.dk-panel{position:absolute;background:rgba(10,12,18,.82);backdrop-filter:blur(14px);-webkit-backdrop-filter:blur(14px);
  border:1px solid rgba(255,255,255,.09);border-radius:14px;box-shadow:0 20px 60px rgba(0,0,0,.45)}
.dk-notes{left:50%;bottom:20px;transform:translateX(-50%);width:min(860px,calc(100% - 32px));padding:16px 20px;font-size:17px}
.dk-notes small,.dk-p small{display:block;color:#8a93a6;font-size:12px;letter-spacing:.08em;text-transform:uppercase;margin-bottom:6px}
.dk-help{left:50%;top:50%;transform:translate(-50%,-50%);padding:22px 26px;width:min(440px,calc(100% - 32px))}
.dk-help h2{margin:0 0 12px;font-size:15px;letter-spacing:.12em;text-transform:uppercase;color:#8a93a6}
.dk-help dl{display:grid;grid-template-columns:auto 1fr;gap:6px 18px;margin:0}
.dk-help dt{font-family:"JetBrains Mono",ui-monospace,monospace;color:var(--dk-accent,#7aa2ff)}
.dk-help dd{margin:0}
.dk-over{inset:0;border-radius:0;padding:max(24px,4vw);overflow:auto;pointer-events:auto;display:grid;align-content:start;
  grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:14px}
.dk-card{border:1px solid rgba(255,255,255,.1);border-radius:12px;padding:16px;cursor:pointer;background:rgba(255,255,255,.03);transition:background .15s,border-color .15s}
.dk-card:hover{background:rgba(255,255,255,.08)}
.dk-card.on{border-color:var(--dk-accent,#7aa2ff)}
.dk-card b{display:block;font-size:12px;color:#8a93a6;letter-spacing:.1em;margin-bottom:6px}
.dk-card span{font-size:17px;font-weight:600}
.dk-card i{display:flex;gap:4px;margin-top:12px}
.dk-card i em{width:14px;height:3px;border-radius:2px;background:rgba(255,255,255,.2)}
.dk-toast{left:50%;top:20px;transform:translateX(-50%);padding:8px 16px;font-size:13px;letter-spacing:.06em;transition:opacity .3s}
.dk-hide{display:none!important}
`;

const KEYS: [string, string][] = [
  ["→ space ⏎", "next"], ["← ⌫", "previous"], ["Home End", "first / last scene"], ["f", "fullscreen"], ["a", "autoplay"],
  ["m", "mute"], ["n", "notes"], ["p", "presenter window"], ["o", "overview"], ["b .", "black screen"], ["?", "this help"],
];

const h = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", text = ""): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text) e.textContent = text;
  return e;
};

export interface UiState {
  scene: number;
  beat: number;
  title: string;
  n: number;
  note: string;
  next: string;
}

export class Ui {
  readonly root = h("div", "dk-ui");
  private notes = h("div", "dk-panel dk-notes dk-hide");
  private help = h("div", "dk-panel dk-help dk-hide");
  private over = h("div", "dk-panel dk-over dk-hide");
  private toastEl = h("div", "dk-panel dk-toast dk-hide");
  private toastTimer = 0;
  private presenter: Window | null = null;
  private presenterStart = 0;
  private presenterTimer = 0;
  private state: UiState | null = null;

  constructor(host: HTMLElement, private config: DeckConfig, private onKey: (e: KeyboardEvent) => void, private onJump: (scene: number) => void) {
    const style = h("style");
    style.textContent = CSS;
    this.root.append(style, this.notes, this.help, this.over, this.toastEl);
    const accent = config.brand?.colors?.accent;
    if (accent) this.root.style.setProperty("--dk-accent", accent);
    const dl = h("dl");
    for (const [k, v] of KEYS) dl.append(h("dt", "", k), h("dd", "", v));
    this.help.append(h("h2", "", "Keys"), dl);
    host.append(this.root);
    addEventListener("beforeunload", () => this.presenter?.close());
  }

  /** Resolves on the first click or key. */
  startCard(): Promise<void> {
    const card = h("div", "dk-start");
    const inner = h("div");
    inner.append(h("h1", "", this.config.title), h("div", "bar"), h("p", "", "click or press any key"));
    card.append(inner);
    this.root.append(card);
    return new Promise((done) => {
      const go = (e: Event) => {
        e.preventDefault();
        e.stopPropagation();
        removeEventListener("keydown", go, true);
        card.removeEventListener("pointerdown", go);
        card.classList.add("out");
        setTimeout(() => card.remove(), 700);
        done();
      };
      addEventListener("keydown", go, true);
      card.addEventListener("pointerdown", go);
    });
  }

  get overlayOpen(): boolean {
    return !this.over.classList.contains("dk-hide") || !this.help.classList.contains("dk-hide");
  }

  toggleNotes() {
    this.notes.classList.toggle("dk-hide");
    this.update();
  }
  toggleHelp() {
    this.help.classList.toggle("dk-hide");
  }
  toggleOverview() {
    const hidden = this.over.classList.toggle("dk-hide");
    if (!hidden) this.buildOverview();
  }
  closeAll() {
    for (const e of [this.help, this.over]) e.classList.add("dk-hide");
  }

  toast(msg: string) {
    this.toastEl.textContent = msg;
    this.toastEl.classList.remove("dk-hide");
    this.toastEl.style.opacity = "1";
    clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => (this.toastEl.style.opacity = "0"), 1400);
  }

  private buildOverview() {
    this.over.replaceChildren();
    this.config.scenes.forEach((s, i) => {
      const c = h("div", `dk-card${this.state?.scene === i ? " on" : ""}`);
      const dots = h("i");
      for (let b = 0; b < s.beats.length; b++) dots.append(h("em"));
      c.append(h("b", "", String(i + 1).padStart(2, "0")), h("span", "", s.title), dots);
      c.addEventListener("pointerdown", (e) => {
        e.stopPropagation();
        this.over.classList.add("dk-hide");
        this.onJump(i);
      });
      this.over.append(c);
    });
  }

  set(state: UiState) {
    this.state = state;
    this.update();
  }

  private update() {
    const s = this.state;
    if (!s) return;
    if (!this.notes.classList.contains("dk-hide")) {
      this.notes.replaceChildren(h("small", "", `${s.scene + 1} · ${s.title} · beat ${s.beat + 1}/${s.n}`), h("div", "", s.note || "—"));
    }
    this.renderPresenter();
  }

  openPresenter() {
    if (this.presenter && !this.presenter.closed) return this.presenter.focus();
    const w = window.open("", "deck-presenter", "width=980,height=640");
    if (!w) return this.toast("Allow pop-ups to open the presenter window");
    this.presenter = w;
    this.presenterStart = performance.now();
    w.document.title = `${this.config.title} — presenter`;
    const st = w.document.createElement("style");
    st.textContent = `body{margin:0;background:#0b0d12;color:#eef1f6;font:18px/1.5 system-ui,sans-serif;display:grid;grid-template-rows:auto 1fr auto;height:100vh}
header,footer{display:flex;justify-content:space-between;align-items:baseline;padding:18px 28px;border-bottom:1px solid #1d2230}
footer{border:0;border-top:1px solid #1d2230;color:#8a93a6}
#t{font:600 40px ui-monospace,monospace;color:#fff}#c{font:16px ui-monospace,monospace}
main{padding:24px 28px;font-size:26px;line-height:1.5;overflow:auto;white-space:pre-wrap}
small{color:#8a93a6;font-size:13px;letter-spacing:.08em;text-transform:uppercase}`;
    w.document.head.append(st);
    w.document.body.innerHTML = `<header><div><small id="where"></small></div><div id="t">00:00</div></header><main id="note"></main><footer><span id="next"></span><span id="c"></span></footer>`;
    w.addEventListener("keydown", (e) => this.onKey(e));
    clearInterval(this.presenterTimer);
    this.presenterTimer = window.setInterval(() => this.tickPresenter(), 500);
    this.renderPresenter();
  }

  private renderPresenter() {
    const w = this.presenter, s = this.state;
    if (!w || w.closed || !s) return;
    const d = w.document;
    d.getElementById("where")!.textContent = `${s.scene + 1}/${this.config.scenes.length} · ${s.title} · beat ${s.beat + 1}/${s.n}`;
    d.getElementById("note")!.textContent = s.note || "—";
    d.getElementById("next")!.textContent = s.next ? `Next: ${s.next}` : "End of deck";
    this.tickPresenter();
  }

  private tickPresenter() {
    const w = this.presenter;
    if (!w || w.closed) return clearInterval(this.presenterTimer);
    const sec = Math.floor((performance.now() - this.presenterStart) / 1000);
    w.document.getElementById("t")!.textContent = `${String(Math.floor(sec / 60)).padStart(2, "0")}:${String(sec % 60).padStart(2, "0")}`;
    w.document.getElementById("c")!.textContent = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  }
}
