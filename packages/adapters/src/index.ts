// @lumen-deck/adapters, browser side: protocol handles for decks not built with the engine.
// The injected bundle (src/browser.ts) uses these; they can also be imported directly.
export { VirtualClock, type Scope } from "./clock";
export { virtualAdapter, virtualDeck } from "./virtual";
export { revealAdapter, revealDeck, detectReveal } from "./reveal";
export { slidevAdapter, slidevDeck } from "./slidev";
export { impressAdapter, impressDeck } from "./impress";
export { ADAPTERS, adapterName, adapters, detect, nativeDeck, type AdapterName } from "./select";
export { readOptions, chaptersOf, parseChapters, type AdapterOptions, type Chapter } from "./options";
export { domPick, domPickRect, emitter, pageView, mainCanvas, frameTimes, until } from "./dom";
