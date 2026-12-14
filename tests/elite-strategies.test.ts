import { describe, expect, it } from 'vitest';
import { makeRng } from '../src/core/rng';
import { makeFish } from '../src/sim/entities/fish';
import { admitFishElite, eliteScore, ELITE_BIN_MAX, fishStrategy, pickFishParent, type EliteEntry } from '../src/sim/elites';
import { SEED_ELITES } from '../src/sim/seed-elites';
import { World } from '../src/sim/world';
import { deserializeWorld, serializeWorld } from '../src/ui/persistence';
import { makeGenome } from './stage2.helpers';

function contender(output: number) {
  const genome = makeGenome('fish', {
    inputs: 25, outputs: 10, biases: { [output]: 3 }, conns: [], traits: { diet: 0.5 },
  });
  const fish = makeFish(1, 200, 200, genome, makeRng(1));
  fish.age = 120;
  fish.foodEnergy = fish.maxEnergy;
  return fish;
}

describe('fish archive competition', () => {
  it('only immigrants advance the 50-arrival refresh, including across a save', () => {
    const w = new World(98);
    const parent = w.spawnFish(80, 90);
    for (let i = 0; i < 50; i++) w.spawnFish(160, 90, undefined, parent.id);
    for (let i = 0; i < 50; i++) w.spawnFish(180, 90);
    expect(w.immigrantCount).toBe(0);
    for (const entry of w.elites.flat()) entry.score = 50;
    const weakest = w.elites[1][3];
    weakest.score = 1;
    for (let i = 0; i < 49; i++) w.spawnImmigrantFish();
    expect(w.elites[1][3]).toBe(weakest);
    const copy = deserializeWorld(serializeWorld(w));
    expect(copy.immigrantCount).toBe(49);
    w.spawnImmigrantFish(); copy.spawnImmigrantFish();
    expect(w.elites[1][3].genome.connections).not.toEqual(weakest.genome.connections);
    expect(w.elites[1][3].score).toBe(0);
    expect(w.elites.flat().filter(e => e.score !== 50)).toHaveLength(1);
    expect(copy.elites).toEqual(w.elites);
  });

  it('compares intake relative to capacity and limits the benefit of a single huge meal', () => {
    const fish = contender(31);
    const large = { ...fish, maxEnergy: 5 * fish.maxEnergy, foodEnergy: 5 * fish.foodEnergy };
    expect(eliteScore(large)).toBeCloseTo(eliteScore(fish));
    const glutton = { ...fish, age: 10, foodEnergy: 1e9 };
    expect(eliteScore({ ...fish, offspring: 3, distance: 3000 })).toBeGreaterThan(eliteScore(glutton));
    fish.foodEnergy = 0;
    fish.offspring = 3;
    expect(admitFishElite([], fish)).toBe(false);
  });

  it('allows a stronger relative to take the same slot while retaining a different response with identical wiring', () => {
    const bin: EliteEntry[] = [];
    const hunter = contender(32);
    expect(admitFishElite(bin, hunter)).toBe(true);
    expect(admitFishElite(bin, contender(32))).toBe(false);
    const better = contender(32);
    better.offspring = 3;
    expect(admitFishElite(bin, better)).toBe(true);
    expect(bin).toHaveLength(1);
    expect(bin[0].genome).toBe(better.genome);
    expect(admitFishElite(bin, contender(31))).toBe(true);
    expect(bin).toHaveLength(2);
  });

  it('protects the last specialist in a full bin and ignores appearance when identifying a strategy', () => {
    const specialist = contender(31);
    const bin: EliteEntry[] = [{ genome: specialist.genome, score: 0 }];
    // Distinct wiring, two representatives per strategy, leaving the
    // scavenger strategy available for the newcomer.
    while (bin.length < ELITE_BIN_MAX) {
      const { genome } = contender(32);
      const mask = Math.floor(bin.length / 2);
      for (const [bit, id] of [30, 31, 33, 34].entries()) {
        if (mask & (1 << bit)) genome.nodes.find(n => n.id === id)!.bias = 3;
      }
      genome.connections.push({ innovation: bin.length, from: bin.length, to: 26, weight: 1, enabled: true });
      bin.push({ genome, score: bin.length });
    }
    const newcomer = contender(35);
    expect(admitFishElite(bin, newcomer)).toBe(true);
    expect(bin).toHaveLength(ELITE_BIN_MAX);
    expect(bin.some(e => e.genome === specialist.genome)).toBe(true);
    expect(bin.some(e => e.genome === newcomer.genome)).toBe(true);
    const recolored = contender(31);
    recolored.genome.appearance.hue = 0.9;
    expect(fishStrategy(recolored.genome)).toBe(fishStrategy(specialist.genome));
  });

  it('limits relatives even when each variant switches on a new seek action', () => {
    const bin: EliteEntry[] = [];
    for (const output of [31, 32, 33]) expect(admitFishElite(bin, contender(output))).toBe(true);
    const scavenger = contender(35);
    expect(fishStrategy(scavenger.genome)).toBe(32);
    expect(admitFishElite(bin, scavenger)).toBe(false);
    scavenger.genome.connections.push({ innovation: 1, from: 1, to: 26, weight: 1, enabled: true });
    expect(admitFishElite(bin, scavenger)).toBe(true);
  });

  it('limits one response across unrelated families and balances parent draws by response, then score', () => {
    const bin: EliteEntry[] = [];
    for (let i = 1; i <= 4; i++) {
      const fish = contender(32);
      fish.genome.connections.push({ innovation: i, from: i, to: 26, weight: 1, enabled: true });
      expect(admitFishElite(bin, fish)).toBe(i <= 3);
    }
    expect(admitFishElite(bin, contender(35))).toBe(true);
    bin[0].score = 61;
    const draws = [0, 0, 0, 0];
    for (let i = 0; i < 80; i++) draws[pickFishParent(bin, (i + 0.5) / 80)]++;
    expect(draws).toEqual([20, 10, 10, 40]);
  });
});

describe('founder looks and saved rankings', () => {
  it('varies every baked founder by seed and preserves the source brains, traits and growth genes', () => {
    const entries = (w: World) => [...w.elites.flat(), ...w.plantElites, ...w.coralElites];
    const baked = [...SEED_ELITES.fish.flat(), ...SEED_ELITES.plants, ...SEED_ELITES.corals];
    const original = JSON.stringify(baked);
    const first = entries(new World(91));
    const next = entries(new World(92));
    expect(entries(new World(91))).toEqual(first);
    expect(first).toHaveLength(56);
    for (const [i, { genome: g }] of first.entries()) {
      const source = baked[i].genome;
      expect(g.appearance).not.toEqual(next[i].genome.appearance);
      expect(g.nodes).toEqual(source.nodes);
      expect(g.connections).toEqual(source.connections);
      expect(g.traits).toEqual(source.traits);
      for (const key of ['bushiness', 'surface', 'anchor'] as const) {
        expect(g.appearance[key]).toBe(source.appearance[key]);
      }
    }
    expect(JSON.stringify(baked)).toBe(original);
  });

  it('rescales old fish scores once, retaining saved looks and flora scores', () => {
    const doc = JSON.parse(serializeWorld(new World(81)));
    delete doc.fishScoreVersion;
    doc.archives[0][0].score = 50000;
    doc.archives[0][1].score = 10000;
    doc.archives[0][0].genome.appearance.hue = 0.732;
    const loaded = deserializeWorld(JSON.stringify(doc));
    const [a, b] = loaded.elites[0];
    expect(a.score).toBeGreaterThan(b.score);
    expect(a.score).toBeLessThan(100);
    expect(a.genome.appearance.hue).toBe(0.732);
    expect(loaded.plantElites[0].score).toBe(doc.archives[3][0].score);
    expect(deserializeWorld(serializeWorld(loaded)).elites).toEqual(loaded.elites);
  });
});
