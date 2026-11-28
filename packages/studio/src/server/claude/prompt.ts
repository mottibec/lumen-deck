// The message Claude gets for a studio request: the person's words, the frame (and the crop of
// their selection) as images, and a compact block saying where in the deck they are looking.
import type { ClaudeRequest, StudioContext } from "./types.ts";

const r = (n: number) => Math.round(n);
const box = (b: { x: number; y: number; w: number; h: number }) => `${r(b.x)},${r(b.y)} ${r(b.w)}×${r(b.h)}`;

export function contextBlock(c: StudioContext, previewUrl: string, images: { frame: boolean; crop: boolean }): string {
  const where = c.transition ? `transition into "${c.transition.to}" at ${Math.round(c.transition.p * 100)}%` : `beat ${c.beat + 1}/${c.beats}, t=${c.t.toFixed(2)}s`;
  const lines = [
    `frame: ${c.route} — scene "${c.scene.id}" (${c.scene.title}), ${where}; viewport ${c.view.w}×${c.view.h}`,
    `preview: ${previewUrl} (dev server, hot reload; deck_open it, don't start another)`,
  ];
  if (c.design) lines.push(`design space ${c.design.w}×${c.design.h}, visible ${r(c.design.x0)},${r(c.design.y0)}–${r(c.design.x1)},${r(c.design.y1)} (boxes below are design units, y down)`);
  if (c.items?.length) {
    lines.push("selected:");
    for (const it of c.items.slice(0, 12)) lines.push(`- ${it.kind} “${it.label.slice(0, 80)}”${it.source ? ` · ${it.source}` : ""}${it.box ? ` · box ${box(it.box)}` : ""}`);
  }
  if (c.region) lines.push(`region: ${box(c.region)}`);
  if (c.pin) lines.push(`pin at ${Math.round(c.pin.x * 100)}% , ${Math.round(c.pin.y * 100)}% of the frame`);
  if (images.frame) lines.push(`image 1: the frame as shown${images.crop ? "; image 2: the selected region at full resolution" : ""}`);
  if (c.note) lines.push(`presenter note: ${c.note.replace(/\s+/g, " ").slice(0, 300)}`);
  lines.push(c.errors?.length ? `open errors:\n${c.errors.slice(0, 5).map((e) => `- ${e.slice(0, 300)}`).join("\n")}` : "open errors: none");
  return `<studio-context>\n${lines.join("\n")}\n</studio-context>`;
}

type Block = { type: "text"; text: string } | { type: "image"; source: { type: "base64"; media_type: "image/png"; data: string } };

export function promptContent(req: ClaudeRequest, previewUrl: string): Block[] {
  const img = (data: string): Block => ({ type: "image", source: { type: "base64", media_type: "image/png", data } });
  const blocks: Block[] = [];
  if (req.frame) blocks.push(img(req.frame));
  if (req.frame && req.crop) blocks.push(img(req.crop));
  blocks.push({ type: "text", text: `${contextBlock(req.context, previewUrl, { frame: !!req.frame, crop: !!(req.frame && req.crop) })}\n\n${req.text}` });
  return blocks;
}

export const SYSTEM_APPEND = `You are working inside lumen-deck's studio: a person is looking at one frame of a GPU-rendered (three.js/WebGL) presentation and asks you to change it. Each request carries a <studio-context> block (route, viewport, the items they selected with their source file:line, the selected region) and images of the frame and of the selected region.
- The engine contract is @lumen-deck/engine's src/types.ts (scenes are pure functions of beat and time; overlay text via ctx.text). Start from the file:line of the selected items.
- Keep edits minimal and in the style of the surrounding code. Do not start dev servers, builds or installs: the dev server is running and hot-reloads the studio.
- Verify with the lumen-deck MCP tools: deck_open the preview URL from the context, then deck_shot the same route at the request's viewport (landscape, e.g. 1920x1080) and at 390x844, and look at the images. Check deck_errors.
- Finish with two or three sentences: what you changed (file:line) and what you saw when verifying.`;
