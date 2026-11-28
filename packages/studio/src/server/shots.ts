// Pictures of decks whose frame is the page itself (DOM decks: reveal.js, impress, Slidev — their
// `deck.canvas` is null or `capabilities.capture` is "page"). The studio page can't read their
// pixels, so the dev server renders the same route in a headless real-GPU Chromium through
// @lumen-deck/driver and caches the PNG until the next hot update.
import type { Driver } from "@lumen-deck/driver";

export interface ShotRequest {
  /** Deck URL path on this server. Scene: id or 0-based index; beat 0-based. */
  url: string;
  scene: string | number;
  beat: number;
  t?: number;
  w: number;
  h: number;
}

export class Shots {
  private cache = new Map<string, Promise<Buffer>>();
  private drivers = new Map<string, Promise<Driver>>();
  private chain: Promise<unknown> = Promise.resolve();

  private origin: string;

  constructor(origin: string) {
    this.origin = origin;
  }

  get(r: ShotRequest): Promise<Buffer> {
    const key = JSON.stringify(r);
    let hit = this.cache.get(key);
    if (!hit) {
      hit = this.serial(() => this.take(r));
      hit.catch(() => this.cache.delete(key));
      this.cache.set(key, hit);
      if (this.cache.size > 300) this.cache.delete(this.cache.keys().next().value!);
    }
    return hit;
  }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.chain.then(fn, fn);
    this.chain = next.catch(() => {});
    return next;
  }

  private driver(url: string): Promise<Driver> {
    let d = this.drivers.get(url);
    if (!d) {
      // The driver connects from this machine, so the access check treats it as the host.
      d = import("@lumen-deck/driver").then((m) => m.Driver.open(this.origin + url, { adapter: "none" }));
      d.catch(() => this.drivers.delete(url));
      this.drivers.set(url, d);
    }
    return d;
  }

  private async take(r: ShotRequest): Promise<Buffer> {
    const d = await this.driver(r.url);
    // The driver counts scenes and beats from 1, as routes do; the studio from 0.
    const scene = typeof r.scene === "number" || /^\d+$/.test(r.scene) ? Number(r.scene) + 1 : r.scene;
    return d.shot({ scene, beat: r.beat + 1, t: r.t, size: [r.w, r.h] });
  }

  clear() {
    this.cache.clear();
  }

  closeSync() {
    for (const d of this.drivers.values()) void d.then((x) => x.close()).catch(() => {});
    this.drivers.clear();
  }
}
