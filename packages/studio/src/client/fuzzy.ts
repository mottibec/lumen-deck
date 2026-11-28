// Fuzzy matching for the command palette: the query's characters in order, scored so word starts,
// runs of consecutive characters and prefixes win. No DOM here.

export interface Match {
  score: number;
  /** Indexes of the matched characters in the text. */
  hits: number[];
}

const isWordStart = (t: string, i: number) => i === 0 || !/[a-z0-9]/i.test(t[i - 1]) || (/[a-z]/.test(t[i - 1]) && /[A-Z]/.test(t[i]));

/** Best subsequence match of `query` in `text` (case-insensitive), or null. */
export function fuzzy(query: string, text: string): Match | null {
  const q = query.toLowerCase().replace(/\s+/g, " ").trim();
  if (!q) return { score: 0, hits: [] };
  const t = text.toLowerCase();
  let best: Match | null = null;
  // Try every start of the first character; greedy from there, preferring word starts.
  for (let start = t.indexOf(q[0]); start >= 0; start = t.indexOf(q[0], start + 1)) {
    const hits = [start];
    let ti = start + 1;
    for (let qi = 1; qi < q.length; qi++) {
      const c = q[qi];
      if (c === " ") continue;
      let at = -1;
      // Prefer the next character right after the previous hit, then a word start, then anything.
      if (t[ti] === c) at = ti;
      else {
        for (let j = ti; j < t.length; j++) if (t[j] === c && isWordStart(text, j)) { at = j; break; }
        if (at < 0) at = t.indexOf(c, ti);
      }
      if (at < 0) {
        hits.length = 0;
        break;
      }
      hits.push(at);
      ti = at + 1;
    }
    if (!hits.length) continue;
    let score = 0;
    hits.forEach((h, i) => {
      score += 1;
      if (isWordStart(text, h)) score += 6;
      if (i > 0 && h === hits[i - 1] + 1) score += 4;
      if (i > 0) score -= Math.min(3, (h - hits[i - 1] - 1) * 0.15);
    });
    if (t.startsWith(q.replace(/ /g, ""))) score += 8;
    else if (t.includes(q)) score += 5;
    score -= start * 0.05 + text.length * 0.01;
    if (!best || score > best.score) best = { score, hits };
  }
  return best;
}

export interface Rankable {
  id: string;
  title: string;
  keywords?: string[];
}

/**
 * Items matching `query`, best first. Recently used items (most recent first in `recent`) get a
 * boost; with an empty query they come first, in that order, then the rest as given.
 */
export function rank<T extends Rankable>(items: T[], query: string, recent: string[] = []): { item: T; match: Match }[] {
  const boost = (id: string) => {
    const i = recent.indexOf(id);
    return i < 0 ? 0 : 4 * (1 - i / Math.max(recent.length, 1)) + 1;
  };
  if (!query.trim()) {
    const order = (id: string) => (recent.includes(id) ? recent.indexOf(id) : recent.length);
    return items.map((item, i) => ({ item, i, match: { score: 0, hits: [] } })).sort((a, b) => order(a.item.id) - order(b.item.id) || a.i - b.i).map(({ item, match }) => ({ item, match }));
  }
  const out: { item: T; match: Match }[] = [];
  for (const item of items) {
    const m = fuzzy(query, item.title);
    const k = item.keywords?.length ? fuzzy(query, item.keywords.join(" ")) : null;
    const score = Math.max(m?.score ?? -Infinity, k ? k.score * 0.6 : -Infinity);
    if (score === -Infinity) continue;
    out.push({ item, match: { score: score + boost(item.id), hits: m && m.score === score ? m.hits : [] } });
  }
  return out.sort((a, b) => b.match.score - a.match.score);
}
