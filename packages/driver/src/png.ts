import { PNG } from "pngjs";

export interface Image {
  width: number;
  height: number;
  /** RGBA, 8 bits per channel. */
  data: Uint8Array;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface DiffResult {
  width: number;
  height: number;
  rect: Rect;
  /** Mean absolute RGB channel difference, 0..255. */
  mean: number;
  /** Largest single-channel difference, 0..255. */
  max: number;
  /** Fraction of pixels with any channel differing by more than `threshold`. */
  changed: number;
  threshold: number;
}

export const decodePng = (buf: Uint8Array): Image => {
  const p = PNG.sync.read(Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength));
  return { width: p.width, height: p.height, data: p.data };
};

export function encodePng(img: Image): Buffer {
  const p = new PNG({ width: img.width, height: img.height });
  p.data = Buffer.from(img.data.buffer, img.data.byteOffset, img.data.byteLength);
  return PNG.sync.write(p);
}

export function parseRect(s: string): Rect {
  const v = s.split(/[,\s]+/).map(Number);
  if (v.length !== 4 || v.some((n) => !Number.isFinite(n))) throw new Error(`bad rect "${s}": use x,y,w,h`);
  return { x: v[0], y: v[1], w: v[2], h: v[3] };
}

/** Compare two images (PNG buffers or decoded) over `rect` (clipped to the image). Alpha is ignored. */
export function diff(a: Uint8Array | Image, b: Uint8Array | Image, rect?: Rect, threshold = 8): DiffResult {
  const A = a instanceof Uint8Array ? decodePng(a) : a;
  const B = b instanceof Uint8Array ? decodePng(b) : b;
  if (A.width !== B.width || A.height !== B.height) throw new Error(`sizes differ: ${A.width}x${A.height} vs ${B.width}x${B.height}`);
  const x0 = Math.max(0, Math.floor(rect?.x ?? 0)), y0 = Math.max(0, Math.floor(rect?.y ?? 0));
  const x1 = Math.min(A.width, x0 + Math.floor(rect?.w ?? A.width)), y1 = Math.min(A.height, y0 + Math.floor(rect?.h ?? A.height));
  if (x1 <= x0 || y1 <= y0) throw new Error("rect is outside the image");
  let sum = 0, max = 0, changed = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const i = (y * A.width + x) * 4;
      let px = 0;
      for (let c = 0; c < 3; c++) {
        const d = Math.abs(A.data[i + c] - B.data[i + c]);
        sum += d;
        if (d > px) px = d;
      }
      if (px > max) max = px;
      if (px > threshold) changed++;
    }
  }
  const n = (x1 - x0) * (y1 - y0);
  return { width: A.width, height: A.height, rect: { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }, mean: sum / (n * 3), max, changed: changed / n, threshold };
}

/** Mean and spread of luminance: a blank (single-colour) frame has a spread near 0. */
export function lumaStats(png: Uint8Array | Image): { mean: number; std: number } {
  const I = png instanceof Uint8Array ? decodePng(png) : png;
  let s = 0, s2 = 0;
  const n = I.width * I.height;
  for (let i = 0; i < n * 4; i += 4) {
    const l = 0.2126 * I.data[i] + 0.7152 * I.data[i + 1] + 0.0722 * I.data[i + 2];
    s += l;
    s2 += l * l;
  }
  const mean = s / n;
  return { mean, std: Math.sqrt(Math.max(0, s2 / n - mean * mean)) };
}
