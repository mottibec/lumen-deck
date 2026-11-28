// A brand logo as a signed distance field: the SVG is rasterised once at init, then an exact
// Euclidean distance transform (Felzenszwalb & Huttenlocher) gives every texel its distance to the
// silhouette's edge, so shaders can grow, billow, glow or fill the logo with any material.
import * as THREE from "three";

export interface LogoSdf {
  texture: THREE.DataTexture;
  /** Logo width / height (from the SVG's viewBox). */
  aspect: number;
  /** Distance range stored either side of the edge, and the margin around the logo, in logo heights. */
  pad: number;
  w: number;
  h: number;
}

export interface LogoSdfOptions {
  /** Raster height of the logo itself in pixels (default 384). */
  size?: number;
  /** Margin and distance range in logo heights (default 0.3). */
  pad?: number;
}

/** A plain fallback when the brand has no logo: a rounded square. */
export const FALLBACK_LOGO = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect x="8" y="8" width="84" height="84" rx="24" fill="#000"/></svg>`;

/** Width / height of an SVG from its viewBox, else its width/height attributes, else 1. */
export function svgAspect(svg: string): number {
  const root = svg.match(/<svg\b[^>]*>/i)?.[0] ?? "";
  const vb = root.match(/viewBox\s*=\s*["']\s*([-\d.eE]+)[\s,]+([-\d.eE]+)[\s,]+([-\d.eE]+)[\s,]+([-\d.eE]+)/i);
  if (vb && +vb[3] > 0 && +vb[4] > 0) return +vb[3] / +vb[4];
  const w = parseFloat(root.match(/\bwidth\s*=\s*["']([\d.]+)/i)?.[1] ?? "");
  const h = parseFloat(root.match(/\bheight\s*=\s*["']([\d.]+)/i)?.[1] ?? "");
  return w > 0 && h > 0 ? w / h : 1;
}

/** Raster dimensions for a logo of `aspect` at `size` px tall with a `pad` margin (logo heights). */
export function sdfDims(aspect: number, size: number, pad: number): { w: number; h: number; logoW: number; logoH: number; margin: number } {
  const margin = Math.ceil(size * pad);
  const logoW = Math.max(1, Math.round(size * aspect));
  return { w: logoW + 2 * margin, h: size + 2 * margin, logoW, logoH: size, margin };
}

/** The SVG with explicit pixel width/height, so every browser rasterises it at that size. */
export function sizedSvg(svg: string, w: number, h: number): string {
  return svg.replace(/<svg\b[^>]*>/i, (tag) => {
    let t = tag.replace(/\s(width|height)\s*=\s*(["'])[^"']*\2/gi, "");
    if (!/viewBox/i.test(t)) t = t.replace(/<svg/i, `<svg viewBox="0 0 ${w} ${h}"`);
    if (!/xmlns=/i.test(t)) t = t.replace(/<svg/i, `<svg xmlns="http://www.w3.org/2000/svg"`);
    return t.replace(/<svg/i, `<svg width="${w}" height="${h}" preserveAspectRatio="none"`);
  });
}

const INF = 1e20;

// 1D squared distance transform of f (length n) into d, using scratch v (int) and z.
function edt1d(f: Float64Array, n: number, d: Float64Array, v: Int32Array, z: Float64Array) {
  let k = 0;
  v[0] = 0;
  z[0] = -INF;
  z[1] = INF;
  for (let q = 1; q < n; q++) {
    let s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    while (s <= z[k]) {
      k--;
      s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    }
    k++;
    v[k] = q;
    z[k] = s;
    z[k + 1] = INF;
  }
  k = 0;
  for (let q = 0; q < n; q++) {
    while (z[k + 1] < q) k++;
    const dq = q - v[k];
    d[q] = dq * dq + f[v[k]];
  }
}

/** Squared Euclidean distance (px²) from every cell to the nearest cell where `seed` is true. */
export function squaredDistance(seed: ArrayLike<boolean | number>, w: number, h: number): Float64Array {
  const n = Math.max(w, h);
  const f = new Float64Array(n), d = new Float64Array(n), z = new Float64Array(n + 1), v = new Int32Array(n);
  const grid = new Float64Array(w * h);
  for (let i = 0; i < w * h; i++) grid[i] = seed[i] ? 0 : INF;
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) f[y] = grid[y * w + x];
    edt1d(f, h, d, v, z);
    for (let y = 0; y < h; y++) grid[y * w + x] = d[y];
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) f[x] = grid[y * w + x];
    edt1d(f, w, d, v, z);
    for (let x = 0; x < w; x++) grid[y * w + x] = d[x];
  }
  return grid;
}

/** Signed distance in pixels (negative inside) from a coverage mask (0..1 per pixel). */
export function signedDistance(coverage: ArrayLike<number>, w: number, h: number): Float32Array {
  const inside = new Uint8Array(w * h), outside = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) (coverage[i] >= 0.5 ? inside : outside)[i] = 1;
  const toIn = squaredDistance(inside, w, h), toOut = squaredDistance(outside, w, h);
  const sd = new Float32Array(w * h);
  // The edge lies between pixel centres: half a pixel either side of the boundary.
  for (let i = 0; i < w * h; i++) sd[i] = inside[i] ? -(Math.sqrt(toOut[i]) - 0.5) : Math.sqrt(toIn[i]) - 0.5;
  return sd;
}

/**
 * Rasterise `svg` and build its distance field. R = 0.5 + d / (2·pad) with d in logo heights
 * (positive outside), G = coverage. Use with `LOGO_GLSL`.
 */
export async function logoSdf(svg: string | undefined, opts: LogoSdfOptions = {}): Promise<LogoSdf> {
  const src = svg && /<svg/i.test(svg) ? svg : FALLBACK_LOGO;
  const aspect = svgAspect(src);
  const pad = opts.pad ?? 0.3;
  const dims = sdfDims(aspect, opts.size ?? 384, pad);
  const { w, h } = dims;
  const data = new Uint8Array(w * h * 4);
  const texture = new THREE.DataTexture(data, w, h, THREE.RGBAFormat, THREE.UnsignedByteType);
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.generateMipmaps = true;
  texture.wrapS = texture.wrapT = THREE.ClampToEdgeWrapping;

  const img = new Image();
  img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(sizedSvg(src, dims.logoW, dims.logoH));
  await img.decode();
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const g = canvas.getContext("2d", { willReadFrequently: true })!;
  g.drawImage(img, dims.margin, dims.margin, dims.logoW, dims.logoH);
  const px = g.getImageData(0, 0, w, h).data;
  const cover = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) cover[i] = px[i * 4 + 3] / 255;
  const sd = signedDistance(cover, w, h);
  const scale = 1 / dims.logoH / (2 * pad);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const o = ((h - 1 - y) * w + x) * 4; // DataTexture rows run bottom-up
      data[o] = Math.round(255 * Math.min(1, Math.max(0, 0.5 + sd[i] * scale)));
      data[o + 1] = Math.round(255 * cover[i]);
      data[o + 2] = 0;
      data[o + 3] = 255;
    }
  texture.needsUpdate = true;
  return { texture, aspect, pad, w, h };
}

/**
 * GLSL for passes: `uniform sampler2D tLogo; uniform vec4 uLogo` (centre uv x, y; height in uv;
 * logo aspect) and `uniform float uLogoPad`. `logoP(uv)` is the point in logo heights (y up,
 * centred), `logoSd(uv)` the signed distance in logo heights (negative inside).
 */
export const LOGO_GLSL = /* glsl */ `
uniform sampler2D tLogo;
uniform vec4 uLogo;
uniform float uLogoPad;
vec2 logoP(vec2 uv) { return (uv - uLogo.xy) * vec2(uRes.x / uRes.y, 1.) / uLogo.z; }
float logoSdP(vec2 p) {
  vec2 ext = vec2(uLogo.w, 1.) * .5 + uLogoPad;
  vec2 t = p / (2. * ext) + .5;
  float d = (texture(tLogo, clamp(t, 0., 1.)).r - .5) * 2. * uLogoPad;
  return d + length(max(abs(p) - ext, 0.));
}
float logoSd(vec2 uv) { return logoSdP(logoP(uv)); }
`;

/** Uniforms for `LOGO_GLSL`; set `uLogo.value` x, y (centre uv) and z (height uv) per frame. */
export function logoUniforms(sdf?: LogoSdf): { tLogo: THREE.IUniform; uLogo: THREE.IUniform<THREE.Vector4>; uLogoPad: THREE.IUniform } {
  return {
    tLogo: { value: sdf?.texture ?? null },
    uLogo: { value: new THREE.Vector4(0.5, 0.5, 0.3, sdf?.aspect ?? 1) },
    uLogoPad: { value: sdf?.pad ?? 0.3 },
  };
}

/** Point the uniforms at a built field. */
export function bindLogo(u: ReturnType<typeof logoUniforms>, sdf: LogoSdf): void {
  u.tLogo.value = sdf.texture;
  u.uLogo.value.w = sdf.aspect;
  u.uLogoPad.value = sdf.pad;
}
