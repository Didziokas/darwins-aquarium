import type { Food } from '../../core/types';
import type { Rng } from '../../core/rng';

const DRAGONFLY_ENERGY = 400;
export const DRAGONFLY_DECAY = 0.02;
export const DRAGONFLY_DEPLETED = DRAGONFLY_ENERGY * 0.15;

export function makeWorm(id: number, x: number, y: number, rng: Rng): Food {
  return {
    id,
    kind: 'food',
    foodKind: 'worm',
    x, y,
    // benthic crawl: constant horizontal speed either way, no vertical velocity
    // (y follows the terrain each tick)
    vx: (rng.next() < 0.5 ? -1 : 1) * rng.float(8, 12),
    vy: 0,
    energy: 16,
    age: 0,
    ttl: 1200,
  };
}

/**
 * Surface-band flyer. At 2% decay per second an untouched fly reaches
 * the depletion threshold in about 95 s, before ten 12 s spawn intervals.
 */
export function makeDragonfly(id: number, x: number, y: number, rng: Rng): Food {
  return {
    id,
    kind: 'food',
    foodKind: 'dragonfly',
    x, y,
    vx: (rng.next() < 0.5 ? -1 : 1) * rng.float(10, 15),
    vy: (rng.next() < 0.5 ? -1 : 1) * rng.float(1, 2),
    energy: DRAGONFLY_ENERGY,
    age: 0,
    ttl: 1800,
  };
}
