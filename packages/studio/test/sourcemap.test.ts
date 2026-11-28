import { describe, expect, it } from "vitest";
import { originalPosition, projectPath, resolveLoc } from "../src/server/sourcemap";

// Generated line 1 maps col 0 → src line 0; line 3 has two segments: col 2 → src 4:0, col 10 → src 6:2.
// Segments are relative: "AAAA" (0,0,0,0); ";;EAIA" (+2 col, +0 src, +4 line, +0); "QAEE" (+8, 0, +2, +2).
const map = { mappings: "AAAA;;EAIA,QAEE", sources: ["intro.ts"] };

describe("source maps", () => {
  it("maps generated positions to original lines", () => {
    expect(originalPosition(map, 1, 1)).toEqual({ source: "intro.ts", line: 1, col: 1 });
    expect(originalPosition(map, 3, 5)).toEqual({ source: "intro.ts", line: 5, col: 1 });
    expect(originalPosition(map, 3, 20)).toEqual({ source: "intro.ts", line: 7, col: 3 });
    expect(originalPosition(map, 2, 1)).toBeNull();
  });

  it("makes served paths project-relative", () => {
    expect(projectPath("/src/scenes/intro.ts", "/p")).toBe("src/scenes/intro.ts");
    expect(projectPath("/@fs/p/src/a.ts", "/p")).toBe("src/a.ts");
    expect(projectPath("/@fs/shared/b.ts", "/p")).toBe("/shared/b.ts");
  });

  it("resolves a location, falling back to the generated line without a map", async () => {
    expect(await resolveLoc({ file: "/src/intro.ts", line: 3, col: 12 }, "/p", async () => map)).toBe("src/intro.ts:7");
    expect(await resolveLoc({ file: "/src/intro.ts", line: 9, col: 1 }, "/p", async () => null)).toBe("src/intro.ts:9");
    expect(await resolveLoc({ file: "/src/intro.ts", line: 0, col: 0 }, "/p", async () => map)).toBe("src/intro.ts");
  });
});
