// Synthesised sound: every effect and ambience bed is built from oscillators, filtered noise and
// FM, so a build carries no samples. Nothing plays until a user gesture unlocks the context.
import type { AmbienceName, SfxName } from "./types";
import { mulberry32 } from "./math";

export type SfxOpts = { gain?: number; pitch?: number; pan?: number; at?: number };
/** An sfx call at deck time `t` (seconds), as recorded for offline rendering. */
export interface SfxEvent { t: number; name: SfxName; opts: SfxOpts }
/** An ambience level change at deck time `t`. */
export interface AmbienceEvent { t: number; name: AmbienceName; level: number }

const MASTER = 0.8;
const BED_GAIN: Record<AmbienceName, number> = { pad: 0.16, wind: 0.32, rain: 0.22, city: 0.3, hum: 0.12 };
/** Ambience levels glide with this time constant (seconds). */
const BED_TAU = 0.6;

/** Master gain → limiter → destination. */
function masterChain(ctx: BaseAudioContext, gain: number): GainNode {
  const limiter = new DynamicsCompressorNode(ctx, { threshold: -6, knee: 0, ratio: 20, attack: 0.002, release: 0.15 });
  const master = new GainNode(ctx, { gain });
  master.connect(limiter).connect(ctx.destination);
  return master;
}

/** Builds effects and beds on any audio context: live, or offline for export. */
class Synth {
  readonly noise: AudioBuffer;

  constructor(readonly ctx: BaseAudioContext, readonly master: AudioNode, readonly rnd: () => number) {
    const len = ctx.sampleRate * 2;
    this.noise = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = this.noise.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = rnd() * 2 - 1;
  }

  /** Schedule effect `name` at context time `t`; returns the node to disconnect once it ends. */
  sfx(name: SfxName, t: number, o: SfxOpts): GainNode {
    const ctx = this.ctx;
    const out = new GainNode(ctx, { gain: o.gain ?? 1 });
    out.connect(new StereoPannerNode(ctx, { pan: o.pan ?? 0 })).connect(this.master);
    SFX[name](this.kit(out), t, o.pitch ?? 1);
    return out;
  }

  /** A bed's gain node, silent; ramp its gain to play it. */
  bed(name: AmbienceName): GainNode {
    const g = new GainNode(this.ctx, { gain: 0 });
    g.connect(this.master);
    this.buildBed(name, g);
    return g;
  }

  private kit(dest: AudioNode): Kit {
    const { ctx, noise, rnd } = this;
    const env = (param: AudioParam, t: number, a: number, peak: number, d: number) => {
      param.setValueAtTime(0, t);
      param.linearRampToValueAtTime(peak, t + a);
      param.exponentialRampToValueAtTime(1e-4, t + a + d);
      return t + a + d;
    };
    return {
      ctx,
      dest,
      env,
      rnd,
      gain: (to: AudioNode | AudioParam, t: number, a: number, peak: number, d: number) => {
        const g = new GainNode(ctx, { gain: 0 });
        if (to instanceof AudioParam) g.connect(to);
        else g.connect(to);
        env(g.gain, t, a, peak, d);
        return g;
      },
      osc: (type: OscillatorType, f: number, t: number, end: number, to: AudioNode) => {
        const o = new OscillatorNode(ctx, { type, frequency: f });
        o.connect(to);
        o.start(t);
        o.stop(end + 0.05);
        return o;
      },
      noise: (t: number, end: number, to: AudioNode) => {
        const s = new AudioBufferSourceNode(ctx, { buffer: noise, loop: true });
        s.connect(to);
        s.start(t, rnd() * 1.5);
        s.stop(end + 0.05);
        return s;
      },
      filter: (type: BiquadFilterType, f: number, Q: number, to: AudioNode) => {
        const b = new BiquadFilterNode(ctx, { type, frequency: f, Q });
        b.connect(to);
        return b;
      },
    };
  }

  private buildBed(name: AmbienceName, out: GainNode) {
    const ctx = this.ctx;
    const lfo = (hz: number, depth: number, param: AudioParam) => {
      const o = new OscillatorNode(ctx, { frequency: hz });
      o.connect(new GainNode(ctx, { gain: depth })).connect(param);
      o.start();
    };
    const noise = (to: AudioNode) => {
      const s = new AudioBufferSourceNode(ctx, { buffer: this.noise, loop: true });
      s.connect(to);
      s.start(0, this.rnd() * 1.5);
    };
    const tone = (type: OscillatorType, f: number, detune: number, to: AudioNode) => {
      const o = new OscillatorNode(ctx, { type, frequency: f, detune });
      o.connect(to);
      o.start();
    };
    const filt = (type: BiquadFilterType, f: number, Q: number, to: AudioNode) => {
      const b = new BiquadFilterNode(ctx, { type, frequency: f, Q });
      b.connect(to);
      return b;
    };
    switch (name) {
      case "pad": {
        const lp = filt("lowpass", 900, 0.7, out);
        lfo(0.07, 380, lp.frequency);
        const mixG = new GainNode(ctx, { gain: 0.12 });
        mixG.connect(lp);
        for (const f of [110, 164.81, 196, 261.63]) for (const d of [-7, 6]) tone("sawtooth", f, d, mixG);
        tone("sine", 55, 0, amp(ctx, 0.5, lp));
        break;
      }
      case "wind": {
        const bp = filt("bandpass", 520, 0.8, out);
        lfo(0.13, 300, bp.frequency);
        lfo(0.071, 0.25, out.gain);
        noise(bp);
        break;
      }
      case "rain": {
        noise(filt("highpass", 1200, 0.5, filt("lowpass", 7000, 0.5, out)));
        noise(filt("lowpass", 420, 0.6, amp(ctx, 0.5, out)));
        break;
      }
      case "city": {
        noise(filt("lowpass", 320, 0.7, out));
        const hiss = filt("bandpass", 1200, 2, amp(ctx, 0.25, out));
        lfo(0.15, 400, hiss.frequency);
        noise(hiss);
        tone("sine", 55, 0, amp(ctx, 0.06, out));
        break;
      }
      case "hum": {
        const lp = filt("lowpass", 420, 0.7, out);
        for (const [f, g] of [[50, 0.5], [100, 0.25], [150, 0.12]]) tone("sine", f, 0, amp(ctx, g, lp));
        lfo(0.2, 0.08, out.gain);
        break;
      }
    }
  }
}

/** Live output. The context is created at boot (its constructor blocks for ~100 ms), muted
 * until a user gesture unlocks it, so the first key press only resumes it. */
export class Audio {
  ctx: AudioContext | null = null;
  muted = false;
  private gestured = false;
  private synth: Synth | null = null;
  private master!: GainNode;
  private beds = new Map<AmbienceName, GainNode>();
  private levels = new Map<AmbienceName, number>();

  constructor(private enabled: boolean) {}

  get unlocked(): boolean {
    return this.gestured && this.ctx?.state === "running";
  }

  /** Create the context ahead of the first gesture. Nothing is heard until `unlock()`. */
  prepare(): void {
    if (!this.enabled || this.ctx) return;
    const ctx = (this.ctx = new AudioContext({ latencyHint: "interactive" }));
    this.master = masterChain(ctx, 0);
    this.synth = new Synth(ctx, this.master, Math.random);
    for (const [name, level] of this.levels) this.applyBed(name, level);
  }

  /** Call from a user gesture. */
  unlock(): void {
    if (!this.enabled) return;
    this.prepare();
    const ctx = this.ctx!;
    if (!this.gestured) {
      this.gestured = true;
      this.setMuted(this.muted);
    }
    if (ctx.state !== "running") void ctx.resume();
  }

  setMuted(m: boolean): void {
    this.muted = m;
    if (this.ctx) this.master.gain.setTargetAtTime(m || !this.gestured ? 0 : MASTER, this.ctx.currentTime, 0.05);
  }

  ambience(name: AmbienceName, level: number): void {
    level = Math.max(0, Math.min(1, level));
    const prev = this.levels.get(name) ?? 0;
    if (Math.abs(prev - level) < 1e-3) return;
    this.levels.set(name, level);
    if (this.ctx) this.applyBed(name, level);
  }

  private applyBed(name: AmbienceName, level: number) {
    const ctx = this.ctx!;
    let g = this.beds.get(name);
    if (!g) {
      if (level <= 0) return;
      this.beds.set(name, (g = this.synth!.bed(name)));
    }
    g.gain.setTargetAtTime(level * BED_GAIN[name], ctx.currentTime, BED_TAU);
  }

  sfx(name: SfxName, o: SfxOpts = {}): void {
    const ctx = this.ctx;
    if (!ctx || !this.unlocked || this.muted) return;
    const t = ctx.currentTime + 0.005 + Math.max(0, o.at ?? 0);
    const out = this.synth!.sfx(name, t, o);
    setTimeout(() => out.disconnect(), (t - ctx.currentTime + 4) * 1000);
  }
}

/**
 * Render a recorded schedule offline: the same synth, seeded noise (so every export sounds the
 * same), effects at their deck times, ambience gliding between its recorded levels.
 */
export async function renderSchedule(sfx: readonly SfxEvent[], amb: readonly AmbienceEvent[], duration: number, sampleRate = 48000): Promise<AudioBuffer> {
  const ctx = new OfflineAudioContext(2, Math.max(1, Math.ceil(duration * sampleRate)), sampleRate);
  const synth = new Synth(ctx, masterChain(ctx, MASTER), mulberry32(0x5eed));
  const beds = new Map<AmbienceName, GainNode>();
  for (const e of amb) {
    let g = beds.get(e.name);
    if (!g) {
      if (e.level <= 0) continue;
      beds.set(e.name, (g = synth.bed(e.name)));
    }
    g.gain.setTargetAtTime(e.level * BED_GAIN[e.name], e.t, BED_TAU);
  }
  for (const e of sfx) if (e.t < duration) synth.sfx(e.name, e.t + 0.005 + Math.max(0, e.opts.at ?? 0), e.opts);
  return ctx.startRendering();
}

interface Kit {
  ctx: BaseAudioContext;
  dest: AudioNode;
  rnd(): number;
  env(param: AudioParam, t: number, a: number, peak: number, d: number): number;
  gain(to: AudioNode | AudioParam, t: number, a: number, peak: number, d: number): GainNode;
  osc(type: OscillatorType, f: number, t: number, end: number, to: AudioNode): OscillatorNode;
  noise(t: number, end: number, to: AudioNode): AudioBufferSourceNode;
  filter(type: BiquadFilterType, f: number, Q: number, to: AudioNode): BiquadFilterNode;
}

/** A gain stage feeding `to` (AudioNode.connect returns the destination, not the source). */
const amp = (ctx: BaseAudioContext, gain: number, to: AudioNode) => {
  const g = new GainNode(ctx, { gain });
  g.connect(to);
  return g;
};

const sweep = (param: AudioParam, t: number, from: number, to: number, dur: number) => {
  param.setValueAtTime(from, t);
  param.exponentialRampToValueAtTime(to, t + dur);
};

function fm(k: Kit, f: number, ratio: number, index: number, t: number, decay: number, peak: number) {
  const car = k.gain(k.dest, t, 0.002, peak, decay);
  const c = k.osc("sine", f, t, t + decay, car);
  const modGain = k.gain(c.frequency, t, 0.001, f * index, decay * 0.45);
  k.osc("sine", f * ratio, t, t + decay, modGain);
}

const SFX: Record<SfxName, (k: Kit, t: number, p: number) => void> = {
  tick(k, t, p) {
    k.noise(t, t + 0.05, k.filter("bandpass", 3200 * p, 8, k.gain(k.dest, t, 0.001, 0.9, 0.035)));
    k.osc("sine", 2200 * p, t, t + 0.05, k.gain(k.dest, t, 0.001, 0.2, 0.03));
  },
  click(k, t, p) {
    k.noise(t, t + 0.03, k.filter("highpass", 2500 * p, 0.7, k.gain(k.dest, t, 0.0005, 0.8, 0.012)));
    k.osc("square", 1200 * p, t, t + 0.02, k.gain(k.dest, t, 0.0005, 0.08, 0.008));
  },
  pop(k, t, p) {
    const o = k.osc("sine", 900 * p, t, t + 0.2, k.gain(k.dest, t, 0.002, 0.6, 0.12));
    sweep(o.frequency, t, 900 * p, 220 * p, 0.08);
  },
  type(k, t, p) {
    k.noise(t, t + 0.04, k.filter("bandpass", (1800 + k.rnd() * 1200) * p, 3, k.gain(k.dest, t, 0.001, 0.5, 0.025)));
    k.osc("sine", 180 * p, t, t + 0.04, k.gain(k.dest, t, 0.001, 0.25, 0.02));
  },
  whoosh(k, t, p) {
    const g = k.gain(k.dest, t, 0.35, 0.55, 0.6);
    const bp = k.filter("bandpass", 250 * p, 1.2, g);
    bp.frequency.setValueAtTime(250 * p, t);
    bp.frequency.exponentialRampToValueAtTime(2600 * p, t + 0.45);
    bp.frequency.exponentialRampToValueAtTime(600 * p, t + 0.95);
    k.noise(t, t + 1, bp);
  },
  swoosh(k, t, p) {
    const hp = k.filter("highpass", 800 * p, 0.9, k.gain(k.dest, t, 0.08, 0.5, 0.25));
    sweep(hp.frequency, t, 800 * p, 5000 * p, 0.3);
    k.noise(t, t + 0.4, hp);
  },
  riser(k, t, p) {
    const dur = 1.8;
    const g = new GainNode(k.ctx, { gain: 0 });
    g.connect(k.dest);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.5, t + dur);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur + 0.15);
    const bp = k.filter("bandpass", 200 * p, 4, g);
    sweep(bp.frequency, t, 200 * p, 4000 * p, dur);
    k.noise(t, t + dur + 0.2, bp);
    const lp = k.filter("lowpass", 300, 1, amp(k.ctx, 0.25, g));
    sweep(lp.frequency, t, 300, 3000, dur);
    sweep(k.osc("sawtooth", 110 * p, t, t + dur + 0.2, lp).frequency, t, 110 * p, 440 * p, dur);
  },
  impact(k, t, p) {
    sweep(k.osc("sine", 120 * p, t, t + 1.6, k.gain(k.dest, t, 0.002, 1, 1.4)).frequency, t, 120 * p, 38 * p, 0.5);
    const lp = k.filter("lowpass", 900, 0.7, k.gain(k.dest, t, 0.001, 0.7, 0.35));
    sweep(lp.frequency, t, 900, 200, 0.35);
    k.noise(t, t + 0.5, lp);
  },
  thud(k, t, p) {
    sweep(k.osc("sine", 90 * p, t, t + 0.45, k.gain(k.dest, t, 0.002, 0.9, 0.35)).frequency, t, 90 * p, 45 * p, 0.2);
    k.noise(t, t + 0.12, k.filter("lowpass", 400, 0.7, k.gain(k.dest, t, 0.001, 0.35, 0.08)));
  },
  shimmer(k, t, p) {
    const hp = k.filter("highpass", 1500, 0.7, k.dest);
    [1, 1.5, 2, 3, 4, 6].forEach((r, i) => {
      const g = k.gain(hp, t + i * 0.03, 0.25, 0.07, 2.4);
      k.osc("sine", 880 * p * r * (1 + (k.rnd() - 0.5) * 0.004), t, t + 2.8 + i * 0.03, g);
    });
  },
  bell(k, t, p) {
    fm(k, 660 * p, 3.5, 2.5, t, 2.8, 0.35);
  },
  chime(k, t, p) {
    fm(k, 1046.5 * p, 2, 0.8, t, 1.8, 0.22);
    fm(k, 1568 * p, 2, 0.6, t + 0.08, 1.6, 0.16);
  },
};
