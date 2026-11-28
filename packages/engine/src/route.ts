export interface Route {
  scene: number;
  /** 0-based. */
  beat: number;
  t?: number;
}

/**
 * `#<sceneId>-<beat 1-based>[@seconds]`. Scene ids may contain dashes, so an id that matches
 * the whole name wins over a trailing `-N`; a bare number is a 1-based scene index.
 */
export function parseRoute(hash: string, ids: readonly string[]): Route | null {
  let s = decodeURIComponent(hash.replace(/^#/, "")).trim();
  if (!s) return null;
  let t: number | undefined;
  const atIdx = s.lastIndexOf("@");
  if (atIdx >= 0) {
    const v = Number(s.slice(atIdx + 1));
    if (Number.isFinite(v)) t = Math.max(0, v);
    s = s.slice(0, atIdx);
  }
  const find = (id: string) => {
    const i = ids.indexOf(id);
    if (i >= 0) return i;
    const n = Number(id);
    return Number.isInteger(n) && n >= 1 && n <= ids.length ? n - 1 : -1;
  };
  let scene = ids.indexOf(s), beat = 0;
  if (scene < 0) {
    const m = /^(.*)-(\d+)$/.exec(s);
    if (m) {
      scene = find(m[1]);
      beat = Math.max(0, Number(m[2]) - 1);
    } else scene = find(s);
  }
  if (scene < 0) return null;
  return t === undefined ? { scene, beat } : { scene, beat, t };
}

export function formatRoute(id: string, beat: number, t?: number): string {
  return `#${id}-${beat + 1}${t !== undefined ? `@${+t.toFixed(3)}` : ""}`;
}
