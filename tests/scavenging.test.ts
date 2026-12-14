import { describe, expect, it } from 'vitest';
import { DT } from '../src/core/config';
import { World } from '../src/sim/world';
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
  f.energy = -1;
  w.step();
  expect(w.corpses[0].energy).toBe(0.25 * f.maxEnergy);
  return w;
}

describe('fish bodies', () => {
  it('keeps remaining stores at old age and leaches only into water during descent and after landing', () => {
    const w = tank();
    const f = w.spawnFish(400, w.groundY(400) - 25, fish(0.9));
    f.age = f.lifespan + 1;
    f.energy = 20;
    w.step();
    const c = w.corpses[0];
    expect(c.energy).toBe(0.25 * f.maxEnergy + f.energy);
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
    doc.fish[0].out.pop();
    delete doc.fish[0].scavengedEnergy;
    doc.archives[1] = [5, 21, 12, 4].map(score => ({ score, genome: g }));
    const loaded = deserializeWorld(JSON.stringify(doc));
    expect(loaded.elites[1].map(e => e.score)).toEqual([21]);
    expect(loaded.elites[1][0].genome.nodes.some(n => n.id === 35)).toBe(true);
    expect(loaded.fish[0].out).toHaveLength(10);
    expect(loaded.fish[0].scavengedEnergy).toBe(0);
    loaded.step(); loaded.step();
    expect(loaded.fish[0].out[9]).toBeGreaterThan(0.5);
    const modern = deserializeWorld(serializeWorld(w));
    expect(modern.fish[0].genome.nodes.some(n => n.id === 35)).toBe(false);
  });
});
