import { describe, expect, it } from 'vitest';
import { inputId, IO, makeInnovationTracker, randomGenome } from '../src/sim/genome';
import { makeRng } from '../src/core/rng';
import { canSpot, spottingChance } from '../src/sim/spotting';
import { World } from '../src/sim/world';
import { deserializeWorld, serializeWorld } from '../src/ui/persistence';
import { makeGenome } from './stage2.helpers';

function encounter(camouflage: number, perception: number) {
  const w = new World(55, { maxFish: 2, minFish: 0, minPlants: 0, maxCorals: 0, basal: 0, plantBasal: 0 });
  const plant = w.spawnPlant(800, 0, makeGenome('plant', {
    inputs: 8, outputs: 4, conns: [], appearance: { bushiness: 1 },
  }));
  const inert = () => {
    const g = randomGenome('fish', makeRng(12), makeInnovationTracker());
    g.connections = [];
    for (const n of g.nodes) n.bias = 0;
    Object.assign(g.traits, { size: 0, diet: .9, vision: 1, biteForce: 0 });
    return g;
  };
  const y = plant.y - plant.height;
  const a = w.spawnFish(plant.x - 8, y, inert());
  const b = w.spawnFish(plant.x, y, inert());
  a.heading = 0; a.genome.traits.perception = perception;
  b.genome.traits.camouflage = camouflage;
  b.energy = .8 * b.maxEnergy;
  return { w, a, b };
}

describe('camouflage and perception', () => {
  it('uses the hidden fish’s camouflage and half the observer’s perception before cubing', () => {
    expect(spottingChance(1, 0)).toBe(0);
    expect(spottingChance(1, 1)).toBe(.125);
    expect(spottingChance(.5, .5)).toBe(.421875);
    expect(spottingChance(0, 1)).toBe(1);
  });

  it('draws separately for each pair every 60 ticks and never rerolls on a query, reload or re-entry', () => {
    const { w, a, b } = encounter(.5, .5);
    b.hiding = true;
    const other = { ...a, id: 101 };
    let seen = 0, different = 0, flips = 0;
    for (let t = 1; t <= 600000; t += 60) {
      const current = canSpot(w.config.seed, t, a, b);
      if (current) seen++;
      if (current !== canSpot(w.config.seed, t, other, b)) different++;
      if (current !== canSpot(w.config.seed, t + 60, a, b)) flips++;
      for (const offset of [1, 10, 20, 30, 40, 50, 59]) {
        if (canSpot(w.config.seed, t + offset, a, b) !== current) throw Error(`changed within window at ${t + offset}`);
      }
    }
    expect(seen / 10000).toBeCloseTo(.421875, 1);
    expect(different).toBeGreaterThan(4000);
    expect(flips).toBeGreaterThan(4000);
    w.tick = 31;
    while (canSpot(w.config.seed, w.tick, a, b)) w.tick += 60;
    b.hiding = false; expect(canSpot(w.config.seed, w.tick, a, b)).toBe(true);
    b.hiding = true;
    const restored = deserializeWorld(serializeWorld(w));
    expect(canSpot(restored.config.seed, restored.tick, restored.fish[0], restored.fish[1])).toBe(false);
    for (let i = 0; i < 80; i++) { w.step(); restored.step(); }
    expect(w.stateHash()).toBe(restored.stateHash());
  });

  it('makes the same hidden fish visible to one observer and invisible to another for senses, focus and bites', () => {
    for (const perception of [0, 1]) {
      const { w, a, b } = encounter(.5, perception);
      b.hiding = true;
      a.genome.traits.perception = 0;
      while (canSpot(w.config.seed, w.tick + 1, a, b)) w.tick += 60;
      a.genome.traits.perception = perception;
      a.preyFocus = { id: b.id, ticks: 180 };
      w.step();
      expect(b.hiding).toBe(true);
      const acts = a.brain.activationMap();
      for (const name of ['visPrey', 'preyPresent', 'threatPresent', 'matePresent', 'crowdPresent', 'neighborDensity']) {
        expect(acts.get(inputId('fish', IO.fish.inputNames.indexOf(name)))! > 0, name).toBe(perception === 1);
      }
      expect(!!a.preyFocus).toBe(perception === 1);
      a.out[4] = 1;
      w.step();
      expect(b.wounds > 0).toBe(perception === 1);
      expect(b.hiding).toBe(true);
    }
  });

  it('loads older fish at neutral values and rejects invalid saved genes', () => {
    const { w } = encounter(.8, .2);
    const doc = JSON.parse(serializeWorld(w));
    const traits = doc.fish[0].genome.traits;
    delete traits.camouflage; delete traits.perception;
    expect(deserializeWorld(JSON.stringify(doc)).fish[0].genome.traits).toMatchObject({ camouflage: .5, perception: .5 });
    traits.perception = 1.01;
    expect(deserializeWorld(JSON.stringify(doc)).fish[0].genome.traits.perception).toBe(1);
    traits.perception = 'bad';
    expect(() => deserializeWorld(JSON.stringify(doc))).toThrow(/perception/);
  });
});
