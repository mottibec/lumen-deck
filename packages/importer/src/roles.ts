// Text roles for blocks that don't carry them (PPTX text boxes outside placeholders, PDF text):
// title by size and position, subtitle under it, short column headings, small captions.
import { DESIGN, plainText, type Block, type TextBlock } from "./ir.ts";

/** Title / subtitle / caption for text that isn't in a placeholder, by size and position. */
export function assignRoles(blocks: Block[]): void {
  const texts = blocks.filter((b): b is TextBlock => b.kind === "text");
  const maxSize = (b: TextBlock) => Math.max(...b.paragraphs.flatMap((p) => p.runs.map((r) => r.size ?? 0)));
  const wordsIn = (b: TextBlock) => b.paragraphs.map(plainText).join(" ").split(/\s+/).filter(Boolean).length;
  let title = texts.find((b) => b.role === "title");
  if (!title) {
    const cands = texts.filter((b) => b.role === "other" && !b.paragraphs.some((p) => p.bullet) && wordsIn(b) <= 14);
    title = cands.sort((a, b) => maxSize(b) - maxSize(a) || (a.box?.y ?? 0) - (b.box?.y ?? 0))[0];
    if (title && maxSize(title) >= 44) title.role = "title";
    else title = undefined;
  }
  const ts = title ? maxSize(title) : 0;
  for (const b of texts) {
    if (b.role !== "other") continue;
    const s = maxSize(b), w = wordsIn(b), bullets = b.paragraphs.some((p) => p.bullet);
    const below = texts.find((o) => o !== b && o.box && b.box && o.box.y >= b.box.y + b.box.h * 0.8 && o.box.y - (b.box.y + b.box.h) < 60 && Math.abs(o.box.x - b.box.x) < 40);
    if (!bullets && w <= 6 && below && b.box!.w < DESIGN.w * 0.6) b.role = "heading";
    else if (title && !bullets && w <= 16 && s >= ts * 0.45 && s < ts && b.box && title.box && b.box.w >= title.box.w * 0.6 && b.box.y > title.box.y && b.box.y - (title.box.y + title.box.h) < 160 && !texts.some((t) => t.role === "subtitle")) b.role = "subtitle";
    else if (s <= 28 && w <= 30) b.role = "caption";
    else b.role = "body";
  }
}
