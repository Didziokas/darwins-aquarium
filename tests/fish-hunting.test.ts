import { describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG, PUBLIC_CONFIG, WORLD_H, WORLD_W } from '../src/core/config';
import { makeRng } from '../src/core/rng';
import { fishSprite } from '../src/render/sprite-gen';
import { CREDIT_TICKS, feedingTicks, shareKill } from '../src/sim/feeding';
import { offspringGenome } from '../src/sim/genetics';
import { moveCost } from '../src/sim/energy';
import { makeInnovationTracker } from '../src/sim/genome';
import { World } from '../src/sim/world';
import { deserializeWorld, serializeWorld } from '../src/ui/persistence';
import { makeGenome } from './stage2.helpers';

const quiet = { minFish: 0, maxPlants: 0, maxCorals: 0, basal: 0, moveCostK: 0 };

it('sustains tank-born hunters and omnivores without dragonflies', () => {
  const w = new World(424242, { ...PUBLIC_CONFIG, dragonflySpawns: false });
  for (let i = 0; i < 120; i++) w.spawnFish(w.rng.float(40, WORLD_W - 40), w.rng.float(40, WORLD_H - 60));
  for (let i = 0; i < 48; i++) w.spawnPlant(w.rng.float(20, WORLD_W - 20), WORLD_H);
  for (let i = 0; i < 24; i++) w.spawnCoral(w.rng.float(20, WORLD_W - 20), WORLD_H);
  // Count successful descendants, rather than counting a population floor
  // constantly replenished by new immigrants as evidence of viable hunting.
  const hunters = new Set<number>();
  const omnivores = new Set<number>();
  for (let tick = 1; tick <= 60_000; tick++) {
    w.step();
    // Sample every simulated second so brief hunts between immigration
    // intervals count, still requiring distinct, locally born fish.
    if (tick <= 30_000 || tick % 60 !== 0) continue;
    for (const f of w.fish) {
      if (f.parentId < 0 || f.preyEnergy <= 0) continue;
      if (f.genome.traits.diet <= 0.67) omnivores.add(f.id);
      // The world has no flies. A dormant or losing fly intent cannot have
      // supplied any of this fish's observed prey energy.
      else hunters.add(f.id);
    }
  }
  expect(hunters.size).toBeGreaterThan(1);
  expect(omnivores.size).toBeGreaterThan(1);
  expect(w.stats().fishHerbivore).toBeGreaterThan(0);
}, 180_000);

function genome(size: number, diet = 0.9, biteForce = 0, output = 0) {
  return makeGenome('fish', {
    inputs: 25, outputs: 9, conns: [], biases: { [output]: 5 },
    traits: { size, diet, biteForce, defense: 0 },
  });
}

describe('open-ended size', () => {
  it('can evolve past the founder maximum, with proportional mass and storage after save/load', () => {
    const parent = genome(1, 0.9, 1);
    const rng = makeRng(51);
    const tracker = makeInnovationTracker();
    const evolved = Array.from({ length: 200 }, () => offspringGenome(parent, null, rng, tracker))
      .find(g => g.traits.size > 1 && g.traits.biteForce === 1)!;
    const w = new World(1, quiet);
    expect(w.spawnFish(300, 500, evolved).size).toBeGreaterThan(48);
    const giant = w.spawnFish(650, 400, genome(3));
    expect(giant.mass).toBeCloseTo(96 ** 2 * 0.01);
    expect(giant.maxEnergy).toBeCloseTo(giant.mass * DEFAULT_CONFIG.storagePerMass);
    expect(fishSprite(giant.genome, 0, giant.size).w).toBeGreaterThan(96);
    const loaded = deserializeWorld(serializeWorld(w));
    expect(loaded.fish[1].genome.traits.size).toBe(3);
    expect(loaded.fish[1].maxEnergy).toBe(giant.maxEnergy);
  });

  it('keeps the center of a fish larger than the tank in bounds', () => {
    const w = new World(1, quiet);
    const f = w.spawnFish(0, 0, genome(100));
    w.step();
    expect(f.size).toBeGreaterThan(WORLD_W);
    expect(f.x).toBe(WORLD_W / 2);
    expect(f.y).toBeGreaterThan(0);
    expect(f.y).toBeLessThan(WORLD_H);
    expect(Number.isFinite(f.energy)).toBe(true);
  });
});

describe('predation and recovery', () => {
  it.each([28, 32])('sees and bites a larger fish at its flank with output %i', output => {
    const w = new World(11, quiet);
    const prey = w.spawnFish(340, 200, genome(3, 0.1));
    const hunter = w.spawnFish(300, 200, genome(0, 0.9, 0.5, output));
    hunter.heading = 0;
    const start = prey.energy;
    w.step();
    expect(hunter.brain.activationMap().get(1)).toBeGreaterThan(0);
    expect(prey.wounds).toBeGreaterThan(0);
    expect(hunter.preyEnergy).toBeGreaterThan(0);
    // A larger defender counters even with a zero defense gene.
    expect(hunter.wounds).toBeGreaterThan(0);
    expect(start - prey.energy).toBeCloseTo(hunter.preyEnergy + 0.5 * w.config.cBite * prey.mass, 10);
    const meal = hunter.preyEnergy;
    for (let i = hunter.cooldown - 1; i > 0; i--) w.step();
    expect(hunter.preyEnergy).toBe(meal);
    w.step();
    expect(hunter.preyEnergy).toBeGreaterThan(meal);
  });

  it('shares one carcass by recent damage across a save, excluding overkill', () => {
    const w = new World(97, quiet);
    const a = w.spawnFish(288, 200, genome(0, 0.9, 1, 28));
    const prey = w.spawnFish(300, 200, genome(0.5, 0.1));
    const b = w.spawnFish(312, 200, genome(0, 0.9, 1, 28));
    a.out[2] = 1;
    b.cooldown = 2;
    a.autoReproAt = b.autoReproAt = 999;
    w.step();
    const meal = a.preyEnergy;
    const pool = prey.tissueEnergy + 0.75 * prey.energy;
    expect(meal).toBeGreaterThan(0);
    const restored = deserializeWorld(serializeWorld(w));
    w.step();
    restored.step();
    expect(w.fish).toEqual([a, b]);
    expect(w.corpses).toHaveLength(0);
    expect(a.preyEnergy - meal).toBeGreaterThan(b.preyEnergy);
    expect(b.preyEnergy).toBeGreaterThan(0);
    expect(a.preyEnergy + b.preyEnergy - meal).toBeCloseTo(pool, 9);
    expect(restored.stateHash()).toBe(w.stateHash());
  });

  it('ignores stale hits, absent contributors and kin, and aggregates repeated bites', () => {
    const w = new World(5, quiet);
    const prey = w.spawnFish(100, 100, genome(0.5, 0));
    const a = w.spawnFish(200, 200, genome(1));
    const b = w.spawnFish(300, 300, genome(1));
    const kin = w.spawnFish(400, 400, genome(1), prey.id);
    prey.bites = [
      { id: b.id, damage: 100, tick: 0 }, { id: a.id, damage: 2, tick: 1 },
      { id: kin.id, damage: 100, tick: 2 }, { id: 999, damage: 100, tick: 3 },
      { id: a.id, damage: 1, tick: 4 }, { id: b.id, damage: 1, tick: 5 },
    ];
    const living = new Map(w.fish.map(f => [f.id, f]));
    prey.tissueEnergy = 7;
    shareKill(prey, CREDIT_TICKS + 1, living, (f, gain) => { f.foodEnergy += gain; });
    expect(a.foodEnergy).toBeCloseTo(3 * b.foodEnergy);
    expect(a.foodEnergy + b.foodEnergy).toBeCloseTo(7 + 0.75 * prey.energy);
    expect(kin.foodEnergy).toBe(0);
  });

  it('lets a giant eat tiny fish on consecutive ticks, but requires recovery for comparable prey', () => {
    const w = new World(3, quiet);
    const giant = w.spawnFish(300, 200, genome(2, 0.9, 1, 28));
    giant.out[2] = 1;
    giant.reproCooldown = 600;
    const small = w.spawnFish(310, 200, genome(0, 0));
    w.spawnFish(320, 200, genome(0, 0));
    w.step();
    expect(w.fish).toHaveLength(2);
    expect(giant.cooldown).toBe(1);
    w.step();
    expect(w.fish).toHaveLength(1);
    expect(giant.reproCooldown).toBe(598);
    expect(feedingTicks(giant, giant.size)).toBeGreaterThan(feedingTicks(small, small.size));
    const strong = feedingTicks(giant, giant.size);
    giant.genome.traits.biteForce = 0;
    expect(feedingTicks(giant, giant.size)).toBeLessThan(strong);
  });
});

describe('evolved prey choice', () => {
  it.each([[1, 0.9, 0.33, true], [0, 0.1, 0.9, false], [0.5, 0.9, 0.1, false]])(
    'ranks exposed targets at preference %s without extending reach', (pref, near, far, discounted) => {
      const w = new World(501, quiet);
      const hunter = w.spawnFish(300, 200, genome(0, 0.9, 0, 32));
      hunter.out[6] = 1;
      hunter.genome.traits.preyPreference = pref;
      const a = w.spawnFish(313, 200, genome(0, near));
      const b = w.spawnFish(300, 215, genome(0, far));
      w.step();
      expect(hunter.herbivoreChase).toBe(discounted);
      expect(a.wounds > 0).toBe(pref === 0.5);
      expect(b.wounds).toBe(0);
      const full = moveCost({ ...hunter, herbivoreChase: false }, 1, DEFAULT_CONFIG);
      expect(full).toBeGreaterThan(0);
      expect(moveCost(hunter, 1, DEFAULT_CONFIG)).toBeCloseTo(full * (discounted ? 0.75 : 1), 10);
      a.x = b.x = 1000;
      w.step();
      expect(hunter.herbivoreChase).toBe(false);
    });

  it('restores legacy nearest-first choice and preserves an evolved preference', () => {
    const w = new World(502, quiet);
    const f = w.spawnFish(300, 200, genome(0.5));
    delete f.genome.traits.preyPreference;
    expect(deserializeWorld(serializeWorld(w)).fish[0].genome.traits.preyPreference).toBe(0.5);
    f.genome.traits.preyPreference = 0.87;
    f.genome.traits.mutation = 0;
    expect(offspringGenome(f.genome, null, w.rng, w.innovation).traits.preyPreference).toBe(0.87);
    expect(deserializeWorld(serializeWorld(w)).fish[0].genome.traits.preyPreference).toBe(0.87);
  });
});
