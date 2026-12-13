/**
 * Round-14 continuous immigration: exactly one edge immigrant every 600 ticks
 * (1 per 10 s at 60 Hz), independent of minFish (it continues above the floor)
 * and bounded by maxFish. maxFish 0 keeps a fishless world fishless.
 */
import { describe, expect, it } from 'vitest';
import { PUBLIC_CONFIG } from '../src/core/config';
import { World } from '../src/sim/world';

const QUIET = { wormInterval: 1_000_000_000, dragonflyInterval: 1_000_000_000 };

function world(minFish: number, maxFish: number): World {
  return new World(321, {
    ...PUBLIC_CONFIG,
    ...QUIET,
    minFish,
    maxFish,
    maxPlants: 0,
    minPlants: 0,
    maxCorals: 0,
  });
}

describe('round14 immigration stream (1 fish per 600 ticks)', () => {
  it('adds exactly one arrival per 600-tick window and continues above minFish', () => {
    // minFish 1: the per-tick floor fills the first fish immediately; the
    // stream then adds one at ticks 600, 1200, ... on top of it.
    const w = world(1, 10);
    w.step();
    expect(w.fish.length, 'the floor filled first').toBe(1);
    for (let t = 2; t <= 599; t++) w.step();
    expect(w.fish.length, 'no arrival before the 600-tick boundary').toBe(1);
    w.step(); // tick 600
    expect(w.fish.length, 'one immigrant at tick 600, above the floor').toBe(2);
    for (let t = 601; t <= 1199; t++) w.step();
    expect(w.fish.length).toBe(2);
    w.step(); // tick 1200
    expect(w.fish.length).toBe(3);
  });

  it('never exceeds maxFish and a maxFish 0 world stays fishless', () => {
    const capped = world(0, 3);
    for (let t = 1; t <= 1800; t++) {
      capped.step();
      expect(capped.fish.length, `tick ${t}`).toBeLessThanOrEqual(3);
    }
    expect(capped.fish.length, 'the stream stopped at the cap').toBe(3);

    const fishless = world(0, 0);
    for (let t = 1; t <= 1800; t++) fishless.step();
    expect(fishless.fish.length).toBe(0);
  }, 30_000);

  it('an empty world with a normal cap gains one fish per 10 s until it settles/caps', () => {
    const w = world(0, 100);
    for (let t = 1; t <= 1800; t++) w.step();
    // three windows: exactly three arrivals (no reproduction without food)
    expect(w.fish.length).toBe(3);
  });
});
