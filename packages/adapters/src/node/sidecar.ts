// Per-deck adapter options kept next to the deck, so `studio open` needs no flags:
// `<page>.deck.json` beside a page, or `lumen-deck.json` in its folder. Same shape as the
// adapter options: { "adapter": "virtual", "chapters": [0, { "t": 12.5, "title": "Build" }], "duration": 40 }.
import { existsSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { basename, dirname, extname, join } from "node:path";

export async function readSidecar(target: string): Promise<Record<string, unknown> | null> {
  if (!existsSync(target)) return null;
  const isDir = statSync(target).isDirectory();
  const dir = isDir ? target : dirname(target);
  const page = isDir ? "index.html" : basename(target);
  for (const f of [join(dir, `${basename(page, extname(page))}.deck.json`), join(dir, "lumen-deck.json")]) {
    if (!existsSync(f)) continue;
    try {
      return JSON.parse(await readFile(f, "utf8")) as Record<string, unknown>;
    } catch (e) {
      throw new Error(`${f}: ${(e as Error).message}`);
    }
  }
  return null;
}
