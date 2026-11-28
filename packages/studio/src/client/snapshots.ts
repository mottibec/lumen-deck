// Snapshots: PNGs of the primary deck's current frame (downloaded and kept in a session strip),
// and an A/B compare with a split slider and an amplified difference view with mean/max stats.
import { fmt, h, replace, toast } from "./dom";
import type { Studio } from "./studio";

export interface Snapshot {
  id: number;
  canvas: HTMLCanvasElement;
  url: string;
  name: string;
  label: string;
}

export class Snapshots {
  readonly strip: HTMLElement;
  private items: HTMLElement;
  private list: Snapshot[] = [];
  private a: Snapshot | null = null;
  private b: Snapshot | null = null;
  private n = 0;
  private modal: HTMLElement | null = null;
  download = true;

  constructor(private s: Studio) {
    this.items = h("div", { class: "snaps" });
    this.strip = h("div", { class: "strip hidden" },
      h("div", { class: "strip-head" }, h("b", null, "Snapshots"), h("small", null, "click A · shift-click B"),
        h("button", { class: "mini", title: "Compare A and B (C)", onclick: () => this.compare() }, "Compare"),
        h("button", { class: "mini", onclick: () => this.clear() }, "Clear")),
      this.items);
  }

  get open() {
    return !!this.modal;
  }

  async take() {
    const v = this.s.primary, cfg = this.s.config;
    if (!v?.deck || !cfg) return;
    const canvas = await v.capture(this.s.isLive);
    const { scene, beat } = this.s.current;
    const p = this.s.pos!;
    const id = cfg.scenes[scene].id;
    const where = p.kind === "transition" ? `${id}-in-${Math.round(p.p * 100)}pct` : `${id}-${beat + 1}@${fmt(p.kind === "beat" ? p.t : 0, 2)}`;
    const name = `${where}-${v.preset.w}x${v.preset.h}.png`;
    const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/png"));
    if (!blob) return toast("Snapshot failed");
    const snap: Snapshot = { id: ++this.n, canvas, url: URL.createObjectURL(blob), name, label: `#${this.n} ${where} · ${v.preset.label}` };
    this.list.push(snap);
    if (this.download) h("a", { href: snap.url, download: name }).click();
    if (!this.a) this.a = snap;
    else if (!this.b || this.b === this.a) this.b = snap;
    else (this.a = this.b), (this.b = snap);
    this.render();
    toast(`Snapshot ${name}`);
  }

  private clear() {
    for (const x of this.list) URL.revokeObjectURL(x.url);
    this.list = [];
    this.a = this.b = null;
    this.render();
  }

  private render() {
    this.strip.classList.toggle("hidden", !this.list.length);
    replace(this.items, ...this.list.map((x) =>
      h("div", { class: `snap${x === this.a ? " a" : ""}${x === this.b ? " b" : ""}`, title: x.name, onclick: (e: MouseEvent) => {
        if (e.shiftKey || e.altKey) this.b = x;
        else this.a = x;
        this.render();
      } },
        h("img", { src: x.url, alt: x.label }),
        h("span", null, x.label),
        h("a", { class: "dl", href: x.url, download: x.name, title: "Download PNG", onclick: (e: Event) => e.stopPropagation() }, "↓"),
        x === this.a ? h("i", { class: "tag" }, "A") : null,
        x === this.b ? h("i", { class: "tag b" }, "B") : null)));
  }

  close() {
    this.modal?.remove();
    this.modal = null;
  }

  compare() {
    if (this.list.length < 2) return toast("Take two snapshots to compare");
    const A = this.a ?? this.list[this.list.length - 2];
    const B = this.b && this.b !== A ? this.b : this.list.find((x) => x !== A)!;
    this.openCompare(A, B);
  }

  /** A/B compare of any two frames (snapshots, or Claude's before / after). */
  openCompare(A: Pick<Snapshot, "canvas" | "label">, B: Pick<Snapshot, "canvas" | "label">, title = "Compare") {
    this.close();

    const W = A.canvas.width, H = A.canvas.height;
    const read = (c: HTMLCanvasElement) => {
      const t = Object.assign(document.createElement("canvas"), { width: W, height: H });
      const g = t.getContext("2d", { willReadFrequently: true })!;
      g.drawImage(c, 0, 0, W, H);
      return { canvas: t, data: g.getImageData(0, 0, W, H).data };
    };
    const a = read(A.canvas), b = read(B.canvas);
    const diff = new Uint8ClampedArray(W * H);
    let sum = 0, max = 0, differ = 0;
    for (let i = 0, j = 0; i < a.data.length; i += 4, j++) {
      const d = Math.max(Math.abs(a.data[i] - b.data[i]), Math.abs(a.data[i + 1] - b.data[i + 1]), Math.abs(a.data[i + 2] - b.data[i + 2]));
      diff[j] = d;
      sum += (Math.abs(a.data[i] - b.data[i]) + Math.abs(a.data[i + 1] - b.data[i + 1]) + Math.abs(a.data[i + 2] - b.data[i + 2])) / 3;
      if (d > max) max = d;
      if (d > 2) differ++;
    }
    const mean = sum / (W * H);

    const cv = h("canvas", { class: "cmp-canvas", width: W, height: H });
    const g = cv.getContext("2d")!;
    const diffImg = g.createImageData(W, H);
    let mode: "split" | "diff" = "split", split = 0.5, gain = 8;
    const paintDiff = () => {
      const o = diffImg.data;
      for (let j = 0, i = 0; j < diff.length; j++, i += 4) {
        const v = Math.min(255, diff[j] * gain);
        // Heat ramp black → red → yellow → white, so faint differences still read.
        o[i] = Math.min(255, v * 3);
        o[i + 1] = Math.min(255, Math.max(0, v * 3 - 255));
        o[i + 2] = Math.min(255, Math.max(0, v * 3 - 510));
        o[i + 3] = 255;
      }
    };
    const draw = () => {
      if (mode === "diff") return g.putImageData(diffImg, 0, 0);
      g.drawImage(a.canvas, 0, 0);
      g.save();
      g.beginPath();
      g.rect(W * split, 0, W * (1 - split), H);
      g.clip();
      g.drawImage(b.canvas, 0, 0);
      g.restore();
      g.fillStyle = "#fff";
      g.fillRect(W * split - 1, 0, 2, H);
    };
    const splitIn = h("input", { type: "range", min: "0", max: "1", step: "0.001", value: "0.5", oninput: () => ((split = Number(splitIn.value)), draw()) });
    const gainIn = h("input", { type: "range", min: "1", max: "64", step: "1", value: "8", oninput: () => ((gain = Number(gainIn.value)), gainOut.textContent = `×${gain}`, paintDiff(), draw()) });
    const gainOut = h("span", null, "×8");
    const modeBtns = (["split", "diff"] as const).map((m) => h("button", { class: `seg${m === mode ? " on" : ""}`, onclick: () => {
      mode = m;
      modeBtns.forEach((x, i) => x.classList.toggle("on", ["split", "diff"][i] === m));
      draw();
    } }, m === "split" ? "Split" : "Difference"));
    cv.addEventListener("pointermove", (e) => {
      if (mode !== "split" || !(e.buttons & 1)) return;
      const r = cv.getBoundingClientRect();
      split = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
      splitIn.value = String(split);
      draw();
    });
    const pctOf = (v: number) => `${fmt((v / 255) * 100, 2)}%`;
    this.modal = h("div", { class: "modal", onclick: (e: Event) => e.target === this.modal && this.close() },
      h("div", { class: "cmp" },
        h("div", { class: "cmp-head" },
          h("b", null, title),
          h("span", { class: "cmp-ab" }, h("i", { class: "tag" }, "A"), A.label, h("i", { class: "tag b" }, "B"), B.label),
          h("span", { class: "grow" }),
          h("button", { class: "mini", onclick: () => this.close() }, "Close  esc")),
        h("div", { class: "cmp-tools" }, ...modeBtns,
          h("label", null, "split", splitIn),
          h("label", null, "amplify", gainIn, gainOut),
          h("span", { class: "cmp-stats" },
            h("span", null, h("small", null, "mean"), pctOf(mean)),
            h("span", null, h("small", null, "max"), pctOf(max)),
            h("span", null, h("small", null, "pixels > 2/255"), `${fmt((differ / (W * H)) * 100, 2)}%`),
            A.canvas.width !== B.canvas.width || A.canvas.height !== B.canvas.height ? h("span", { class: "bad" }, "sizes differ: B scaled to A") : null)),
        h("div", { class: "cmp-stage" }, cv)));
    paintDiff();
    draw();
    document.body.append(this.modal);
  }
}
