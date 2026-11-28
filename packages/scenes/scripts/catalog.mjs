#!/usr/bin/env node
// Previews for every catalog entry into packages/scenes/previews/: a still `<id>.png` (1280×720)
// and four small frames `<id>-<n>.png` (480×270) that the studio's Library cycles on hover. Builds
// the gallery, then shoots its `?catalog` deck in one real-GPU browser.
//   npm run catalog -w @lumen-deck/scenes [-- --frames-only] [-- --only bigNumber,inkWipe] [-- --no-build]
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { args, gpuBrowser, open, renderer, settle } from "../../../plugin/scripts/lib.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../../..");
const out = resolve(here, "../previews");
const { flags } = args(process.argv.slice(2));
const only = flags.only ? new Set(flags.only.split(",")) : null;
mkdirSync(out, { recursive: true });
if (!flags["no-build"]) execFileSync("npm", ["run", "build", "-w", "@lumen-deck/example-gallery"], { cwd: root, stdio: "inherit" });

// Where each entry looks its best ([beat, seconds]), and the four frames of its hover loop.
const SCENES = {
  kineticTitle: [[1, 2], [[0, 0.5], [0, 1.6], [1, 0.8], [1, 2.4]]],
  stormToLogo: [[2, 5], [[0, 2.5], [1, 2], [1, 5], [2, 5]]],
  phoneReveal: [[1, 1.5], [[0, 1.5], [0, 4], [1, 1.5], [2, 2]]],
  hologramBuild: [[1, 4], [[0, 2], [1, 1.5], [1, 4], [2, 3]]],
  workStorm: [[2, 6], [[0, 3], [1, 4], [2, 3], [2, 7]]],
  bigNumber: [[1, 2.6], [[0, 0.6], [0, 1.6], [0, 3], [1, 2.6]]],
  globeFlight: [[0, 3], [[0, 3], [1, 3], [2, 2], [2, 5]]],
  slideScene: [[1, 3], [[0, 1], [1, 1], [1, 3], [2, 2]]],
};
// Parts are shown where a scene uses them: [scene, beat, seconds]; frames step around that moment.
const PARTS = { GlassCard: ["workStorm", 1, 8], Streaks: ["workStorm", 2, 4.5], Links: ["workStorm", 1, 3.3], Counter: ["bigNumber", 0, 1.2], logoSdf: ["stormToLogo", 1, 5], skyGradient: ["stormToLogo", 2, 5], orbitCamera: ["hologramBuild", 2, 4], flight: ["globeFlight", 2, 3] };
const TRANSITIONS = ["cloudDive", "lightLeak", "inkWipe", "glitchCut"];
const POSTS = ["cinematic", "neon", "film", "clean", "night", "day"];

const go = (scene, beat, t) => `deck.go(${JSON.stringify(scene)}, ${beat}, ${t}); deck.pause()`;
const jobs = [
  ...Object.entries(SCENES).map(([id, [still, frames]]) => ({ id, still: go(id, ...still), frames: frames.map((f) => go(id, ...f)) })),
  ...Object.entries(PARTS).map(([id, [s, b, t]]) => ({ id, still: go(s, b, t), frames: [-1.2, -0.4, 0.4, 1.2].map((d) => go(s, b, Math.max(0, t + d))) })),
  ...TRANSITIONS.map((id) => ({ id, still: `deck.showTransition('to-${id}', 0.5)`, frames: [0.15, 0.4, 0.65, 0.9].map((p) => `deck.showTransition('to-${id}', ${p})`) })),
  ...POSTS.map((p) => ({ id: `post.${p}`, still: go(`post.${p}`, 1, 2), frames: [[0, 0.8], [0, 2], [1, 1], [1, 2.5]].map(([b, t]) => go(`post.${p}`, b, t)) })),
].filter((j) => !only || only.has(j.id));

const site = await open(join(root, "examples/gallery/dist/index.html?catalog"));
const browser = await gpuBrowser();
const problems = [];
try {
  const shoot = async (page, js, file) => {
    await page.evaluate(js);
    await page.evaluate("window.deck.settled ? window.deck.settled() : null");
    await page.evaluate("new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))");
    await page.waitForTimeout(250);
    await page.screenshot({ path: file });
    console.log(file);
  };
  const pageOf = async (w, h, scale) => {
    const page = await browser.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: scale });
    page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
    await page.goto(site.url);
    await settle(page);
    return page;
  };
  if (!flags["frames-only"]) {
    const page = await pageOf(1280, 720, 1);
    for (const j of jobs) await shoot(page, j.still, join(out, `${j.id}.png`));
    console.log(`gpu: ${await renderer(page)}`);
    await page.close();
  }
  // The deck is laid out at 1280×720 and rendered at 480×270.
  const small = await pageOf(1280, 720, 0.375);
  for (const j of jobs) for (const [n, js] of j.frames.entries()) await shoot(small, js, join(out, `${j.id}-${n}.png`));
} finally {
  for (const p of problems.slice(0, 20)) console.log(`  ${p}`);
  await browser.close();
  site.close();
}
