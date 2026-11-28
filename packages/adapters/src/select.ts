// Which adapter drives the page: a native lumen-deck engine deck first, then the framework
// adapters, then the virtual clock on its own. `?adapter=` (or the injected options) overrides.
import type { Adapter, DeckHandle } from "@lumen-deck/protocol";
import type { VirtualClock } from "./clock";
import { until } from "./dom";
import { impressAdapter } from "./impress";
import type { AdapterOptions } from "./options";
import { revealAdapter } from "./reveal";
import { slidevAdapter } from "./slidev";
import { virtualAdapter } from "./virtual";

export const ADAPTERS = ["engine", "reveal", "slidev", "impress", "virtual"] as const;
export type AdapterName = (typeof ADAPTERS)[number];

const ALIASES: Record<string, AdapterName> = { native: "engine", "virtual-clock": "virtual", clock: "virtual", revealjs: "reveal", "reveal.js": "reveal", "impress.js": "impress" };

export function adapterName(s: string | undefined): AdapterName | "auto" | "none" {
  if (!s || s === "auto") return "auto";
  if (s === "none") return "none";
  const n = (ALIASES[s] ?? s) as AdapterName;
  if (!ADAPTERS.includes(n)) throw new Error(`unknown adapter "${s}" (${["auto", "none", ...ADAPTERS].join(", ")})`);
  return n;
}

/** A deck the page set up itself: the lumen-deck engine (or anything speaking the protocol). */
export function nativeDeck(w: { deck?: unknown } = window as never): boolean {
  const d = w.deck as Partial<DeckHandle> | undefined;
  return !!d && typeof d.go === "function" && !!d.config?.scenes && (d.adapter === undefined || d.adapter === "engine");
}

export function adapters(clock: VirtualClock, o: AdapterOptions): Record<Exclude<AdapterName, "engine">, Adapter> {
  return { reveal: revealAdapter(clock, o), slidev: slidevAdapter(clock, o), impress: impressAdapter(clock, o), virtual: virtualAdapter(clock, o) };
}

/**
 * Detect in order, polling for `wait` ms (frameworks start asynchronously). Returns the first
 * name that matches, falling back to the virtual clock.
 */
export async function detect(clock: VirtualClock, o: AdapterOptions, wait = 1500): Promise<AdapterName> {
  const list = adapters(clock, o);
  const order: Exclude<AdapterName, "engine" | "virtual">[] = ["reveal", "slidev", "impress"];
  const found = await until(
    clock,
    () => {
      if (nativeDeck()) return "engine" as const;
      return order.find((n) => {
        try {
          return list[n].detect();
        } catch {
          return false;
        }
      });
    },
    wait,
  );
  return found ?? "virtual";
}
