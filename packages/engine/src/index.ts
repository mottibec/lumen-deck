import type { DeckConfig, DeckHandle } from "./types";
import { Deck } from "./deck";

export type * from "./types";
export type { ShaderErrorInfo } from "./errors";
export { ease } from "./ease";
export { clamp, lerp, mix, smoothstep, remap, mulberry32 } from "./math";
export { GLSL } from "./glsl";
export { fontStack } from "./fonts";
export { fade, dissolve, wipe, zoom, match, builtinTransitions } from "./transitions";

declare global {
  interface Window {
    deck?: DeckHandle;
    ready?: boolean;
  }
}

/** Identity, for type inference in deck files. */
export const defineDeck = (config: DeckConfig): DeckConfig => config;

/** Start the deck in `el` (default: document.body). Also sets `window.deck` and `window.ready`. */
export function mount(config: DeckConfig, el: HTMLElement = document.body): DeckHandle {
  window.ready = false;
  const deck = new Deck(config, el);
  window.deck = deck;
  return deck;
}
