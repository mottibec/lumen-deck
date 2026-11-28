// Form fields from data: a catalog entry's option specs (scene options) or an action's JSON
// Schema (palette commands), and the values a form produces from what the person touched. The
// DOM side is form.ts. No DOM here.

/** A catalog option spec (the shape of @lumen-deck/scenes' OptionSpec). */
export interface OptionSpec {
  type: "string" | "number" | "integer" | "boolean" | "array" | "object";
  description: string;
  default?: unknown;
  min?: number;
  max?: number;
  enum?: readonly (string | number)[];
  format?: string;
  brand?: string;
  required?: boolean;
  items?: OptionSpec;
  properties?: Record<string, OptionSpec>;
}

export type FieldKind = "string" | "text" | "color" | "enum" | "number" | "slider" | "boolean" | "list" | "json" | "group";

export interface Field {
  key: string;
  label: string;
  kind: FieldKind;
  description?: string;
  required?: boolean;
  default?: unknown;
  min?: number;
  max?: number;
  step?: number;
  integer?: boolean;
  choices?: { value: string | number; label: string }[];
  /** list: what each item is. */
  item?: "string" | "number";
  /** Behind "More options". */
  advanced?: boolean;
  fields?: Field[];
}

/** What the studio knows that turns free fields into choices. */
export interface FieldContext {
  brand?: { colors?: Record<string, string>; [k: string]: unknown };
  scenes?: { id: string; title?: string }[];
  transitions?: string[];
  presets?: string[];
  catalogScenes?: { id: string; title: string }[];
}

/** Options every scene factory shares (SCENE_BASE): shown under "More options". */
const ADVANCED = new Set(["id", "title", "enterWith", "beats", "notes"]);

const LABELS: Record<string, string> = { sceneId: "Scene", catalogId: "Library scene", dur: "Duration" };
const labelOf = (k: string) => LABELS[k] ?? k.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/^./, (c) => c.toUpperCase());

const stepOf = (min: number, max: number, integer: boolean) => (integer ? 1 : +((max - min) / 100).toPrecision(1));

function brandValue(ctx: FieldContext, key?: string): unknown {
  if (!key) return undefined;
  return ctx.brand?.colors?.[key] ?? ctx.brand?.[key];
}

function fromSpec(key: string, spec: OptionSpec, ctx: FieldContext): Field {
  const base = { key, label: labelOf(key), description: spec.description, required: spec.required, default: spec.default };
  if (key === "enterWith" && ctx.transitions?.length) return { ...base, kind: "enum", choices: ctx.transitions.map((t) => ({ value: t, label: t })) };
  if (spec.enum) return { ...base, kind: "enum", choices: spec.enum.map((v) => ({ value: v, label: String(v) })) };
  switch (spec.type) {
    case "string":
      if (spec.format === "color") return { ...base, kind: "color", default: brandValue(ctx, spec.brand) ?? spec.default };
      return { ...base, kind: spec.format === "svg" || spec.format === "rich-text" ? "text" : "string", default: spec.default ?? (spec.format === "svg" ? undefined : brandValue(ctx, spec.brand)) };
    case "number":
    case "integer": {
      const integer = spec.type === "integer";
      if (spec.min !== undefined && spec.max !== undefined) return { ...base, kind: "slider", min: spec.min, max: spec.max, step: stepOf(spec.min, spec.max, integer), integer };
      return { ...base, kind: "number", min: spec.min, max: spec.max, step: integer ? 1 : undefined, integer };
    }
    case "boolean":
      return { ...base, kind: "boolean" };
    case "array":
      if (spec.items && (spec.items.type === "string" || spec.items.type === "number" || spec.items.type === "integer") && !spec.items.enum)
        return { ...base, kind: "list", item: spec.items.type === "string" ? "string" : "number" };
      return { ...base, kind: "json" };
    case "object":
      if (spec.properties) return { ...base, kind: "group", fields: Object.entries(spec.properties).map(([k, s]) => fromSpec(k, s, ctx)) };
      return { ...base, kind: "json" };
  }
}

/** Fields for a catalog entry's options; the shared scene options go under "More options". */
export function fieldsFromOptions(options: Record<string, OptionSpec>, ctx: FieldContext = {}): Field[] {
  const fields = Object.entries(options).map(([k, s]) => ({ ...fromSpec(k, s, ctx), advanced: ADVANCED.has(k) }));
  return [...fields.filter((f) => !f.advanced), ...fields.filter((f) => f.advanced)];
}

export interface JsonSchema {
  type?: string | string[];
  description?: string;
  enum?: (string | number)[];
  anyOf?: JsonSchema[];
  properties?: Record<string, JsonSchema>;
  required?: string[];
  items?: JsonSchema;
  minimum?: number;
  maximum?: number;
  exclusiveMinimum?: number;
  default?: unknown;
  const?: unknown;
  additionalProperties?: unknown;
}

const choices = (list: string[], extra: { value: string | number; label: string }[] = []) => [...extra, ...list.map((v) => ({ value: v, label: v }))];

/** Fields for an action's input (JSON Schema from zod); scene, transition and preset inputs become choices. */
export function fieldsFromSchema(schema: JsonSchema, ctx: FieldContext = {}): Field[] {
  const req = new Set(schema.required ?? []);
  const scenes = (ctx.scenes ?? []).map((s, i) => ({ value: s.id, label: `${i + 1}. ${s.title ?? s.id} (${s.id})` }));
  return Object.entries(schema.properties ?? {}).map(([key, p]) => {
    const base = { key, label: labelOf(key), description: p.description, required: req.has(key), default: p.default };
    const consts = (p.anyOf ?? []).map((x) => x.const).filter((c): c is string => typeof c === "string");
    if (key === "sceneId" && scenes.length) return { ...base, kind: "enum", choices: [...consts.map((c) => ({ value: c, label: c })), ...scenes] } satisfies Field;
    if (key === "after" && scenes.length) return { ...base, kind: "enum", choices: [{ value: 0, label: "first" }, ...scenes.map((s) => ({ ...s, label: `after ${s.label}` }))] } satisfies Field;
    if (key === "transition" && ctx.transitions?.length) return { ...base, kind: "enum", choices: choices(ctx.transitions) } satisfies Field;
    if (key === "preset" && ctx.presets?.length) return { ...base, kind: "enum", choices: choices([...ctx.presets, "none"]) } satisfies Field;
    if (key === "catalogId" && ctx.catalogScenes?.length) return { ...base, kind: "enum", choices: ctx.catalogScenes.map((c) => ({ value: c.id, label: c.title })) } satisfies Field;
    const type = Array.isArray(p.type) ? p.type[0] : (p.type ?? (p.anyOf ? "string" : "object"));
    if (p.enum) return { ...base, kind: "enum", choices: p.enum.map((v) => ({ value: v, label: String(v) })) } satisfies Field;
    if (type === "number" || type === "integer") {
      const min = p.minimum ?? p.exclusiveMinimum, max = p.maximum, integer = type === "integer";
      if (min !== undefined && max !== undefined) return { ...base, kind: "slider", min, max, step: stepOf(min, max, integer), integer } satisfies Field;
      return { ...base, kind: "number", min, max, integer } satisfies Field;
    }
    if (type === "boolean") return { ...base, kind: "boolean" } satisfies Field;
    if (type === "array") return { ...base, kind: p.items?.type === "string" || p.items?.type === "number" ? "list" : "json", item: p.items?.type === "number" ? "number" : "string" } satisfies Field;
    if (type === "object") return { ...base, kind: "json" } satisfies Field;
    return { ...base, kind: "string" } satisfies Field;
  });
}

/**
 * The value a form gives from the raw values of the fields the person set (strings from inputs,
 * string lists, nested groups). Empty and untouched fields are left out; `null` (a field reset in
 * an edit) passes through as "remove this option".
 */
export function collect(fields: Field[], raw: Record<string, unknown>, o: { requireAll?: boolean } = {}): { value: Record<string, unknown>; errors: string[] } {
  const value: Record<string, unknown> = {};
  const errors: string[] = [];
  for (const f of fields) {
    const r = raw[f.key];
    if (r === null) {
      value[f.key] = null;
      continue;
    }
    if (r === undefined || r === "") {
      if (o.requireAll && f.required && f.default === undefined) errors.push(`${f.label} is required`);
      continue;
    }
    switch (f.kind) {
      case "number":
      case "slider": {
        const n = typeof r === "number" ? r : Number(r);
        if (!Number.isFinite(n)) errors.push(`${f.label}: not a number`);
        else if (f.integer && !Number.isInteger(n)) errors.push(`${f.label}: a whole number`);
        else value[f.key] = n;
        break;
      }
      case "boolean":
        value[f.key] = r === true || r === "true";
        break;
      case "enum": {
        const c = f.choices?.find((x) => String(x.value) === String(r));
        value[f.key] = c ? c.value : r;
        break;
      }
      case "list": {
        const items = (Array.isArray(r) ? r : String(r).split("\n")).map((x) => String(x).trim()).filter(Boolean);
        if (f.item === "number") {
          const nums = items.map(Number);
          if (nums.some((n) => !Number.isFinite(n))) errors.push(`${f.label}: numbers only`);
          else value[f.key] = nums;
        } else value[f.key] = items;
        break;
      }
      case "json":
        try {
          value[f.key] = typeof r === "string" ? JSON.parse(r) : r;
        } catch {
          errors.push(`${f.label}: not valid JSON`);
        }
        break;
      case "group": {
        const inner = collect(f.fields ?? [], (r ?? {}) as Record<string, unknown>);
        errors.push(...inner.errors.map((e) => `${f.label} · ${e}`));
        if (Object.keys(inner.value).length) value[f.key] = inner.value;
        break;
      }
      default:
        value[f.key] = r;
    }
  }
  return { value, errors };
}

/** A stored option value as the raw value of its field (the inverse of `collect`), or undefined when it's code. */
export function rawOf(f: Field, v: unknown): unknown {
  if (v === undefined || (v && typeof v === "object" && "$code" in v)) return undefined;
  if (f.kind === "json") return JSON.stringify(v, null, 1);
  if (f.kind === "list") return Array.isArray(v) ? v.map(String) : undefined;
  if (f.kind === "group" && v && typeof v === "object") return Object.fromEntries((f.fields ?? []).map((x) => [x.key, rawOf(x, (v as Record<string, unknown>)[x.key])]).filter(([, x]) => x !== undefined));
  return v;
}
