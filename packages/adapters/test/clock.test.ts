import { describe, expect, it } from "vitest";
import { VirtualClock, type Scope } from "../src/clock";

/** A fake window with a manually driven real clock. */
function fake() {
  let now = 1000;
  let id = 0;
  const rafs = new Map<number, FrameRequestCallback>();
  const timers = new Map<number, { fn: () => void; due: number; every: number | null }>();
  const scope = {
    requestAnimationFrame: (cb: FrameRequestCallback) => (rafs.set(++id, cb), id),
    cancelAnimationFrame: (i: number) => void rafs.delete(i),
    setTimeout: (fn: () => void, ms = 0) => (timers.set(++id, { fn, due: now + ms, every: null }), id),
    clearTimeout: (i?: number) => void timers.delete(i!),
    setInterval: (fn: () => void, ms = 0) => (timers.set(++id, { fn, due: now + ms, every: ms }), id),
    clearInterval: (i?: number) => void timers.delete(i!),
    performance: { now: () => now },
    Date,
  } as unknown as Scope;
  /** Let real time pass: real timers fire, then one real animation frame. */
  const real = (ms: number) => {
    now += ms;
    for (const [k, t] of [...timers].sort((a, b) => a[1].due - b[1].due)) {
      if (t.due > now || !timers.has(k)) continue;
      if (t.every === null) timers.delete(k);
      else t.due += t.every;
      t.fn();
    }
    const cbs = [...rafs.values()];
    rafs.clear();
    for (const cb of cbs) cb(now);
  };
  return { scope, real, rafs, timers, get now() { return now; } };
}

describe("virtual clock", () => {
  it("passes through until claimed", () => {
    const f = fake();
    const c = new VirtualClock(f.scope).install();
    let at = 0;
    f.scope.requestAnimationFrame((t) => (at = t));
    f.real(16);
    expect(at).toBe(1016);
    expect(f.scope.performance.now()).toBe(1016);
    expect(c.claimed).toBe(false);
  });

  it("follows real time while playing", () => {
    const f = fake();
    const c = new VirtualClock(f.scope).install().claim();
    const frames: number[] = [];
    const loop = (t: number) => (frames.push(t), f.scope.requestAnimationFrame(loop));
    f.scope.requestAnimationFrame(loop);
    f.real(16);
    f.real(16);
    expect(frames).toEqual([1016, 1032]);
    expect(c.now()).toBe(1032);
  });

  it("stands still when paused and steps exactly", () => {
    const f = fake();
    const c = new VirtualClock(f.scope).install().claim();
    c.pause();
    const frames: number[] = [];
    const loop = (t: number) => (frames.push(t), f.scope.requestAnimationFrame(loop));
    f.scope.requestAnimationFrame(loop);
    f.real(500);
    expect(frames).toEqual([]);
    expect(f.scope.performance.now()).toBe(1000);
    c.step(1 / 60);
    c.step(1 / 60);
    expect(frames.map((x) => +x.toFixed(6))).toEqual([1016.666667, 1033.333333]);
  });

  it("fires timers by virtual time, in order, each at its due time", () => {
    const f = fake();
    const c = new VirtualClock(f.scope).install().claim();
    c.pause();
    const log: string[] = [];
    f.scope.setTimeout(() => log.push(`b@${f.scope.performance.now()}`), 100);
    f.scope.setTimeout(() => log.push(`a@${f.scope.performance.now()}`), 50);
    const iv = f.scope.setInterval(() => log.push(`i@${f.scope.performance.now()}`), 40);
    c.step(0.03);
    expect(log).toEqual([]);
    c.step(0.09);
    expect(log).toEqual(["i@1040", "a@1050", "i@1080", "b@1100", "i@1120"]);
    f.scope.clearInterval(iv);
    c.step(1);
    expect(log.length).toBe(5);
  });

  it("runs zero-delay timers while paused, on a real wake-up", () => {
    const f = fake();
    const c = new VirtualClock(f.scope).install().claim();
    c.pause();
    let ran = false;
    f.scope.setTimeout(() => (ran = true), 0);
    f.scope.setTimeout(() => {
      throw new Error("must not run");
    }, 10);
    f.real(1);
    expect(ran).toBe(true);
    expect(c.now()).toBe(1000);
  });

  it("fast-forwards frame by frame and jumps backward", () => {
    const f = fake();
    const c = new VirtualClock(f.scope).install().claim();
    c.pause();
    let n = 0, last = 0;
    const loop = (t: number) => (n++, (last = t), f.scope.requestAnimationFrame(loop));
    f.scope.requestAnimationFrame(loop);
    c.seek(2000, 60);
    expect(n).toBe(60);
    expect(last).toBe(2000);
    let fired = 0;
    f.scope.setTimeout(() => fired++, 100);
    c.seek(1500);
    expect(last).toBe(1500);
    expect(n).toBe(61);
    c.step(0.099);
    expect(fired).toBe(0);
    c.step(0.002);
    expect(fired).toBe(1);
  });

  it("virtualises Date", () => {
    const f = fake();
    const c = new VirtualClock(f.scope).install().claim();
    c.pause();
    const d0 = f.scope.Date.now();
    c.step(2);
    expect(f.scope.Date.now() - d0).toBe(2000);
    expect(new f.scope.Date().getTime()).toBe(f.scope.Date.now());
    expect(new f.scope.Date(0).getTime()).toBe(0);
    expect(new f.scope.Date() instanceof Date).toBe(true);
    expect(typeof (f.scope.Date as unknown as () => string)()).toBe("string");
  });

  it("moves intervals created before the claim onto the clock", () => {
    const f = fake();
    const c = new VirtualClock(f.scope).install();
    let n = 0;
    f.scope.setInterval(() => n++, 100);
    c.claim();
    c.pause();
    f.real(1000);
    expect(n).toBe(0);
    c.step(0.25);
    expect(n).toBe(2);
  });

  it("hands pending work back on release", () => {
    const f = fake();
    const c = new VirtualClock(f.scope).install().claim();
    let frame = 0, timeout = 0;
    f.scope.requestAnimationFrame(() => frame++);
    const t = f.scope.setTimeout(() => timeout++, 50);
    const t2 = f.scope.setTimeout(() => timeout += 10, 50);
    f.scope.clearTimeout(t2);
    c.release();
    expect(c.claimed).toBe(false);
    f.real(16);
    expect(frame).toBe(1);
    expect(timeout).toBe(0);
    f.real(40);
    expect(timeout).toBe(1);
    expect(t).toBeGreaterThan(0);
    expect(f.scope.performance.now()).toBe(f.now);
  });
});
