import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Options } from "@anthropic-ai/claude-agent-sdk";
import { AgentRunner, toolSummary } from "../src/server/claude/runner";
import { JobStore } from "../src/server/claude/store";
import type { ClaudeMessage, ClaudeRequest, JobEvent } from "../src/server/claude/types";

const context: ClaudeRequest["context"] = { route: "#intro-1@2", scene: { id: "intro", title: "Hello", index: 0 }, beat: 0, beats: 3, t: 2, view: { w: 1920, h: 1080, label: "16:9" } };

/** A stand-in for the SDK's query(): asks once for Bash, edits a file, then finishes. */
function fakeSdk(seen: { prompt?: unknown; options?: Options; bash?: unknown }) {
  return async () => ({
    query: ({ prompt, options }: { prompt: AsyncIterable<unknown>; options: Options }) => (async function* () {
      seen.options = options;
      const it = prompt[Symbol.asyncIterator]();
      seen.prompt = (await it.next()).value;
      yield { type: "system", subtype: "init", session_id: "sess-1", model: "test-model", mcp_servers: [{ name: "lumen-deck", status: "connected" }] };
      seen.bash = await options.canUseTool!("Bash", { command: "ls" }, { signal: options.abortController!.signal, toolUseID: "t0", requestId: "r0" });
      const file = join(options.cwd!, "src/intro.ts");
      yield { type: "assistant", parent_tool_use_id: null, message: { content: [{ type: "text", text: "Warming it up." }, { type: "tool_use", id: "t1", name: "Edit", input: { file_path: file, old_string: "#fff", new_string: "#ffb547" } }] } };
      yield { type: "user", parent_tool_use_id: null, message: { content: [{ type: "tool_result", tool_use_id: "t1", content: "ok" }] } };
      yield { type: "result", subtype: "success", result: "Made it amber.", session_id: "sess-1", total_cost_usd: 0.01, num_turns: 2, duration_ms: 1000 };
      await it.next();
    })(),
  }) as never;
}

function setup(canAsk = true) {
  const root = mkdtempSync(join(tmpdir(), "runner-"));
  const msgs: ClaudeMessage[] = [];
  const seen: Parameters<typeof fakeSdk>[0] = {};
  const store = new JobStore(join(root, ".studio/claude"));
  const runner = new AgentRunner({ store, emit: (m) => msgs.push(m), canAsk: () => canAsk, sdk: fakeSdk(seen) });
  const events = (id: string) => msgs.filter((m): m is Extract<ClaudeMessage, { type: "claude" }> => m.type === "claude" && m.jobId === id).map((m) => m.event);
  const until = async (id: string, pred: (e: JobEvent) => boolean) => {
    for (let i = 0; i < 200 && !events(id).some(pred); i++) await new Promise((r) => setTimeout(r, 5));
    return events(id).find(pred)!;
  };
  return { root, store, runner, seen, events, until };
}

const req: ClaudeRequest = { text: "make this headline warmer", context, frame: Buffer.from("png").toString("base64") };

describe("AgentRunner", () => {
  it("runs a job: prompt with image + context, approval round trip, diff, result, files on disk", async () => {
    const { root, store, runner, seen, events, until } = setup();
    const job = await runner.submit(req, { cwd: root, previewUrl: "http://localhost:5301/" });
    const ask = await until(job.id, (e) => e.kind === "approval");
    expect(ask).toMatchObject({ kind: "approval", tool: "Bash", detail: "Run: ls" });
    expect(runner.answer(job.id, (ask as { id: string }).id, "allow")).toBe(true);
    await until(job.id, (e) => e.kind === "status" && e.status === "done");
    expect(seen.bash).toEqual({ behavior: "allow", updatedInput: { command: "ls" } });
    const content = (seen.prompt as { message: { content: { type: string; text?: string }[] } }).message.content;
    expect(content.map((c) => c.type)).toEqual(["image", "text"]);
    expect(content[1].text).toMatch(/<studio-context>[\s\S]*#intro-1@2[\s\S]*make this headline warmer$/);
    expect(seen.options!.cwd).toBe(root);
    expect(seen.options!.permissionMode).toBe("default");
    expect(events(job.id).map((e) => e.kind)).toEqual(["status", "status", "log", "approval", "approved", "text", "tool", "diff", "result", "status"]);
    expect(events(job.id).find((e) => e.kind === "tool")).toMatchObject({ summary: "Editing src/intro.ts" });
    const saved = await store.get(job.id);
    expect(saved).toMatchObject({ status: "done", sessionId: "sess-1", changed: ["src/intro.ts"], files: ["frame.png"], author: "you" });
    expect(readFileSync(join(root, ".studio/claude/jobs", job.id, "frame.png"), "utf8")).toBe("png");
    expect((await store.list()).map((j) => j.id)).toEqual([job.id]);
  });

  it("denies asks while no studio is open, and when the person denies", async () => {
    const closed = setup(false);
    const a = await closed.runner.submit(req, { cwd: closed.root, previewUrl: "" });
    await closed.until(a.id, (e) => e.kind === "status" && e.status === "done");
    expect(closed.seen.bash).toMatchObject({ behavior: "deny" });

    const open = setup();
    const b = await open.runner.submit(req, { cwd: open.root, previewUrl: "" });
    const ask = await open.until(b.id, (e) => e.kind === "approval");
    open.runner.answer(b.id, (ask as { id: string }).id, "deny");
    await open.until(b.id, (e) => e.kind === "status" && e.status === "done");
    expect(open.seen.bash).toMatchObject({ behavior: "deny" });
  });

  it("'always' covers the rest of the thread; continuing resumes its session", async () => {
    const { root, runner, seen, events, until } = setup();
    const a = await runner.submit(req, { cwd: root, previewUrl: "" });
    const ask = await until(a.id, (e) => e.kind === "approval");
    runner.answer(a.id, (ask as { id: string }).id, "always");
    await until(a.id, (e) => e.kind === "status" && e.status === "done");
    const b = await runner.submit({ ...req, threadId: a.threadId }, { cwd: root, previewUrl: "" });
    await until(b.id, (e) => e.kind === "status" && e.status === "done");
    expect(events(b.id).some((e) => e.kind === "approval")).toBe(false);
    expect(seen.options!.resume).toBe("sess-1");
    expect(b.threadId).toBe(a.threadId);
  });

  it("stop ends a job waiting on an approval; queued jobs in the same tree wait their turn", async () => {
    const { root, runner, until, events } = setup();
    const a = await runner.submit(req, { cwd: root, previewUrl: "" });
    const b = await runner.submit({ ...req, author: "dana" }, { cwd: root, previewUrl: "" });
    await until(a.id, (e) => e.kind === "approval");
    expect(events(b.id).map((e) => e.kind === "status" && e.status)).toEqual(["queued"]);
    expect(b.author).toBe("dana");
    runner.stop(a.id);
    await until(a.id, (e) => e.kind === "status" && e.status === "stopped");
    await until(b.id, (e) => e.kind === "approval");
    runner.stop(b.id);
    await until(b.id, (e) => e.kind === "status" && e.status === "stopped");
    expect(existsSync(join(root, ".studio/claude/index.json"))).toBe(true);
  });

  it("summarises tool calls", () => {
    expect(toolSummary("mcp__lumen-deck__deck_shot", { scene: "intro", beat: 2, t: 0.8, size: "390x844" }, "/p")).toBe("Shooting #intro-2@0.8 at 390x844");
    expect(toolSummary("Write", { file_path: "/p/src/a.ts" }, "/p")).toBe("Writing src/a.ts");
  });
});
