export interface Fit {
  x0: number; y0: number; x1: number; y1: number;
  /** CSS pixels per design unit. */
  scale: number;
  aspect: number;
}

/** Contain-fit a w×h design space into a cw×ch canvas; the visible rect extends on the long side. */
export function fitDesign(w: number, h: number, cw: number, ch: number): Fit {
  cw = Math.max(1, cw);
  ch = Math.max(1, ch);
  const scale = Math.min(cw / w, ch / h);
  const vw = cw / scale, vh = ch / scale;
  const x0 = (w - vw) / 2, y0 = (h - vh) / 2;
  return { x0, y0, x1: x0 + vw, y1: y0 + vh, scale, aspect: cw / ch };
}
