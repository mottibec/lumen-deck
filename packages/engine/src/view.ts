import * as THREE from "three";
import type { View } from "./types";
import { fitDesign } from "./fit";

export class ViewImpl implements View {
  x0 = 0;
  y0 = 0;
  x1: number;
  y1: number;
  aspect: number;
  ppu = 1;
  /** CSS pixels per design unit. */
  scale = 1;
  // top < bottom gives y down. That mirrors triangle winding, so overlay materials are double-sided.
  readonly cam: THREE.OrthographicCamera;
  private clip: [number, number] = [0, 0];
  private design: [number, number] = [0, 0];

  constructor(readonly w: number, readonly h: number) {
    this.x1 = w;
    this.y1 = h;
    this.aspect = w / h;
    this.cam = new THREE.OrthographicCamera(0, w, 0, h, -1000, 1000);
  }

  update(cssW: number, cssH: number, dpr: number): void {
    const f = fitDesign(this.w, this.h, cssW, cssH);
    this.x0 = f.x0;
    this.y0 = f.y0;
    this.x1 = f.x1;
    this.y1 = f.y1;
    this.aspect = f.aspect;
    this.scale = f.scale;
    this.ppu = f.scale * dpr;
    const c = this.cam;
    c.left = f.x0;
    c.right = f.x1;
    c.top = f.y0;
    c.bottom = f.y1;
    c.updateProjectionMatrix();
  }

  /** Returns a reused tuple: copy it if you keep it. */
  toClip(x: number, y: number): [number, number] {
    this.clip[0] = ((x - this.x0) / (this.x1 - this.x0)) * 2 - 1;
    this.clip[1] = 1 - ((y - this.y0) / (this.y1 - this.y0)) * 2;
    return this.clip;
  }

  /** Returns a reused tuple: copy it if you keep it. */
  fromClip(cx: number, cy: number): [number, number] {
    this.design[0] = this.x0 + ((cx + 1) / 2) * (this.x1 - this.x0);
    this.design[1] = this.y0 + ((1 - cy) / 2) * (this.y1 - this.y0);
    return this.design;
  }
}
