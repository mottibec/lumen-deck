// The engine's contract with scenes, transitions and tools. Everything a scene can rely on is
// here; anything not here is an implementation detail. Scenes are pure functions of time: given
// the beat and the seconds into it, every value on screen is determined, so any moment can be
// reached by seeking, rendered by the studio, and exported frame by frame.
import type * as THREE from "three";

// ---------------------------------------------------------------- deck

export interface DeckConfig {
  title: string;
  scenes: Scene[];
  /** Transitions by name, in addition to the built-ins (fade, dissolve, wipe, zoom, match). */
  transitions?: Record<string, Transition>;
  /** Design space the overlay is laid out in (default 1920×1080). */
  design?: { w: number; h: number };
  /** Font roles → faces. Defaults: Inter (latin), Heebo (Hebrew/RTL), JetBrains Mono. */
  fonts?: Partial<Record<FontRole, FontFace[]>>;
  /** Brand values scenes can read (`ctx.brand`): colours, logo SVG, names. */
  brand?: Brand;
  /** Background colour between scenes and while loading. */
  background?: string;
  /** "click" (default): a start screen unlocks audio. "auto": start at once, muted until input. */
  start?: "click" | "auto";
}

export interface Brand {
  name?: string;
  /** Hex colours. `accent` is the main brand colour. */
  colors?: { accent?: string; accent2?: string; ink?: string; paper?: string; [k: string]: string | undefined };
  /** Logo as SVG markup (single colour shapes work best for SDF effects). */
  logoSvg?: string;
  [k: string]: unknown;
}

export type FontRole = "display" | "text" | "mono";
export type FontWeight = 300 | 400 | 500 | 600 | 700 | 800;
export interface FontFace {
  family: string;
  /** URL or data URL of a woff2 file. */
  src: string;
  weight?: FontWeight;
  style?: "normal" | "italic";
  /** Unicode range, e.g. Hebrew "U+0590-05FF". */
  unicodeRange?: string;
}

/** What a deck can do, as the Studio Protocol reports it (see docs/protocol.md). */
export interface DeckCapabilities {
  seek: "exact" | "slide" | "none";
  step: boolean;
  transitions: boolean;
  tweaks: boolean;
  pick: boolean;
  notes: boolean;
  export: "frame-exact" | "realtime" | "none";
  quality: boolean;
  capture?: "canvas" | "page";
}

/** The running deck, as tools see it on `window.deck`: Studio Protocol version 1. */
export interface DeckHandle {
  readonly protocol: 1;
  readonly capabilities: DeckCapabilities;
  readonly adapter?: string;
  readonly config: DeckConfig;
  /** Index of the current scene and its runner state. */
  readonly scene: number;
  readonly beat: number;
  /** True once fonts, assets and shaders are ready (also `window.ready`). */
  readonly ready: boolean;
  next(): void;
  prev(): void;
  /** Jump to scene (index or id) and beat (0-based), optionally `t` seconds into it. */
  go(scene: number | string, beat?: number, t?: number): void;
  /** Stop the clock; `step(dt)` then advances it deterministically (used by export). */
  pause(): void;
  play(): void;
  /**
   * Paused: advance `dt` seconds and render. With `autoplay`, beats advance once delay + dur +
   * hold have passed and the last beat runs its transition into the next scene, exactly as a
   * presentation autoplays; frames count as live, so scene sounds fire (they are recorded, not
   * played, see `renderAudio`). This is the timing export follows: read `position` after it.
   */
  step(dt: number, opts?: StepOptions): void;
  /** Where the timeline is now. */
  readonly position: Position;
  /** The transition into `scene` (index or id), built-ins and overrides resolved. */
  transitionOf(scene: number | string): TransitionSpec | null;
  /** Current render-quality factor (0.25..1). */
  readonly quality: number;
  /** The display refresh measured at boot and while running (Hz): default perf budgets to it. */
  readonly refreshHz: number;
  /**
   * The deck's sound from `from` to the end of `to` (inclusive, after its hold), as an autoplayed
   * export at `fps` would play it: steps the range without rendering, records every sfx and
   * ambience change at its deck time, then renders them offline. Restores the position after.
   */
  renderAudio(opts?: RenderAudioOptions): Promise<RenderedAudio>;
  /** Render the transition from scene `to - 1` into `to` at progress p (0..1), paused. */
  showTransition(to: number | string, p: number): void;
  setQuality(q: number | "auto"): void;
  /** Frame-time samples (ms) since the last call. */
  takeFrameTimes(): number[];
  readonly canvas: HTMLCanvasElement;
  /** The design space as currently fitted to the canvas (convert pointer positions with it). */
  readonly view: View;
  /**
   * Dev builds only (empty in production): what is drawn at design point (x, y), topmost first.
   * Overlay text blocks and meshes of the scene(s) on screen, then 3D items from
   * `SceneInstance.pick`. Design units, y down, as `frame.view` (not canvas pixels).
   */
  pick(x: number, y: number): PickItem[];
  /** Dev builds only: items whose box intersects the design-space rect. */
  pickRect(x: number, y: number, w: number, h: number): PickItem[];
  /** Values registered with `ctx.tweak`, for the studio's sliders. `set` takes effect next frame. */
  readonly tweaks: { list(): Tweak[]; set(name: string, value: number): void };
  on(event: "beat" | "scene" | "ready" | "error", fn: (info: unknown) => void): () => void;
}

export interface StepOptions {
  autoplay?: boolean;
}

export interface TransitionSpec {
  name: string;
  /** Seconds. Going back plays it at 0.6× this. */
  dur: number;
  linked: boolean;
}

export interface Position {
  /** The scene on screen (the outgoing one during a transition) and its 0-based beat. */
  scene: number;
  beat: number;
  /** Seconds into the beat after its delay (0 during the delay); keeps counting through the hold. */
  t: number;
  /** The beat's motion has finished (progress 1). */
  beatOver: boolean;
  /** Autoplay advances on the next `step(dt, { autoplay: true })`: the beat's hold has passed. */
  due: boolean;
  /** `from` → `to` scene indices; `p` is linear time progress 0..1 (also when going back). */
  transition: null | ({ from: number; to: number; p: number } & TransitionSpec);
}

export interface RenderAudioOptions {
  /** Start (0-based scene index or id, 0-based beat). Default the first beat. */
  from?: { scene: number | string; beat?: number };
  /** Inclusive end; a missing beat means the scene's last. Default the deck's last beat. */
  to?: { scene: number | string; beat?: number };
  /** Default 48000. */
  sampleRate?: number;
  /** Step rate of the timing pass; match the video's fps so both end on the same frame. Default 60. */
  fps?: number;
}

export interface RenderedAudio {
  sampleRate: number;
  /** Seconds: the number of frames an export at `fps` produces, divided by fps. */
  duration: number;
  /** Planar samples, one array per channel (stereo). */
  channels: Float32Array[];
}

/** Where something was created: the dev server's module path and its served (generated) line. */
export interface SourceLoc {
  /** e.g. "/src/scenes/intro.ts" or "/@fs/abs/path.ts". */
  file: string;
  line: number;
  col: number;
}

/** A thing on screen, from `deck.pick` / `deck.pickRect`. */
export interface PickItem {
  kind: "text" | "mesh" | "3d";
  /** Short human label: the text itself, a mesh or material name, a 3D object name. */
  label: string;
  /** Screen box, design units. Absent when a 3D pick doesn't give one. */
  box?: { x: number; y: number; w: number; h: number };
  /** The `ctx.text()` / `overlay.add()` call site (dev builds); for 3D, what the scene returns. */
  source?: SourceLoc;
  scene: string;
  text?: string;
  data?: Record<string, unknown>;
}

/** What a scene reports for a design point in its 3D content (see `SceneInstance.pick`). */
export interface ScenePick {
  label: string;
  box?: { x: number; y: number; w: number; h: number };
  source?: SourceLoc;
  data?: Record<string, unknown>;
}

export interface Tweak {
  name: string;
  value: number;
  default: number;
  min: number;
  max: number;
  step: number;
}

// ---------------------------------------------------------------- scenes

export interface Beat {
  /** Seconds the beat's progress takes to go 0 → 1. */
  dur: number;
  /** Seconds after the beat starts before its progress begins. */
  delay?: number;
  /** Autoplay: seconds to linger after the beat completes (default 3). */
  hold?: number;
}

export interface Scene {
  id: string;
  title: string;
  /** Transition into this scene (name), with optional duration override. */
  enterWith?: string | { name: string; dur?: number };
  beats: Beat[];
  /** Presenter notes, one per beat. */
  notes?: string[];
  create(ctx: Ctx): SceneInstance;
}

export interface SceneInstance {
  /** Preload and compile; awaited before the deck reports ready. */
  init?(): Promise<void> | void;
  /** (Re)entered or jumped to. Reset one-shot state here. */
  enter?(frame: Frame): void;
  exit?(frame: Frame): void;
  resize?(): void;
  /** Advance all animation state from `frame`. No allocation. */
  update(frame: Frame): void;
  /** Render linear HDR → ctx.gfx.post → overlay, ending in `out`. */
  render(out: THREE.WebGLRenderTarget, frame: Frame): void;
  /** Pointer in design units. Return true from "down" to keep the click from advancing. */
  pointer?(kind: "down" | "move" | "up", x: number, y: number, frame: Frame): boolean | void;
  /** Match cuts, outgoing side: centre (uv, y up) and height (uv) of the object to carry over. */
  focus?(): [number, number];
  focusSize?(): number;
  /**
   * Match cuts, incoming side: take the outgoing frame `src`, centre `c` and height `h` (uv) of
   * its focus object, and set this scene up so the same object sits in the same place and size.
   * Returns the half-size and corner radius (uv heights) of the region to keep during the
   * dissolve.
   */
  adoptFocus?(src: THREE.Texture, c: [number, number], h: number): { half: number; radius: number };
  dispose?(): void;
  /**
   * Optional, for the studio's select mode: what the scene's 3D content shows at design point
   * (x, y), nearest first (typically a raycast; `ctx.rectOf` gives a box). Overlay items are
   * found by the engine itself. Called only in dev, never per frame.
   */
  pick?(x: number, y: number, frame: Frame): ScenePick[];
}

export type Ease = (x: number) => number;

/** Per-scene state passed to update/render. Times are seconds. */
export interface Frame {
  /**
   * Seconds since the scene was entered. A jump `go(scene, beat, t)` sets it to the earlier beats'
   * delay + dur plus this beat's delay + t, whatever played before, so it is deterministic; it
   * also drives `uTime` in passes and post grain while the scene renders.
   */
  t: number;
  dt: number;
  /** Current beat (0-based) and the number of beats. */
  beat: number;
  n: number;
  /** Progress of each beat, 0..1. Reached beats advance; later beats rewind. */
  p: number[];
  /** Eased 0..1 over seconds [t0, t1] of `beat` (default ease: inOutCubic). */
  k(beat: number, t0: number, t1: number, ease?: Ease): number;
  /** Seconds into `beat` (p × dur), 0 before it starts. */
  at(beat: number): number;
  /** Incoming transition progress 0..1 (1 when not transitioning). */
  enter: number;
  /** Outgoing transition progress 0..1 (0 when not transitioning). */
  exit: number;
  /** +1 after advancing, −1 after going back. Play sounds only when dir > 0 && live. */
  dir: number;
  /**
   * True when time flows forward continuously: real-time playback, or an autoplay step pass
   * (`step(dt, { autoplay: true })`). False for seeks, `step(dt)` and the frame after a jump.
   */
  live: boolean;
  /** Render-quality factor 0.5..1, lowered automatically when frames are slow. */
  q: number;
  view: View;
  pointer: { x: number; y: number; down: boolean };
}

/** The design space, fitted (contain) to the canvas. Overlay units are design units, y down. */
export interface View {
  /** Visible rect in design units; wider/taller canvases extend past 0..w / 0..h. */
  x0: number; y0: number; x1: number; y1: number;
  /** Design size (default 1920×1080). */
  w: number; h: number;
  /** Canvas aspect (width / height); < 1 is portrait. */
  aspect: number;
  /** Device pixels per design unit. */
  ppu: number;
  /** Orthographic camera over the visible rect (y down). */
  cam: THREE.OrthographicCamera;
  toClip(x: number, y: number): [number, number];
  fromClip(cx: number, cy: number): [number, number];
}

// ---------------------------------------------------------------- context

export interface Ctx {
  THREE: typeof THREE;
  gfx: Gfx;
  view: View;
  brand: Brand;
  /** True inside the studio's headless renderer / export. */
  headless: boolean;
  text(text: string | TextRun[], opts?: TextOptions): TextBlock;
  overlay(): Overlay;
  sfx(name: SfxName, opts?: { gain?: number; pitch?: number; pan?: number; at?: number }): void;
  /** Continuous sound beds: 0..1. */
  ambience(name: AmbienceName, level: number): void;
  /** Resolve an asset URL (works inlined in the single-file build). */
  asset(url: string): string;
  /** A live-tunable value: a slider in the studio, the default in a build. Read `.value`. */
  tweak(name: string, value: number, min?: number, max?: number, step?: number): { value: number };
  /** Screen rect (design units) of 3D points seen through `camera`. */
  rectOf(points: THREE.Vector3[], camera: THREE.Camera): { x: number; y: number; w: number; h: number };
}

export interface TargetOptions {
  /** Fraction of the drawing buffer; follows resizes. Ignored when w/h are set. */
  scale?: number;
  w?: number;
  h?: number;
  samples?: number;
  depth?: boolean;
  /** Default HalfFloatType (linear HDR). */
  type?: THREE.TextureDataType;
  filter?: THREE.MagnificationTextureFilter;
  wrap?: THREE.Wrapping;
  mips?: boolean;
}

export interface Pass {
  u: Record<string, THREE.IUniform>;
  render(target: THREE.WebGLRenderTarget | null, clear?: boolean): void;
  dispose(): void;
}

export interface PostOptions {
  exposure?: number;
  bloom?: number;
  threshold?: number;
  radius?: number;
  tone?: "agx" | "aces" | "none";
  contrast?: number;
  saturation?: number;
  vignette?: number;
  grain?: number;
  /** Chromatic aberration. */
  ca?: number;
  lift?: [number, number, number];
  gain?: [number, number, number];
  /** Fade to `fadeColor` (0..1). */
  fade?: number;
  fadeColor?: [number, number, number];
  /** Seeds the grain; default the scene clock (`frame.t`), so a moment's grain is reproducible. */
  time?: number;
}

export interface Gfx {
  renderer: THREE.WebGLRenderer;
  gl: WebGL2RenderingContext;
  /** Render size in pixels (the canvas drawing buffer × quality; targets follow it) and aspect. */
  W: number;
  H: number;
  aspect: number;
  q: number;
  /** A render target that follows resizes (unless w/h are fixed). Free it in dispose(). */
  target(opts?: TargetOptions): THREE.WebGLRenderTarget;
  free(rt: THREE.WebGLRenderTarget): void;
  /**
   * A full-screen fragment pass (GLSL ES 3.0). The shader gets `in vec2 vUv`, `out vec4 o`,
   * `uniform vec2 uRes`, `uniform float uTime`; write your uniforms and `main()`. Uniform values
   * may be plain (wrapped in `{ value }`). `name` (e.g. the shader's file name) labels compile
   * errors, whose line numbers count from the first line of `fragment`.
   */
  pass(fragment: string, uniforms?: Record<string, unknown>, opts?: { blending?: THREE.Blending; defines?: Record<string, string | number>; name?: string }): Pass;
  draw(scene: THREE.Object3D, camera: THREE.Camera, target: THREE.WebGLRenderTarget | null, opts?: { clear?: boolean; color?: THREE.ColorRepresentation; alpha?: number }): void;
  copy(src: THREE.WebGLRenderTarget | THREE.Texture, dst: THREE.WebGLRenderTarget | null): void;
  /** Bloom + tone map + grade: linear HDR `src` → display-referred `out`. */
  post(src: THREE.WebGLRenderTarget, out: THREE.WebGLRenderTarget, opts?: PostOptions): void;
}

// ---------------------------------------------------------------- text and overlay

export interface TextOptions {
  x?: number;
  y?: number;
  size?: number;
  font?: FontRole;
  weight?: FontWeight;
  color?: string;
  /** "start" / "end" follow the text direction (right for RTL). Default "start". */
  align?: "left" | "center" | "right" | "start" | "end";
  valign?: "top" | "middle" | "bottom" | "baseline";
  /** Line height as a multiple of size (default 1.15). */
  leading?: number;
  /** Letter spacing in ems. */
  tracking?: number;
  /** Wrap width in design units (0 = only explicit "\n"). */
  maxWidth?: number;
  /** "auto" detects from the first strong character. */
  dir?: "ltr" | "rtl" | "auto";
}

export type TextRun = { t: string; size?: number; font?: FontRole; weight?: FontWeight; color?: string };

export type RevealStyle = "fade" | "rise" | "blur" | "type" | "wipe" | "scatter";

export interface TextBlock {
  x: number;
  y: number;
  alpha: number;
  scale: number;
  rotation: number;
  readonly width: number;
  readonly height: number;
  /** Bounds relative to (x, y), honouring align/valign. */
  readonly box: { x: number; y: number; w: number; h: number };
  readonly mesh: THREE.Mesh;
  /** Direction after "auto" detection. */
  readonly dir: "ltr" | "rtl";
  set(text: string | TextRun[]): this;
  style(opts: TextOptions): this;
  /** Reveal p 0 → 1, then dismiss q 0 → 1, per word or line, in reading order. */
  show(p: number, opts?: { style?: RevealStyle; q?: number; stagger?: number; by?: "word" | "line" }): this;
  /** Place in a 3D scene (y up, linear colour). */
  in3D(unitsPerDesignPx?: number): THREE.Group;
  dispose(): void;
}

export interface Overlay {
  /** Returns the first item; the rest may be of other kinds (text blocks, meshes, groups). */
  add<T extends { mesh: THREE.Object3D } | THREE.Object3D>(item: T, ...more: ({ mesh: THREE.Object3D } | THREE.Object3D)[]): T;
  remove(...items: ({ mesh: THREE.Object3D } | THREE.Object3D)[]): void;
  /** Draw over whatever is in `target` with the design-space camera. */
  render(target: THREE.WebGLRenderTarget | null): void;
}

// ---------------------------------------------------------------- audio

export type SfxName =
  | "tick" | "click" | "pop" | "whoosh" | "riser" | "impact" | "shimmer" | "bell"
  | "type" | "swoosh" | "thud" | "chime";
export type AmbienceName = "pad" | "wind" | "rain" | "city" | "hum";

// ---------------------------------------------------------------- transitions

export interface TransitionArgs {
  /** Finished frames of the outgoing (A) and incoming (B) scenes. */
  A: THREE.WebGLRenderTarget;
  B: THREE.WebGLRenderTarget;
  /** 0 → 1, linear; ease inside the transition. */
  p: number;
  out: THREE.WebGLRenderTarget;
  a: SceneInstance;
  b: SceneInstance;
  /** Seconds into the transition (deterministic; also its passes' uTime). */
  time: number;
}

export interface Transition {
  dur: number;
  /** Linked: B is already playing (its frame.enter runs 0→1) and A keeps playing (frame.exit). */
  linked?: boolean;
  create(ctx: Ctx): { start?(args: TransitionArgs): void; render(args: TransitionArgs): void; dispose?(): void };
}
