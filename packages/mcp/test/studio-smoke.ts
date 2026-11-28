// Drives the studio tools over stdio like an agent would, against a studio someone has open:
//   tsx test/studio-smoke.ts <studio url, e.g. http://localhost:5173/__studio> [project dir]
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const bin = fileURLToPath(new URL("../bin/lumen-deck-mcp.js", import.meta.url));
const studio = process.argv[2] ?? "http://localhost:5173/__studio";
const client = new Client({ name: "lumen-deck-studio-smoke", version: "0.0.0" });
await client.connect(new StdioClientTransport({ command: process.execPath, args: [bin], cwd: process.argv[3] ?? process.cwd(), stderr: "inherit", env: { ...process.env, LUMEN_DECK_URL: studio } as Record<string, string> }));

async function call(name: string, args: Record<string, unknown> = {}) {
  const r = await client.callTool({ name, arguments: args });
  const text = (r.content as { text?: string }[]).map((b) => b.text).join("\n");
  console.log(`${name} ${JSON.stringify(args)}${r.isError ? " (error)" : ""}\n  ${text.replace(/\n/g, "\n  ")}\n`);
  if (r.isError) throw new Error(`${name} failed`);
  return text;
}

try {
  const { tools } = await client.listTools();
  console.log(`studio tools: ${tools.map((t) => t.name).filter((n) => n.startsWith("studio_")).join(", ")}\n`);
  await call("studio_state");
  await call("studio_go", { scene: "orbit", beat: 2, t: 1 });
  await call("studio_go", { transition: { to: 2, p: 0.5 } });
  const posted = await call("studio_comment", { text: "The ink wipe could be a touch faster here." });
  const id = /new thread (\w+)/.exec(posted)![1];
  await call("studio_comment", { replyTo: id, text: "Tried 0.8 s: reads better." });
  await call("studio_comments");
} finally {
  await client.close();
}
