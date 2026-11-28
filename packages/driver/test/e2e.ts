// End to end against examples/hello on the real GPU: the built single file and the dev server.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { Driver, closeBrowsers, lumaStats, diff } from "../src/index.ts";

const root = fileURLToPath(new URL("../../..", import.meta.url));
const hello = `${root}examples/hello`;

const npm = process.platform === "win32" ? "npm.cmd" : "npm";
execFileSync(npm, ["run", "build", "-w", "@lumen-deck/example-hello"], { cwd: root, stdio: "ignore" });

async function check(target: string) {
  const t0 = Date.now();
  const d = await Driver.open(target);
  try {
    const info = await d.info();
    assert.equal(info.scenes.length, 4, "hello has 4 scenes");
    assert.deepEqual(info.scenes.map((s) => s.id), ["intro", "orbit", "focus", "adopt"]);
    if (/swiftshader/i.test(info.renderer)) console.warn(`  warning: software renderer (${info.renderer})`);
    const a = await d.shot({ scene: "orbit" });
    const { std } = lumaStats(a);
    assert.ok(std > 5, `shot is not blank (luma spread ${std.toFixed(1)})`);
    const b = await d.shot({ scene: "orbit" });
    assert.equal(diff(a, b).max, 0, "the same moment renders identically");
    // Shader time (uTime, grain) is the scene clock: live playback in between changes nothing.
    const moment = { scene: "intro", beat: 2, t: 0.5 } as const;
    const before = await d.shot(moment), crossBefore = await d.transition({ to: "orbit", p: 0.4 });
    await d.page.evaluate(() => {
      window.deck!.go("intro", 0, 0);
      window.deck!.play();
    });
    await new Promise((r) => setTimeout(r, 3000));
    await d.page.evaluate(() => window.deck!.pause());
    assert.equal(diff(before, await d.shot(moment)).max, 0, "a moment renders the same after live playback");
    assert.equal(diff(crossBefore, await d.transition({ to: "orbit", p: 0.4 })).max, 0, "a transition frame renders the same after live playback");
    assert.deepEqual(d.errors(), []);
    console.log(`ok  ${target.replace(root, "")}  ${info.renderer}  luma spread ${std.toFixed(1)}  ${Date.now() - t0} ms`);
  } finally {
    await d.close();
  }
}

try {
  await check(`${hello}/dist/index.html`);
  await check(hello);
} finally {
  await closeBrowsers();
}
