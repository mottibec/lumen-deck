// `studio rehearse`: the deck as presented (audio, UI, adaptive quality) in a real headed
// Chromium on the GPU, with a live frame-time readout and a summary per beat at the end.
import { Driver, frameStats, parseSize } from "@lumen-deck/driver";

export async function rehearse(target: string, o: { size?: string; secs?: number; budget?: number }): Promise<void> {
  const [w, h] = parseSize(o.size, "1920x1080");
  const d = await Driver.open(target, {
    headed: true,
    headless: false,
    freeViewport: true,
    size: `${w}x${h}`,
    args: [`--window-size=${w},${h}`, "--window-position=0,0"],
  });
  const info = await d.info();
  // The deck measures the display it runs on: judge frames against that refresh by default.
  const hz = await d.page.evaluate(() => window.deck!.refreshHz ?? 0).catch(() => 0);
  const budget = o.budget ?? (hz ? +(1000 / hz).toFixed(1) : 8.3);
  console.log(`rehearsing ${info.title} · ${info.renderer} · display ${hz ? `${hz} Hz` : "refresh unknown"} · budget ${budget} ms`);
  console.log("present in the window (→ / space, ← back, a autoplay, f fullscreen); close it or press Ctrl+C to finish\n");
  const all: number[] = [];
  const byBeat = new Map<string, number[]>();
  let stop = false;
  const end = o.secs ? Date.now() + o.secs * 1000 : Infinity;
  process.once("SIGINT", () => (stop = true));
  d.page.once("close", () => (stop = true));
  while (!stop && Date.now() < end) {
    await new Promise((r) => setTimeout(r, 1000));
    if (stop) break;
    const s = await d.page
      .evaluate(() => {
        const deck = window.deck!;
        return { times: deck.takeFrameTimes(), scene: deck.config.scenes[deck.scene].id, beat: deck.beat + 1 };
      })
      .catch(() => null);
    if (!s) break;
    if (!s.times.length) {
      process.stdout.write(`\r  ${s.scene}-${s.beat}  idle\x1b[K`);
      continue;
    }
    all.push(...s.times);
    const key = `${s.scene}-${s.beat}`;
    byBeat.set(key, [...(byBeat.get(key) ?? []), ...s.times]);
    const st = frameStats(s.times, budget);
    process.stdout.write(
      `\r  ${key.padEnd(18)} ${st.fps.toFixed(0).padStart(4)} fps  median ${st.median.toFixed(1)}  p95 ${st.p95.toFixed(1)}  max ${st.max.toFixed(1)} ms  hitches ${st.hitches}\x1b[K`,
    );
  }
  process.stdout.write("\n\n");
  await d.close().catch(() => {});
  if (!all.length) return console.log("no frames recorded");
  const t = frameStats(all, budget);
  console.log(`overall: ${t.frames} frames  ${t.fps.toFixed(0)} fps  median ${t.median.toFixed(1)}  p95 ${t.p95.toFixed(1)}  p99 ${t.p99.toFixed(1)}  max ${t.max.toFixed(1)} ms  hitches ${t.hitches}  over ${budget} ms: ${t.overBudget}`);
  for (const [k, v] of byBeat) {
    const s = frameStats(v, budget);
    console.log(`  ${k.padEnd(18)} ${String(s.frames).padStart(5)} frames  median ${s.median.toFixed(1)}  p95 ${s.p95.toFixed(1)}  max ${s.max.toFixed(1)}  hitches ${s.hitches}`);
  }
}
