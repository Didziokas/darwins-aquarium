/**
 * Round-14 continuous immigration: exactly one edge immigrant every 600 ticks
 * (1 per 10 s at 60 Hz), independent of minFish (it continues above the floor)
 * and bounded by maxFish. maxFish 0 keeps a fishless world fishless.
 */
import { describe, expect, it } from 'vitest';
import { PUBLIC_CONFIG, WORLD_H } from '../src/core/config';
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
  it('admits carnivores across all depths, including the seabed, and herbivores in the bottom third', () => {
    const w = world(240, 240);
    w.step();
    let grazers = 0;
    const predatorDepths = new Set<number>();
    let seabedPredators = 0;
    let midwaterOmnivores = 0;
    for (const f of w.fish) {
      expect(f.y - f.size / 2).toBeGreaterThanOrEqual(0);
      expect(f.y + f.size / 2).toBeLessThanOrEqual(w.groundY(f.x));
      if (f.genome.traits.diet <= 0.33) {
        grazers++;
        expect(f.y - f.size / 2).toBeGreaterThanOrEqual(2 * WORLD_H / 3);
      } else if (f.genome.traits.diet > 0.67) {
        predatorDepths.add(Math.floor(f.y * 3 / WORLD_H));
        if (w.groundY(f.x) - f.y - f.size / 2 < 3) seabedPredators++;
      } else if (f.y > WORLD_H / 3 && f.y < 2 * WORLD_H / 3) midwaterOmnivores++;
    }
    expect(grazers).toBeGreaterThan(0);
    expect(predatorDepths).toEqual(new Set([0, 1, 2]));
    expect(seabedPredators).toBeGreaterThan(0);
    expect(midwaterOmnivores).toBeGreaterThan(0);
  });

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
