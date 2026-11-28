// Shapes shared by the studio's Claude server side and its client panel.

/** What the studio knows about the frame a request was made on. */
export interface StudioContext {
  /** Studio route, e.g. "#intro-1@2.2". */
  route: string;
  scene: { id: string; title: string; index: number };
  beat: number;
  beats: number;
  /** Seconds into the beat; for a transition, its progress. */
  t: number;
  transition?: { to: string; p: number } | null;
  view: { w: number; h: number; label: string };
  /** Design size and the visible rect, for reading boxes. */
  design?: { w: number; h: number; x0: number; y0: number; x1: number; y1: number };
  items?: ContextItem[];
  /** Selected region, design units. */
  region?: { x: number; y: number; w: number; h: number } | null;
  /** Where a pin was dropped, 0..1 of the frame. */
  pin?: { x: number; y: number; id?: string } | null;
  note?: string;
  errors?: string[];
}

export interface ContextItem {
  kind: string;
  label: string;
  /** Project-relative "file:line" (mapped to the original source). */
  source?: string;
  box?: { x: number; y: number; w: number; h: number };
}

export interface ClaudeRequest {
  text: string;
  /** Who asked (default "you"). */
  author?: string;
  /** Continue this thread (resumes its session); omit for a new thread. */
  threadId?: string;
  context: StudioContext;
  /** Base64 PNGs (no data: prefix). */
  frame?: string;
  crop?: string;
}

export type JobStatus = "queued" | "running" | "done" | "error" | "stopped";

export type JobEvent =
  | { kind: "status"; status: JobStatus; at: string }
  | { kind: "text"; text: string }
  | { kind: "tool"; id: string; name: string; summary: string }
  | { kind: "diff"; file: string; before: string; after: string }
  | { kind: "approval"; id: string; tool: string; title: string; detail: string }
  | { kind: "approved"; id: string; decision: Approval }
  | { kind: "result"; text: string; error?: string; cost?: number; turns?: number; ms?: number }
  | { kind: "log"; text: string };

export type Approval = "allow" | "always" | "deny";

/** Where a job's agent works when the project is a git repo: its own branch and worktree. */
export interface Worktree {
  slug: string;
  branch: string;
  /** Absolute path of the worktree (its checkout of the whole repo). */
  path: string;
  /** The project folder inside it (the agent's cwd and the preview's root). */
  project: string;
  /** The host's HEAD when the job started; accepted work is replayed onto it. */
  base: string;
  /** Where the branch starts: `base`, or a snapshot commit of the host's uncommitted changes on top of it. */
  start: string;
  /** The snapshot carried uncommitted changes of the host. */
  dirty: boolean;
  /** preparing → active (worktree exists) → merged | applied | rejected. "kept": on its branch only (studio restarted). */
  state: "preparing" | "active" | "kept" | "merged" | "applied" | "rejected";
  /** Merge commit (merged) and the agent's commit. */
  merge?: string;
  commit?: string;
  /** Last accept problem: conflicts, dirty files. */
  problem?: { reason: string; message: string; files?: string[]; canApply: boolean };
}

/** "claude": an agent; "library": a catalog action run without Claude (an editor's Library change, for review). */
export type JobKind = "claude" | "library";

export interface Job {
  id: string;
  /** Default "claude". */
  kind?: JobKind;
  threadId: string;
  author: string;
  text: string;
  context: StudioContext;
  createdAt: string;
  status: JobStatus;
  /** The working tree the agent runs in (the project root today; a worktree later). */
  cwd: string;
  /** Dev server the agent verifies against. */
  previewUrl: string;
  sessionId?: string;
  /** Saved images: "frame.png", "crop.png", "after.png". */
  files: string[];
  /** Project-relative files the agent changed. */
  changed: string[];
  events: JobEvent[];
  /** Set when the job runs in its own worktree. */
  wt?: Worktree;
  /** Total cost in USD, from the result. */
  cost?: number;
}

export interface JobSummary {
  id: string;
  kind?: JobKind;
  threadId: string;
  author: string;
  title: string;
  createdAt: string;
  status: JobStatus;
  branch?: string;
  wtState?: Worktree["state"];
  changed?: string[];
  cost?: number;
  /** An approval is waiting for the host. */
  waiting?: boolean;
}

/** Server → studio, over the events stream. */
export type ClaudeMessage =
  /** `n`: the event's index in the job's `events`, so a client can tell when it missed one. */
  | { type: "claude"; jobId: string; n: number; event: JobEvent }
  | { type: "claude-delta"; jobId: string; text: string }
  | { type: "claude-job"; job: JobSummary };
