import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EventEmitter } from "node:events";
import * as Y from "yjs";
import * as sync from "y-protocols/sync";
import * as encoding from "lib0/encoding";
import * as decoding from "lib0/decoding";
import { describe, expect, it } from "vitest";
import { Hub, Room, pinMap, pinsOf, type Pin, type Reply } from "../src/server/collab";

const dir = () => mkdtempSync(join(tmpdir(), "collab-"));
const pin = (id: string, note: string): Pin => ({ id, scene: "intro", beat: 0, t: 1, x: 0.5, y: 0.5, note, createdAt: `2026-01-0${id.length}T00:00:00Z` });

describe("collaboration document", () => {
  it("persists to .yjs (debounced) and mirrors the threads to pins.json", async () => {
    const d = dir();
    const room = new Room(join(d, "collab/project.yjs"), { file: join(d, "pins.json") }, 20);
    await room.ready();
    const p = room.addPin({ scene: "intro", beat: 1, t: 0.5, x: 0.2, y: 0.3, note: "too tight", author: "Dana" });
    room.updatePin(p.id, { reply: { author: "Omer", text: "agreed" } });
    room.updatePin(p.id, { resolved: true });
    await new Promise((r) => setTimeout(r, 80));
    expect(existsSync(join(d, "collab/project.yjs"))).toBe(true);
    const mirror = JSON.parse(readFileSync(join(d, "pins.json"), "utf8")) as Pin[];
    expect(mirror).toHaveLength(1);
    expect(mirror[0]).toMatchObject({ note: "too tight", author: "Dana", resolved: true, replies: [{ author: "Omer", text: "agreed" }] });

    // A new process loads the same state from the .yjs file.
    const again = new Room(join(d, "collab/project.yjs"), { file: join(d, "pins.json") }, 20);
    await again.ready();
    expect(again.pins()[0].replies?.[0].text).toBe("agreed");
  });

  it("migrates the old pins.json once", async () => {
    const d = dir();
    mkdirSync(join(d, "collab"), { recursive: true });
    writeFileSync(join(d, "pins.json"), JSON.stringify([pin("a", "first"), pin("bb", "second")]));
    const hub = new Hub(join(d, "collab"), join(d, "pins.json"), 10);
    const room = hub.room("project");
    await room.ready();
    expect(room.pins().map((p) => p.note)).toEqual(["first", "second"]);
    expect(room.pins()[0].replies).toEqual([]);
    expect(existsSync(join(d, "collab/project.yjs"))).toBe(true);
    // Deleting then reloading doesn't migrate again.
    room.deletePin("a");
    await room.flush();
    const room2 = new Hub(join(d, "collab"), join(d, "pins.json"), 10).room("project");
    await room2.ready();
    expect(room2.pins().map((p) => p.note)).toEqual(["second"]);
  });

  it("merges concurrent replies from two clients", () => {
    const a = new Y.Doc(), b = new Y.Doc();
    a.getMap("pins").set("p1", pinMap(pin("p1", "kerning")));
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
    ((a.getMap("pins").get("p1") as Y.Map<unknown>).get("replies") as Y.Array<unknown>).push([{ id: "r1", author: "Dana", text: "one", at: "1" }]);
    ((b.getMap("pins").get("p1") as Y.Map<unknown>).get("replies") as Y.Array<unknown>).push([{ id: "r2", author: "Omer", text: "two", at: "2" }]);
    Y.applyUpdate(a, Y.encodeStateAsUpdate(b));
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
    expect(pinsOf(a)[0].replies?.map((r) => r.text).sort()).toEqual(["one", "two"]);
    expect(pinsOf(b)).toEqual(pinsOf(a));
  });
});

describe("roles on the shared document", () => {
  /** A studio on the other end of the socket: its own Y.Doc, synced through the room. */
  async function client(room: Room, role: "host" | "editor" | "viewer") {
    const doc = new Y.Doc();
    const ws = Object.assign(new EventEmitter(), {
      readyState: 1,
      binaryType: "",
      send(data: Uint8Array) {
        const d = decoding.createDecoder(data);
        if (decoding.readVarUint(d) !== 0) return;
        const reply = encoding.createEncoder();
        encoding.writeVarUint(reply, 0);
        sync.readSyncMessage(d, reply, doc, "server");
        if (encoding.length(reply) > 1) ws.emit("message", Buffer.from(encoding.toUint8Array(reply)));
      },
      close() {},
    });
    doc.on("update", (u: Uint8Array, origin: unknown) => {
      if (origin === "server") return;
      const e = encoding.createEncoder();
      encoding.writeVarUint(e, 0);
      sync.writeUpdate(e, u);
      ws.emit("message", Buffer.from(encoding.toUint8Array(e)));
    });
    await room.join(ws as never, role);
    // Ask for everything the server has.
    const e = encoding.createEncoder();
    encoding.writeVarUint(e, 0);
    sync.writeSyncStep1(e, doc);
    ws.emit("message", Buffer.from(encoding.toUint8Array(e)));
    const pins = () => doc.getMap<Y.Map<unknown>>("pins");
    return { doc, pins, pin: (id: string) => pins().get(id)!, replies: (id: string) => pins().get(id)!.get("replies") as Y.Array<Reply> };
  }

  it("lets a viewer add threads and replies, and change only their own", async () => {
    const room = new Room(join(dir(), "p.yjs"), undefined, 10_000);
    await room.ready();
    const hostPin = room.addPin({ scene: "intro", beat: 0, t: 1, x: 0.5, y: 0.5, note: "host's note", author: "Host" });
    room.updatePin(hostPin.id, { reply: { author: "Host", text: "first reply" } });
    const refused: string[][] = [];
    room.onRefused = (r) => refused.push(r);
    const viewer = await client(room, "viewer");
    expect(viewer.pin(hostPin.id).get("note")).toBe("host's note");

    // Not theirs: edit, resolve, delete a reply, delete the thread. All put back.
    viewer.pin(hostPin.id).set("note", "vandalised");
    viewer.pin(hostPin.id).set("resolved", true);
    viewer.replies(hostPin.id).delete(0, 1);
    viewer.pins().delete(hostPin.id);
    expect(refused.length).toBe(4);
    expect(room.pins()[0]).toMatchObject({ id: hostPin.id, note: "host's note", replies: [{ text: "first reply" }] });
    expect(room.pins()[0].resolved).toBeUndefined();
    // …and the viewer's own copy is rewound too.
    expect(viewer.pin(hostPin.id).get("note")).toBe("host's note");
    expect(viewer.replies(hostPin.id).toArray().map((r) => r.text)).toEqual(["first reply"]);

    // Theirs: a new thread, a reply on the host's thread; then editing and deleting those.
    refused.length = 0;
    viewer.doc.transact(() => viewer.pins().set("v1", pinMap(pin("v1", "viewer's note"))));
    viewer.replies(hostPin.id).push([{ id: "vr", author: "Viewer", text: "a reply", at: "3" }]);
    viewer.pin("v1").set("note", "viewer's note, edited");
    viewer.replies(hostPin.id).delete(1, 1);
    viewer.pin("v1").set("resolved", true);
    expect(refused).toEqual([]);
    expect(room.pins().find((p) => p.id === "v1")).toMatchObject({ note: "viewer's note, edited", resolved: true });
    expect(room.pins().find((p) => p.id === hostPin.id)!.replies!.map((r) => r.text)).toEqual(["first reply"]);
    viewer.pins().delete("v1");
    expect(room.pins().map((p) => p.id)).toEqual([hostPin.id]);
  });

  it("leaves editors alone", async () => {
    const room = new Room(join(dir(), "p.yjs"), undefined, 10_000);
    await room.ready();
    const p = room.addPin({ scene: "intro", beat: 0, t: 1, x: 0.5, y: 0.5, note: "host's note" });
    const editor = await client(room, "editor");
    editor.pin(p.id).set("note", "edited by an editor");
    expect(room.pins()[0].note).toBe("edited by an editor");
    editor.pins().delete(p.id);
    expect(room.pins()).toEqual([]);
  });
});
