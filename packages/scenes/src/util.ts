import * as THREE from "three";
import type { Beat, Ctx, Frame, Scene, SfxName, View } from "@lumen-deck/engine";

/** Options every scene factory takes. */
export interface SceneOptions {
  id?: string;
  title?: string;
  enterWith?: Scene["enterWith"];
  /** Override beat timing (same count as the scene's defaults). */
  beats?: Beat[];
  /** Presenter notes, one per beat. */
  notes?: string[];
}

export interface Palette {
  accent: string;
  accent2: string;
  ink: string;
  paper: string;
}

/** Brand colours with fallbacks, overridable per scene. */
export function palette(ctx: Ctx, over: Partial<Palette> = {}): Palette {
  const c = ctx.brand.colors ?? {};
  return {
    accent: over.accent ?? c.accent ?? "#7aa2ff",
    accent2: over.accent2 ?? c.accent2 ?? "#ff8a5c",
    ink: over.ink ?? c.ink ?? "#f2f4f8",
    paper: over.paper ?? c.paper ?? "#05060a",
  };
}

const tmp = new THREE.Color();

/** sRGB hex → linear RGB, for HDR shaders. */
export function linear(hex: string, out = new THREE.Vector3()): THREE.Vector3 {
  tmp.set(hex);
  return out.set(tmp.r, tmp.g, tmp.b);
}

/** sRGB hex → display RGB (0..1), for overlay shaders writing the display-referred frame. */
export function display(hex: string, out = new THREE.Vector3()): THREE.Vector3 {
  tmp.set(hex);
  const c = tmp.getRGB({ r: 0, g: 0, b: 0 }, THREE.SRGBColorSpace);
  return out.set(c.r, c.g, c.b);
}

export const isPortrait = (view: View): boolean => view.aspect < 1;

/** Design point → frame uv (y up). Writes into `out`. */
export function toUv(view: View, x: number, y: number, out: [number, number]): [number, number] {
  out[0] = (x - view.x0) / (view.x1 - view.x0);
  out[1] = 1 - (y - view.y0) / (view.y1 - view.y0);
  return out;
}

/** Design units → uv height. */
export const uvHeight = (view: View, h: number): number => h / (view.y1 - view.y0);

/**
 * One-shot sounds keyed by name: each plays once when its condition turns true while moving
 * forward in real time, and re-arms when the condition turns false (going back replays it).
 */
export class Cues {
  private fired = new Set<string>();
  constructor(private ctx: Ctx) {}
  reset(): void {
    this.fired.clear();
  }
  at(f: Frame, key: string, when: boolean, name: SfxName, opts?: { gain?: number; pitch?: number; pan?: number }): void {
    if (!when) {
      this.fired.delete(key);
      return;
    }
    if (this.fired.has(key)) return;
    this.fired.add(key);
    if (f.dir > 0 && f.live) this.ctx.sfx(name, opts);
  }
}

/** Merge a scene's default beats/notes with the caller's overrides. */
export function beatsOf(defaults: Beat[], opts: SceneOptions): Beat[] {
  return opts.beats && opts.beats.length === defaults.length ? opts.beats : defaults;
}

/** A RawShaderMaterial for overlay meshes (design space, premultiplied alpha out). */
export function overlayMaterial(fragment: string, uniforms: Record<string, THREE.IUniform>, opts: { additive?: boolean; vertex?: string } = {}): THREE.RawShaderMaterial {
  return new THREE.RawShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: opts.vertex ?? OVERLAY_VERT,
    fragmentShader: `precision highp float;\n${fragment}`,
    uniforms,
    transparent: true,
    premultipliedAlpha: true,
    blending: opts.additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    depthTest: false,
    depthWrite: false,
  });
}

export const OVERLAY_VERT = /* glsl */ `precision highp float;
in vec3 position;
in vec2 uv;
uniform mat4 modelViewMatrix, projectionMatrix;
out vec2 vUv;
void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }`;

/** Rounded-rectangle shape centred on the origin (for extrusions and screens). */
export function roundedRectShape(w: number, h: number, r: number): THREE.Shape {
  const s = new THREE.Shape(), x = -w / 2, y = -h / 2;
  s.moveTo(x + r, y);
  s.lineTo(x + w - r, y);
  s.absarc(x + w - r, y + r, r, -Math.PI / 2, 0, false);
  s.lineTo(x + w, y + h - r);
  s.absarc(x + w - r, y + h - r, r, 0, Math.PI / 2, false);
  s.lineTo(x + r, y + h);
  s.absarc(x + r, y + h - r, r, Math.PI / 2, Math.PI, false);
  s.lineTo(x, y + r);
  s.absarc(x + r, y + r, r, Math.PI, Math.PI * 1.5, false);
  return s;
}

/** Vertical field of view (degrees) that keeps a 16:9 framing's width on narrower screens. */
export function fitFov(fov16x9: number, aspect: number, max = 80): number {
  const t = Math.tan((fov16x9 * Math.PI) / 360) * (16 / 9) / Math.min(aspect, 16 / 9);
  return Math.min(max, (2 * Math.atan(t) * 180) / Math.PI);
}
