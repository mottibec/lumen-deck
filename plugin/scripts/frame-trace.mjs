#!/usr/bin/env node
// Frame-time trace of a GPU-rendered page on the real GPU: requestAnimationFrame deltas while it
// plays, percentiles, and the slowest frames with whatever `--probe` says the page was doing.
//   node frame-trace.mjs <url | page.html[#route]> [--secs 8] [--size 1920x1080]
//        [--eval "<js>"]        run first (jump to the scene to measure)
//        [--probe "<js expr>"]  sampled every frame, printed next to slow frames (e.g. the beat)
//        [--budget 8.3]         ms per frame to judge against (8.3 = 120 Hz, 16.7 = 60 Hz)
// Headless Chromium paces at 60 Hz, so it shows work per frame, not a 120 Hz display's cadence:
// a frame over the budget here is a dropped frame on the presenter's screen.
import { args, gpuBrowser, open, renderer, settle, size } from "./lib.mjs";

const { flags, pos } = args(process.argv.slice(2));
if (!pos[0]) {
  console.log("usage: frame-trace.mjs <url | page.html[#route]> [--secs 8] [--size WxH] [--eval js] [--probe expr] [--budget ms]");
  process.exit(1);
}
const [w, h] = size(flags.size);
const secs = Number(flags.secs ?? 8), budget = Number(flags.budget ?? 8.3);

const site = await open(pos[0]);
const browser = await gpuBrowser({ headed: !!flags.headed });
const page = await browser.newPage({ viewport: { width: w, height: h } });
try {
  await page.goto(site.url);
  await settle(page);
  if (flags.eval) await page.evaluate(flags.eval);
  await page.waitForTimeout(800);
  const trace = await page.evaluate(
    ([ms, probe]) =>
      new Promise((done) => {
        const read = probe ? new Function(`return (${probe})`) : () => "";
        const out = [];
        let last = performance.now();
        const t0 = last;
        const tick = (now) => {
          let tag = "";
          try {
            tag = JSON.stringify(read());
          } catch {}
          out.push({ t: now - t0, dt: now - last, tag });
          last = now;
          if (now - t0 < ms) requestAnimationFrame(tick);
          else done(out.slice(1));
        };
        requestAnimationFrame(tick);
      }),
    [secs * 1000, flags.probe ?? ""],
  );
  const dts = trace.map((x) => x.dt).sort((a, b) => a - b);
  const pct = (q) => dts[Math.floor(q * (dts.length - 1))].toFixed(1);
  const over = trace.filter((x) => x.dt > Number(pct(0.5)) * 1.5).length;
  console.log(`gpu: ${await renderer(page)}`);
  console.log(`${trace.length} frames in ${secs}s  median ${pct(0.5)}  p95 ${pct(0.95)}  p99 ${pct(0.99)}  max ${dts.at(-1).toFixed(1)} ms   hitches ${over}`);
  console.log("slowest:", trace.slice().sort((a, b) => b.dt - a.dt).slice(0, 10).map((x) => `${x.dt.toFixed(1)}ms@${(x.t / 1000).toFixed(2)}s${x.tag ? ` ${x.tag}` : ""}`).join("  "));
  const vsync = Number(pct(0.5));
  console.log(over ? `✗ ${over} dropped frame(s) at the ${vsync.toFixed(1)} ms vsync this browser runs at` : `✓ no dropped frames at the ${vsync.toFixed(1)} ms vsync this browser runs at`);
  if (budget < vsync * 0.9) console.log(`  headless is paced slower than the ${budget} ms target: confirm in the presenter's real browser at its refresh rate`);
} finally {
  await browser.close();
  site.close();
}
