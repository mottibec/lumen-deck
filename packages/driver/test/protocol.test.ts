import { describe, expect, it } from "vitest";
import type { DeckHandle as EngineDeck } from "@lumen-deck/engine";
import type { DeckHandle as ProtocolDeck } from "@lumen-deck/protocol";
import { PORTS } from "../src/target.ts";

// Compile-time: the engine's handle is a Studio Protocol handle.
export const engineSpeaksProtocol = (d: EngineDeck): ProtocolDeck => d;

describe("targets", () => {
  it("keeps to the port range", () => {
    expect(PORTS.from).toBeLessThanOrEqual(PORTS.to);
  });
});
