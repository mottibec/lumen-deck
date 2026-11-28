// Dev-only provenance: where a text block or overlay item was created, read from the call stack.
// `import.meta.env.DEV` is false in builds, so callers' tracking code is dropped there.
import type { SourceLoc } from "./types";

export const TRACK: boolean = import.meta.env.DEV;

const FRAME = /((?:https?|file):\/\/[^\s()]+?):(\d+):(\d+)\)?\s*$/;
// Not `new URL(".", import.meta.url)`: Vite rewrites that pattern as an asset reference.
const ENGINE_DIR = new URL(import.meta.url).pathname.replace(/[^/]*$/, "");

/**
 * The first stack frame outside `skip`, as the dev server's module path (origin and query
 * dropped, e.g. "/src/scenes/intro.ts" or "/@fs/abs/path.ts") with the generated line and column.
 */
export function parseStack(stack: string | undefined, skip: (path: string) => boolean = () => false): SourceLoc | undefined {
  for (const line of (stack ?? "").split("\n")) {
    const m = FRAME.exec(line);
    if (!m) continue;
    let url: URL;
    try {
      url = new URL(m[1]);
    } catch {
      continue;
    }
    const file = decodeURIComponent(url.pathname);
    if (skip(file) || file.includes("/node_modules/")) continue;
    return { file, line: Number(m[2]), col: Number(m[3]) };
  }
  return undefined;
}

/** The caller outside the engine. Its line is the served module's; the studio maps it to the source. */
export const callerSource = (): SourceLoc | undefined => parseStack(new Error().stack, (f) => f.startsWith(ENGINE_DIR));

export const formatSource = (s: SourceLoc): string => `${s.file.replace(/^\//, "")}:${s.line}`;
