// The injected bundle: runs as the first script in <head>. Installs the virtual clock before
// the page's own scripts, then, once the page has loaded, picks an adapter and puts a protocol
// handle on `window.deck` (and `window.ready = true`). A native lumen-deck deck is left alone.
import type { DeckHandle } from "@lumen-deck/protocol";
import { VirtualClock, type Scope } from "./clock";
import { readOptions } from "./options";
import { adapterName, adapters, detect } from "./select";

declare global {
  interface Window {
    __lumenDeck?: { clock: VirtualClock; adapter: string | null; error?: string };
  }
}

type W = Window & { deck?: unknown; ready?: boolean; __studio?: { errors: unknown[]; listeners: Set<(e: unknown) => void> } };
const w = window as W;

/** The studio's error hook (its Vite plugin injects the same one into decks it serves itself). */
function studioHook() {
  if (!new URLSearchParams(location.search).has("studio") || w.__studio) return;
  const s = (w.__studio = { errors: [] as unknown[], listeners: new Set<(e: unknown) => void>() });
  const push = (e: unknown) => {
    s.errors.push(e);
    for (const f of s.listeners) f(e);
  };
  addEventListener("error", (e) => push({ kind: "runtime", message: e.message, stack: e.error?.stack, file: e.filename, line: e.lineno }));
  addEventListener("unhandledrejection", (e) => push({ kind: "runtime", message: String(e.reason?.message ?? e.reason), stack: e.reason?.stack }));
}

/** Options the server put on this script's own URL (`adapter.js?o=<json>`). */
function injected() {
  const src = (document.currentScript as HTMLScriptElement | null)?.src;
  const raw = src ? new URL(src).searchParams.get("o") : null;
  try {
    return { ...w.__LUMEN_DECK_ADAPTER__, ...(raw ? JSON.parse(raw) : {}) };
  } catch {
    return w.__LUMEN_DECK_ADAPTER__;
  }
}
const fromServer = injected();

const loaded = () => new Promise<void>((r) => (document.readyState === "complete" ? r() : addEventListener("load", () => r(), { once: true })));

async function main() {
  const o = readOptions(location.search, fromServer);
  let name: ReturnType<typeof adapterName>;
  try {
    name = adapterName(o.adapter);
  } catch (e) {
    console.error(`[lumen-deck] ${(e as Error).message}`);
    name = "auto";
  }
  if (name === "none") return;
  studioHook();
  const clock = new VirtualClock(window as unknown as Scope).install();
  const state: NonNullable<Window["__lumenDeck"]> = (w.__lumenDeck = { clock, adapter: null });
  // Claimed from the first moment so page time starts on the clock; while it plays it is
  // indistinguishable from real time, so handing it back to a native deck later is seamless.
  if (name !== "engine") clock.claim();
  await loaded();
  if (name === "engine") return void clock.release();
  const picked = name === "auto" ? await detect(clock, o) : name;
  if (picked === "engine") {
    clock.release();
    state.adapter = "engine";
    return;
  }
  let deck: DeckHandle;
  try {
    deck = await adapters(clock, o)[picked].install();
  } catch (e) {
    state.error = `${picked}: ${(e as Error).message}`;
    console.error(`[lumen-deck] adapter ${picked} failed, using the virtual clock: ${(e as Error).message}`);
    deck = await adapters(clock, o).virtual.install();
  }
  await document.fonts?.ready;
  clock.flush();
  state.adapter = deck.adapter ?? picked;
  w.deck = deck;
  w.ready = true;
  console.info(`[lumen-deck] ${state.adapter} adapter · ${deck.config.scenes.length} scene(s)`);
}

void main();
