import { describe, expect, it } from 'vitest';
import { TICK_HZ } from '../src/core/config';
import { healthThreshold } from '../src/sim/feeding';
import { World } from '../src/sim/world';
import { deserializeWorld, serializeWorld } from '../src/ui/persistence';
import { makeGenome } from './stage2.helpers';

const fish = (output = 0, diet = 0.9) => makeGenome('fish', {
  inputs: 25, outputs: 10, conns: [], biases: { [output]: 5 },
  traits: { size: 0.5, diet, defense: 0, preyPreference: 1 },
});

function hunt(output: number) {
  const w = new World(52, { minFish: 0, maxFish: 3, maxPlants: 0, maxCorals: 0, basal: 0, moveCostK: 0 });
  const prey = w.spawnFish(310, 200, fish());
  const hunter = w.spawnFish(300, 200, fish(output));
  hunter.heading = 0;
  hunter.out[output - 26] = 1;
  w.step();
  expect(prey.wounds).toBeGreaterThan(0);
  const passer = w.spawnFish(hunter.x, hunter.y, fish(0, 0.1));
  return { w, hunter, prey, passer };
}

describe('Round 52 hunting', () => {
  it('narrows the advantage of full stores while keeping the half-fed threshold', () => {
    const f = new World(52).spawnFish(100, 100, fish());
    const base = 8 + 1.5 * f.size;
    for (const [frac, multiplier] of [[0, 0.375], [0.5, 0.625], [1, 0.875]]) {
      f.energy = f.maxEnergy * frac;
      expect(healthThreshold(f)).toBeCloseTo(base * multiplier, 10);
    }
  });

  it.each([28, 32])('output %i keeps the wounded target across a save and refreshes on contact', output => {
    const { w, hunter, prey, passer } = hunt(output);
    const restored = deserializeWorld(serializeWorld(w));
    const damage = prey.wounds;
    for (let n = hunter.cooldown; n > 0; n--) { w.step(); restored.step(); }
    expect(prey.wounds).toBeGreaterThan(damage);
    expect(passer.wounds).toBe(0);
    expect(hunter.preyFocus).toEqual({ id: prey.id, ticks: 3 * TICK_HZ });
    expect(restored.stateHash()).toBe(w.stateHash());
    expect(restored.fish.find(f => f.id === hunter.id)?.preyFocus).toEqual(hunter.preyFocus);
  });

  it('does not extend reach, and releases a target after three seconds without another hit', () => {
    const { w, hunter, prey, passer } = hunt(28);
    prey.x = 500;
    for (let i = 1; i < 3 * TICK_HZ; i++) w.step();
    expect(hunter.preyFocus?.ticks).toBe(1);
    expect(passer.wounds).toBe(0);
    w.step();
    expect(passer.wounds).toBeGreaterThan(0);
  });

  it.each(['range', 'death', 'kin', 'cover'])('drops an invalid focus immediately: %s', reason => {
    const { w, hunter, prey, passer } = hunt(32);
    if (reason === 'range') prey.x = 1100;
    if (reason === 'death') prey.energy = 0;
    if (reason === 'kin') prey.lineage = [prey.id, hunter.id];
    if (reason === 'cover') {
      hunter.genome.traits.perception = 0;
      prey.genome.traits.camouflage = 1;
      w.config.maxPlants = 1;
      const p = w.spawnPlant(450, 0, makeGenome('plant', { inputs: 8, outputs: 4, conns: [], appearance: { bushiness: 1 } }));
      prey.x = p.x; prey.y = p.y - p.height;
      hunter.y = passer.y = prey.y;
    }
    hunter.cooldown = 1;
    w.step();
    if (reason === 'cover') expect(prey.hiding).toBe(true);
    expect(passer.wounds).toBeGreaterThan(0);
    expect(hunter.preyFocus?.id).toBe(passer.id);
  });

  it('does not give a defending omnivore a hunt or force the hunter to steer', () => {
    const { w, hunter, prey } = hunt(28);
    prey.genome.traits.diet = 0.5;
    prey.genome.traits.defense = 1;
    hunter.cooldown = 1;
    const x = hunter.x;
    w.step();
    expect(hunter.wounds).toBeGreaterThan(0);
    expect(prey.preyFocus).toBeUndefined();
    expect(hunter.x).toBe(x);
  });
});
