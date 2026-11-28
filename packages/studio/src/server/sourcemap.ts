// Maps the generated positions the engine records (lines of the served, transformed module) back
// to the original source, using the module's source map from Vite.
import { isAbsolute, relative, resolve } from "node:path";

export interface RawMap {
  mappings: string;
  sources?: (string | null)[];
  sourceRoot?: string;
}

export interface Loc {
  file: string;
  line: number;
  col: number;
}

const B64 = new Map([..."ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"].map((c, i) => [c, i]));

/** Decodes one generated line's segments: [genCol, srcIndex, srcLine, srcCol] with absolute values. */
function decode(mappings: string, line: number): [number, number, number, number][] {
  // Source index, line and column are deltas across the whole mapping, so walk from the top.
  let src = 0, sLine = 0, sCol = 0;
  const lines = mappings.split(";");
  let out: [number, number, number, number][] = [];
  for (let l = 0; l <= line && l < lines.length; l++) {
    let gCol = 0;
    const segs: [number, number, number, number][] = [];
    for (const seg of lines[l].split(",")) {
      if (!seg) continue;
      const v: number[] = [];
      let shift = 0, value = 0;
      for (const ch of seg) {
        const d = B64.get(ch)!;
        value += (d & 31) << shift;
        if (d & 32) shift += 5;
        else {
          v.push(value & 1 ? -(value >>> 1) : value >>> 1);
          shift = value = 0;
        }
      }
      gCol += v[0];
      if (v.length >= 4) {
        src += v[1];
        sLine += v[2];
        sCol += v[3];
        segs.push([gCol, src, sLine, sCol]);
      }
    }
    if (l === line) out = segs;
  }
  return out;
}

/** Original position (1-based line and column) of a generated one, or null if unmapped. */
export function originalPosition(map: RawMap, line: number, col: number): { source: string | null; line: number; col: number } | null {
  const segs = decode(map.mappings, line - 1);
  if (!segs.length) return null;
  let best = segs[0];
  for (const s of segs) if (s[0] <= col - 1) best = s;
  const source = map.sources?.[best[1]] ?? null;
  return { source: source && map.sourceRoot ? map.sourceRoot.replace(/\/?$/, "/") + source : source, line: best[2] + 1, col: best[3] + 1 };
}

/** "/src/a.ts" or "/@fs/abs/a.ts" → path relative to `root` (or absolute when outside it). */
export function projectPath(file: string, root: string): string {
  const abs = file.startsWith("/@fs/") ? file.slice(4) : resolve(root, "." + file);
  const rel = relative(root, abs);
  return rel.startsWith("..") || isAbsolute(rel) ? abs : rel;
}

/** "src/scenes/intro.ts:40" for a generated location, given a lookup of the module's map. */
export async function resolveLoc(loc: Loc, root: string, mapOf: (file: string) => Promise<RawMap | null>): Promise<string> {
  const path = projectPath(loc.file, root);
  if (!loc.line) return path;
  const map = await mapOf(loc.file).catch(() => null);
  const pos = map?.mappings ? originalPosition(map, loc.line, loc.col) : null;
  return `${path}:${pos?.line ?? loc.line}`;
}
