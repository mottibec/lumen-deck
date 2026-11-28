// Camera helpers: a shot is a target, a distance and two angles; `flight` interpolates two shots
// as one smooth curve, with the distance on a log scale (an even zoom rate over any range) and
// the target following the distance rather than the clock, so what you fly toward stays put on
// screen while you approach it.
import * as THREE from "three";
import { ease as E, type Ease } from "@lumen-deck/engine";

export interface Shot {
  target: THREE.Vector3;
  dist: number;
  /** Radians around +y, 0 looking from +z. */
  yaw: number;
  /** Radians above the target's horizon. */
  pitch: number;
  /** Vertical field of view, degrees (optional). */
  fov?: number;
}

export const shot = (target: [number, number, number], dist: number, yaw = 0, pitch = 0, fov?: number): Shot => ({
  target: new THREE.Vector3(...target),
  dist,
  yaw,
  pitch,
  fov,
});

/** Camera position of a shot. */
export function shotPosition(s: Shot, out = new THREE.Vector3()): THREE.Vector3 {
  const c = Math.cos(s.pitch);
  return out.set(Math.sin(s.yaw) * c, Math.sin(s.pitch), Math.cos(s.yaw) * c).multiplyScalar(s.dist).add(s.target);
}

/** Put `camera` on the shot (position, look-at, and fov when the shot has one). */
export function orbitCamera(camera: THREE.PerspectiveCamera, s: Shot): THREE.PerspectiveCamera {
  shotPosition(s, camera.position);
  camera.lookAt(s.target);
  if (s.fov !== undefined && camera.fov !== s.fov) {
    camera.fov = s.fov;
    camera.updateProjectionMatrix();
  }
  return camera;
}

export interface FlightOptions {
  ease?: Ease;
  /** Extra height mid-flight, as a fraction of the distance (an arc over the scene). */
  lift?: number;
}

/**
 * One smooth flight from `a` to `b`: `fly(u, out)` for u in 0..1. Distance is interpolated in log
 * space; the target moves in proportion to the distance covered; angles take the short way round.
 */
export function flight(a: Shot, b: Shot, opts: FlightOptions = {}): (u: number, out: Shot) => Shot {
  const e = opts.ease ?? E.inOutCubic;
  const la = Math.log(a.dist), lb = Math.log(b.dist);
  let dy = (b.yaw - a.yaw) % (2 * Math.PI);
  if (dy > Math.PI) dy -= 2 * Math.PI;
  if (dy < -Math.PI) dy += 2 * Math.PI;
  const lift = opts.lift ?? 0;
  return (u, out) => {
    const s = e(Math.min(1, Math.max(0, u)));
    const d = Math.exp(la + (lb - la) * s);
    const w = Math.abs(b.dist - a.dist) < 1e-9 ? s : (d - a.dist) / (b.dist - a.dist);
    out.target.lerpVectors(a.target, b.target, w);
    out.dist = d * (1 + lift * Math.sin(Math.PI * s));
    out.yaw = a.yaw + dy * s;
    out.pitch = a.pitch + (b.pitch - a.pitch) * s;
    if (a.fov !== undefined && b.fov !== undefined) out.fov = a.fov + (b.fov - a.fov) * s;
    return out;
  };
}

/** Add a slow always-on drift to a shot (t in seconds), so still frames breathe. */
export function sway(s: Shot, t: number, amount = 1): Shot {
  s.yaw += amount * (0.05 * Math.sin(t * 0.21) + 0.02 * Math.sin(t * 0.47 + 1.3));
  s.pitch += amount * 0.025 * Math.sin(t * 0.33 + 0.7);
  return s;
}
