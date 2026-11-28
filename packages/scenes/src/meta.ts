// Catalog metadata: what each scene, transition, post preset and part is, and the options it
// takes, described as data so tools (the studio's Library, MCP) can list, document and build them.

export interface OptionSpec {
  type: "string" | "number" | "integer" | "boolean" | "array" | "object";
  description: string;
  default?: unknown;
  min?: number;
  max?: number;
  enum?: readonly (string | number)[];
  /** "color": a hex colour; its default comes from the brand when `brand` is set. */
  format?: "color" | "svg" | "url" | "rich-text";
  /** Brand key the default is read from (e.g. "accent", "logoSvg", "name"). */
  brand?: string;
  required?: boolean;
  items?: OptionSpec;
  properties?: Record<string, OptionSpec>;
}

export interface CatalogMeta {
  kind: "scene" | "transition" | "post" | "part";
  id: string;
  title: string;
  description: string;
  tags: string[];
  options: Record<string, OptionSpec>;
  /** Scenes: beat count, default seconds, and what each beat shows. */
  beats?: { count: number; seconds: number; summary: string[] };
  /** Transitions: default seconds and whether both scenes keep playing. */
  duration?: number;
  linked?: boolean;
  suggestedTransitions?: string[];
  /** Options that make a good example / preview (merged under the caller's in `create`). */
  example?: Record<string, unknown>;
}

const str = (description: string, extra: Partial<OptionSpec> = {}): OptionSpec => ({ type: "string", description, ...extra });
const num = (description: string, extra: Partial<OptionSpec> = {}): OptionSpec => ({ type: "number", description, ...extra });
const color = (description: string, brand: string): OptionSpec => ({ type: "string", format: "color", brand, description });

/** Options every scene factory shares. */
export const SCENE_BASE: Record<string, OptionSpec> = {
  id: str("Scene id (routes, `deck.go`)."),
  title: str("Title in the overview and presenter view."),
  enterWith: str("Transition into this scene (name of a built-in or registered transition)."),
  beats: { type: "array", description: "Override beat timing (same count as the defaults).", items: { type: "object", description: "{ dur, delay?, hold? } in seconds." } },
  notes: { type: "array", description: "Presenter notes, one per beat.", items: str("What to say on this beat.") },
};

export const COLORS: OptionSpec = {
  type: "object",
  description: "Colour overrides; defaults come from the brand.",
  properties: { accent: color("Main accent.", "accent"), accent2: color("Second accent.", "accent2"), ink: color("Text colour.", "ink"), paper: color("Background colour.", "paper") },
};

export { str, num, color };
