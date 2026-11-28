// Drives the catalog tools over stdio like Claude would: browse the library, open a deck, add a
// scene and set its transition, saving the returned images.
//   tsx test/catalog-smoke.ts <deck project dir> [open target: the project dir (default) or its dev-server URL] [out dir]
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const bin = fileURLToPath(new URL("../bin/lumen-deck-mcp.js", import.meta.url));
const project = resolve(process.argv[2] ?? ".");
const target = process.argv[3] ?? project;
const out = resolve(process.argv[4] ?? join(project, "shots", "mcp"));
mkdirSync(out, { recursive: true });

const client = new Client({ name: "lumen-deck-catalog-smoke", version: "0.0.0" });
await client.connect(new StdioClientTransport({ command: process.execPath, args: [bin], cwd: project, stderr: "inherit", env: { ...process.env, LUMEN_DECK_SHOTS: out } as Record<string, string> }));

type Block = { type: string; text?: string; data?: string; mimeType?: string };
async function call(name: string, args: Record<string, unknown>, expectImage = false) {
  const t0 = Date.now();
  const r = await client.callTool({ name, arguments: args });
  const blocks = r.content as Block[];
  for (const [i, b] of blocks.entries()) {
    if (b.type === "image") {
      const file = join(out, `${name}-${i}.png`);
      writeFileSync(file, Buffer.from(b.data!, "base64"));
      console.log(`${name} → image ${file}`);
    } else console.log(`${name}${r.isError ? " (error)" : ""} → ${b.text}`);
  }
  console.log(`  (${Date.now() - t0} ms)\n`);
  if (r.isError || (expectImage && !blocks.some((b) => b.type === "image" && (b.data?.length ?? 0) > 1000))) throw new Error(`${name} failed`);
}

try {
  const { tools } = await client.listTools();
  console.log(`catalog tools: ${tools.map((t) => t.name).filter((n) => /^library_|^deck_(outline|add|set_|apply|move|remove|eject)/.test(n)).join(", ")}\n`);
  await call("library_list", { kind: "scene" });
  await call("library_describe", { id: "bigNumber" }, true);
  await call("deck_open", { target });
  await call("deck_add_scene", { catalogId: "bigNumber", after: "number", id: "mcp", options: { value: 7, unit: "%", caption: "added over MCP", sparkline: [1, 3, 2, 5, 7] } }, true);
  await call("deck_set_transition", { sceneId: "mcp", transition: "inkWipe" }, true);
  await call("deck_outline", {});
} finally {
  await client.close();
}
