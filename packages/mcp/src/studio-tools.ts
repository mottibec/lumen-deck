// Studio tools: what an agent can do in the studio a person has open, through its control API —
// read and move their playhead, read the open comment threads, and comment as "Claude". The
// studio is found from `studio` (its URL), LUMEN_DECK_URL (set when the studio starts this
// server for its agents), or the open deck's dev server.
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { Driver } from "@lumen-deck/driver";

interface Reply {
  author: string;
  text: string;
  at: string;
}

interface Pin {
  id: string;
  scene: string;
  beat: number;
  t: number;
  x: number;
  y: number;
  note: string;
  author?: string;
  resolved?: boolean;
  createdAt: string;
  replies?: Reply[];
}

interface State {
  connected: boolean;
  ready?: boolean;
  sceneId?: string;
  sceneTitle?: string;
  beat?: number;
  beats?: number;
  t?: number;
  transition?: { toId: string; p: number } | null;
  playing?: boolean;
  view?: { preset: string; w: number; h: number } | null;
  url?: string;
}

const AUTHOR = "Claude";

const text = (t: string) => ({ content: [{ type: "text" as const, text: t }] });

/** "intro beat 2 @1.25s" (1-based beat, as in routes). */
export function describeState(s: State): string {
  if (!s.connected) return "no studio page is open";
  if (!s.ready) return "the studio is open but its deck isn't ready";
  const where = s.transition ? `the transition into ${s.transition.toId} at p=${s.transition.p}` : `${s.sceneId} (${s.sceneTitle}) beat ${(s.beat ?? 0) + 1}/${s.beats} @${s.t}s`;
  return `${where}${s.playing ? ", playing" : ""}${s.view ? ` · ${s.view.preset} ${s.view.w}x${s.view.h}` : ""}${s.url ? `\n${s.url}` : ""}`;
}

export function formatThreads(pins: Pin[], all = false): string {
  const list = pins.map((p, i) => ({ p, n: i + 1 })).filter(({ p }) => all || !p.resolved);
  if (!list.length) return all ? "no comments" : "no open comments";
  return list
    .map(({ p, n }) => [
      `#${n} [${p.id}]${p.resolved ? " (resolved)" : ""} ${p.author ?? "someone"} on ${p.scene} beat ${p.beat + 1} @${p.t}s, at (${p.x.toFixed(2)}, ${p.y.toFixed(2)}) of the frame: ${p.note}`,
      ...(p.replies ?? []).map((r) => `    ${r.author}: ${r.text}`),
    ].join("\n"))
    .join("\n");
}

export function registerStudioTools(server: McpServer, deck: () => Driver | null): void {
  const studioUrl = (given?: string) => {
    const url = given ?? process.env.LUMEN_DECK_URL ?? (() => {
      const d = deck();
      return d && d.served.kind !== "file" ? `${new URL(d.served.url).origin}/__studio` : undefined;
    })();
    if (!url) throw new Error("no studio: pass studio (e.g. http://localhost:5173/__studio), set LUMEN_DECK_URL, or open the deck's dev server with deck_open");
    return url.replace(/\/+$/, "");
  };
  async function call<T>(studio: string | undefined, path: string, init?: { method: string; body: unknown }): Promise<T> {
    const r = await fetch(`${studioUrl(studio)}/api/${path}`, init && { method: init.method, headers: { "content-type": "application/json" }, body: JSON.stringify(init.body) });
    const body = (await r.json().catch(() => ({}))) as T & { error?: string };
    if (!r.ok) throw new Error(body.error ?? `HTTP ${r.status}`);
    return body;
  }
  const wrap = <A>(fn: (a: A) => Promise<ReturnType<typeof text>>) => async (a: A) => {
    try {
      return await fn(a);
    } catch (e) {
      return { ...text(`error: ${e instanceof Error ? e.message : String(e)}`), isError: true };
    }
  };
  const studio = z.string().optional().describe("The studio's URL, e.g. http://localhost:5173/__studio. Default: LUMEN_DECK_URL, else the open deck's dev server.");

  server.registerTool(
    "studio_state",
    { description: "Where the person's studio is: scene, beat (1-based), seconds into it, playing or not, viewport, and a link to that moment.", inputSchema: { studio } },
    wrap(async (a: { studio?: string }) => text(describeState(await call<State>(a.studio, "state")))),
  );

  server.registerTool(
    "studio_go",
    {
      description: "Move the playhead of the studio the person has open (their view follows), e.g. to show them a change. scene: id or 1-based index; beat 1-based; t seconds into the beat. Or transition { to, p } for the transition into a scene. Returns where it landed.",
      inputSchema: {
        studio,
        scene: z.union([z.string(), z.number().int().min(1)]).optional(),
        beat: z.number().int().min(1).optional(),
        t: z.number().min(0).optional(),
        transition: z.object({ to: z.union([z.string(), z.number().int().min(1)]), p: z.number().min(0).max(1) }).optional(),
        view: z.enum(["hd", "laptop", "projector", "phone", "ultrawide"]).optional(),
        play: z.boolean().optional(),
      },
    },
    wrap(async (a: { studio?: string; scene?: string | number; beat?: number; t?: number; transition?: { to: string | number; p: number }; view?: string; play?: boolean }) => {
      const zero = (x: string | number) => (typeof x === "number" ? x - 1 : x);
      const body = {
        ...(a.scene !== undefined && { scene: zero(a.scene), beat: (a.beat ?? 1) - 1, t: a.t ?? 0 }),
        ...(a.transition && { transition: { to: zero(a.transition.to), p: a.transition.p } }),
        ...(a.view && { view: a.view }),
        ...(a.play !== undefined && { play: a.play }),
      };
      const r = await call<{ state: State }>(a.studio, "go", { method: "POST", body });
      return text(`now at ${describeState({ ...r.state, connected: true })}`);
    }),
  );

  server.registerTool(
    "studio_comments",
    { description: "The comment threads people left on the deck (open ones; all: true includes resolved): number, id, author, scene, beat, time, where on the frame, the note and its replies.", inputSchema: { studio, all: z.boolean().optional() } },
    wrap(async (a: { studio?: string; all?: boolean }) => text(formatThreads(await call<Pin[]>(a.studio, "pins"), a.all))),
  );

  server.registerTool(
    "studio_comment",
    {
      description: `Post into the studio's shared comments as "${AUTHOR}": a reply to a thread (replyTo: its id from studio_comments), or a new thread on a frame (default: where the person's playhead is, mid-frame). Everyone in the studio sees it at once.`,
      inputSchema: {
        studio,
        text: z.string().min(1),
        replyTo: z.string().optional().describe("Thread id to reply to."),
        scene: z.string().optional().describe("Scene id for a new thread. Default: the studio's current scene."),
        beat: z.number().int().min(1).optional(),
        t: z.number().min(0).optional(),
        x: z.number().min(0).max(1).optional().describe("0..1 from the frame's left. Default 0.5."),
        y: z.number().min(0).max(1).optional().describe("0..1 from the frame's top. Default 0.5."),
      },
    },
    wrap(async (a: { studio?: string; text: string; replyTo?: string; scene?: string; beat?: number; t?: number; x?: number; y?: number }) => {
      if (a.replyTo) {
        const p = await call<Pin>(a.studio, `pins/${encodeURIComponent(a.replyTo)}`, { method: "PATCH", body: { reply: { author: AUTHOR, text: a.text } } });
        return text(`replied in thread ${p.id} (${p.author ?? "someone"}: ${p.note})`);
      }
      let { scene, beat, t } = a;
      if (scene === undefined) {
        const s = await call<State>(a.studio, "state");
        if (!s.connected || !s.ready || !s.sceneId) throw new Error("no scene given and no studio open to take it from");
        scene = s.transition?.toId ?? s.sceneId;
        beat ??= (s.transition ? 0 : (s.beat ?? 0)) + 1;
        t ??= s.transition ? 0 : s.t;
      }
      const p = await call<Pin>(a.studio, "pins", { method: "POST", body: { scene, beat: (beat ?? 1) - 1, t: t ?? 0, x: a.x ?? 0.5, y: a.y ?? 0.5, note: a.text, author: AUTHOR } });
      return text(`new thread ${p.id} on ${p.scene} beat ${p.beat + 1} @${p.t}s`);
    }),
  );
}
