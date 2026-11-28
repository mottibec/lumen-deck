// Dev-only picking for the studio: the overlay items on screen with their design-space boxes.
import * as THREE from "three";
import type { PickItem, SourceLoc } from "./types";
import type { TextBlockImpl } from "./text";

type Box = { x: number; y: number; w: number; h: number };

const v = new THREE.Vector3();

function bounds(points: [number, number][], m: THREE.Matrix4): Box {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of points) {
    v.set(x, y, 0).applyMatrix4(m);
    x0 = Math.min(x0, v.x); x1 = Math.max(x1, v.x);
    y0 = Math.min(y0, v.y); y1 = Math.max(y1, v.y);
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

const corners = (b: Box): [number, number][] => [[b.x, b.y], [b.x + b.w, b.y], [b.x + b.w, b.y + b.h], [b.x, b.y + b.h]];

function shown(o: THREE.Object3D): boolean {
  for (let p: THREE.Object3D | null = o; p; p = p.parent) if (!p.visible) return false;
  const m = (o as THREE.Mesh).material;
  for (const mat of Array.isArray(m) ? m : m ? [m] : []) {
    const u = (mat as THREE.ShaderMaterial).uniforms;
    const a = u?.uAlpha?.value ?? u?.uOpacity?.value;
    if (mat.opacity === 0 || a === 0) return false;
  }
  return true;
}

function sourceOf(o: THREE.Object3D): SourceLoc | undefined {
  for (let p: THREE.Object3D | null = o; p; p = p.parent) if (p.userData.deckSource) return p.userData.deckSource;
  return undefined;
}

function meshLabel(m: THREE.Mesh): string {
  const mat = Array.isArray(m.material) ? m.material[0] : m.material;
  return m.name || mat?.name || m.geometry.type.replace(/(Buffer)?Geometry$/, "") || "mesh";
}

/** Visible overlay items of one overlay scene, topmost first (renderOrder, then order added). */
export function overlayItems(root: THREE.Object3D, scene: string): PickItem[] {
  root.updateMatrixWorld();
  const out: { item: PickItem; order: number; added: number }[] = [];
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh || !shown(mesh)) return;
    const text = mesh.userData.deckText as TextBlockImpl | undefined;
    let item: PickItem;
    if (text) {
      if (!text.showing) return;
      const label = text.text.replace(/\s+/g, " ").trim();
      item = { kind: "text", label, text: label, box: bounds(corners(text.box), mesh.matrixWorld), source: text.source ?? sourceOf(mesh), scene };
    } else {
      const g = mesh.geometry;
      if (!g.boundingBox) g.computeBoundingBox();
      const bb = g.boundingBox!;
      item = { kind: "mesh", label: meshLabel(mesh), box: bounds(corners({ x: bb.min.x, y: bb.min.y, w: bb.max.x - bb.min.x, h: bb.max.y - bb.min.y }), mesh.matrixWorld), source: sourceOf(mesh), scene };
    }
    if (item.box!.w > 0 && item.box!.h > 0) out.push({ item, order: mesh.renderOrder, added: mesh.userData.deckOrder ?? 0 });
  });
  return out.sort((a, b) => b.order - a.order || b.added - a.added).map((x) => x.item);
}

export const contains = (b: Box | undefined, x: number, y: number) => !!b && x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h;
export const intersects = (b: Box | undefined, r: Box) => !!b && b.x <= r.x + r.w && b.x + b.w >= r.x && b.y <= r.y + r.h && b.y + b.h >= r.y;
