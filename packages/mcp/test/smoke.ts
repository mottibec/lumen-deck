// Drives the MCP server over stdio like Claude would: open examples/hello, read it, take a shot.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const bin = fileURLToPath(new URL("../bin/lumen-deck-mcp.js", import.meta.url));
const hello = fileURLToPath(new URL("../../../examples/hello", import.meta.url));
const target = process.argv[2] ?? `${hello}/dist/index.html`;

const client = new Client({ name: "lumen-deck-smoke", version: "0.0.0" });
await client.connect(new StdioClientTransport({ command: process.execPath, args: [bin], cwd: hello, stderr: "inherit", env: { ...process.env, LUMEN_DECK_SHOTS: mkdtempSync(join(tmpdir(), "deck-shots-")) } as Record<string, string> }));

type Block = { type: string; text?: string; data?: string; mimeType?: string };
const show = (name: string, r: Record<string, unknown>) => {
  for (const b of r.content as Block[])
    console.log(`${name}${r.isError ? " (error)" : ""} → ${b.type === "image" ? `image ${b.mimeType} ${Math.round((b.data!.length * 3) / 4 / 1024)} KB` : b.text!.slice(0, 600)}`);
};

try {
  const { tools } = await client.listTools();
  console.log(`tools: ${tools.map((t) => t.name).join(", ")}`);
  show("deck_open", await client.callTool({ name: "deck_open", arguments: { target } }));
  const info = await client.callTool({ name: "deck_info", arguments: {} });
  const parsed = JSON.parse((info.content as Block[])[0].text!);
  console.log(`deck_info → "${parsed.title}", ${parsed.scenes.length} scenes, at ${parsed.position.route}, ${parsed.tweaks.length} tweaks, ${parsed.renderer}`);
  const shot = await client.callTool({ name: "deck_shot", arguments: { scene: "orbit", beat: 2, t: 1.5 } });
  show("deck_shot", shot);
  if (!(shot.content as Block[]).some((b) => b.type === "image" && b.mimeType === "image/png" && (b.data?.length ?? 0) > 1000)) throw new Error("deck_shot returned no image");
  show("deck_diff", await client.callTool({ name: "deck_diff", arguments: { a: { scene: "orbit", beat: 2, t: 1.5 }, b: { scene: "orbit", beat: 2, t: 1.6 } } }));
  show("deck_set_tweak", await client.callTool({ name: "deck_set_tweak", arguments: { name: "intro.bloom", value: 1.2 } }));
  show("deck_eval", await client.callTool({ name: "deck_eval", arguments: { expr: "deck.config.scenes.map(s => s.id)" } }));
  show("deck_transition", await client.callTool({ name: "deck_transition", arguments: { to: "orbit", p: 0.5 } }));
  show("deck_trace", await client.callTool({ name: "deck_trace", arguments: { scene: "orbit", secs: 2 } }));
  show("deck_reload", await client.callTool({ name: "deck_reload", arguments: {} }));
  show("deck_errors", await client.callTool({ name: "deck_errors", arguments: {} }));
} finally {
  await client.close();
}
