// Realtime collaboration: one Yjs document per project, synced to every studio over a websocket
// (the y-protocols sync and awareness messages, as y-websocket speaks them). Comment threads live
// in it (`pins`: id → Y.Map, replies in a Y.Array); presence (names, cursors, playheads) is
// awareness only and never stored. The document is saved to `.studio/collab/<doc>.yjs` (debounced)
// and the threads are mirrored to `.studio/pins.json` so people and agents can read them as JSON.
import { existsSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import * as Y from "yjs";
import * as sync from "y-protocols/sync";
import * as awarenessProtocol from "y-protocols/awareness";
import * as encoding from "lib0/encoding";
import * as decoding from "lib0/decoding";
import type { WebSocket } from "ws";
import type { Role } from "./share.ts";

export const MSG_SYNC = 0;
export const MSG_AWARENESS = 1;

export interface Reply {
  id: string;
  author: string;
  color?: string;
  text: string;
  at: string;
}

export interface Pin {
  id: string;
  /** Deck id when the studio has several decks. */
  deck?: string;
  scene: string;
  beat: number;
  t: number;
  /** Position in the frame, 0..1 from the top left. */
  x: number;
  y: number;
  note: string;
  /** Viewport the pin was dropped in, e.g. "1920x1080". */
  view?: string;
  author?: string;
  color?: string;
  resolved?: boolean;
  createdAt: string;
  /** A small JPEG data URL of the frame. */
  thumb?: string;
  replies?: Reply[];
}

const PIN_FIELDS = ["id", "deck", "scene", "beat", "t", "x", "y", "note", "view", "author", "color", "resolved", "createdAt", "thumb"] as const;

export const rid = () => Math.random().toString(36).slice(2, 10);

async function atomic(file: string, data: string | Uint8Array) {
  await mkdir(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  await writeFile(tmp, data);
  await rename(tmp, file);
}

export function pinMap(p: Pin): Y.Map<unknown> {
  const m = new Y.Map<unknown>();
  for (const k of PIN_FIELDS) if (p[k] !== undefined) m.set(k, p[k]);
  const replies = new Y.Array<Reply>();
  replies.push(p.replies ?? []);
  m.set("replies", replies);
  return m;
}

export function pinsOf(doc: Y.Doc): Pin[] {
  const out: Pin[] = [];
  doc.getMap<Y.Map<unknown>>("pins").forEach((m) => {
    if (!(m instanceof Y.Map)) return;
    const p = m.toJSON() as Pin;
    out.push(p);
  });
  return out.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

interface Conn {
  ws: WebSocket;
  ids: Set<number>;
  role: Role;
  /** Threads and replies this connection created (a viewer may change only these). */
  own: Set<string>;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * After a viewer's update (applied inside the current transaction): put back whatever it changed
 * that isn't theirs. Viewers may add threads and replies, and change or delete only the threads
 * and replies they created on this connection. Returns what was refused.
 */
export function rewindForeign(doc: Y.Doc, before: Pin[], own: Set<string>): string[] {
  const map = doc.getMap<Y.Map<unknown>>("pins");
  const after = new Map(pinsOf(doc).map((p) => [p.id, p]));
  const refused: string[] = [];
  for (const p of after.values()) {
    if (before.some((b) => b.id === p.id)) continue;
    own.add(p.id);
    for (const r of p.replies ?? []) own.add(r.id);
  }
  for (const b of before) {
    const a = after.get(b.id);
    if (!a) {
      if (!own.has(b.id)) {
        map.set(b.id, pinMap(b));
        refused.push(`delete ${b.id}`);
      }
      continue;
    }
    const m = map.get(b.id)!;
    if (!own.has(b.id))
      for (const k of PIN_FIELDS) {
        if (same(a[k], b[k])) continue;
        if (b[k] === undefined) m.delete(k);
        else m.set(k, b[k]);
        refused.push(`${k} of ${b.id}`);
      }
    // Replies: new ones are allowed (and become theirs); others' must stay as they were.
    const was = new Map((b.replies ?? []).map((r) => [r.id, r]));
    const now = a.replies ?? [];
    for (const r of now) if (!was.has(r.id)) own.add(r.id);
    const byId = new Map(now.map((r) => [r.id, r]));
    const want = [...(b.replies ?? []).flatMap((r) => (own.has(r.id) ? (byId.has(r.id) ? [byId.get(r.id)!] : []) : [r])), ...now.filter((r) => !was.has(r.id))];
    let arr = m.get("replies");
    if (same(want, now) && arr instanceof Y.Array) continue;
    if (!(arr instanceof Y.Array)) m.set("replies", (arr = new Y.Array<Reply>()));
    const list = arr as Y.Array<Reply>;
    list.delete(0, list.length);
    list.insert(0, want);
    refused.push(`replies of ${b.id}`);
  }
  return refused;
}

export class Room {
  readonly doc = new Y.Doc();
  readonly awareness: awarenessProtocol.Awareness;
  private conns = new Set<Conn>();
  private saveTimer: NodeJS.Timeout | null = null;
  private loaded: Promise<void>;

  readonly file: string;
  private mirror?: { file: string; legacy?: string };
  private debounceMs: number;

  constructor(file: string, mirror?: { file: string; legacy?: string }, debounceMs = 400) {
    this.file = file;
    this.mirror = mirror;
    this.debounceMs = debounceMs;
    this.awareness = new awarenessProtocol.Awareness(this.doc);
    this.awareness.setLocalState(null);
    this.loaded = this.load();
    this.doc.on("update", (update: Uint8Array, origin: unknown) => {
      const e = encoding.createEncoder();
      encoding.writeVarUint(e, MSG_SYNC);
      sync.writeUpdate(e, update);
      this.send(encoding.toUint8Array(e), origin);
      this.scheduleSave();
    });
    this.awareness.on("update", ({ added, updated, removed }: { added: number[]; updated: number[]; removed: number[] }, origin: unknown) => {
      const changed = [...added, ...updated, ...removed];
      const conn = [...this.conns].find((c) => c.ws === origin);
      if (conn) {
        for (const id of added) conn.ids.add(id);
        for (const id of removed) conn.ids.delete(id);
      }
      const e = encoding.createEncoder();
      encoding.writeVarUint(e, MSG_AWARENESS);
      encoding.writeVarUint8Array(e, awarenessProtocol.encodeAwarenessUpdate(this.awareness, changed));
      this.send(encoding.toUint8Array(e));
    });
  }

  ready() {
    return this.loaded;
  }

  private async load() {
    try {
      Y.applyUpdate(this.doc, new Uint8Array(await readFile(this.file)), "load");
      return;
    } catch {
      /* no saved document yet */
    }
    // First run with collaboration: bring in the pins written by earlier versions, once.
    const legacy = this.mirror?.legacy;
    if (legacy && existsSync(legacy)) {
      try {
        const pins = JSON.parse(await readFile(legacy, "utf8")) as Pin[];
        const map = this.doc.getMap<Y.Map<unknown>>("pins");
        this.doc.transact(() => {
          for (const p of pins) if (p?.id && !map.has(p.id)) map.set(p.id, pinMap({ ...p, replies: p.replies ?? [] }));
        }, "migrate");
      } catch {
        /* unreadable: start empty */
      }
    }
    await this.save();
  }

  private scheduleSave() {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => void this.save().catch((e) => console.error(`lumen-deck: could not save ${this.file}: ${e instanceof Error ? e.message : e}`)), this.debounceMs);
  }

  async save() {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = null;
    await atomic(this.file, Y.encodeStateAsUpdate(this.doc));
    if (this.mirror) await atomic(this.mirror.file, JSON.stringify(pinsOf(this.doc), null, 2) + "\n");
  }

  /** Synchronous save on process exit. */
  saveSync() {
    if (!this.saveTimer) return;
    clearTimeout(this.saveTimer);
    this.saveTimer = null;
    const put = (f: string, d: string | Uint8Array) => {
      mkdirSync(dirname(f), { recursive: true });
      writeFileSync(`${f}.tmp`, d);
      renameSync(`${f}.tmp`, f);
    };
    put(this.file, Y.encodeStateAsUpdate(this.doc));
    if (this.mirror) put(this.mirror.file, JSON.stringify(pinsOf(this.doc), null, 2) + "\n");
  }

  /** Save now if a save is pending (on shutdown). */
  async flush() {
    if (this.saveTimer) await this.save();
  }

  get size() {
    return this.conns.size;
  }

  private send(msg: Uint8Array, except?: unknown) {
    for (const c of this.conns) if (c.ws !== except && c.ws.readyState === 1) c.ws.send(msg);
  }

  /** Called with what a viewer's update tried to change and was put back. */
  onRefused: (what: string[]) => void = () => {};

  /** A studio joined: start the sync handshake and send who's here. */
  async join(ws: WebSocket, role: Role = "host") {
    await this.loaded;
    const conn: Conn = { ws, ids: new Set(), role, own: new Set() };
    this.conns.add(conn);
    ws.binaryType = "nodebuffer";
    ws.on("message", (data: Buffer) => {
      try {
        this.receive(conn, new Uint8Array(data));
      } catch {
        ws.close(1003, "bad message");
      }
    });
    ws.on("close", () => {
      this.conns.delete(conn);
      awarenessProtocol.removeAwarenessStates(this.awareness, [...conn.ids], null);
    });
    const e = encoding.createEncoder();
    encoding.writeVarUint(e, MSG_SYNC);
    sync.writeSyncStep1(e, this.doc);
    ws.send(encoding.toUint8Array(e));
    const states = [...this.awareness.getStates().keys()];
    if (states.length) {
      const a = encoding.createEncoder();
      encoding.writeVarUint(a, MSG_AWARENESS);
      encoding.writeVarUint8Array(a, awarenessProtocol.encodeAwarenessUpdate(this.awareness, states));
      ws.send(encoding.toUint8Array(a));
    }
  }

  private receive(conn: Conn, data: Uint8Array) {
    const d = decoding.createDecoder(data);
    const type = decoding.readVarUint(d);
    if (type === MSG_SYNC) {
      const e = encoding.createEncoder();
      encoding.writeVarUint(e, MSG_SYNC);
      if (conn.role !== "viewer") sync.readSyncMessage(d, e, this.doc, conn.ws);
      else if (decoding.readVarUint(d) === sync.messageYjsSyncStep1) sync.readSyncStep1(d, e, this.doc);
      else this.applyGuarded(conn, decoding.readVarUint8Array(d));
      if (encoding.length(e) > 1) conn.ws.send(encoding.toUint8Array(e));
    } else if (type === MSG_AWARENESS) {
      awarenessProtocol.applyAwarenessUpdate(this.awareness, decoding.readVarUint8Array(d), conn.ws);
    }
  }

  /**
   * A viewer's update and the rewind of anything in it that isn't theirs, as one transaction: the
   * others never see the refused state, and the viewer gets the rewind back (origin: not its socket).
   */
  private applyGuarded(conn: Conn, update: Uint8Array) {
    const before = pinsOf(this.doc);
    let refused: string[] = [];
    this.doc.transact(() => {
      Y.applyUpdate(this.doc, update);
      refused = rewindForeign(this.doc, before, conn.own);
    }, conn);
    if (refused.length) this.onRefused(refused);
  }

  /** Everyone's presence, for the API. */
  people(): Record<string, unknown>[] {
    return [...this.awareness.getStates().values()].filter((s) => s && (s as { user?: unknown }).user) as Record<string, unknown>[];
  }

  // ------------------------------------------------------------ pins, for the REST API

  pins(): Pin[] {
    return pinsOf(this.doc);
  }

  addPin(p: Omit<Pin, "id" | "createdAt"> & Partial<Pick<Pin, "id" | "createdAt">>): Pin {
    const pin: Pin = { ...p, id: p.id ?? rid(), createdAt: p.createdAt ?? new Date().toISOString(), replies: p.replies ?? [] };
    this.doc.transact(() => this.doc.getMap<Y.Map<unknown>>("pins").set(pin.id, pinMap(pin)), "api");
    return pin;
  }

  updatePin(id: string, patch: { note?: string; resolved?: boolean; reply?: Omit<Reply, "id" | "at"> }): Pin | null {
    const m = this.doc.getMap<Y.Map<unknown>>("pins").get(id);
    if (!m) return null;
    this.doc.transact(() => {
      if (typeof patch.note === "string") m.set("note", patch.note);
      if (typeof patch.resolved === "boolean") m.set("resolved", patch.resolved);
      if (patch.reply) (m.get("replies") as Y.Array<Reply>).push([{ ...patch.reply, id: rid(), at: new Date().toISOString() }]);
    }, "api");
    return m.toJSON() as Pin;
  }

  deletePin(id: string): boolean {
    const map = this.doc.getMap("pins");
    if (!map.has(id)) return false;
    this.doc.transact(() => map.delete(id), "api");
    return true;
  }

  close() {
    for (const c of this.conns) c.ws.close();
    this.conns.clear();
  }
}

export class Hub {
  private rooms = new Map<string, Room>();

  private dir: string;
  private pinsFile: string;
  private debounceMs: number;

  constructor(dir: string, pinsFile: string, debounceMs = 400) {
    this.dir = dir;
    this.pinsFile = pinsFile;
    this.debounceMs = debounceMs;
  }

  room(name: string): Room {
    let r = this.rooms.get(name);
    if (!r) {
      const main = name === "project";
      r = new Room(join(this.dir, `${name}.yjs`), main ? { file: this.pinsFile, legacy: this.pinsFile } : undefined, this.debounceMs);
      this.rooms.set(name, r);
    }
    return r;
  }

  async flush() {
    await Promise.all([...this.rooms.values()].map((r) => r.flush()));
  }

  saveSync() {
    for (const r of this.rooms.values()) r.saveSync();
  }

  close() {
    for (const r of this.rooms.values()) r.close();
  }
}
