import type { Food } from '../../core/types';
import type { Rng } from '../../core/rng';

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
 * Surface-band flyer: flies back and forth in the top visual water band
 * (y in [6, WORLD_H/4]) with a long lifetime; a rich but common meal.
 */
export function makeDragonfly(id: number, x: number, y: number, rng: Rng): Food {
  return {
    id,
    kind: 'food',
    foodKind: 'dragonfly',
    x, y,
    vx: (rng.next() < 0.5 ? -1 : 1) * rng.float(10, 15),
    vy: (rng.next() < 0.5 ? -1 : 1) * rng.float(1, 2),
    energy: 400,
    age: 0,
    ttl: 1800,
  };
}
