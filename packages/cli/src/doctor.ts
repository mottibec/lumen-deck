// `studio doctor`: is this machine ready to develop, verify and export decks?
import { existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { chromium, freePort, launch, closeBrowsers, PORTS } from "@lumen-deck/driver";
import { ffmpegPath } from "./export.ts";

type Level = "ok" | "warn" | "fail";
const mark: Record<Level, string> = { ok: "✓", warn: "!", fail: "✗" };

export async function doctor(): Promise<boolean> {
  let healthy = true;
  const say = (level: Level, what: string, detail = "") => {
    if (level === "fail") healthy = false;
    console.log(`${mark[level]} ${what}${detail ? `  ${detail}` : ""}`);
  };

  const major = Number(process.versions.node.split(".")[0]);
  say(major >= 20 ? "ok" : "fail", `Node ${process.versions.node}`, major >= 20 ? "" : "(need ≥ 20)");

  let exe = "";
  try {
    exe = chromium().executablePath();
    say(existsSync(exe) ? "ok" : "fail", "Playwright Chromium", existsSync(exe) ? exe : "missing: npx playwright install chromium");
  } catch (e) {
    say("fail", "Playwright", (e as Error).message);
  }

  if (exe && existsSync(exe)) {
    try {
      const b = await launch();
      const page = await b.newPage();
      const gpu = await page.evaluate(() => {
        const gl = document.createElement("canvas").getContext("webgl2");
        if (!gl) return "no WebGL2";
        const ext = gl.getExtension("WEBGL_debug_renderer_info");
        return String(gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
      });
      await page.close();
      const soft = /swiftshader|llvmpipe|software/i.test(gpu);
      say(gpu === "no WebGL2" ? "fail" : soft ? "warn" : "ok", "GPU", soft ? `${gpu} (software rendering: shots and traces won't match the real GPU)` : gpu);
    } catch (e) {
      say("fail", "GPU check", (e as Error).message.split("\n")[0]);
    } finally {
      await closeBrowsers();
    }
  }

  const ff = ffmpegPath();
  if (ff) {
    const v = spawnSync(ff, ["-version"], { encoding: "utf8" }).stdout.split("\n")[0];
    say("ok", "ffmpeg", `${ff} (${v.replace(/^ffmpeg version (\S+).*/, "$1")})`);
  } else say("warn", "ffmpeg", "not found: needed for `studio export --video` (brew install ffmpeg)");

  let free = 0;
  for (let p = PORTS.from; p <= PORTS.to; p++) if (await freePort(p, p).then(() => true, () => false)) free++;
  const n = PORTS.to - PORTS.from + 1;
  say(free ? (free < n ? "warn" : "ok") : "fail", `ports ${PORTS.from}-${PORTS.to}`, `${free}/${n} free`);
  return healthy;
}
