// Adapter options: what the server injected (`window.__LUMEN_DECK_ADAPTER__`, e.g. from a JSON
// sidecar) overridden by the page's query string (`?adapter=reveal&chapters=0,12.5,30`).

export interface Chapter {
  /** Start, seconds. */
  t: number;
  title?: string;
  note?: string;
}

export interface AdapterOptions {
  /** "auto" (default), "none", or an adapter name: engine, reveal, slidev, impress, virtual. */
  adapter?: string;
  /** Timeline chapters for the virtual clock (become scenes). */
  chapters?: (number | Chapter)[];
  /** Length of the virtual-clock timeline, seconds. */
  duration?: number;
  title?: string;
  /** Virtual clock, backward seeks: "jump" (set the time, default) or "replay" (reload and run up to it). */
  seek?: "jump" | "replay";
  /** Frames per second when fast-forwarding to a later time (0: jump straight there). */
  ffps?: number;
  /** Seconds a slide or step lingers when autoplaying (framework adapters). */
  hold?: number;
}

declare global {
  interface Window {
    __LUMEN_DECK_ADAPTER__?: AdapterOptions;
  }
}

export function parseChapters(s: string): Chapter[] {
  return s
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean)
    .map((x) => {
      const [t, ...title] = x.split(":");
      return { t: Number(t), title: title.join(":") || undefined };
    })
    .filter((c) => Number.isFinite(c.t) && c.t >= 0);
}

export function readOptions(search = location.search, injected = window.__LUMEN_DECK_ADAPTER__): AdapterOptions {
  const o: AdapterOptions = { ...injected };
  const q = new URLSearchParams(search);
  const str = (k: string) => q.get(k) ?? undefined;
  const num = (k: string) => (q.has(k) && Number.isFinite(Number(q.get(k))) ? Number(q.get(k)) : undefined);
  if (q.has("adapter")) o.adapter = str("adapter");
  if (q.has("chapters")) o.chapters = parseChapters(q.get("chapters")!);
  o.duration = num("duration") ?? o.duration;
  o.ffps = num("ffps") ?? o.ffps;
  o.hold = num("hold") ?? o.hold;
  const seek = str("seek");
  if (seek === "jump" || seek === "replay") o.seek = seek;
  return o;
}

/** Chapters sorted, normalised, starting at 0. */
export function chaptersOf(o: AdapterOptions): Chapter[] {
  const list = (o.chapters ?? []).map((c) => (typeof c === "number" ? { t: c } : c)).filter((c) => Number.isFinite(c.t) && c.t >= 0);
  list.sort((a, b) => a.t - b.t);
  if (!list.length || list[0].t > 0) list.unshift({ t: 0 });
  return list.filter((c, i) => i === 0 || c.t > list[i - 1].t);
}
