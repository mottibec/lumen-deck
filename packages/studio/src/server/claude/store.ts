// Claude jobs on disk: `.studio/claude/index.json` lists them, `jobs/<id>.json` holds each one
// and `jobs/<id>/` its images, so concurrent jobs never rewrite each other's files.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Job, JobSummary } from "./types.ts";

const ID = /^[\w-]+$/;
const NAME = /^[\w-]+\.png$/;

export const summary = (j: Job): JobSummary => {
  const answered = new Set(j.events.flatMap((e) => (e.kind === "approved" ? [e.id] : [])));
  return {
    id: j.id, kind: j.kind, threadId: j.threadId, author: j.author, title: j.text.replace(/\s+/g, " ").slice(0, 80), createdAt: j.createdAt, status: j.status,
    branch: j.wt?.branch, wtState: j.wt?.state, changed: j.changed, cost: j.cost,
    waiting: (j.status === "running" || j.status === "queued") && j.events.some((e) => e.kind === "approval" && !answered.has(e.id)),
  };
};

async function writeJson(file: string, data: unknown) {
  const tmp = `${file}.${process.pid}.tmp`;
  await writeFile(tmp, JSON.stringify(data, null, 1) + "\n");
  await rename(tmp, file);
}

export class JobStore {
  private index: JobSummary[] | null = null;
  private chain: Promise<unknown> = Promise.resolve();

  readonly dir: string;

  constructor(dir: string) {
    this.dir = dir;
  }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.chain.then(fn, fn);
    this.chain = next.catch(() => {});
    return next;
  }

  async list(): Promise<JobSummary[]> {
    if (!this.index) {
      try {
        this.index = JSON.parse(await readFile(join(this.dir, "index.json"), "utf8"));
      } catch {
        this.index = [];
      }
    }
    return this.index!;
  }

  async get(id: string): Promise<Job | null> {
    if (!ID.test(id)) return null;
    try {
      return JSON.parse(await readFile(join(this.dir, "jobs", `${id}.json`), "utf8"));
    } catch {
      return null;
    }
  }

  save(job: Job): Promise<void> {
    return this.serial(async () => {
      await mkdir(join(this.dir, "jobs"), { recursive: true });
      await writeJson(join(this.dir, "jobs", `${job.id}.json`), job);
      const list = await this.list();
      const i = list.findIndex((x) => x.id === job.id);
      const s = summary(job);
      if (i < 0) list.push(s);
      else list[i] = s;
      await writeJson(join(this.dir, "index.json"), list);
    });
  }

  /** Jobs whose summary matches, read synchronously (process exit). */
  jobsSync(pred: (s: JobSummary) => boolean): Job[] {
    return (this.index ?? []).filter(pred).flatMap((s) => {
      try {
        return [JSON.parse(readFileSync(join(this.dir, "jobs", `${s.id}.json`), "utf8")) as Job];
      } catch {
        return [];
      }
    });
  }

  /** Save jobs synchronously (process exit). */
  saveSync(jobs: Job[]) {
    if (!this.index || !jobs.length) return;
    mkdirSync(join(this.dir, "jobs"), { recursive: true });
    const put = (f: string, d: unknown) => {
      writeFileSync(`${f}.tmp`, JSON.stringify(d, null, 1) + "\n");
      renameSync(`${f}.tmp`, f);
    };
    for (const j of jobs) {
      put(join(this.dir, "jobs", `${j.id}.json`), j);
      const i = this.index.findIndex((x) => x.id === j.id);
      if (i >= 0) this.index[i] = summary(j);
    }
    put(join(this.dir, "index.json"), this.index);
  }

  filePath(id: string, name: string): string | null {
    return ID.test(id) && NAME.test(name) ? join(this.dir, "jobs", id, name) : null;
  }

  async putFile(id: string, name: string, data: Buffer): Promise<void> {
    const f = this.filePath(id, name);
    if (!f) throw new Error("bad file name");
    await mkdir(join(this.dir, "jobs", id), { recursive: true });
    await writeFile(f, data);
  }
}
