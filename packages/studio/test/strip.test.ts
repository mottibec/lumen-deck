// vite.config.ts files load the plugin with Node's own type stripping, which only takes erasable
// TypeScript (no parameter properties, enums, namespaces): import it exactly that way.
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

describe("plugin entry", () => {
  it("loads in plain Node (type stripping only)", () => {
    const entry = fileURLToPath(new URL("../src/plugin.ts", import.meta.url));
    const out = execFileSync(process.execPath, ["--input-type=module", "-e", `const m = await import(${JSON.stringify(entry)}); console.log(typeof m.lumenDeck, typeof m.lumenDeck().configureServer);`], { encoding: "utf8" });
    expect(out.trim()).toBe("function function");
  });
});
