// The browser bundle injected into pages: src/browser.ts as one classic IIFE script, built on
// first use and cached for the process.
import { fileURLToPath } from "node:url";

const ENTRY = fileURLToPath(new URL("../browser.ts", import.meta.url));
let cached: Promise<string> | null = null;

export function bundle(): Promise<string> {
  cached ??= (async () => {
    const { build } = await import("esbuild");
    const out = await build({ entryPoints: [ENTRY], bundle: true, format: "iife", platform: "browser", target: "es2020", write: false, legalComments: "none", logLevel: "silent" });
    return `/* lumen-deck adapters */\n${out.outputFiles[0].text}`;
  })();
  cached.catch(() => (cached = null));
  return cached;
}
