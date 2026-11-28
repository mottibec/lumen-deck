import type { Ease } from "./types";

const inOut = (fin: Ease): Ease => (x) => (x < 0.5 ? fin(2 * x) / 2 : 1 - fin(2 - 2 * x) / 2);
const out = (fin: Ease): Ease => (x) => 1 - fin(1 - x);

const quad: Ease = (x) => x * x;
const cubic: Ease = (x) => x * x * x;
const quart: Ease = (x) => x * x * x * x;
const expo: Ease = (x) => (x <= 0 ? 0 : Math.pow(2, 10 * x - 10));
const sine: Ease = (x) => 1 - Math.cos((x * Math.PI) / 2);

export const ease = {
  linear: ((x) => x) as Ease,
  inQuad: quad,
  outQuad: out(quad),
  inOutQuad: inOut(quad),
  inCubic: cubic,
  outCubic: out(cubic),
  inOutCubic: inOut(cubic),
  inQuart: quart,
  outQuart: out(quart),
  inOutQuart: inOut(quart),
  inExpo: ((x) => (x >= 1 ? 1 : expo(x))) as Ease,
  outExpo: ((x) => (x >= 1 ? 1 : 1 - Math.pow(2, -10 * x))) as Ease,
  inOutExpo: ((x) => (x <= 0 ? 0 : x >= 1 ? 1 : x < 0.5 ? Math.pow(2, 20 * x - 10) / 2 : (2 - Math.pow(2, -20 * x + 10)) / 2)) as Ease,
  inSine: sine,
  outSine: ((x) => Math.sin((x * Math.PI) / 2)) as Ease,
  inOutSine: ((x) => -(Math.cos(Math.PI * x) - 1) / 2) as Ease,
  /** Smoothstep. */
  smooth: ((x) => x * x * (3 - 2 * x)) as Ease,
} satisfies Record<string, Ease>;
