// `studio export`: a frame-exact video through ffmpeg, one still per beat, and a PDF handout.
import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { PDFDocument, StandardFonts, rgb, type PDFFont } from "pdf-lib";
import { parseBeatRef, type Driver, type Size } from "@lumen-deck/driver";

export function ffmpegPath(): string | null {
  for (const p of ["/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg"]) if (existsSync(p)) return p;
  const r = spawnSync(process.platform === "win32" ? "where" : "which", ["ffmpeg"], { encoding: "utf8" });
  return r.status === 0 ? r.stdout.split(/\r?\n/)[0].trim() || null : null;
}

const clock = (s: number) => `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, "0")}`;

/**
 * The deck's sound over the export range as a 16-bit stereo WAV: the engine steps the range at
 * `fps` (the same timing as the video), records its sounds and renders them offline.
 */
export async function renderAudio(d: Driver, file: string, o: { fps: number; from?: string; to?: string }): Promise<{ secs: number; rms: number }> {
  const scenes = await d.scenes();
  const last = scenes.length - 1;
  const from = parseBeatRef(o.from ?? "1-1", scenes, "first");
  const to = o.to ? parseBeatRef(o.to, scenes, "last") : { scene: last, beat: scenes[last].beats.length - 1 };
  const r = await d.page.evaluate(
    async ({ from, to, fps }) => {
      const deck = window.deck!;
      if (typeof deck.renderAudio !== "function") return null;
      const a = await deck.renderAudio({ from, to, fps, sampleRate: 48000 });
      const [L, R = L] = a.channels;
      const n = L.length;
      const buf = new DataView(new ArrayBuffer(44 + n * 4));
      const str = (at: number, s: string) => [...s].forEach((c, i) => buf.setUint8(at + i, c.charCodeAt(0)));
      str(0, "RIFF");
      buf.setUint32(4, 36 + n * 4, true);
      str(8, "WAVEfmt ");
      buf.setUint32(16, 16, true);
      buf.setUint16(20, 1, true);
      buf.setUint16(22, 2, true);
      buf.setUint32(24, a.sampleRate, true);
      buf.setUint32(28, a.sampleRate * 4, true);
      buf.setUint16(32, 4, true);
      buf.setUint16(34, 16, true);
      str(36, "data");
      buf.setUint32(40, n * 4, true);
      let sum = 0;
      for (let i = 0; i < n; i++) {
        const l = Math.max(-1, Math.min(1, L[i])), r = Math.max(-1, Math.min(1, R[i]));
        sum += l * l + r * r;
        buf.setInt16(44 + i * 4, l * 32767, true);
        buf.setInt16(46 + i * 4, r * 32767, true);
      }
      const bytes = new Uint8Array(buf.buffer);
      let bin = "";
      for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      return { wav: btoa(bin), secs: a.duration, rms: Math.sqrt(sum / Math.max(1, 2 * n)) };
    },
    { from, to, fps: o.fps },
  );
  if (!r) throw new Error("this deck can't render its audio offline (no deck.renderAudio)");
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, Buffer.from(r.wav, "base64"));
  return { secs: r.secs, rms: r.rms };
}

export async function exportVideo(d: Driver, out: string, o: { fps: number; size: Size; from?: string; to?: string; audio?: boolean }): Promise<{ frames: number; secs: number; audio?: { secs: number; rms: number } }> {
  const ffmpeg = ffmpegPath();
  if (!ffmpeg) throw new Error("ffmpeg not found: brew install ffmpeg (or put it on PATH)");
  await mkdir(dirname(out), { recursive: true });
  const wav = `${out}.audio.wav`;
  const audio = o.audio ? await renderAudio(d, wav, o) : undefined;
  const input = ["-f", "image2pipe", "-framerate", String(o.fps), "-c:v", "png", "-i", "-", ...(audio ? ["-i", wav, "-map", "0:v", "-map", "1:a", "-c:a", "aac", "-b:a", "192k"] : [])];
  const ff = spawn(ffmpeg, ["-y", "-loglevel", "error", ...input, "-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "16", "-preset", "medium", "-movflags", "+faststart", out], {
    stdio: ["pipe", "inherit", "pipe"],
  });
  let err = "";
  ff.stderr.on("data", (b) => (err += b));
  const exited = new Promise<number>((done) => ff.on("close", (c) => done(c ?? 1)));
  const t0 = Date.now();
  let n = 0;
  const tty = process.stderr.isTTY;
  try {
    for await (const f of d.frames(o)) {
      if (!ff.stdin.write(f.png)) await new Promise((r) => ff.stdin.once("drain", r));
      n++;
      if (n % 15 === 0 || !tty) {
        const pct = Math.min(99, (100 * f.time) / f.total);
        const line = `  frame ${n}  ${clock(f.time)} / ~${clock(f.total)}  ${pct.toFixed(0)}%  ${f.scene}-${f.beat}${f.transition ? " (transition)" : ""}  ${(n / ((Date.now() - t0) / 1000)).toFixed(1)} fps`;
        if (tty) process.stderr.write(`\r${line}\x1b[K`);
        else if (n % (o.fps * 2) === 0) process.stderr.write(`${line}\n`);
      }
    }
  } finally {
    ff.stdin.end();
  }
  const code = await exited;
  if (audio) await rm(wav, { force: true });
  if (tty) process.stderr.write("\r\x1b[K");
  if (code !== 0) throw new Error(`ffmpeg failed (${code}): ${err.trim()}`);
  return { frames: n, secs: n / o.fps, audio };
}

export async function exportStills(d: Driver, dir: string, o: { size: Size; from?: string; to?: string }): Promise<string[]> {
  await mkdir(dir, { recursive: true });
  const out: string[] = [];
  for await (const s of d.stills(o)) {
    const f = join(dir, `${String(s.scene.index).padStart(2, "0")}-${s.scene.id}-${s.beat}.png`);
    await writeFile(f, s.png);
    out.push(f);
  }
  return out;
}

/** Word-wrap for a standard PDF font; throws if the text is outside its WinAnsi character set. */
function wrap(text: string, font: PDFFont, size: number, width: number): string[] {
  const lines: string[] = [];
  for (const para of text.split("\n")) {
    let line = "";
    for (const word of para.split(/\s+/).filter(Boolean)) {
      const next = line ? `${line} ${word}` : word;
      if (line && font.widthOfTextAtSize(next, size) > width) {
        lines.push(line);
        line = word;
      } else line = next;
    }
    lines.push(line);
  }
  return lines;
}

/**
 * Text the standard fonts can't encode (Hebrew, CJK…) is laid out by the browser, with its own
 * bidi and font fallback, and placed as an image.
 */
async function textImage(d: Driver, text: string, maxWidth: number, px: number, fit = false): Promise<Buffer> {
  const url = await d.page.evaluate(
    ([text, maxWidth, px, fit]) => {
      const c = document.createElement("canvas");
      const g = c.getContext("2d")!;
      const font = `${px}px -apple-system, "Segoe UI", Helvetica, Arial, sans-serif`;
      g.font = font;
      const rtl = /[֐-ࣿ]/.test(text);
      const lines: string[] = [];
      for (const para of text.split("\n")) {
        let line = "";
        for (const word of para.split(/\s+/).filter(Boolean)) {
          const next = line ? `${line} ${word}` : word;
          if (line && g.measureText(next).width > maxWidth) {
            lines.push(line);
            line = word;
          } else line = next;
        }
        lines.push(line);
      }
      const lh = Math.round(px * 1.4);
      const width = fit ? Math.min(maxWidth, Math.ceil(Math.max(...lines.map((l) => g.measureText(l).width))) + 2) : maxWidth;
      c.width = width;
      c.height = Math.max(1, lines.length * lh);
      g.font = font;
      g.direction = rtl ? "rtl" : "ltr";
      g.textAlign = rtl ? "right" : "left";
      g.fillStyle = "#222631";
      g.textBaseline = "top";
      lines.forEach((l, i) => g.fillText(l, rtl ? width : 0, i * lh + px * 0.15));
      return c.toDataURL("image/png");
    },
    [text, maxWidth, px, fit] as const,
  );
  return Buffer.from(url.slice(url.indexOf(",") + 1), "base64");
}

export async function exportPdf(d: Driver, out: string, o: { size: Size; from?: string; to?: string }): Promise<number> {
  const pdf = await PDFDocument.create();
  const info = await d.info();
  pdf.setTitle(info.title);
  pdf.setCreator("lumen-deck");
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const W = 842, H = 595, M = 36;
  const ink = rgb(0.13, 0.15, 0.19), dim = rgb(0.45, 0.48, 0.55);
  const safe = (f: PDFFont, s: string) => {
    try {
      f.encodeText(s);
      return true;
    } catch {
      return false;
    }
  };
  for await (const s of d.stills(o)) {
    const page = pdf.addPage([W, H]);
    const head = `${s.scene.index}.${s.beat}  ${s.scene.title}`;
    const tail = `beat ${s.beat}/${s.scene.beats.length}  ·  #${s.scene.id}-${s.beat}`;
    if (safe(bold, head)) page.drawText(head, { x: M, y: H - M - 12, size: 13, font: bold, color: ink });
    else {
      const img = await pdf.embedPng(await textImage(d, head, 1200, 30, true));
      page.drawImage(img, { x: M, y: H - M - 16, width: img.width / 2.4, height: img.height / 2.4 });
    }
    page.drawText(tail, { x: W - M - font.widthOfTextAtSize(tail, 10), y: H - M - 11, size: 10, font, color: dim });
    const still = await pdf.embedPng(s.png);
    const iw = W - 2 * M, ih = Math.min((iw * still.height) / still.width, H - 2 * M - 150);
    const sw = (ih * still.width) / still.height;
    const top = H - M - 24;
    page.drawImage(still, { x: M + (iw - sw) / 2, y: top - ih, width: sw, height: ih });
    const note = s.note.trim();
    if (!note) continue;
    const noteTop = top - ih - 18;
    if (safe(font, note)) {
      let size = 11;
      let lines = wrap(note, font, size, iw);
      while (lines.length * size * 1.4 > noteTop - M && size > 7) lines = wrap(note, font, --size, iw);
      lines.forEach((l, i) => page.drawText(l, { x: M, y: noteTop - size - i * size * 1.4, size, font, color: ink }));
    } else {
      const scale = 2.5;
      const img = await pdf.embedPng(await textImage(d, note, Math.round(iw * scale), Math.round(11 * scale)));
      const h = Math.min(img.height / scale, noteTop - M);
      page.drawImage(img, { x: M, y: noteTop - h, width: (h / img.height) * img.width, height: h });
    }
  }
  const bytes = await pdf.save();
  await mkdir(dirname(out), { recursive: true });
  await writeFile(out, bytes);
  return pdf.getPageCount();
}
