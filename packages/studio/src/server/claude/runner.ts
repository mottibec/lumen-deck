// Runs studio requests through the Claude Agent SDK. Each request is a job, keyed by id, with
// its own working tree (`cwd`) and preview URL; jobs in the same tree run one at a time, jobs in
// different trees (future worktrees) run side by side. Events, approvals and stop all go by job id.
import { relative } from "node:path";
import type { CanUseTool, HookCallback, McpServerConfig, Options, PermissionResult, SDKMessage, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { alwaysKey, decide, describe } from "./policy.ts";
import { promptContent, SYSTEM_APPEND } from "./prompt.ts";
import type { JobStore } from "./store.ts";
import { summary } from "./store.ts";
import type { Approval, ClaudeMessage, ClaudeRequest, Job, JobEvent, Worktree } from "./types.ts";

export interface RunnerOptions {
  store: JobStore;
  emit(msg: ClaudeMessage): void;
  /** Whether someone can answer an approval now (a studio page is open). */
  canAsk(): boolean;
  model?: string;
  /** The lumen-deck MCP server, given to every job. */
  mcp?: McpServerConfig;
  /** lumen-deck Claude Code plugin folder, for its skills. */
  plugin?: string;
  /** Folders Claude may read besides the job's tree (the engine's source). */
  readRoots?: string[];
  /** Appended to the system prompt (e.g. where the engine contract is). */
  notes?: string;
  /** Agents running at once (default 3); more wait in the queue. */
  max?: number;
  /** Injected in tests. */
  sdk?: () => Promise<Pick<typeof import("@anthropic-ai/claude-agent-sdk"), "query">>;
}

export interface Where {
  cwd: string;
  previewUrl: string;
  /** The job's own worktree, when it has one. */
  wt?: Worktree;
  /** Runs once the job has a slot, before the agent starts (create the worktree, start its preview). */
  prepare?: (job: Job, log: (text: string) => Promise<void>) => Promise<void>;
  /** Agent-free jobs: this runs instead of Claude (in the job's tree, after `prepare`) and says what it did. */
  work?: (job: Job) => Promise<{ text: string; changed: string[] }>;
}

interface Pending {
  resolve(d: Approval): void;
  key: string;
}

interface Active {
  abort: AbortController;
  approvals: Map<string, Pending>;
}

const id = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
const clip = (s: string, n = 6000) => (s.length > n ? `${s.slice(0, n)}\n…` : s);

export function toolSummary(name: string, input: Record<string, unknown>, root: string): string {
  const rel = (p: unknown) => (typeof p === "string" ? (relative(root, p).startsWith("..") ? p : relative(root, p) || p) : "");
  const a = input as Record<string, string | number | undefined>;
  switch (name) {
    case "Edit": case "MultiEdit": return `Editing ${rel(a.file_path)}`;
    case "Write": return `Writing ${rel(a.file_path)}`;
    case "Read": return `Reading ${rel(a.file_path)}`;
    case "Grep": return `Searching for “${a.pattern}”`;
    case "Glob": return `Finding ${a.pattern}`;
    case "Bash": return `Running ${String(a.command).slice(0, 120)}`;
    case "Skill": return `Using skill ${a.skill ?? a.command ?? ""}`;
    case "ToolSearch": return "Loading tools";
    case "TodoWrite": return "Updating the plan";
  }
  const m = /^mcp__lumen-deck__(\w+)$/.exec(name);
  if (m?.[1] === "deck_shot") {
    const route = a.scene !== undefined ? `#${a.scene}${a.beat !== undefined ? `-${a.beat}` : ""}${a.t !== undefined ? `@${a.t}` : ""}` : "the current scene";
    return `Shooting ${route}${a.size ? ` at ${a.size}` : ""}`;
  }
  if (m) return `lumen-deck ${m[1].replace(/^deck_/, "")}`;
  return name;
}

function diffOf(name: string, input: Record<string, unknown>): { before: string; after: string } | null {
  const s = (v: unknown) => (typeof v === "string" ? v : "");
  if (name === "Edit") return { before: s(input.old_string), after: s(input.new_string) };
  if (name === "MultiEdit" && Array.isArray(input.edits)) {
    const e = input.edits as { old_string?: string; new_string?: string }[];
    return { before: e.map((x) => s(x.old_string)).join("\n…\n"), after: e.map((x) => s(x.new_string)).join("\n…\n") };
  }
  if (name === "Write") return { before: "", after: s(input.content) };
  return null;
}

export class AgentRunner {
  private active = new Map<string, Active>();
  private queues = new Map<string, Promise<void>>();
  /** "Always for this session" grants, per thread. */
  private always = new Map<string, Set<string>>();
  private slots = 0;
  private waiters: (() => void)[] = [];
  private jobs = new Map<string, Job>();

  private o: RunnerOptions;

  constructor(o: RunnerOptions) {
    this.o = o;
  }

  async submit(req: ClaudeRequest, where: Where): Promise<Job> {
    const job: Job = {
      id: id(),
      ...(where.work && { kind: "library" as const }),
      threadId: req.threadId || id(),
      author: req.author?.trim() || "you",
      text: req.text,
      context: req.context,
      createdAt: new Date().toISOString(),
      status: "queued",
      cwd: where.cwd,
      previewUrl: where.previewUrl,
      wt: where.wt,
      files: [],
      changed: [],
      events: [],
    };
    for (const name of ["frame", "crop"] as const) {
      const data = req[name];
      if (!data) continue;
      await this.o.store.putFile(job.id, `${name}.png`, Buffer.from(data, "base64"));
      job.files.push(`${name}.png`);
    }
    this.active.set(job.id, { abort: new AbortController(), approvals: new Map() });
    await this.push(job, { kind: "status", status: "queued", at: job.createdAt });
    const prev = this.queues.get(where.cwd) ?? Promise.resolve();
    const next = prev.then(() => this.run(job, req, where));
    this.queues.set(where.cwd, next.catch(() => {}));
    return job;
  }

  /** Answer a pending approval. False when there is no such request. */
  answer(jobId: string, approvalId: string, decision: Approval): boolean {
    const p = this.active.get(jobId)?.approvals.get(approvalId);
    if (!p) return false;
    p.resolve(decision);
    return true;
  }

  stop(jobId: string): boolean {
    const a = this.active.get(jobId);
    if (!a) return false;
    a.abort.abort();
    for (const p of a.approvals.values()) p.resolve("deny");
    return true;
  }

  running(): string[] {
    return [...this.active.keys()];
  }

  /** The live copy of a job that is queued or running (the store's copy otherwise). */
  live(jobId: string): Job | undefined {
    return this.jobs.get(jobId);
  }

  /** Save a job changed outside the runner (worktree state) and tell the studios. */
  async update(job: Job) {
    const live = this.jobs.get(job.id);
    if (live && live !== job) Object.assign(live, { wt: job.wt });
    await this.o.store.save(live ?? job);
    this.o.emit({ type: "claude-job", job: summary(live ?? job) });
  }

  private async slot() {
    const max = this.o.max ?? 3;
    while (this.slots >= max) await new Promise<void>((r) => this.waiters.push(r));
    this.slots++;
  }

  private release() {
    this.slots--;
    this.waiters.shift()?.();
  }

  private async push(job: Job, event: JobEvent) {
    const n = job.events.push(event) - 1;
    if (event.kind === "status") job.status = event.status;
    if (event.kind === "result" && event.cost !== undefined) job.cost = (job.cost ?? 0) + event.cost;
    await this.o.store.save(job);
    this.o.emit({ type: "claude", jobId: job.id, n, event });
    if (event.kind === "status" || event.kind === "approval" || event.kind === "approved") this.o.emit({ type: "claude-job", job: summary(job) });
  }

  private async sessionOf(threadId: string, except: string): Promise<string | undefined> {
    const list = (await this.o.store.list()).filter((j) => j.threadId === threadId && j.id !== except);
    for (const s of list.reverse()) {
      const j = await this.o.store.get(s.id);
      if (j?.sessionId) return j.sessionId;
    }
    return undefined;
  }

  private async run(job: Job, req: ClaudeRequest, where: Where) {
    this.jobs.set(job.id, job);
    await this.slot();
    try {
      await this.runInSlot(job, req, where);
    } finally {
      this.release();
      this.jobs.delete(job.id);
    }
  }

  private async runInSlot(job: Job, req: ClaudeRequest, { prepare, work }: Where) {
    const act = this.active.get(job.id)!;
    if (act.abort.signal.aborted) {
      this.active.delete(job.id);
      return this.push(job, { kind: "status", status: "stopped", at: new Date().toISOString() });
    }
    await this.push(job, { kind: "status", status: "running", at: new Date().toISOString() });
    if (prepare) {
      try {
        await prepare(job, (text) => this.push(job, { kind: "log", text }));
      } catch (e) {
        this.active.delete(job.id);
        await this.push(job, { kind: "result", text: "", error: e instanceof Error ? e.message : String(e) });
        return this.push(job, { kind: "status", status: "error", at: new Date().toISOString() });
      }
    }
    if (work) {
      try {
        const r = await work(job);
        job.changed = r.changed;
        await this.push(job, { kind: "result", text: r.text });
        await this.push(job, { kind: "status", status: act.abort.signal.aborted ? "stopped" : "done", at: new Date().toISOString() });
      } catch (e) {
        await this.push(job, { kind: "result", text: "", error: e instanceof Error ? e.message : String(e) });
        await this.push(job, { kind: "status", status: "error", at: new Date().toISOString() });
      } finally {
        this.active.delete(job.id);
      }
      return;
    }
    let finish!: () => void;
    const done = new Promise<void>((r) => (finish = r));
    act.abort.signal.addEventListener("abort", () => finish());
    const content = promptContent(req, job.previewUrl);
    // Keep the input open until the result: approvals are answered over the same channel.
    async function* prompt(): AsyncGenerator<SDKUserMessage> {
      yield { type: "user", message: { role: "user", content }, parent_tool_use_id: null, origin: { kind: "human" } } as SDKUserMessage;
      await done;
    }

    const pre: HookCallback = async (input) => {
      if (input.hook_event_name !== "PreToolUse") return {};
      const d = decide(input.tool_name, (input.tool_input ?? {}) as Record<string, unknown>, job.cwd, this.o.readRoots);
      // "ask" hands the call to canUseTool below, which asks the studio.
      return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: d.behavior, permissionDecisionReason: d.behavior === "allow" ? "lumen-deck policy" : d.reason } };
    };
    const canUseTool: CanUseTool = async (tool, input, opts) => {
      const d = decide(tool, input, job.cwd, this.o.readRoots);
      if (d.behavior === "allow") return { behavior: "allow", updatedInput: input };
      if (d.behavior === "deny") return { behavior: "deny", message: d.reason };
      return this.ask(job, act, tool, input, opts.signal, opts.title);
    };

    const env: Record<string, string | undefined> = { ...process.env, CLAUDE_AGENT_SDK_CLIENT_APP: "lumen-deck" };
    delete env.CLAUDECODE;
    const resume = req.threadId ? await this.sessionOf(job.threadId, job.id) : undefined;
    const options: Options = {
      cwd: job.cwd,
      abortController: act.abort,
      model: this.o.model,
      resume,
      env,
      permissionMode: "default",
      canUseTool,
      hooks: { PreToolUse: [{ hooks: [pre] }] },
      mcpServers: this.o.mcp ? { "lumen-deck": this.o.mcp } : {},
      strictMcpConfig: true,
      plugins: this.o.plugin ? [{ type: "local", path: this.o.plugin, skipMcpDiscovery: true }] : [],
      systemPrompt: { type: "preset", preset: "claude_code", append: this.o.notes ? `${SYSTEM_APPEND}\n${this.o.notes}` : SYSTEM_APPEND },
      includePartialMessages: true,
    };

    const pendingDiffs = new Map<string, { file: string; before: string; after: string }>();
    let gotResult = false;
    try {
      const { query } = await (this.o.sdk ?? (() => import("@anthropic-ai/claude-agent-sdk")))();
      for await (const msg of query({ prompt: prompt(), options }) as AsyncIterable<SDKMessage>) {
        if (msg.type === "system" && msg.subtype === "init") {
          job.sessionId = msg.session_id;
          const mcp = msg.mcp_servers.map((s) => `${s.name} ${s.status}`).join(", ");
          await this.push(job, { kind: "log", text: `${msg.model}${mcp ? ` · ${mcp}` : ""}` });
        } else if (msg.type === "stream_event" && !msg.parent_tool_use_id) {
          const e = msg.event;
          if (e.type === "content_block_delta" && e.delta.type === "text_delta") this.o.emit({ type: "claude-delta", jobId: job.id, text: e.delta.text });
        } else if (msg.type === "assistant") {
          for (const b of msg.message.content) {
            if (b.type === "text" && !msg.parent_tool_use_id && b.text.trim()) await this.push(job, { kind: "text", text: b.text });
            else if (b.type === "tool_use") {
              const input = (b.input ?? {}) as Record<string, unknown>;
              await this.push(job, { kind: "tool", id: b.id, name: b.name, summary: toolSummary(b.name, input, job.cwd) });
              const d = diffOf(b.name, input);
              if (d && typeof input.file_path === "string") pendingDiffs.set(b.id, { file: relative(job.cwd, input.file_path) || input.file_path, before: clip(d.before), after: clip(d.after) });
            }
          }
        } else if (msg.type === "user" && Array.isArray(msg.message.content)) {
          for (const b of msg.message.content) {
            if (b.type !== "tool_result") continue;
            const d = pendingDiffs.get(b.tool_use_id);
            pendingDiffs.delete(b.tool_use_id);
            if (!d || b.is_error) continue;
            if (!job.changed.includes(d.file)) job.changed.push(d.file);
            await this.push(job, { kind: "diff", ...d });
          }
        } else if (msg.type === "result") {
          gotResult = true;
          job.sessionId = msg.session_id;
          const ok = msg.subtype === "success";
          await this.push(job, {
            kind: "result",
            text: ok ? msg.result : "",
            error: ok ? undefined : (msg.errors?.join("\n") || msg.subtype),
            cost: msg.total_cost_usd,
            turns: msg.num_turns,
            ms: msg.duration_ms,
          });
          finish();
        }
      }
      const status = act.abort.signal.aborted ? "stopped" : gotResult && job.events.some((e) => e.kind === "result" && !e.error) ? "done" : "error";
      await this.push(job, { kind: "status", status, at: new Date().toISOString() });
    } catch (e) {
      const stopped = act.abort.signal.aborted;
      if (!stopped) await this.push(job, { kind: "result", text: "", error: e instanceof Error ? e.message : String(e) });
      await this.push(job, { kind: "status", status: stopped ? "stopped" : "error", at: new Date().toISOString() });
    } finally {
      finish();
      this.active.delete(job.id);
    }
  }

  private async ask(job: Job, act: Active, tool: string, input: Record<string, unknown>, signal: AbortSignal, title?: string): Promise<PermissionResult> {
    const key = alwaysKey(tool, input, job.cwd);
    if (this.always.get(job.threadId)?.has(key)) return { behavior: "allow", updatedInput: input };
    if (!this.o.canAsk()) return { behavior: "deny", message: "The studio is closed, so nobody can approve this. Do without it or say what you need." };
    const approvalId = id();
    const decision = await new Promise<Approval>((resolve) => {
      act.approvals.set(approvalId, { resolve, key });
      signal.addEventListener("abort", () => resolve("deny"));
      void this.push(job, { kind: "approval", id: approvalId, tool, title: title ?? `Claude wants to use ${tool}`, detail: describe(tool, input) });
    });
    act.approvals.delete(approvalId);
    await this.push(job, { kind: "approved", id: approvalId, decision });
    if (decision === "deny") return { behavior: "deny", message: "The person denied this in the studio." };
    if (decision === "always") {
      let set = this.always.get(job.threadId);
      if (!set) this.always.set(job.threadId, (set = new Set()));
      set.add(key);
    }
    return { behavior: "allow", updatedInput: input };
  }
}
