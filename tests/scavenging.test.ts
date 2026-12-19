import { describe, expect, it } from 'vitest';
import { DT } from '../src/core/config';
import { World } from '../src/sim/world';
import { fundTissue } from '../src/sim/feeding';
import { deserializeWorld, serializeWorld } from '../src/ui/persistence';
import { makeGenome } from './stage2.helpers';

function fish(diet: number, biases: Record<number, number> = {}) {
  const genome = makeGenome('fish', { inputs: 25, outputs: 10, conns: [], biases, traits: { diet } });
  delete genome.traits.efficiency; // legacy helper field absent from current genomes
  return genome;
}

function tank() {
  const w = new World(123, { minFish: 0, minPlants: 0, maxPlants: 0, maxCorals: 0, maxFoods: 0 });
  w.vents.length = 0;
  return w;
}

function withBody() {
  const w = tank();
  const f = w.spawnFish(400, 300, fish(0));
  f.tissueEnergy = 0.25 * f.maxEnergy;
  f.energy = -1;
  w.step();
  expect(w.corpses[0].energy).toBe(0.25 * f.maxEnergy);
  return w;
}

describe('fish bodies', () => {
  it('passes up a nearly spent body for a profitable meal farther away', () => {
    const w = withBody();
    const c = w.corpses[0];
    const f = w.spawnFish(350, 300, fish(0.9, { 35: 3 }));
    f.heading = 0;
    f.out[9] = 1;
    w.corpses.push({ ...c, id: 101, x: 350, y: 270, energy: 0.02 });
    w.step();
    expect(f.heading).toBeCloseTo(0, 9);
    expect(f.x).toBeGreaterThan(350);
    c.energy = 0.02;
    f.out[0] = 0;
    w.step();
    expect(f.out[0]).toBe(0);
  });

  it('a four-child litter cannot turn unfed offspring into food, even after growth', () => {
    const w = tank();
    const g = fish(0.5, { 29: 3, 35: 3 });
    g.traits.young = 1;
    g.traits.reproEnergy = 0;
    const parent = w.spawnFish(400, 300, g);
    parent.energy = parent.maxEnergy;
    parent.tissueEnergy = 6;
    parent.out[3] = 1;
    w.step();
    const children = w.fish.slice(1);
    expect(children).toHaveLength(4);
    for (const [i, child] of children.entries()) {
      expect(child.tissueEnergy).toBe(0);
      if (i > 1) child.age = 10;
      child.energy = 0;
    }
    w.step(); w.step();
    expect(w.fish).toEqual([parent]);
    expect(w.corpses.some(c => c.body || c.energy > 0)).toBe(false);
    expect(parent.scavengedEnergy).toBe(0);
    expect(parent.tissueEnergy).toBe(6);
  });

  it('banks only actual surplus, stops at capacity and pays the saved tissue once', () => {
    const w = tank();
    const f = w.spawnFish(400, 300, fish(0.5));
    expect(fundTissue(f, 2, 3)).toBe(2);
    expect(f.tissueEnergy).toBe(0);
    expect(fundTissue(f, 12, 11)).toBeCloseTo(11.8);
    expect(f.tissueEnergy).toBeCloseTo(0.2);
    const loaded = deserializeWorld(serializeWorld(w));
    expect(loaded.fish[0].tissueEnergy).toBe(f.tissueEnergy);
    loaded.fish[0].energy = 0;
    loaded.step();
    expect(loaded.corpses[0].energy).toBeCloseTo(0.2);
    const before = f.tissueEnergy;
    const meal = 8 * f.maxEnergy;
    const available = fundTissue(f, meal, 0);
    expect(f.tissueEnergy).toBe(1.5 * f.maxEnergy);
    expect(available + f.tissueEnergy).toBeCloseTo(meal + before, 9);
    expect(fundTissue(f, 5, 0)).toBe(5);
    const full = deserializeWorld(serializeWorld(w));
    expect(full.fish[0].tissueEnergy).toBe(1.5 * f.maxEnergy);
    full.ambient.values.fill(0);
    full.fish[0].energy = 0;
    full.step();
    expect(full.corpses[0].energy).toBe(0.75 * f.maxEnergy);
    expect(full.corpses[0].body!.initialEnergy).toBe(0.75 * f.maxEnergy);
    expect(full.ambient.values.reduce((sum, value) => sum + value, 0)).toBeCloseTo(0.75 * f.maxEnergy, 5);
    const invalid = JSON.parse(serializeWorld(w));
    invalid.fish[0].tissueEnergy += 0.01;
    expect(() => deserializeWorld(JSON.stringify(invalid))).toThrow(/tissueEnergy exceeds capacity/);
  });

  it('lets a predator consume a well-fed carnivore’s full tissue once, including above the scavenging cap', () => {
    const w = tank();
    w.config.basal = 0;
    const predator = fish(0.9, { 28: 5 });
    predator.traits.size = 1;
    predator.traits.biteForce = 1;
    const hunter = w.spawnFish(400, 300, predator);
    const prey = w.spawnFish(405, 300, fish(0.95));
    hunter.out[2] = 1;
    hunter.energy = 100;
    prey.energy = prey.maxEnergy * 0.5;
    // A previous save at the old limit keeps its balance and can bank more.
    prey.tissueEnergy = 0.75 * prey.maxEnergy;
    const restored = deserializeWorld(serializeWorld(w));
    const [a, b] = restored.fish;
    expect(b.tissueEnergy).toBe(prey.tissueEnergy);
    fundTissue(b, 4 * b.maxEnergy, 0);
    const reward = 1.5 * b.maxEnergy + 0.25 * b.energy;
    const afterCost = a.energy - restored.config.cBite * a.mass * 3;
    restored.step();
    expect(restored.fish).toEqual([a]);
    expect(restored.corpses).toHaveLength(0);
    expect(a.preyEnergy).toBeCloseTo(reward, 9);
    expect(a.energy + a.tissueEnergy).toBeCloseTo(afterCost + reward, 9);
    restored.step();
    expect(a.preyEnergy).toBeCloseTo(reward, 9);
  });

  it('keeps remaining stores at old age and leaches only into water during descent and after landing', () => {
    const w = tank();
    const f = w.spawnFish(400, w.groundY(400) - 25, fish(0.9));
    f.age = f.lifespan + 1;
    f.tissueEnergy = 3;
    f.energy = 20;
    w.step();
    const c = w.corpses[0];
    expect(c.energy).toBe(3 + f.energy);
    expect(c.body!.genome.appearance).toEqual(f.genome.appearance);
    const start = c.energy;
    const y = c.y;
    w.ambient.values.fill(0);
    w.ground.values.fill(0);
    w.step();
    expect(c.y).toBeGreaterThan(y);
    const loss = start - c.energy;
    expect(loss).toBeCloseTo(start * DT / 120, 10);
    expect(w.ambient.values.reduce((a, b) => a + b)).toBeCloseTo(loss * w.config.ambientDecay, 6);
    for (let i = 1; i < 60; i++) w.step();
    const landed = c.y;
    expect(landed).toBeGreaterThan(y);
    expect(landed).toBeLessThan(w.groundY(c.x));
    w.step();
    expect(c.y).toBe(landed);
    expect(c.energy).toBeCloseTo(start - loss * 61, 8);
    expect(w.ground.values.every(n => n === 0)).toBe(true);
    c.age = c.ttl - DT / 2;
    w.step();
    expect(w.corpses).toHaveLength(0);
    expect(w.ambient.values.reduce((a, b) => a + b)).toBeGreaterThan(start * 0.99);
  });

  it.each([0.5, 0.95])('gives diet %s a full mouthful, charges recovery and tracks it apart from live kills', diet => {
    const w = withBody();
    const f = w.spawnFish(400, 300, fish(diet, { 28: 3 }));
    f.out[2] = 1;
    const c = w.corpses[0];
    const before = c.energy;
    w.step();
    const meal = f.maxEnergy * 0.1;
    expect(f.scavengedEnergy).toBeCloseTo(meal);
    expect(f.foodEnergy).toBe(f.scavengedEnergy);
    expect(f.preyEnergy).toBe(0);
    expect(c.energy).toBeCloseTo(before - meal - before * DT / c.ttl);
    expect(f.cooldown).toBeGreaterThan(1);
    w.step();
    expect(f.scavengedEnergy).toBeCloseTo(meal);
    const copy = deserializeWorld(serializeWorld(w));
    expect(copy.corpses).toEqual(w.corpses);
    expect(copy.fish[0].scavengedEnergy).toBe(f.scavengedEnergy);
    for (let i = 0; i < 40; i++) { w.step(); copy.step(); }
    expect(copy.stateHash()).toBe(w.stateHash());
    expect(w.corpses).toHaveLength(0);
    expect(f.scavengedEnergy).toBeLessThan(before);
    expect(f.tissueEnergy).toBe(0);
    f.energy = 0;
    w.step();
    expect(w.corpses.some(c => c.body || c.energy > 0)).toBe(false);
  });

  it('uses seekBodies alone to pursue and eat, excluding herbivores and debris', () => {
    for (const diet of [0.33, 0.5, 0.9]) {
      const w = withBody();
      const f = w.spawnFish(350, 300, fish(diet, { 35: 3 }));
      f.heading = 0;
      w.corpses.push({ ...w.corpses[0], id: 100, x: 350, body: undefined });
      for (let i = 0; i < 300 && !f.scavengedEnergy; i++) w.step();
      expect(f.out[9]).toBeGreaterThan(0.5);
      if (diet > 0.33) {
        expect(f.x).toBeGreaterThan(370);
        expect(f.scavengedEnergy).toBeGreaterThan(0);
      } else {
        expect(f.x).toBe(350);
        expect(f.foodEnergy).toBe(0);
      }
    }
  });

  it('does not pay the last morsel twice or let herbivores take it by biting', () => {
    const w = withBody();
    w.corpses[0].energy = 0.5;
    const eaters = [0.1, 0.5, 0.9].map(diet => {
      const f = w.spawnFish(400, 300, fish(diet, { 28: 3, 35: 3 }));
      f.out[2] = f.out[9] = 1;
      return f;
    });
    w.step();
    expect(eaters.map(f => f.scavengedEnergy)).toEqual([0, 0.5, 0]);
    expect(w.corpses).toHaveLength(0);
  });

  it('upgrades old fish and archives once and respects later output removal', () => {
    const w = tank();
    const g = makeGenome('fish', { inputs: 25, outputs: 9, conns: [], traits: { diet: 0.5 } });
    const f = w.spawnFish(400, 300, g);
    f.energy = f.maxEnergy * 0.1;
    const doc = JSON.parse(serializeWorld(w));
    delete doc.fishOutputs;
    doc.fish[0].out.length = 9;
    delete doc.fish[0].scavengedEnergy;
    delete doc.fish[0].tissueEnergy;
    doc.fish[0].foodEnergy = 1000;
    doc.archives[1] = [5, 21, 12, 4].map(score => ({ score, genome: g }));
    const loaded = deserializeWorld(JSON.stringify(doc));
    expect(loaded.elites[1].map(e => e.score)).toEqual([21]);
    expect(loaded.elites[1][0].genome.nodes.some(n => n.id === 35)).toBe(true);
    expect(loaded.fish[0].out).toHaveLength(6);
    expect(loaded.fish[0].scavengedEnergy).toBe(0);
    expect(loaded.fish[0].tissueEnergy).toBe(0);
    loaded.step(); loaded.step();
    expect(loaded.fish[0].brain.activationMap().get(35)).toBeGreaterThan(0.5);
    const modern = deserializeWorld(serializeWorld(w));
    expect(modern.fish[0].genome.nodes.some(n => n.id === 35)).toBe(false);
  });
});
