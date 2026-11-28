// Shared bits for the studio scripts: find the project's Playwright, serve a local file, launch
// Chromium on the real GPU (headless Chromium otherwise falls back to a software rasteriser).
import { createRequire } from "node:module";
import { createServer } from "node:http";
import { existsSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, extname, join, resolve, basename } from "node:path";

export function args(argv) {
  const flags = {}, pos = [];
  for (let i = 0; i < argv.length; i++) argv[i].startsWith("--") ? (flags[argv[i].slice(2)] = argv[i + 1]?.startsWith("--") || argv[i + 1] === undefined ? "1" : argv[++i]) : pos.push(argv[i]);
  return { flags, pos };
}

export function playwright() {
  for (const from of [join(process.cwd(), "package.json"), import.meta.url]) {
    try {
      return createRequire(from)("playwright");
    } catch {}
  }
  console.error("Playwright not found. In the presentation's project: npm i -D playwright && npx playwright install chromium");
  process.exit(2);
}

const TYPES = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json", ".png": "image/png", ".jpg": "image/jpeg", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".woff": "font/woff", ".glsl": "text/plain", ".wasm": "application/wasm", ".mp3": "audio/mpeg", ".ogg": "audio/ogg" };

/** A URL as given, or a local .html file served (with its folder) on a free localhost port. */
export async function open(target) {
  if (/^https?:\/\//.test(target)) return { url: target, close() {} };
  const [file, hash = ""] = target.split(/(?=[#?])/);
  const path = resolve(file);
  if (!existsSync(path) || !statSync(path).isFile()) throw new Error(`no such page: ${file}`);
  const root = dirname(path);
  const srv = createServer(async (req, res) => {
    const p = join(root, decodeURIComponent(new URL(req.url, "http://x").pathname));
    try {
      res.writeHead(200, { "content-type": TYPES[extname(p)] ?? "application/octet-stream" }).end(await readFile(p));
    } catch {
      res.writeHead(404).end();
    }
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${srv.address().port}/${basename(path)}${hash}`, close: () => srv.close() };
}

export async function gpuBrowser({ headed = false } = {}) {
  const angle = process.platform === "darwin" ? "metal" : process.platform === "win32" ? "d3d11" : "vulkan";
  return playwright().chromium.launch({
    headless: !headed,
    args: [`--use-angle=${angle}`, "--enable-gpu", "--ignore-gpu-blocklist", "--enable-unsafe-swiftshader", "--autoplay-policy=no-user-gesture-required"],
  });
}

export const size = (s, d = "1920x1080") => (s ?? d).split("x").map(Number);

/** Wait for `window.ready === true` if the page sets it, otherwise for the load event + a beat. */
export async function settle(page, ms = 60000) {
  await page.waitForLoadState("load");
  const hasReady = await page.evaluate("'ready' in window");
  if (hasReady) await page.waitForFunction("window.ready === true", null, { timeout: ms });
  await page.waitForTimeout(500);
}

export async function renderer(page) {
  return page.evaluate(() => {
    const gl = document.createElement("canvas").getContext("webgl2");
    const ext = gl?.getExtension("WEBGL_debug_renderer_info");
    return gl ? gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER) : "no WebGL2";
  });
}
