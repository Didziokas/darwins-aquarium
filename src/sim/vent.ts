import type { Fish, Vent } from '../core/types';

// Tank pixels. The sprite, current and settlement rules share this geometry.
export const VENT_HALF_WIDTH = 39;
export const MOUTH_Y = 37;
export const PLUME_FRAMES = 36;
export const MAX_LIFT_SPEED = 7; // px/s, versus ~24 px/s cruising speed

export function plumeHeight(strength: number): number {
  return Math.round(Math.min(520, 120 + strength * 40));
}

export function plumeFrameIndex(time: number, id: number): number {
  return (Math.floor(time * 14) + id * 13) % PLUME_FRAMES;
}

export function plumeOffset(rise: number, phase: number): number {
  return 2 * rise * (5 * Math.sin(10 * rise - phase) + 3 * Math.sin(24 * rise - phase * 2));
}

export function plumeHalfWidth(rise: number, phase: number): number {
  return 8 + Math.sqrt(rise) * (28 + 6 * Math.sin(rise * 28 - phase * 2));
}

/** Integrate passive upward speed separately from swimming velocity. A fish
 * accelerates gently in the jet and loses its drift quickly in still water. */
export function applyVentLift(fish: Fish, vents: readonly Vent[], time: number, dt: number): void {
  let acceleration = 0;
  for (const v of vents) {
    const dx = fish.x - v.x;
    // At most 42 px of spread plus 16 px of sway. Most fish miss this test.
    if (Math.abs(dx) > 58 || v.strength <= 0) continue;
    const rise = (v.y - MOUTH_Y - fish.y) / plumeHeight(v.strength);
    if (rise < 0 || rise >= 1) continue;
    const phase = plumeFrameIndex(time, v.id) / PLUME_FRAMES * Math.PI * 2;
    const lateral = Math.abs(dx - plumeOffset(rise, phase)) / plumeHalfWidth(rise, phase);
    if (lateral >= 1) continue;
    // Overlapping plumes contribute at most the strongest local current.
    acceleration = Math.max(acceleration, v.strength * (1 - rise) * (1 - lateral * lateral));
  }
  const speed = fish.ventLift;
  if (!acceleration && !speed) return;
  const next = Math.min(MAX_LIFT_SPEED, speed + (acceleration - speed * 1.2) * dt);
  fish.ventLift = next < 0.001 && !acceleration ? 0 : next;
  fish.y = Math.max(Math.min(fish.size / 2, fish.y), fish.y - fish.ventLift * dt);
}
