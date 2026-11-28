// The agents board: every Claude job with its requester, request, status (queued → working →
// ready for review → merged / rejected / failed), branch, changed files and cost. Each job works
// on its own branch in a git worktree with its own preview, so people can switch the frame to its
// version ("main | job"), A/B compare it against main at the same moment, read the diff, and
// accept (merge into the host's branch), apply it as uncommitted changes, or reject it.
import { h, replace, toast } from "./dom";
import type { Snapshots } from "./snapshots";
import type { Studio } from "./studio";
import type { ClaudeMessage, JobSummary } from "../server/claude/types";

interface Diff {
  files: { path: string; status: string; add: number; del: number }[];
  patch: string;
  state: string;
  branch?: string;
  base?: string;
}

type Problem = { reason: string; message: string; files?: string[]; canApply: boolean };

const LIVE = new Set(["active", "kept"]);

/** The board's status for a job. */
export function statusOf(j: JobSummary): { label: string; cls: string } {
  if (j.wtState === "merged") return { label: "merged", cls: "merged" };
  if (j.wtState === "applied") return { label: "applied", cls: "merged" };
  if (j.wtState === "rejected") return { label: "rejected", cls: "rejected" };
  if (j.status === "queued") return { label: "queued", cls: "queued" };
  if (j.status === "running") return j.waiting ? { label: "waiting for host", cls: "waiting" } : { label: j.wtState === "preparing" ? "preparing" : "working", cls: "running" };
  if (j.status === "done") return j.wtState ? (j.changed?.length ? { label: "ready for review", cls: "ready" } : { label: "no changes", cls: "stopped" }) : { label: "done", cls: "done" };
  if (j.status === "stopped") return { label: "stopped", cls: "stopped" };
  return { label: "failed", cls: "error" };
}

const slugOf = (j: JobSummary) => j.branch?.replace(/^studio\//, "") ?? null;

export class AgentsBoard {
  readonly panel: HTMLElement;
  readonly badge: HTMLElement;
  /** "main | job" version switch for the top bar. */
  readonly versionBar: HTMLElement;
  jobs: JobSummary[] = [];
  private list: HTMLElement;
  private api: string;
  private modal: HTMLElement | null = null;
  private problems = new Map<string, Problem>();

  constructor(private s: Studio, private snaps: Snapshots) {
    this.api = `${s.env.path}/api`;
    this.badge = h("span", { class: "count" });
    this.list = h("div", { class: "agents" });
    this.versionBar = h("div", { class: "versions hidden", title: "Which version the views show: the project (main) or an agent's worktree" });
    this.panel = h("div", { class: "pane" },
      h("div", { class: "pane-head" }, h("span", null, "Agents"), h("small", { class: "dim" }, s.env.agents ? "each request on its own branch" : "editing the project directly")),
      s.env.agents ? null : h("p", { class: "hint" }, "This project isn't a git repository with a commit, so agents edit the project itself, one at a time. Run git init and commit to get a branch and a preview per agent."),
      this.list);
    s.on("version", () => this.render());
    void this.load();
  }

  async load() {
    try {
      this.jobs = ((await (await fetch(`${this.api}/claude`)).json()).jobs ?? []) as JobSummary[];
    } catch {
      this.jobs = [];
    }
    this.render();
  }

  onMessage(msg: ClaudeMessage | { type: string }) {
    const m = msg as ClaudeMessage;
    if (m.type !== "claude-job") return;
    const i = this.jobs.findIndex((j) => j.id === m.job.id);
    if (i < 0) this.jobs.push(m.job);
    else this.jobs[i] = m.job;
    // A version that is gone (merged / rejected) can't stay on screen.
    if (this.s.version && slugOf(m.job) === this.s.version && m.job.wtState && !LIVE.has(m.job.wtState)) this.s.setVersion(null);
    this.render();
  }

  /** One row per worktree (a thread's follow-ups share one), newest first. */
  private rows(): { slug: string | null; jobs: JobSummary[] }[] {
    const by = new Map<string, JobSummary[]>();
    for (const j of this.jobs) {
      const k = j.branch ?? `job:${j.id}`;
      by.set(k, [...(by.get(k) ?? []), j]);
    }
    return [...by].map(([k, jobs]) => ({ slug: k.startsWith("job:") ? null : k.replace(/^studio\//, ""), jobs })).reverse();
  }

  /** Versions you can switch to: worktrees that still exist. */
  versions(): { slug: string; job: JobSummary }[] {
    return this.rows().flatMap((r) => {
      const last = r.jobs.at(-1)!;
      return r.slug && last.wtState && LIVE.has(last.wtState) ? [{ slug: r.slug, job: r.jobs[0] }] : [];
    });
  }

  private get canManage() {
    return this.s.env.role !== "viewer";
  }

  private get canAccept() {
    return this.s.env.role === "host" || (this.s.env.role === "editor" && this.s.env.accept === "editors");
  }

  private btn(label: string, title: string, fn: () => void, opts: { cls?: string; off?: string | false } = {}) {
    return h("button", { class: `mini ${opts.cls ?? ""}`, title: opts.off || title, disabled: !!opts.off, onclick: fn }, label);
  }

  render() {
    const active = this.jobs.filter((j) => j.status === "queued" || j.status === "running").length;
    this.badge.textContent = active ? String(active) : "";
    const vs = this.versions();
    this.versionBar.classList.toggle("hidden", !vs.length && !this.s.version);
    replace(this.versionBar,
      h("span", { class: "vlab" }, "Version"),
      h("button", { class: `seg${this.s.version === null ? " on" : ""}`, title: "The project as it is", onclick: () => this.s.setVersion(null) }, "main"),
      ...vs.map(({ slug, job }) => h("button", { class: `seg${this.s.version === slug ? " on" : ""}`, title: `${job.author}: ${job.title} (studio/${slug})`, "data-version": slug, onclick: () => this.s.setVersion(slug) }, `${job.author}: ${job.title.slice(0, 22)}${job.title.length > 22 ? "…" : ""}`)));
    const rows = this.rows();
    replace(this.list, ...(rows.length ? rows.map(({ slug, jobs }) => {
      const first = jobs[0], last = jobs.at(-1)!;
      const st = statusOf(last);
      const cost = jobs.reduce((n, j) => n + (j.cost ?? 0), 0);
      const changed = [...new Set(jobs.flatMap((j) => j.changed ?? []))];
      const live = !!slug && !!last.wtState && LIVE.has(last.wtState);
      const running = last.status === "queued" || last.status === "running";
      const problem = slug ? this.problems.get(slug) : undefined;
      const viewOff = !live ? "This version is gone" : false;
      return h("div", { class: `agent ${st.cls}${slug && this.s.version === slug ? " shown" : ""}`, "data-slug": slug ?? "" },
        h("div", { class: "arow" }, h("b", null, first.author), first.kind === "library" ? h("span", { class: "pill lib", title: "A Library change, made without Claude" }, "library") : null, h("span", { class: "grow atitle", title: first.title }, first.title), h("span", { class: `pill ${st.cls}` }, st.label)),
        h("div", { class: "ameta" },
          slug ? h("code", null, `studio/${slug}`) : null,
          jobs.length > 1 ? ` · ${jobs.length} requests` : "",
          changed.length ? ` · ${changed.length} file${changed.length > 1 ? "s" : ""}: ${changed.slice(0, 3).join(", ")}${changed.length > 3 ? "…" : ""}` : "",
          cost ? ` · $${cost.toFixed(2)}` : ""),
        last.waiting ? h("div", { class: "cline warn" }, this.s.env.role === "host" ? "Waiting for your approval (Claude tab)" : "Waiting for the host to approve an action") : null,
        problem ? h("div", { class: "cerr" }, problem.message, problem.files?.length ? h("div", null, h("small", null, problem.files.join(", "))) : null) : null,
        slug ? h("div", { class: "aactions" },
          this.btn(this.s.version === slug ? "Showing" : "View", "Show this version in the views, at the same moment", () => this.s.setVersion(this.s.version === slug ? null : slug), { off: viewOff }),
          this.btn("A/B", "Compare main and this version at the current moment", () => void this.compare(slug), { off: viewOff }),
          this.btn("Review", "The diff against where the agent started", () => void this.review(slug), { off: viewOff }),
          running ? this.btn("Stop", "Stop the agent", () => void this.stop(last.id), { cls: "danger", off: !this.canManage && "Viewers can't stop agents" }) : null,
          h("span", { class: "grow" }),
          live && !running ? this.btn("Reject", "Remove the worktree and the branch", () => void this.act(slug, "reject"), { off: !this.canManage && "Viewers can't reject" }) : null,
          live && !running && problem?.canApply ? this.btn("Apply as uncommitted", "Put the agent's changes into the host's working tree without committing", () => void this.act(slug, "apply"), { off: !this.canAccept && "Only the host can apply" }) : null,
          live && !running ? this.btn("Accept", "Commit as the requester and merge into the host's current branch", () => void this.act(slug, "accept"), { cls: "primary", off: !this.canAccept && (this.s.env.role === "viewer" ? "Viewers can't accept" : "Only the host accepts agents' work") }) : null) : null);
    }) : [h("p", { class: "empty" }, "No agents yet. Ask Claude (C), or mention @claude in a comment.")]));
  }

  private async stop(id: string) {
    const r = await fetch(`${this.api}/claude/jobs/${id}/stop`, { method: "POST" });
    if (!r.ok) toast((await r.json().catch(() => ({}))).error ?? "Could not stop it");
  }

  async act(slug: string, action: "accept" | "apply" | "reject") {
    if (action === "reject" && !confirm(`Reject studio/${slug}? Its worktree and branch are deleted.`)) return;
    // Stop showing a version that's about to go away (its preview would only fail).
    const shown = this.s.version === slug;
    if (shown) this.s.setVersion(null);
    const r = await fetch(`${this.api}/agents/${slug}/${action}`, { method: "POST" });
    const body = await r.json().catch(() => ({}));
    if (r.ok) {
      this.problems.delete(slug);
      this.closeModal();
      toast(action === "accept" ? `Merged studio/${slug} into ${body.into ?? "your branch"}` : action === "apply" ? "Applied as uncommitted changes" : `Rejected studio/${slug}`);
    } else {
      if (body.message) this.problems.set(slug, body as Problem);
      toast(body.message ?? body.error ?? `${action} failed`);
      if (this.modal) void this.review(slug);
    }
    this.render();
  }

  /** A/B: main and the agent's version at this moment. */
  async compare(slug: string) {
    toast("Rendering both versions…");
    try {
      const [a, b] = await Promise.all([this.s.captureVersion(null), this.s.captureVersion(slug)]);
      const job = this.versions().find((v) => v.slug === slug)?.job;
      this.snaps.openCompare({ canvas: a, label: "main" }, { canvas: b, label: job ? `${job.author}: ${job.title}` : slug }, "main vs agent");
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e));
    }
  }

  private closeModal() {
    this.modal?.remove();
    this.modal = null;
  }

  async review(slug: string) {
    const r = await fetch(`${this.api}/agents/${slug}/diff`);
    const d = (await r.json()) as Diff & { error?: string };
    if (!r.ok) return toast(d.error ?? "No diff");
    const row = this.rows().find((x) => x.slug === slug);
    const last = row?.jobs.at(-1);
    const running = last?.status === "queued" || last?.status === "running";
    const problem = this.problems.get(slug);
    const sections = d.patch.split(/^(?=diff --git )/m).filter(Boolean);
    const body = h("div", { class: "rv-diff" }, ...sections.map((sec) => {
      const file = /^diff --git a\/(.+?) b\//.exec(sec)?.[1] ?? "";
      return h("div", { class: "rv-file", id: `rv-${file.replace(/\W/g, "_")}` }, h("div", { class: "rv-fhead" }, file),
        h("pre", null, ...sec.split("\n").filter((l) => !/^(diff --git|index |--- |\+\+\+ )/.test(l)).map((l) => h("span", { class: l.startsWith("+") ? "add" : l.startsWith("-") ? "del" : l.startsWith("@@") ? "hunk" : "" }, `${l}\n`))));
    }));
    const files = h("div", { class: "rv-files" }, ...d.files.map((f) => h("button", { class: "rv-f", onclick: () => body.querySelector(`#rv-${f.path.replace(/\W/g, "_")}`)?.scrollIntoView({ block: "start" }) },
      h("b", { class: `st st-${f.status[0]}` }, f.status[0]), h("span", null, f.path), h("small", { class: "add" }, ` +${f.add}`), h("small", { class: "del" }, ` −${f.del}`))));
    this.closeModal();
    this.modal = h("div", { class: "modal", onclick: (e: Event) => e.target === this.modal && this.closeModal() },
      h("div", { class: "cmp review-dlg" },
        h("div", { class: "cmp-head" },
          h("b", null, "Review"), h("code", null, `studio/${slug}`),
          row ? h("span", { class: "dim" }, `${row.jobs[0].author}: ${row.jobs[0].title}`) : null,
          h("span", { class: "grow" }),
          h("button", { class: "mini", onclick: () => this.closeModal() }, "Close  esc")),
        problem ? h("div", { class: "cerr" }, problem.message, problem.files?.length ? h("div", null, h("small", null, problem.files.join(", "))) : null) : null,
        h("div", { class: "rv-body" }, files, d.files.length ? body : h("p", { class: "empty" }, "No changes."))),
      );
    const actions = h("div", { class: "cmp-tools" },
      this.btn("View", "Show this version", () => (this.s.setVersion(slug), this.closeModal())),
      this.btn("A/B compare", "main vs this version, here", () => (this.closeModal(), void this.compare(slug))),
      h("span", { class: "grow" }),
      running ? h("span", { class: "dim" }, "still working…") : null,
      this.btn("Reject", "Remove the worktree and branch", () => void this.act(slug, "reject"), { off: (running && "The agent is still working") || (!this.canManage && "Viewers can't reject") }),
      problem?.canApply ? this.btn("Apply as uncommitted", "git apply into the host's working tree", () => void this.act(slug, "apply"), { off: (running && "The agent is still working") || (!this.canAccept && "Only the host can apply") }) : null,
      this.btn("Accept", "Commit as the requester (with a Co-Authored-By: Claude line) and merge --no-ff into the host's branch", () => void this.act(slug, "accept"), { cls: "primary", off: (running && "The agent is still working") || (!d.files.length && "Nothing to merge") || (!this.canAccept && "Only the host accepts agents' work") }));
    this.modal.querySelector(".cmp-head")!.after(actions);
    document.body.append(this.modal);
  }

  get open() {
    return !!this.modal;
  }

  close() {
    this.closeModal();
  }
}
