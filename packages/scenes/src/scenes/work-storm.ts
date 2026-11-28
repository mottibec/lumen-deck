// Work storm: agents at work, made visible. Beat 1, the roster: named agents in their colours
// come on shift. Beat 2, one thread told in full: task cards arrive one by one, each linked to the
// agent working it, each ticked done. Beat 3, the scale: the story's cards file into the stack,
// then every other task streaks from its agent into the stack while the counter rolls up to the
// total. Right-to-left copy mirrors the whole layout.
import { ease, GLSL, mulberry32, type Beat, type RevealStyle, type Scene, type TextBlock } from "@lumen-deck/engine";
import { Counter } from "../parts/counter";
import { GlassCard } from "../parts/glass-card";
import { Links, Streaks } from "../parts/segments";
import { beatsOf, Cues, display, isPortrait, linear, palette, type Palette, type SceneOptions } from "../util";
import { COLORS, SCENE_BASE, num, str, color, type CatalogMeta } from "../meta";

export interface WorkAgent {
  name: string;
  color: string;
}

export interface WorkStep {
  /** Index into `agents`. */
  agent: number;
  /** Short label (source, time), in the agent's colour. */
  label: string;
  text: string;
}

export interface WorkStormOptions extends SceneOptions {
  agents?: WorkAgent[];
  /** The one thread told in full (4–5 steps read best). */
  story?: WorkStep[];
  /** Everything done, the number the counter lands on. */
  total?: number;
  copy?: { roster?: string; story?: string; storm?: string; stack?: string };
  colors?: Partial<Palette>;
  seed?: number;
}

const DEFAULT_AGENTS: WorkAgent[] = [
  { name: "Relay", color: "#5fd4c4" },
  { name: "Ledger", color: "#7aa2ff" },
  { name: "Scout", color: "#ffb25e" },
  { name: "Echo", color: "#c79bff" },
  { name: "Atlas", color: "#7ee08f" },
  { name: "Nova", color: "#ff8fa3" },
];

const DEFAULT_STORY: WorkStep[] = [
  { agent: 0, label: "Email · 23:40", text: "“Invoice 4471 is three days overdue.”" },
  { agent: 1, label: "Bank feed", text: "Transfer found, paid on the 23rd" },
  { agent: 1, label: "Ledger", text: "Matched to invoice 4471" },
  { agent: 0, label: "Reply sent · 23:44", text: "“Paid in full, receipt attached.”" },
  { agent: 0, label: "Client · 23:51", text: "“Perfect, thank you!”" },
];

const BACK = /* glsl */ `
uniform vec3 uA, uB;
uniform float uStorm, uIn;
${GLSL.noise}
void main() {
  vec2 asp = vec2(uRes.x / uRes.y, 1.);
  vec2 p = (vUv - .5) * asp;
  vec3 c = mix(vec3(.004, .005, .01), vec3(.008, .01, .022), vUv.y);
  c += uA * .05 * exp(-length(p - vec2(-.4, .1)) * 2.5);
  c += uB * (.03 + .1 * uStorm) * exp(-length(p - vec2(.55, -.1)) * 2.2);
  vec2 g = vUv * asp * 28.;
  vec2 cell = abs(fract(g) - .5);
  float dots = smoothstep(.07, .03, length(cell)) * .4;
  c += vec3(.02, .025, .05) * dots * (1. - smoothstep(.3, .9, length(p)));
  o = vec4(c * uIn, 1.);
}`;

interface Job {
  agent: number;
  t0: number;
  dur: number;
  arc: number;
}

/** Arrival time of job i of n spread over [t0, t0 + span], slow at first then a storm. */
const bez = (v: number, a0: number, a1: number, a2: number) => (1 - v) * (1 - v) * a0 + 2 * (1 - v) * v * a1 + v * v * a2;

export const jobStart = (i: number, n: number, t0: number, span: number): number => t0 + span * Math.pow(i / Math.max(1, n - 1), 1.8);
/** How many of n jobs (fractional) have started by time T. Inverse of `jobStart`. */
export const jobsStarted = (T: number, n: number, t0: number, span: number): number =>
  T < t0 ? 0 : Math.min(n, (n - 1) * Math.pow(Math.min(1, (T - t0) / span), 1 / 1.8) + 1);

export function workStorm(opts: WorkStormOptions = {}): Scene {
  const defaults: Beat[] = [{ dur: 3.5, hold: 2 }, { dur: 9, hold: 2 }, { dur: 9, hold: 4 }];
  const agents = opts.agents ?? DEFAULT_AGENTS;
  const story = opts.story ?? DEFAULT_STORY;
  const total = opts.total ?? 1284;
  return {
    id: opts.id ?? "work",
    title: opts.title ?? "The night shift",
    enterWith: opts.enterWith,
    beats: beatsOf(defaults, opts),
    notes: opts.notes ?? [
      "Meet the team that works while everyone sleeps. Each one has a name and a job.",
      "One task, start to finish: an overdue-invoice email, the payment found, matched, answered, thanked.",
      `Now all of them at once. By morning: ${total.toLocaleString("en-US")} tasks done, none of them by a person.`,
    ],
    create(ctx) {
      const { gfx, view } = ctx;
      const pal = palette(ctx, opts.colors);
      const copy = {
        roster: opts.copy?.roster ?? "Meet the night shift.",
        story: opts.copy?.story ?? "One task, start to finish.",
        storm: opts.copy?.storm ?? "Then all of them.",
        stack: opts.copy?.stack ?? "done tonight",
      };
      const hdr = gfx.target({ scale: 0.5 });
      const back = gfx.pass(BACK, { uA: linear(pal.accent), uB: linear(pal.accent2), uStorm: 0, uIn: 1 }, { name: "work-storm/back.frag" });
      const overlay = ctx.overlay();
      const heads = [copy.roster, copy.story, copy.storm].map((t) => ctx.text(t, { font: "display", weight: 800, size: 72, color: pal.ink, valign: "top", tracking: -0.02 }));
      const rtl = heads[0].dir === "rtl";
      const agentRgb = agents.map((a) => display(a.color));

      // Roster chips.
      const chips = agents.map((a) => new GlassCard({ accent: a.color, radius: 18, rtl, bar: 6, opacity: 0.7 }));
      const names = agents.map((a) => ctx.text(a.name, { font: "display", weight: 700, size: 42, color: "#eef1f7", valign: "middle" }));
      // Story cards.
      const cards = story.map((s) => new GlassCard({ accent: agents[s.agent].color, radius: 22, rtl }));
      const texts = story.map((s) => ctx.text([{ t: `${s.label}\n`, size: 40, weight: 700, color: agents[s.agent].color }, { t: s.text, size: 46, color: "#f1f4f9" }], { font: "text", leading: 1.3, valign: "top" }));
      // The stack.
      const stack = new GlassCard({ accent: pal.accent2, radius: 28, rtl, bar: 0, opacity: 0.85 });
      const counter = new Counter(view, { max: total, size: 150, align: "center", color: "#ffffff" });
      const stackLabel = ctx.text(copy.stack, { font: "text", weight: 600, size: 42, color: "#c9cfdc", align: "center", valign: "top" });
      const links = new Links(32);
      const streaks = new Streaks(1400);
      const pile = new Links(40);
      overlay.add(links.mesh, pile.mesh, stack.mesh, ...chips.map((c) => c.mesh), ...names, ...cards.map((c) => c.mesh), ...texts, streaks.mesh, counter.mesh, stackLabel, ...heads);

      // Jobs for the storm, deterministic.
      const rand = mulberry32(opts.seed ?? 7);
      const nJobs = Math.max(0, total - story.length);
      const jobs: Job[] = [];
      const STORM = { t0: 2.2, span: 5.4 };
      for (let i = 0; i < nJobs; i++) jobs.push({ agent: Math.floor(rand() * agents.length), t0: jobStart(i, nJobs, STORM.t0, STORM.span), dur: 0.7 + rand() * 0.5, arc: rand() });
      const STEP = { first: 0.4, every: 1.55, done: 1.1 };

      const L = { s: 1, portrait: false, chipX: 0, chipY: 0, chipW: 360, chipH: 76, chipGap: 92, cardX: 0, cardY: 0, cardW: 700, stackX: 0, stackY: 0, stackW: 380, stackH: 380, headX: 0, headY: 0 };
      const cardH = texts.map(() => 0);
      const mirror = (x: number, w = 0) => (rtl ? view.x0 + view.x1 - x - w : x);
      const relayout = () => {
        const portrait = (L.portrait = isPortrait(view));
        const s = (L.s = portrait ? 2.2 : 1);
        const W = view.x1 - view.x0;
        L.chipW = portrait ? (W - 260) / 2 : 340;
        L.chipH = 76 * s;
        L.chipGap = 92 * s;
        L.cardW = portrait ? W - 220 : 720;
        if (portrait) {
          const top = view.y0 + 640;
          L.chipX = view.x0 + 110;
          L.chipY = top;
          L.cardX = view.x0 + 110;
          L.cardY = top + Math.ceil(agents.length / 2) * L.chipGap + 60;
          L.stackW = 900;
          L.stackH = 700;
          L.stackX = (view.x0 + view.x1) / 2 - L.stackW / 2;
          L.stackY = view.y1 - L.stackH - 260;
        } else {
          L.chipX = view.x0 + 130;
          L.chipY = 290;
          L.cardX = view.x0 + 560;
          L.cardY = 250;
          L.stackW = 400;
          L.stackH = 420;
          L.stackX = view.x0 + 1400;
          L.stackY = 400;
        }
        L.headX = rtl ? view.x1 - 130 : view.x0 + 130;
        L.headY = portrait ? view.y0 + 300 : 110;
        for (const h of heads) h.style({ size: 72 * s, x: L.headX, y: L.headY, maxWidth: W - 260 });
        for (const n of names) n.style({ size: 42 * s });
        texts.forEach((t, i) => {
          t.style({ maxWidth: L.cardW - 120, size: 46 * s });
          t.set([{ t: `${story[i].label}\n`, size: 40 * s, weight: 700, color: agents[story[i].agent].color }, { t: story[i].text, size: 46 * s, color: "#f1f4f9" }]);
          cardH[i] = t.height + 64 * s;
        });
        stackLabel.style({ size: 42 * s });
        counter.scale = (portrait ? 2 : 1) * Math.min(1, (L.stackW - 40) / counter.width);
      };
      relayout();

      const chipPos = (i: number, out: { x: number; y: number }) => {
        const col = L.portrait ? i % 2 : 0, row = L.portrait ? Math.floor(i / 2) : i;
        out.x = mirror(L.chipX + col * (L.chipW + 40), L.chipW);
        out.y = L.chipY + row * L.chipGap;
        return out;
      };
      const pt = { x: 0, y: 0 };
      const cues = new Cues(ctx);
      const reveal = heads.map(() => ({ style: "rise" as RevealStyle, q: 0, stagger: 0.2 }));
      const nameReveal = { style: "fade" as RevealStyle };
      const textReveal = { style: "fade" as RevealStyle };
      const stackReveal = { style: "fade" as RevealStyle };
      let lastCount = -1;

      return {
        enter() {
          cues.reset();
          lastCount = -1;
        },
        resize: relayout,
        update(f) {
          const t = f.t;
          const storyT = f.at(1);
          const stormT = f.at(2);
          const out = Math.min(1, f.exit * 2);
          // Headlines.
          for (let i = 0; i < 3; i++) {
            reveal[i].q = i < 2 ? f.k(i + 1, 0, 0.5) : out;
            heads[i].show(f.k(i, 0.1, 1.4, ease.linear), reveal[i]);
          }
          // Roster: chips slide in one by one; the agent working glows.
          let active = -1;
          for (let i = 0; i < story.length; i++) if (storyT > STEP.first + i * STEP.every && storyT < STEP.first + i * STEP.every + STEP.done + 0.2 && f.beat === 1) active = story[i].agent;
          for (let i = 0; i < agents.length; i++) {
            const a = f.k(0, 0.5 + i * 0.22, 1.3 + i * 0.22, ease.outCubic) * (1 - out);
            chipPos(i, pt);
            const slide = (1 - a) * 40 * (rtl ? 1 : -1);
            chips[i].place(pt.x + slide, pt.y, L.chipW, L.chipH, a, 0, i === active ? 1 : 0.15 * f.k(2, 0, 1));
            const n = names[i];
            n.x = rtl ? pt.x + slide + L.chipW - 34 * L.s : pt.x + slide + 34 * L.s;
            n.y = pt.y + L.chipH / 2;
            n.alpha = a;
            n.show(1, nameReveal);
            cues.at(f, `chip${i}`, a > 0.1 && f.beat === 0, "tick", { gain: 0.3, pitch: 1 + i * 0.12 });
          }
          // Story: cards arrive in reading order, get worked (a link from the agent), get ticked.
          links.begin(t);
          const file = f.k(2, 0, 1.6, ease.inOutCubic);
          // A feed: once the column is full, older cards scroll up and out.
          let filled = 0;
          for (let i = 0; i < story.length; i++) filled += (cardH[i] + 22 * L.s) * f.k(1, STEP.first + i * STEP.every, STEP.first + i * STEP.every + 0.6);
          const room = (L.portrait ? L.stackY - 120 : view.y1 - 90) - L.cardY;
          let y = L.cardY - Math.max(0, filled - room);
          for (let i = 0; i < story.length; i++) {
            const start = STEP.first + i * STEP.every;
            const a = f.k(1, start, start + 0.5, ease.outCubic);
            const done = f.k(1, start + STEP.done, start + STEP.done + 0.7, ease.linear);
            const h = cardH[i];
            const x0 = mirror(L.cardX, L.cardW) + (1 - a) * 50 * (rtl ? -1 : 1);
            // Filing into the stack at the start of the storm, last card first.
            const fi = Math.min(1, Math.max(0, file * 1.6 - (story.length - 1 - i) * 0.12));
            const fe = ease.inOutCubic(fi);
            const sx = mirror(L.stackX, L.stackW) + L.stackW / 2 - (L.cardW * 0.2) / 2, sy = L.stackY + L.stackH * 0.55;
            const sc = 1 - 0.8 * fe;
            const cx = x0 + (sx - x0) * fe, cy = y + (sy - y) * fe;
            const alpha = a * (1 - fe * fe) * Math.min(1, Math.max(0, (y - L.cardY + 140) / 140));
            cards[i].place(cx, cy, L.cardW * sc, h * sc, alpha, done, 0);
            const tx = texts[i];
            tx.scale = sc;
            tx.x = rtl ? cx + (L.cardW - 44 * L.s) * sc : cx + 44 * L.s * sc;
            tx.y = cy + 30 * L.s * sc;
            tx.alpha = alpha;
            tx.show(1, textReveal);
            cues.at(f, `card${i}`, a > 0.05 && f.beat >= 1, "pop", { gain: 0.35, pitch: 1.1 });
            cues.at(f, `done${i}`, done > 0.3 && f.beat >= 1, "click", { gain: 0.4 });
            // Link from the agent's chip to the card while it is worked.
            const work = a * (1 - done) * (1 - fe);
            if (work > 0.01) {
              chipPos(story[i].agent, pt);
              const ax = rtl ? pt.x : pt.x + L.chipW, ay = pt.y + L.chipH / 2;
              const bx = rtl ? cx + L.cardW * sc : cx, by = cy + h * sc * 0.5;
              const c = agentRgb[story[i].agent];
              links.add(ax, ay, bx, by, c.x, c.y, c.z, work * 1.2, 3 * L.s);
            }
            y += h + 22 * L.s;
          }
          links.end();

          // The storm: every other task streaks from its agent to the stack.
          streaks.begin(t);
          const stackA = Math.max(f.k(2, 0, 0.8), 0) * (1 - out);
          const stackX = mirror(L.stackX, L.stackW);
          const tx = stackX + L.stackW / 2, ty = L.stackY + L.stackH * 0.42;
          for (let j = 0; j < jobs.length; j++) {
            const jb = jobs[j];
            const u = (stormT - jb.t0) / jb.dur;
            if (u <= 0) break;
            if (u >= 1.15) continue;
            chipPos(jb.agent, pt);
            const ax = rtl ? pt.x : pt.x + L.chipW, ay = pt.y + L.chipH * (0.25 + 0.5 * jb.arc);
            const c = agentRgb[jb.agent];
            const head = Math.min(1, u), tail = Math.max(0, u - 0.22);
            const mx = (ax + tx) / 2, my = Math.min(ay, ty) - 120 - 260 * jb.arc;
            const e1 = ease.inOutQuad(head), e0 = ease.inOutQuad(tail);
            const fadeOut = u > 1 ? 1 - (u - 1) / 0.15 : 1;
            const ey = ty + (jb.arc - 0.5) * 80;
            streaks.add(bez(e0, ax, mx, tx), bez(e0, ay, my, ey), bez(e1, ax, mx, tx), bez(e1, ay, my, ey), c.x, c.y, c.z, 0.9 * fadeOut * (1 - out), 9 * L.s);
          }
          streaks.end();

          // The counter: story cards count as they file in, then every streak that lands.
          const landed = jobsStarted(stormT - 0.85, jobs.length, STORM.t0, STORM.span);
          const filed = story.length * Math.min(1, file * 1.2);
          const value = f.beat < 2 ? 0 : Math.min(total, filed + landed);
          const ahead = jobsStarted(stormT - 0.85 + 1 / 30, jobs.length, STORM.t0, STORM.span);
          counter.set(value, (ahead - landed) * 30);
          counter.scale = Math.min(L.portrait ? 2 : 1, (L.stackW - 60) / counter.width);
          counter.place(tx, ty);
          counter.alpha = stackA;
          const rounded = Math.floor(value);
          if (rounded !== lastCount) {
            if (f.live && f.dir > 0 && rounded > lastCount && rounded % 97 === 0) ctx.sfx("tick", { gain: 0.15, pitch: 1.5 });
            lastCount = rounded;
          }
          stack.place(stackX, L.stackY, L.stackW, L.stackH, stackA, 0, Math.min(1, (ahead - landed) * 0.05));
          stackLabel.x = tx;
          stackLabel.y = ty + counter.height * counter.scale * 0.45;
          stackLabel.alpha = stackA;
          stackLabel.show(1, stackReveal);
          // The pile under the counter grows with the count.
          pile.begin(t);
          const bars = Math.round(18 * Math.min(1, value / total));
          for (let b = 0; b < bars; b++) {
            const by = L.stackY + L.stackH - 30 - b * 9;
            pile.add(stackX + 60, by, stackX + L.stackW - 60, by, 0.9, 0.95, 1, 0.25 * stackA, 3);
          }
          pile.end();
          cues.at(f, "storm", stormT > STORM.t0, "riser", { gain: 0.45 });
          cues.at(f, "landed", value >= total, "impact", { gain: 0.5 });
          back.u.uStorm.value = f.k(2, STORM.t0, STORM.t0 + STORM.span);
          back.u.uIn.value = 1 - 0.4 * out;
        },
        render(out) {
          back.render(hdr);
          gfx.post(hdr, out, { bloom: 0, vignette: 0.3, grain: 0.02 });
          overlay.render(out);
        },
        dispose() {
          gfx.free(hdr);
          back.dispose();
          for (const c of [...chips, ...cards, stack]) c.dispose();
          for (const t of [...heads, ...names, ...texts, stackLabel] as TextBlock[]) t.dispose();
          counter.dispose();
          links.dispose();
          streaks.dispose();
          pile.dispose();
        },
      };
    },
  };
}

export const meta: CatalogMeta = {
  kind: "scene",
  id: "workStorm",
  title: "Work storm",
  description: "Named agents at work: one task thread told in full as cards, then a storm of streaks into a counting stack.",
  tags: ["ai", "agents", "automation", "cards", "counter", "scale", "rtl"],
  options: {
    ...SCENE_BASE,
    agents: { type: "array", description: "Agents.", items: { type: "object", description: "{ name, color }", properties: { name: str("Name."), color: { type: "string", format: "color", description: "Colour." } } } },
    story: { type: "array", description: "The thread told in full (4–5 steps).", items: { type: "object", description: "{ agent (index), label, text }" } },
    total: { type: "integer", description: "Total tasks the counter lands on.", default: 1284, min: 1 },
    copy: { type: "object", description: "Lines.", properties: { roster: str("Beat 1."), story: str("Beat 2."), storm: str("Beat 3."), stack: str("Under the counter.") } },
    seed: { type: "integer", description: "Random seed for the storm.", default: 7 },
    colors: COLORS,
  },
  beats: { count: 3, seconds: 21.5, summary: ["Roster: agents come on shift.", "One thread: cards arrive, linked, ticked done.", "The storm: streaks into the stack, counter to the total."] },
  suggestedTransitions: ["dissolve", "glitchCut"],
};
