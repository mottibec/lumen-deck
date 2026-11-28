/** Flags that never take a value, so `--headed deck.html` keeps the positional. */
const BOOLEAN = new Set(["headed", "audio", "help", "install", "autoplay", "json", "force", "link", "no-open", "no-trace", "share", "tunnel"]);

export interface Args {
  pos: string[];
  flags: Record<string, string | true>;
  /** Everything after `--`, passed through verbatim. */
  rest: string[];
}

export function parseArgs(argv: string[]): Args {
  const pos: string[] = [], flags: Args["flags"] = {};
  const dd = argv.indexOf("--");
  const rest = dd >= 0 ? argv.slice(dd + 1) : [];
  const own = dd >= 0 ? argv.slice(0, dd) : argv;
  for (let i = 0; i < own.length; i++) {
    const a = own[i];
    if (!a.startsWith("--")) {
      pos.push(a);
      continue;
    }
    const eq = a.indexOf("=");
    if (eq > 0) flags[a.slice(2, eq)] = a.slice(eq + 1);
    else {
      const k = a.slice(2), next = own[i + 1];
      flags[k] = BOOLEAN.has(k) || next === undefined || next.startsWith("--") ? true : own[++i];
    }
  }
  return { pos, flags, rest };
}

export const str = (a: Args, k: string): string | undefined => (typeof a.flags[k] === "string" ? (a.flags[k] as string) : undefined);

export function num(a: Args, k: string): number | undefined {
  const v = str(a, k);
  if (v === undefined) return undefined;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new Error(`--${k} expects a number, got "${v}"`);
  return n;
}

/** `--scene` as id or 1-based index. */
export const sceneRef = (a: Args): string | number | undefined => {
  const v = str(a, "scene");
  return v !== undefined && /^\d+$/.test(v) ? Number(v) : v;
};
