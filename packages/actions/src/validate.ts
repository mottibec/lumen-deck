// Check scene options against a catalog entry's option specs. Strings are coerced to the declared
// type (CLI `--opt value=42`, form fields), so callers can pass text or real values.
import type { OptionSpec } from "./library.ts";

const COLOR = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

function coerce(spec: OptionSpec, v: unknown): unknown {
  if (typeof v !== "string" || spec.type === "string") return v;
  if (spec.type === "number" || spec.type === "integer") return v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : v;
  if (spec.type === "boolean") return v === "true" ? true : v === "false" ? false : v;
  try {
    return JSON.parse(v);
  } catch {
    return v;
  }
}

function check(spec: OptionSpec, raw: unknown, path: string, errors: string[]): unknown {
  const v = coerce(spec, raw);
  const fail = (want: string) => void errors.push(`${path}: expected ${want}, got ${JSON.stringify(raw)}`);
  switch (spec.type) {
    case "number":
    case "integer":
      if (typeof v !== "number" || !Number.isFinite(v)) fail(spec.type);
      else if (spec.type === "integer" && !Number.isInteger(v)) fail("an integer");
      else if ((spec.min !== undefined && v < spec.min) || (spec.max !== undefined && v > spec.max)) fail(`a value in ${spec.min ?? "-∞"}..${spec.max ?? "∞"}`);
      break;
    case "string":
      if (typeof v !== "string") fail("a string");
      else if (spec.format === "color" && !COLOR.test(v)) fail('a hex colour like "#5b8cff"');
      break;
    case "boolean":
      if (typeof v !== "boolean") fail("true or false");
      break;
    case "array":
      if (!Array.isArray(v)) fail("an array");
      else if (spec.items) return v.map((x, i) => check(spec.items!, x, `${path}[${i}]`, errors));
      break;
    case "object":
      if (typeof v !== "object" || v === null || Array.isArray(v)) fail("an object");
      else if (spec.properties) return validateOptions(spec.properties, v as Record<string, unknown>, { partial: true, path, errors }).value;
      break;
  }
  if (spec.enum && !spec.enum.includes(v as string | number)) errors.push(`${path}: expected one of ${spec.enum.map((x) => JSON.stringify(x)).join(", ")}, got ${JSON.stringify(raw)}`);
  return v;
}

export interface Validated {
  value: Record<string, unknown>;
  errors: string[];
}

/**
 * `partial`: skip required options (merging into existing ones). `null` values pass through
 * untouched: they mean "remove this option".
 */
export function validateOptions(specs: Record<string, OptionSpec>, input: Record<string, unknown>, o: { partial?: boolean; path?: string; errors?: string[] } = {}): Validated {
  const errors = o.errors ?? [];
  const value: Record<string, unknown> = {};
  const at = (k: string) => (o.path ? `${o.path}.${k}` : k);
  for (const [k, v] of Object.entries(input)) {
    const spec = specs[k];
    if (!spec) errors.push(`${at(k)}: unknown option (known: ${Object.keys(specs).join(", ")})`);
    else value[k] = v === null ? null : check(spec, v, at(k), errors);
  }
  if (!o.partial) for (const [k, s] of Object.entries(specs)) if (s.required && input[k] === undefined) errors.push(`${at(k)}: required (${s.description})`);
  return { value, errors };
}
