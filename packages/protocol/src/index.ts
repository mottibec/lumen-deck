// The Studio Protocol: what a presentation exposes on `window.deck` so the studio, the driver and
// the MCP server can drive it. `@lumen-deck/engine` implements all of it natively; adapters
// implement it on top of other engines (reveal.js, a custom WebGL runner, any animated page).
// Types only, plus two small helpers: no engine runtime. See docs/protocol.md.

export const PROTOCOL = 1 as const;

export interface Capabilities {
  /** "exact": any (scene, beat, t) is reachable. "slide": scenes and beats, not times within them. */
  seek: "exact" | "slide" | "none";
  /** `pause()` + `step(dt)` advance the deck deterministically. */
  step: boolean;
  /** `showTransition(to, p)` renders any point of a transition. */
  transitions: boolean;
  tweaks: boolean;
  pick: boolean;
  notes: boolean;
  /** "frame-exact": stepping renders identical frames for identical times. */
  export: "frame-exact" | "realtime" | "none";
  quality: boolean;
  /**
   * Where a frame can be read: "canvas" (`deck.canvas` holds the whole picture, default) or
   * "page" (DOM content too: tools screenshot the page).
   */
  capture?: "canvas" | "page";
}

/** Everything true / exact: what `@lumen-deck/engine` reports. */
export const FULL: Capabilities = {
  seek: "exact", step: true, transitions: true, tweaks: true, pick: true, notes: true, export: "frame-exact", quality: true, capture: "canvas",
};

/** Assumed for a deck that predates the protocol fields (an engine build without them). */
export const LEGACY: Capabilities = FULL;

export interface Beat {
  /** Seconds the beat's motion takes. */
  dur: number;
  /** Seconds before the motion begins. */
  delay?: number;
  /** Seconds to linger after the motion when autoplaying (default 3). */
  hold?: number;
}

export interface SceneSpec {
  id: string;
  title: string;
  beats: Beat[];
  /** Transition into this scene: a name in `config.transitions`, with optional duration. */
  enterWith?: string | { name: string; dur?: number };
  /** One per beat. */
  notes?: string[];
}

export interface TransitionSpec {
  dur: number;
  /** The incoming scene already plays during the transition. */
  linked?: boolean;
}

export interface DeckConfig {
  title: string;
  scenes: SceneSpec[];
  transitions?: Record<string, TransitionSpec>;
  design?: { w: number; h: number };
}

/** The design space as fitted to the screen. Design units, y down. */
export interface View {
  x0: number; y0: number; x1: number; y1: number;
  w: number; h: number;
  aspect: number;
  /** Device pixels per design unit. */
  ppu: number;
}

export interface SourceLoc {
  file: string;
  line: number;
  col: number;
}

export interface PickItem {
  kind: "text" | "mesh" | "3d";
  label: string;
  box?: { x: number; y: number; w: number; h: number };
  source?: SourceLoc;
  scene: string;
  text?: string;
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

export type DeckEvent = "beat" | "scene" | "ready" | "error";

/** The full handle, as tools see it on `window.deck`. */
export interface DeckHandle {
  readonly protocol: typeof PROTOCOL;
  readonly capabilities: Capabilities;
  /** Which implementation answers: "engine", "reveal", "virtual-clock", … */
  readonly adapter?: string;
  readonly config: DeckConfig;
  /** 0-based index of the scene shown (the incoming one during a transition) and its beat. */
  readonly scene: number;
  readonly beat: number;
  readonly ready: boolean;
  next(): void;
  prev(): void;
  /** Scene (index or id), 0-based beat, seconds of progress into it (after its delay). */
  go(scene: number | string, beat?: number, t?: number): void;
  pause(): void;
  play(): void;
  /** Paused: advance by dt seconds and render. `step(0)` renders the current moment again. */
  step(dt: number): void;
  /** Paused: the transition into scene `to` at progress p (0..1). */
  showTransition(to: number | string, p: number): void;
  setQuality(q: number | "auto"): void;
  /** Frame times (ms) since the last call. */
  takeFrameTimes(): number[];
  /** The rendered picture, when there is one canvas that holds it (see `capabilities.capture`). */
  readonly canvas: HTMLCanvasElement | null;
  readonly view: View;
  /** Design point → what is drawn there, topmost first. */
  pick(x: number, y: number): PickItem[];
  pickRect(x: number, y: number, w: number, h: number): PickItem[];
  readonly tweaks: { list(): Tweak[]; set(name: string, value: number): void };
  on(event: DeckEvent, fn: (info: unknown) => void): () => void;
  /**
   * Decks whose navigation completes asynchronously (a router, a framework render): resolves
   * once the last command is on screen. Tools await it after `go` / `showTransition` when present.
   */
  settled?(): Promise<void>;
}

/** Thrown by a method the deck can't support; `capabilities` says so up front. */
export class Unsupported extends Error {
  readonly code = "UNSUPPORTED";
  constructor(readonly feature: string, detail?: string) {
    super(`${feature} is not supported by this deck${detail ? `: ${detail}` : ""}`);
    this.name = "Unsupported";
  }
}

export const isUnsupported = (e: unknown): e is Unsupported =>
  e instanceof Error && (e as { code?: unknown }).code === "UNSUPPORTED";

/** Capabilities of any deck on `window.deck`, including ones without the protocol fields. */
export function capabilitiesOf(deck: Partial<DeckHandle> | null | undefined): Capabilities {
  return { ...LEGACY, ...(deck?.protocol ? deck.capabilities : {}) };
}

/** The methods an implementation may leave out; `defineAdapter` fills them in. */
type Optional = "showTransition" | "setQuality" | "takeFrameTimes" | "pick" | "pickRect" | "tweaks" | "on" | "canvas" | "view" | "step" | "protocol";

/** What an implementation provides: the handle minus the parts that have sensible defaults. */
export type DeckImpl = Omit<DeckHandle, Optional | "capabilities"> &
  Partial<Pick<DeckHandle, Optional>> & { capabilities: Partial<Capabilities> & Pick<Capabilities, "seek"> };

export interface Adapter {
  name: string;
  /** True when this page is something the adapter can drive (called once the page has loaded). */
  detect(): boolean;
  /** Build the handle. May wait for the framework to become ready. */
  install(): DeckHandle | Promise<DeckHandle>;
}

export interface AdapterSpec {
  name: string;
  detect(): boolean;
  install(): DeckImpl | Promise<DeckImpl>;
}

const NONE: Capabilities = { seek: "none", step: false, transitions: false, tweaks: false, pick: false, notes: false, export: "none", quality: false, capture: "page" };

/**
 * Complete a partial implementation into a protocol handle: absent capabilities default to
 * false, absent query methods return nothing, absent commands throw `Unsupported`.
 */
export function complete(impl: DeckImpl, adapter?: string): DeckHandle {
  const caps: Capabilities = { ...NONE, ...impl.capabilities };
  const listeners = new Map<DeckEvent, Set<(info: unknown) => void>>();
  const defaults = {
    protocol: PROTOCOL,
    capabilities: caps,
    adapter,
    canvas: null,
    view: { x0: 0, y0: 0, x1: 1920, y1: 1080, w: 1920, h: 1080, aspect: 16 / 9, ppu: 1 },
    step: () => {
      throw new Unsupported("step");
    },
    showTransition: () => {
      throw new Unsupported("showTransition");
    },
    setQuality: () => {},
    takeFrameTimes: () => [],
    pick: () => [],
    pickRect: () => [],
    tweaks: {
      list: () => [],
      set: (name: string) => {
        throw new Unsupported("tweaks", name);
      },
    },
    on(event: DeckEvent, fn: (info: unknown) => void) {
      let s = listeners.get(event);
      if (!s) listeners.set(event, (s = new Set()));
      s.add(fn);
      return () => void s.delete(fn);
    },
  };
  // Keep the implementation's getters (scene, beat, ready…) live: chain rather than copy.
  const handle = Object.create(impl) as DeckHandle;
  for (const [k, v] of Object.entries(defaults)) if (!(k in impl) || k === "capabilities" || k === "protocol") Object.defineProperty(handle, k, { value: v, enumerable: true });
  if (adapter) Object.defineProperty(handle, "adapter", { value: adapter, enumerable: true });
  return handle;
}

/** Declare an adapter; its `install()` result is completed into a full protocol handle. */
export function defineAdapter(spec: AdapterSpec): Adapter {
  return {
    name: spec.name,
    detect: spec.detect,
    install: async () => complete(await spec.install(), spec.name),
  };
}
