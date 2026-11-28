// Staged edits to a project: reads see earlier writes, nothing touches disk until `commit`, and no
// path may resolve outside the project root (symlinks included).
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { createTwoFilesPatch } from "diff";

export class ActionError extends Error {}

export class Workspace {
  readonly root: string;
  private staged = new Map<string, { before: string | null; after: string }>();

  constructor(root: string) {
    if (!existsSync(root)) throw new ActionError(`project root ${root} does not exist`);
    this.root = realpathSync(root);
  }

  /** Project-relative (posix) path of `p`, refusing anything outside the root. */
  rel(p: string): string {
    const abs = resolve(this.root, p);
    let probe = abs;
    while (!existsSync(probe)) probe = dirname(probe);
    const real = join(realpathSync(probe), relative(probe, abs));
    const r = relative(this.root, real);
    if (r === "" || r.startsWith("..") || isAbsolute(r)) throw new ActionError(`${p} is outside the project root ${this.root}`);
    return r.split(sep).join("/");
  }

  abs(p: string): string {
    return join(this.root, this.rel(p));
  }

  exists(p: string): boolean {
    const r = this.rel(p);
    return this.staged.has(r) || existsSync(join(this.root, r));
  }

  read(p: string): string | null {
    const r = this.rel(p);
    const s = this.staged.get(r);
    if (s) return s.after;
    const f = join(this.root, r);
    return existsSync(f) ? readFileSync(f, "utf8") : null;
  }

  write(p: string, content: string): void {
    const r = this.rel(p);
    const s = this.staged.get(r);
    if (s) s.after = content;
    else this.staged.set(r, { before: this.read(r), after: content });
  }

  changed(): string[] {
    return [...this.staged].filter(([, s]) => s.before !== s.after).map(([f]) => f);
  }

  diff(): string {
    return [...this.staged]
      .filter(([, s]) => s.before !== s.after)
      .map(([f, s]) => createTwoFilesPatch(s.before === null ? "/dev/null" : `a/${f}`, `b/${f}`, s.before ?? "", s.after, undefined, undefined, { context: 3 }).replace(/^=+\n/, ""))
      .join("");
  }

  commit(): void {
    for (const f of this.changed()) {
      const abs = join(this.root, f);
      mkdirSync(dirname(abs), { recursive: true });
      writeFileSync(abs, this.staged.get(f)!.after);
    }
  }
}
