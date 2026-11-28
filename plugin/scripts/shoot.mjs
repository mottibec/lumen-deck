#!/usr/bin/env node
// Screenshot a GPU-rendered page on the real GPU: one frame, or a strip across time.
//   node shoot.mjs <url | page.html[#route]> [--out shots/name.png] [--size 1920x1080]
//        [--wait 2]              seconds to let it play before the first frame
//        [--eval "<js>"]         run in the page first (seek the deck, set a beat, pause …)
//        [--frames 6 --every .5] a contact strip: N frames, S seconds apart, one PNG each
//        [--headed]
// Prints the files written, the GPU in use, and any console errors / page errors.
import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { args, gpuBrowser, open, renderer, settle, size } from "./lib.mjs";

const { flags, pos } = args(process.argv.slice(2));
if (!pos[0]) {
  console.log("usage: shoot.mjs <url | page.html[#route]> [--out f.png] [--size WxH] [--wait s] [--eval js] [--frames n --every s]");
  process.exit(1);
}
const [w, h] = size(flags.size);
const out = flags.out ?? `shots/shot-${w}x${h}.png`;
const frames = Number(flags.frames ?? 1), every = Number(flags.every ?? 0.5);

const site = await open(pos[0]);
const browser = await gpuBrowser({ headed: !!flags.headed });
const page = await browser.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: 1 });
const problems = [];
page.on("console", (m) => (m.type() === "error" || m.type() === "warning") && problems.push(`${m.type()}: ${m.text()}`));
page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
try {
  await page.goto(site.url);
  await settle(page);
  if (flags.eval) await page.evaluate(flags.eval);
  await page.waitForTimeout(Number(flags.wait ?? 0) * 1000);
  await mkdir(dirname(out), { recursive: true });
  for (let i = 0; i < frames; i++) {
    const file = frames > 1 ? out.replace(/(\.png)?$/, `-${String(i).padStart(2, "0")}.png`) : out;
    await page.screenshot({ path: file });
    console.log(file);
    if (i < frames - 1) await page.waitForTimeout(every * 1000);
  }
  console.log(`gpu: ${await renderer(page)}`);
} finally {
  for (const p of problems.slice(0, 20)) console.log(`  ${p}`);
  await browser.close();
  site.close();
}
