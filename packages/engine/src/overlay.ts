import * as THREE from "three";
import type { Overlay } from "./types";
import type { GfxImpl } from "./gfx";
import type { ViewImpl } from "./view";
import { callerSource, TRACK } from "./source";

type Item = { mesh: THREE.Object3D } | THREE.Object3D;
const obj = (i: Item): THREE.Object3D => ((i as THREE.Object3D).isObject3D ? (i as THREE.Object3D) : (i as { mesh: THREE.Object3D }).mesh);

let added = 0;

/** Make a built-in material write sRGB, as it would to the canvas, into a display-referred target. */
export function encodeOutput(mat: THREE.Material): void {
  const prev = mat.onBeforeCompile;
  mat.onBeforeCompile = (shader, renderer) => {
    prev.call(mat, shader, renderer);
    shader.fragmentShader = shader.fragmentShader.replace(
      "#include <colorspace_fragment>",
      "#include <colorspace_fragment>\ngl_FragColor = sRGBTransferOETF(gl_FragColor);",
    );
  };
  const key = mat.customProgramCacheKey.bind(mat);
  mat.customProgramCacheKey = () => `${key()}|deck-overlay-srgb`;
}

/** renderOrder first, then the order items were added (not depth: the overlay is flat). */
const byOrder = (a: THREE.RenderItem, b: THREE.RenderItem) =>
  a.renderOrder - b.renderOrder || (a.object.userData.deckOrder ?? 0) - (b.object.userData.deckOrder ?? 0) || a.id - b.id;

/**
 * Design-space layer (y down) drawn over a finished frame. Everything is treated as transparent
 * so all items sort in one list, by renderOrder and then by the order they were added; depth
 * testing is off unless an object sets `userData.depthTest = true`. Shader materials write their
 * colours as-is into the display-referred frame; three.js's built-in materials compute linear
 * colour, so the overlay encodes their output to sRGB (three only does that for the canvas).
 */
export class OverlayImpl implements Overlay {
  readonly scene = new THREE.Scene();
  /** Dev builds: told when the overlay draws, so picking knows which overlays are on screen. */
  onRender?: () => void;

  constructor(private gfx: GfxImpl, private view: ViewImpl) {
    this.scene.matrixWorldAutoUpdate = true;
  }

  add<T extends Item>(item: T, ...more: Item[]): T {
    const source = TRACK ? callerSource() : undefined;
    for (const it of [item, ...more]) {
      const o = obj(it);
      if (source) o.userData.deckSource ??= source;
      o.traverse((c) => {
        c.userData.deckOrder = ++added;
        const m = (c as THREE.Mesh).material;
        if (!m) return;
        for (const mat of Array.isArray(m) ? m : [m]) {
          if (mat.userData.deckOverlay) continue;
          mat.userData.deckOverlay = true;
          mat.side = THREE.DoubleSide;
          mat.transparent = true;
          if (!c.userData.depthTest) {
            mat.depthTest = false;
            mat.depthWrite = false;
          }
          if (!(mat as THREE.ShaderMaterial).isShaderMaterial) encodeOutput(mat);
          mat.needsUpdate = true;
        }
      });
      this.scene.add(o);
    }
    return item;
  }

  remove(...items: Item[]): void {
    for (const it of items) this.scene.remove(obj(it));
  }

  render(target: THREE.WebGLRenderTarget | null): void {
    this.onRender?.();
    const r = this.gfx.renderer;
    r.setRenderTarget(target);
    r.setTransparentSort(byOrder);
    r.render(this.scene, this.view.cam);
    r.setTransparentSort(null);
  }
}
