// A Cloudflare quick tunnel (`cloudflared tunnel --url …`): an encrypted public https URL for
// remote teammates, with no account. It lives as long as the dev server.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";

export function hasCloudflared(bin = "cloudflared"): boolean {
  try {
    return spawnSync(bin, ["--version"], { stdio: "ignore" }).status === 0;
  } catch {
    return false;
  }
}

export interface Tunnel {
  url: string;
  child: ChildProcess;
  stop(): void;
}

export function startTunnel(port: number, bin = "cloudflared", timeoutMs = 30000): Promise<Tunnel> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, ["tunnel", "--no-autoupdate", "--url", `http://localhost:${port}`], { stdio: ["ignore", "pipe", "pipe"] });
    let log = "";
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`cloudflared gave no URL within ${timeoutMs / 1000} s:\n${log.slice(-800)}`));
    }, timeoutMs);
    const onData = (b: Buffer) => {
      log += b.toString();
      const m = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/.exec(log);
      if (!m) return;
      clearTimeout(timer);
      child.stdout?.off("data", onData);
      child.stderr?.off("data", onData);
      // Keep draining so the pipe never fills.
      child.stdout?.resume();
      child.stderr?.resume();
      resolve({ url: m[0], child, stop: () => child.kill() });
    };
    child.stdout?.on("data", onData);
    child.stderr?.on("data", onData);
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`cloudflared exited (${code}):\n${log.slice(-800)}`));
    });
  });
}
