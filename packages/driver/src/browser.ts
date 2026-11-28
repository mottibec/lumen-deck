// Chromium on the real GPU. Plain headless Chromium falls back to SwiftShader, which hides both
// the look and the performance of a GPU-rendered deck, so ANGLE is pointed at the native API.
import { createRequire } from "node:module";
import { join } from "node:path";
import type { Browser, BrowserType, LaunchOptions } from "playwright";

export const ANGLE = process.platform === "darwin" ? "metal" : process.platform === "win32" ? "d3d11" : "vulkan";
export const GPU_ARGS = [`--use-angle=${ANGLE}`, "--enable-gpu", "--ignore-gpu-blocklist", "--enable-unsafe-swiftshader", "--autoplay-policy=no-user-gesture-required"];

/** The project's Playwright if it has one (matching its installed browsers), else ours. */
export function chromium(): BrowserType {
  for (const from of [join(process.cwd(), "package.json"), import.meta.url]) {
    try {
      return (createRequire(from)("playwright") as typeof import("playwright")).chromium;
    } catch {}
  }
  throw new Error("Playwright not found: npm i -D playwright && npx playwright install chromium");
}

export interface LaunchOpts {
  headed?: boolean;
  /** Extra Chromium switches (e.g. a window size for rehearsals). */
  args?: string[];
}

const shared = new Map<string, Promise<Browser>>();

/**
 * One browser per mode, launched on first use and reused. Headless runs the full Chromium build
 * (`channel: "chromium"`) rather than the headless shell, whose GPU path is less complete.
 */
export function launch(opts: LaunchOpts = {}): Promise<Browser> {
  const key = JSON.stringify([!!opts.headed, opts.args ?? []]);
  let b = shared.get(key);
  if (!b) {
    const o: LaunchOptions = { headless: !opts.headed, channel: "chromium", args: [...GPU_ARGS, ...(opts.args ?? [])] };
    b = chromium().launch(o);
    b.then((br) => br.on("disconnected", () => shared.delete(key)), () => shared.delete(key));
    shared.set(key, b);
  }
  return b;
}

export async function closeBrowsers(): Promise<void> {
  const all = [...shared.values()];
  shared.clear();
  await Promise.all(all.map((b) => b.then((br) => br.close()).catch(() => {})));
}
