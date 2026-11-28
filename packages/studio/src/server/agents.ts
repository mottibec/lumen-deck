// Branch-per-agent: every Claude request (outside a thread that already has one) gets a worktree
// `.studio/worktrees/<slug>` on branch `studio/<slug>`, started from the host's HEAD plus a
// snapshot of the host's uncommitted changes, with `node_modules` linked from the project and its
// own preview server. People review it in the studio (version switch, A/B compare, diff) and
// accept (merge) or reject (worktree and branch removed) it.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { accept, addWorktree, applyToHost, changes, commitMessage, ensureIgnored, isWorktree, linkModules, removeWorktree, restoreWorktree, shutdownWorktree, snapshot, type AcceptResult } from "./git.ts";
import type { AgentRunner } from "./claude/runner.ts";
import type { JobStore } from "./claude/store.ts";
import type { ClaudeRequest, Job, Worktree } from "./claude/types.ts";
import type { Workers } from "./workers.ts";

export interface AgentsOptions {
  /** Agents running at once (default 3). */
  max?: number;
  /** Ports for the agents' preview servers, inclusive (default: the 10 after the dev server's). */
  ports?: [number, number];
  /** Who may accept (merge or apply) an agent's work: the host only (default) or editors too. */
  accept?: "host" | "editors";
}

export function slugOf(text: string, id: string): string {
  const words = text.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().split(" ").filter((w) => w.length > 2).slice(0, 4).join("-");
  return `${words || "change"}-${id.split("-").pop()}`.slice(0, 48);
}

export interface AgentsDeps {
  root: string;
  top: string;
  rel: string;
  dataDir: string;
  store: JobStore;
  runner: AgentRunner;
  workers: Workers;
  deckPath: string;
}

export class Agents {
  private o: AgentsDeps;

  constructor(o: AgentsDeps) {
    this.o = o;
  }

  private wtDir(slug: string) {
    return join(this.o.root, this.o.dataDir, "worktrees", slug);
  }

  /** Start a request in its own worktree, or in the thread's worktree when it continues one still under review. */
  submit(req: ClaudeRequest): Promise<Job> {
    return this.start(req);
  }

  /**
   * An agent-free job: `work` (a catalog action) runs in its own worktree instead of Claude, so an
   * editor's Library change is reviewed, previewed and accepted like an agent's.
   */
  submitWork(req: ClaudeRequest, work: (projectDir: string) => Promise<{ text: string; changed: string[] }>): Promise<Job> {
    return this.start({ ...req, threadId: undefined }, (job) => work(job.cwd));
  }

  private async start(req: ClaudeRequest, work?: (job: Job) => Promise<{ text: string; changed: string[] }>): Promise<Job> {
    const prev = req.threadId ? await this.threadWorktree(req.threadId) : undefined;
    const id = `${Date.now().toString(36)}`;
    const slug = prev?.slug ?? slugOf(req.text, `${id}-${Math.random().toString(36).slice(2, 6)}`);
    const path = prev?.path ?? this.wtDir(slug);
    const project = join(path, this.o.rel);
    const wt: Worktree = prev ? { ...prev } : { slug, branch: `studio/${slug}`, path, project, base: "", start: "", dirty: false, state: "preparing" };
    return this.o.runner.submit(req, {
      cwd: project,
      previewUrl: "",
      wt,
      prepare: async (job, log) => {
        const w = job.wt!;
        if (!(await isWorktree(w.path))) {
          if (w.state === "preparing") {
            await ensureIgnored(this.o.root);
            const s = await snapshot(this.o.top);
            Object.assign(w, { base: s.base, start: s.start, dirty: s.dirty });
            await log(`Worktree ${w.branch} from ${s.base.slice(0, 7)}${s.dirty ? " + the host's uncommitted changes" : ""}`);
            await addWorktree(this.o.top, w.path, w.branch, s.start);
          } else await restoreWorktree(this.o.top, w.path, w.branch);
        }
        linkModules(this.o.root, w.project);
        w.state = "active";
        await this.o.runner.update(job);
        const port = await this.o.workers.ensure(w.slug, w.project);
        job.previewUrl = `http://127.0.0.1:${port}${this.o.workers.base(w.slug)}${this.o.deckPath}`;
        await log(`Preview ${job.previewUrl}`);
      },
      work,
    });
  }

  private async threadWorktree(threadId: string): Promise<Worktree | undefined> {
    const list = (await this.o.store.list()).filter((j) => j.threadId === threadId);
    for (const s of list.reverse()) {
      const j = await this.o.store.get(s.id);
      if (j?.wt) return j.wt.state === "active" || j.wt.state === "kept" ? j.wt : undefined;
    }
    return undefined;
  }

  /** Every job sharing a worktree (a thread's follow-ups), oldest first. */
  async jobsOf(slug: string): Promise<Job[]> {
    const out: Job[] = [];
    for (const s of await this.o.store.list()) {
      if (s.branch !== `studio/${slug}`) continue;
      const j = this.o.runner.live(s.id) ?? (await this.o.store.get(s.id));
      if (j?.wt) out.push(j);
    }
    return out;
  }

  async latest(slug: string): Promise<Job | undefined> {
    return (await this.jobsOf(slug)).at(-1);
  }

  private async setState(slug: string, patch: Partial<Worktree>) {
    for (const j of await this.jobsOf(slug)) {
      j.wt = { ...j.wt!, ...patch };
      if (patch.problem === undefined && "problem" in patch) delete j.wt.problem;
      await this.o.runner.update(j);
    }
  }

  busy(slug: string): boolean {
    return this.o.runner.running().some((id) => this.o.runner.live(id)?.wt?.slug === slug);
  }

  private checkouts = new Map<string, Promise<Worktree>>();
  /** Worktrees being merged, applied or removed: previews must not check them out again meanwhile. */
  private closing = new Set<string>();

  private async closingDo<T>(slug: string, fn: () => Promise<T>): Promise<T> {
    this.closing.add(slug);
    try {
      return await fn();
    } finally {
      this.closing.delete(slug);
    }
  }

  /** Make sure the worktree is checked out (after a restart it lives on its branch only); one at a time per worktree. */
  checkout(job: Job): Promise<Worktree> {
    const slug = job.wt!.slug;
    const prev = this.checkouts.get(slug) ?? Promise.resolve(job.wt!);
    const next = prev.catch(() => job.wt!).then(() => this.checkoutNow(job));
    this.checkouts.set(slug, next);
    return next;
  }

  private async checkoutNow(job: Job): Promise<Worktree> {
    const w = job.wt!;
    if (!(await isWorktree(w.path))) {
      if (w.state !== "kept" && w.state !== "active") throw new Error(`the worktree of ${w.branch} is gone (${w.state})`);
      await restoreWorktree(this.o.top, w.path, w.branch);
      linkModules(this.o.root, w.project);
      await this.setState(w.slug, { state: "active" });
    }
    return w;
  }

  /** Start the preview server of a job under review (lazily, when someone switches to it). */
  async preview(slug: string): Promise<number> {
    const job = await this.latest(slug);
    if (this.closing.has(slug) || !job?.wt || !["active", "kept"].includes(job.wt.state)) throw new Error("no such agent version");
    const w = await this.checkout(job);
    return this.o.workers.ensure(slug, w.project);
  }

  async diff(slug: string) {
    const job = await this.latest(slug);
    if (!job?.wt) throw new Error("no such agent version");
    if (!["active", "kept"].includes(job.wt.state)) return { files: [], patch: "", state: job.wt.state };
    const w = await this.checkout(job);
    return { ...(await changes(w.path, w.start)), state: w.state, base: w.base, start: w.start, branch: w.branch };
  }

  private async requester(slug: string) {
    const [first, ...more] = await this.jobsOf(slug);
    const extra = more.map((j) => `Follow-up by ${j.author}: ${j.text.replace(/\s+/g, " ").trim()}`).join("\n");
    return { message: commitMessage(first.text, first.author, extra, first.kind !== "library"), author: { name: first.author } };
  }

  accept(slug: string): Promise<AcceptResult> {
    return this.closingDo(slug, () => this.acceptNow(slug));
  }

  private async acceptNow(slug: string): Promise<AcceptResult> {
    if (this.busy(slug)) return { ok: false, reason: "error", message: "The agent is still working.", canApply: false };
    const job = await this.latest(slug);
    if (!job?.wt) return { ok: false, reason: "error", message: "No such agent version.", canApply: false };
    const w = await this.checkout(job);
    const { message, author } = await this.requester(slug);
    const r = await accept({ top: this.o.top, path: w.path, branch: w.branch, base: w.base, start: w.start }, message, author);
    if (!r.ok) {
      await this.setState(slug, { problem: { reason: r.reason, message: r.message, files: r.files, canApply: r.canApply } });
      return r;
    }
    await this.o.workers.stop(slug);
    await removeWorktree({ top: this.o.top, path: w.path, branch: w.branch }, true);
    await this.setState(slug, { state: "merged", merge: r.merge, commit: r.commit, problem: undefined });
    return r;
  }

  apply(slug: string) {
    return this.closingDo(slug, () => this.applyNow(slug));
  }

  private async applyNow(slug: string) {
    if (this.busy(slug)) return { ok: false as const, message: "The agent is still working." };
    const job = await this.latest(slug);
    if (!job?.wt) return { ok: false as const, message: "No such agent version." };
    const w = await this.checkout(job);
    const r = await applyToHost({ top: this.o.top, path: w.path, branch: w.branch, base: w.base, start: w.start });
    if (!r.ok) return r;
    await this.o.workers.stop(slug);
    await removeWorktree({ top: this.o.top, path: w.path, branch: w.branch }, true);
    await this.setState(slug, { state: "applied", problem: undefined });
    return r;
  }

  reject(slug: string) {
    return this.closingDo(slug, () => this.rejectNow(slug));
  }

  private async rejectNow(slug: string) {
    for (const j of await this.jobsOf(slug)) if (this.o.runner.live(j.id)) this.o.runner.stop(j.id);
    const job = await this.latest(slug);
    if (!job?.wt) throw new Error("no such agent version");
    await this.o.workers.stop(slug);
    await removeWorktree({ top: this.o.top, path: job.wt.path, branch: job.wt.branch }, true);
    await this.setState(slug, { state: "rejected", problem: undefined });
  }

  /**
   * On exit: stop the previews, keep the work of finished jobs on their branches (committed as the
   * requester) and drop the rest; remove every worktree. Synchronous: it runs from process exit.
   */
  shutdownSync(jobs: Job[]) {
    this.o.workers.stopAllSync();
    const bySlug = new Map<string, Job[]>();
    for (const j of jobs) if (j.wt && (j.wt.state === "active" || j.wt.state === "preparing")) bySlug.set(j.wt.slug, [...(bySlug.get(j.wt.slug) ?? []), j]);
    for (const list of bySlug.values()) {
      const last = list.at(-1)!, first = list[0], w = last.wt!;
      const keep = last.status === "done" ? { message: commitMessage(first.text, first.author, "", first.kind !== "library"), author: { name: first.author } } : null;
      shutdownWorktree({ top: this.o.top, path: w.path, branch: w.branch }, keep);
      for (const j of list) {
        j.wt = { ...j.wt!, state: keep ? "kept" : "rejected" };
        if (!keep && (j.status === "running" || j.status === "queued")) j.status = "stopped";
      }
    }
    return [...bySlug.values()].flat();
  }
}
