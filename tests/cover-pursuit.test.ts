import { describe, expect, it } from 'vitest';
import { World } from '../src/sim/world';
import { TICK_HZ } from '../src/core/config';
import { deserializeWorld, serializeWorld } from '../src/ui/persistence';
import { makeGenome } from './stage2.helpers';

function fixture(bite = false) {
  const world = new World(87, { minFish: 0, minPlants: 0, maxCorals: 0, light: 0, plantBasal: 0 });
  const plant = world.spawnPlant(800, 0, makeGenome('plant', {
    inputs: 8, outputs: 4, conns: [], appearance: { bushiness: 1 },
  }));
  const x = plant.x;
  const y = plant.y - plant.height;
  const hunter = world.spawnFish(x - 70, y, makeGenome('fish', {
    inputs: 25, outputs: 9, conns: [], traits: { size: 1, diet: 0.9, perception: 0 },
    biases: { 32: 5, 28: bite ? 5 : 0 },
  }));
  hunter.heading = 0;
  const prey = () => world.spawnFish(x, y, makeGenome('fish', {
    inputs: 25, outputs: 9, conns: [], traits: { defense: 0, camouflage: 1 },
  }));
  return { world, plant, hunter, prey, x, y };
}

describe('cover and pursuit', () => {
  it('loses an active lock immediately on entering cover and reacquires on exit', () => {
    const { world, hunter, prey, x } = fixture();
    const target = prey();
    target.x = x + 60;
    world.step();
    expect(hunter.lastSpeed).toBeGreaterThan(30);
    target.x = x;
    world.step();
    expect(target.hiding).toBe(true);
    expect(hunter.lastSpeed).toBeLessThan(5);
    target.x = x + 60;
    world.step();
    expect(target.hiding).toBe(false);
    expect(hunter.lastSpeed).toBeGreaterThan(30);
  });

  it('pursues a farther exposed target instead of a closer hidden one', () => {
    const { world, hunter, prey, x, y } = fixture();
    hunter.x = x - 20;
    const hidden = prey();
    const visible = prey();
    visible.x = hunter.x;
    visible.y = y - 100;
    world.step();
    expect(hidden.hiding).toBe(true);
    expect(hidden.wounds).toBe(0);
    expect(hunter.heading).toBeLessThan(0);
    expect(hunter.lastSpeed).toBeGreaterThan(30);
  });

  it('lets a hunter destroy cover at a cost, then bite the newly exposed fish after recovery', () => {
    const { world, hunter, prey, x, plant } = fixture(true);
    hunter.x = x - 12;
    plant.energy = 1;
    const target = prey();
    const before = hunter.energy;
    world.step();
    expect(world.plants).toHaveLength(0);
    expect(hunter.energy).toBeLessThan(before);
    expect(hunter.cooldown).toBeGreaterThan(0);
    expect(hunter.foodEnergy).toBe(0);
    expect(target.wounds).toBe(0);
    for (let i = hunter.cooldown; i > 0; i--) world.step();
    expect(target.hiding).toBe(false);
    expect(target.wounds).toBeGreaterThan(0);
    expect(hunter.preyEnergy).toBeGreaterThan(0);
  });
});

describe('crowded shelters', () => {
  function family(seed: number) {
    const w = new World(seed, { minFish: 0, minPlants: 0, maxCorals: 0, light: 0, plantBasal: 0 });
    const p = w.spawnPlant(800, 0, makeGenome('plant', {
      inputs: 8, outputs: 4, conns: [], appearance: { bushiness: 1 },
    }));
    const fish = () => makeGenome('fish', { inputs: 25, outputs: 9, conns: [] });
    const parent = w.spawnFish(p.x, p.y - p.height, fish());
    for (let i = 0; i < 5; i++) w.spawnFish(parent.x, parent.y, fish(), parent.id, parent.size / 2);
    return w;
  }

  const winners = (w: World) => w.fish.filter(f => f.hiding).map(f => f.id).sort((a, b) => a - b);

  it('shares three slots between parent and offspring independent of array order', () => {
    const timesHidden = [0, 0, 0, 0, 0, 0];
    for (let seed = 0; seed < 80; seed++) {
      const w = family(seed);
      w.step();
      const first = winners(w);
      expect(first).toHaveLength(3);
      w.fish.forEach((f, i) => { if (f.hiding) timesHidden[i]++; });
      w.fish.reverse();
      w.step();
      expect(winners(w)).toEqual(first);
    }
    // Both the parent and each child should win and lose across seeds.
    for (const n of timesHidden) expect(n).toBeGreaterThan(20);
    for (const n of timesHidden) expect(n).toBeLessThan(60);
  });

  it('holds a draw between rotations, including after reload, and fills vacated slots', () => {
    const w = family(87);
    w.step();
    const first = winners(w);
    for (let i = 1; i < 3 * TICK_HZ; i++) {
      w.step();
      expect(winners(w)).toEqual(first);
    }
    const loaded = deserializeWorld(serializeWorld(w));
    w.step();
    loaded.step();
    expect(winners(w)).not.toEqual(first);
    expect(winners(w)).toEqual(winners(loaded));
    const leaving = w.fish.find(f => f.hiding)!;
    leaving.y = 100;
    w.step();
    expect(leaving.hiding).toBe(false);
    expect(winners(w)).toHaveLength(3);
  });

  it('gives a separate coral its own three slots, and overlapping cover only one draw per fish', () => {
    const w = family(18);
    w.config.maxCorals = 2;
    w.spawnPlant(w.plants[0].x, 0, makeGenome('plant', {
      inputs: 8, outputs: 4, conns: [], appearance: { bushiness: 1 },
    }));
    const coral = w.spawnCoral(1600, 0, makeGenome('coral', {
      inputs: 5, outputs: 3, conns: [], traits: { size: 1 },
    }));
    for (let i = 0; i < 5; i++) w.spawnFish(coral.x, coral.y - 15, makeGenome('fish', {
      inputs: 25, outputs: 9, conns: [],
    }));
    w.step();
    expect(w.fish.slice(0, 6).filter(f => f.hiding)).toHaveLength(3);
    expect(w.fish.slice(6).filter(f => f.hiding)).toHaveLength(3);
  });

  it('ignores a full crown for cover sensing and steering until a spot opens', () => {
    const w = family(18);
    w.fish.length = 3;
    const p = w.plants[0];
    // Inside the outer leaves but too far from the center to hide yet.
    const seeker = w.spawnFish(p.x - 33, p.y - p.height + 8, makeGenome('fish', {
      inputs: 25, outputs: 9, conns: [], biases: { 30: 5 },
    }));
    seeker.heading = 0;
    for (let i = 0; i < 2; i++) w.step();
    const inputs = seeker.brain.activationMap();
    expect(seeker.hiding).toBe(false);
    expect(inputs.get(3), 'visCover').toBe(0);
    expect(inputs.get(8), 'bearCover').toBe(0);
    expect(inputs.get(1), 'the plant is still edible').toBeGreaterThan(0);
    expect(seeker.heading).toBe(0);
    w.fish[0].y = 100;
    for (let i = 0; i < 2; i++) w.step();
    expect(seeker.brain.activationMap().get(3)).toBeGreaterThan(0);
    expect(seeker.heading).toBeLessThan(0);
  });

  it('chooses a weaker available shelter instead of steering toward a full coral', () => {
    const w = new World(12, { minFish: 0, minPlants: 0 });
    const coral = w.spawnCoral(800, 0, makeGenome('coral', {
      inputs: 5, outputs: 3, conns: [], traits: { size: 1 },
    }));
    for (let i = 0; i < 3; i++) w.spawnFish(coral.x, coral.y - 10, makeGenome('fish', {
      inputs: 25, outputs: 9, conns: [],
    }));
    // At 60 px the coral contributes 2.5, below this fish's threshold of 4.
    const seeker = w.spawnFish(coral.x, coral.y - 60, makeGenome('fish', {
      inputs: 25, outputs: 9, conns: [], traits: { size: 2 }, biases: { 30: 5 },
    }));
    seeker.heading = 0;
    seeker.out[4] = 1;
    w.step();
    expect(winners(w)).toHaveLength(3);
    expect(seeker.hiding).toBe(false);
    expect(seeker.heading).toBe(0);
    const p = w.spawnPlant(coral.x + 5, 0, makeGenome('plant', {
      inputs: 8, outputs: 4, conns: [],
    }));
    // Position the plant's crown just above the seeker, opposite the coral.
    p.height = p.y - seeker.y + 14;
    p.foliageRadius = 4 + p.height * 0.25;
    w.step();
    expect(seeker.hiding).toBe(false);
    expect(seeker.heading).toBeLessThan(0);
  });
});
