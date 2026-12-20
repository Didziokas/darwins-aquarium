import type { Fish } from '../core/types';
import { hash32 } from '../core/rng';

export const SPOT_INTERVAL = 60;

/** step() increments before sensing. As with the shelter lottery, each
 * result covers a full interval: ticks 1–60, then 61–120, etc. */
export function spottingWindow(tick: number): number {
  return Math.floor(Math.max(0, tick - 1) / SPOT_INTERVAL);
}

export function spottingChance(camouflage: number, perception: number): number {
  const base = 1 - camouflage + perception / 2;
  return Math.min(1, base * base * base);
}

/** One deterministic draw per ordered pair per 60-tick window. It can be
 * reconstructed mid-window after a reload without advancing the world's RNG.
 * Leaving cover bypasses the draw; re-entering cannot reroll it. */
export function canSpot(seed: number, tick: number, observer: Fish, target: Fish): boolean {
  if (!target.hiding) return true;
  const chance = spottingChance(target.genome.traits.camouflage ?? 0.5, observer.genome.traits.perception ?? 0.5);
  if (chance === 0 || chance === 1) return chance === 1;
  return hash32(seed, observer.id, target.id, spottingWindow(tick)) < chance * 4294967296;
}
