import * as THREE from "three";
import type { Gfx, Pass, PostOptions, TargetOptions } from "./types";
import { createPost, type PostChain } from "./post";

export const PASS_VERT = /* glsl */ `precision highp float;
in vec3 position;
out vec2 vUv;
void main() { vUv = position.xy * .5 + .5; gl_Position = vec4(position.xy, 0., 1.); }`;

/** Prepended to every pass. `#line 1` makes compile errors point at the caller's own lines. */
export function passHeader(name?: string): string {
  return `precision highp float;
precision highp int;
precision highp sampler2D;
in vec2 vUv;
out vec4 o;
uniform vec2 uRes;
uniform float uTime;
${name ? `// deck:file ${name}\n` : ""}#line 1
`;
}

interface Followed {
  rt: THREE.WebGLRenderTarget;
  scale: number;
}

export class GfxImpl implements Gfx {
  readonly renderer: THREE.WebGLRenderer;
  readonly gl: WebGL2RenderingContext;
  W = 1;
  H = 1;
  aspect = 1;
  q = 1;
  /** Fed to every pass as uTime: the clock of the scene or transition being drawn (see Deck). */
  time = 0;
  /** The canvas drawing buffer (device pixels); W×H is this times quality. */
  readonly canvasSize = new THREE.Vector2(1, 1);
  private followed = new Map<THREE.WebGLRenderTarget, Followed>();
  private quad: THREE.Mesh;
  private cam = new THREE.Camera();
  private copyPass: Pass;
  private postChain: PostChain | null = null;
  private clearColor = new THREE.Color();

  constructor(canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: false,
      alpha: false,
      depth: false,
      stencil: false,
      powerPreference: "high-performance",
      preserveDrawingBuffer: false,
    });
    this.renderer.autoClear = false;
    this.renderer.toneMapping = THREE.NoToneMapping;
    this.gl = this.renderer.getContext() as WebGL2RenderingContext;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
    this.quad = new THREE.Mesh(geo);
    this.quad.frustumCulled = false;
    this.quad.matrixAutoUpdate = false;
    this.quad.matrixWorldAutoUpdate = false;
    this.copyPass = this.pass(`uniform sampler2D tSrc;\nvoid main() { o = texture(tSrc, vUv); }`, { tSrc: null }, { name: "engine/copy" });
  }

  /**
   * Sizes are CSS pixels. The canvas always runs at `dpr`; quality `q` scales only the render
   * targets (the final pass upsamples), because resizing a canvas's drawing buffer stalls the
   * main thread for tens of milliseconds.
   */
  resize(cssW: number, cssH: number, dpr: number, q: number): void {
    const r = this.renderer;
    const w = Math.max(1, cssW), h = Math.max(1, cssH);
    const size = r.getSize(new THREE.Vector2());
    if (r.getPixelRatio() !== dpr || size.x !== w || size.y !== h) {
      r.setPixelRatio(dpr);
      r.setSize(w, h, false);
    }
    r.getDrawingBufferSize(this.canvasSize);
    this.W = this.dim(this.canvasSize.x, q);
    this.H = this.dim(this.canvasSize.y, q);
    this.aspect = this.W / this.H;
    this.q = q;
    for (const { rt, scale } of this.followed.values()) {
      const tw = this.dim(this.W, scale), th = this.dim(this.H, scale);
      if (rt.width === tw && rt.height === th) continue;
      rt.setSize(tw, th);
      // Reallocate now: lazily it lands on the first frame that uses the target (a transition into
      // a scene that has not drawn since), and multisampled targets are slow to allocate.
      r.initRenderTarget(rt);
    }
  }

  private dim(n: number, s: number) {
    return Math.max(1, Math.round(n * s));
  }

  target(opts: TargetOptions = {}): THREE.WebGLRenderTarget {
    const fixed = opts.w !== undefined && opts.h !== undefined;
    const scale = opts.scale ?? 1;
    const filter = opts.filter ?? THREE.LinearFilter;
    const rt = new THREE.WebGLRenderTarget(fixed ? opts.w! : this.dim(this.W, scale), fixed ? opts.h! : this.dim(this.H, scale), {
      type: opts.type ?? THREE.HalfFloatType,
      format: THREE.RGBAFormat,
      depthBuffer: opts.depth ?? false,
      stencilBuffer: false,
      samples: opts.samples ?? 0,
      magFilter: filter,
      minFilter: opts.mips ? THREE.LinearMipmapLinearFilter : filter,
      generateMipmaps: opts.mips ?? false,
      wrapS: opts.wrap ?? THREE.ClampToEdgeWrapping,
      wrapT: opts.wrap ?? THREE.ClampToEdgeWrapping,
    });
    if (!fixed) this.followed.set(rt, { rt, scale });
    return rt;
  }

  free(rt: THREE.WebGLRenderTarget): void {
    this.followed.delete(rt);
    rt.dispose();
  }

  pass(fragment: string, uniforms: Record<string, unknown> = {}, opts: { blending?: THREE.Blending; defines?: Record<string, string | number>; name?: string } = {}): Pass {
    const u: Record<string, THREE.IUniform> = { uRes: { value: new THREE.Vector2(1, 1) }, uTime: { value: 0 } };
    for (const [k, v] of Object.entries(uniforms)) u[k] = v !== null && typeof v === "object" && "value" in v ? (v as THREE.IUniform) : { value: v };
    const blending = opts.blending ?? THREE.NoBlending;
    const material = new THREE.RawShaderMaterial({
      name: opts.name ?? "pass",
      glslVersion: THREE.GLSL3,
      vertexShader: PASS_VERT,
      fragmentShader: passHeader(opts.name) + fragment,
      uniforms: u,
      defines: opts.defines ?? {},
      blending,
      transparent: blending !== THREE.NoBlending,
      depthTest: false,
      depthWrite: false,
    });
    const res = u.uRes.value as THREE.Vector2;
    return {
      u,
      render: (target, clear = false) => {
        if (target) res.set(target.width, target.height);
        else res.copy(this.canvasSize);
        u.uTime.value = this.time;
        this.quad.material = material;
        this.renderer.setRenderTarget(target);
        if (clear) this.renderer.clear(true, false, false);
        this.renderer.render(this.quad, this.cam);
      },
      dispose: () => material.dispose(),
    };
  }

  draw(scene: THREE.Object3D, camera: THREE.Camera, target: THREE.WebGLRenderTarget | null, opts: { clear?: boolean; color?: THREE.ColorRepresentation; alpha?: number } = {}): void {
    const r = this.renderer;
    r.setRenderTarget(target);
    if (opts.clear ?? true) {
      r.setClearColor(this.clearColor.set(opts.color ?? 0x000000), opts.alpha ?? 1);
      r.clear(true, true, true);
    }
    r.render(scene, camera);
  }

  copy(src: THREE.WebGLRenderTarget | THREE.Texture, dst: THREE.WebGLRenderTarget | null): void {
    this.copyPass.u.tSrc.value = (src as THREE.WebGLRenderTarget).isRenderTarget ? (src as THREE.WebGLRenderTarget).texture : src;
    this.copyPass.render(dst);
  }

  post(src: THREE.WebGLRenderTarget, out: THREE.WebGLRenderTarget, opts: PostOptions = {}): void {
    (this.postChain ??= createPost(this)).render(src, out, opts);
  }

  /** Render every material in `scene` once so first use does not hitch. */
  warm(scene: THREE.Object3D, camera: THREE.Camera): void {
    this.renderer.compile(scene, camera);
  }
}
