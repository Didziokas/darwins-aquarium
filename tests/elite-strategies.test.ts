import { describe, expect, it } from 'vitest';
import { TICK_HZ } from '../src/core/config';
import { makeRng } from '../src/core/rng';
import { makeFish } from '../src/sim/entities/fish';
import { admitBroodElite, admitFishElite, broodScore, dietBin, eliteAdmit, eliteScore, ELITE_BIN_MAX, fishStrategy, pickFishParent, travelCredit, type EliteEntry } from '../src/sim/elites';
import { offspringGenome } from '../src/sim/genetics';
import { createWorld } from '../src/sim/start';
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

describe('stored elite score decay', () => {
  const empty = { maxFish: 0, maxPlants: 0, maxCorals: 0, maxFoods: 0 };

  it('ages all eight archives across a reload, without promoting negative scores or converting proven entries to refresh slots', () => {
    const w = new World(510, empty);
    for (const bins of [w.elites, w.broodElites]) {
      for (const [i, bin] of bins.entries()) {
        const { genome } = contender(32);
        genome.traits.diet = [0.1, 0.5, 0.9][i];
        bin.push({ genome, score: 80 });
      }
    }
    w.plantElites.push({ genome: makeGenome('plant', { inputs: 8, outputs: 4, conns: [] }), score: 80 });
    w.plantElites.push({ genome: w.plantElites[0].genome, score: -5 });
    w.coralElites.push({ genome: makeGenome('coral', { inputs: 5, outputs: 3, conns: [] }), score: 80 });
    w.elites[1].push({ genome: contender(31).genome, score: 0 }, { genome: contender(34).genome, score: Number.MIN_VALUE });
    for (let t = 0; t < TICK_HZ - 1; t++) w.step();
    expect(w.elites[0][0].score).toBe(80);
    const restored = deserializeWorld(serializeWorld(w));
    for (let t = w.tick; t < 60 * TICK_HZ; t++) { w.step(); restored.step(); }
    const scores = (world: World) => [...world.elites, ...world.broodElites, world.plantElites, world.coralElites]
      .map(bin => bin.map(entry => entry.score));
    expect(scores(restored)).toEqual(scores(w));
    for (const [score] of scores(w)) expect(score).toBeCloseTo(79.2, 9);
    expect(w.plantElites[1].score).toBeLessThan(-5);
    expect(w.elites[1][1].score).toBe(0);
    expect(w.elites[1][2].score).toBeGreaterThan(0);
  });

  it('lets a newer descendant replace a stale record and pass its traits to immigrants', () => {
    const w = new World(511, { minFish: 0, maxPlants: 0, maxCorals: 0 });
    const bin = w.elites[1];
    bin.push({ genome: contender(32).genome, score: 30.001 });
    const child = w.spawnImmigrantFish(1);
    child.genome.traits.mutation = 0;
    child.genome.traits.vision = 0.875;
    child.age = 120;
    child.foodEnergy = child.maxEnergy;
    w.fish.length = 0;
    expect(admitFishElite(bin, child)).toBe(false);
    for (let i = 0; i < TICK_HZ; i++) w.step();
    expect(eliteScore(child)).toBe(30);
    expect(admitFishElite(bin, child)).toBe(true);
    expect(bin[0].score).toBe(30);
    expect(bin[0].lineId).toBe(child.genome.eliteOrigin);
    expect(w.spawnImmigrantFish(1).genome.traits.vision).toBe(0.875);
  });
});

describe('single-elite descent', () => {
  it('lets a distant descendant improve the current score by a fraction after reloading', () => {
    const w = new World(45);
    w.elites[1].push({ genome: contender(32).genome, score: 29.999 });
    let f = w.spawnImmigrantFish(1);
    for (let i = 0; i < 15; i++) {
      f = w.spawnFish(80, 90, offspringGenome(f.genome, null, w.rng, w.innovation), f.id);
    }
    const copy = deserializeWorld(serializeWorld(w));
    const bin = copy.elites[1];
    const descendant = copy.fish[copy.fish.length - 1];
    descendant.genome.traits.diet = 0.5;
    descendant.age = 120;
    descendant.foodEnergy = descendant.maxEnergy;
    expect(admitFishElite(bin, descendant)).toBe(true);
    expect(bin).toHaveLength(1);
    expect(bin[0].genome).toBe(descendant.genome);
    expect(bin[0].score).toBe(30);
    expect(admitFishElite(bin, descendant)).toBe(false);
    const sibling = copy.fish[0];
    sibling.age = 120.01;
    sibling.foodEnergy = sibling.maxEnergy;
    expect(admitFishElite(bin, sibling)).toBe(true);
    expect(bin[0].genome).toBe(sibling.genome);
    expect(bin[0].score).toBeGreaterThan(30);
    expect(bin[0].score).toBeLessThan(30.01);
  });

  it('stops preferential replacement at a crossover or unrelated slot turnover', () => {
    const w = new World(46);
    const bin = w.elites[1];
    bin.push({ genome: contender(32).genome, score: 29.99 });
    const child = w.spawnImmigrantFish(1);
    child.genome.traits.mutation = 0.5;
    const mixed = offspringGenome(child.genome, contender(32).genome, w.rng, w.innovation);
    expect(child.genome.eliteOrigin).toBeDefined();
    expect(mixed.eliteOrigin).toBeUndefined();
    // Same wiring and numeric slot, but no longer the same source.
    bin[0] = { genome: child.genome, score: 29.99 };
    child.age = 120;
    child.foodEnergy = child.maxEnergy;
    expect(admitFishElite(bin, child)).toBe(false);
    expect(bin[0].score).toBe(29.99);
  });

  it('uses the correct brood archive after the parent dies and the save is restored', () => {
    const w = new World(47);
    w.broodElites[1].push({ genome: contender(32).genome, score: 1 });
    const parent = w.spawnImmigrantFish(1);
    const child = w.spawnFish(80, 90, contender(32).genome, parent.id);
    const brood = { born: 2, survivors: 1, fed: 1, firstAge: 4, pending: [{ id: child.id, age: 6 }], genome: parent.genome };
    w.broods.set(parent.id, brood);
    w.fish.shift();
    w.broodElites[1][0].score = broodScore(brood) - 0.001;
    const copy = deserializeWorld(serializeWorld(w));
    const restored = copy.broods.get(parent.id)!;
    restored.pending.length = 0;
    expect(admitBroodElite(copy.broodElites[1], restored)).toBe(true);
    expect(copy.broodElites[1]).toHaveLength(1);
    expect(copy.broodElites[1][0].genome).toBe(restored.genome);
  });

  it('upgrades the source plant or coral even when its wiring is identical', () => {
    const w = new World(48);
    w.plantElites.push({ genome: w.spawnPlant(20, 0).genome, score: 50 });
    w.coralElites.push({ genome: w.spawnCoral(80, 0).genome, score: 50 });
    for (const [bin, child] of [[w.plantElites, w.spawnPlant(100, 0)], [w.coralElites, w.spawnCoral(150, 0)]] as const) {
      child.genome.connections = bin[0].genome.connections;
      expect(eliteAdmit(bin, child.genome, 50.001)).toBe(true);
      expect(bin).toHaveLength(1);
      expect(bin[0].genome).toBe(child.genome);
    }
  });
});

describe('fish archive competition', () => {
  it('alternates random and ranked arrivals and lets a random candidate earn a surviving slot', () => {
    const w = new World(59, { minFish: 0, maxFish: 8, maxPlants: 0, maxCorals: 0 });
    w.tick = 299;
    w.step();
    const recruit = w.fish[0];
    const diet = dietBin(recruit.genome.traits.diet);
    const bin = [w.elites[diet], w.broodElites[diet]].find(entries =>
      entries.some(e => e.lineId === recruit.id))!;
    const source = bin.find(e => e.lineId === recruit.id)!;
    expect(source.score).toBe(0);
    expect(recruit.genome).not.toBe(source.genome);
    expect(recruit.genome.connections).toEqual(source.genome.connections);
    recruit.age = 60;
    recruit.foodEnergy = recruit.maxEnergy;
    const admitted = bin === w.elites[diet] ? admitFishElite(bin, recruit) : admitBroodElite(bin, {
      born: 2, survivors: 2, fed: 1, firstAge: 15, pending: [], genome: recruit.genome,
    });
    expect(admitted).toBe(true);
    w.fish.length = 0;
    w.tick = 599;
    w.step();
    expect(bin[0].score).toBeGreaterThan(0);
    expect(bin[0].lineId).toBe(recruit.id);
    expect(w.fish[0].genome.eliteOrigin).toBe(recruit.id);
    expect(w.immigrantCount).toBe(2);
  });

  it('respects disabled fish archives while continuing scheduled immigration', () => {
    const w = new World(59, { minFish: 0, eliteFish: false });
    w.tick = 599;
    w.step();
    expect(w.immigrantCount).toBe(1);
    expect([...w.elites, ...w.broodElites].flat()).toHaveLength(0);
  });

  it('reranks both tracks at tick 600 even at the fish cap, preserving the highest scores across reload', () => {
    const w = new World(98, { minFish: 0, maxFish: 1, maxPlants: 0, maxCorals: 0 });
    w.tick = 299;
    w.step();
    expect(w.immigrantCount).toBe(1);
    expect(w.elites.map(bin => bin.length)).toEqual([100, 100, 100]);
    expect(w.broodElites.map(bin => bin.length)).toEqual([20, 20, 20]);
    const bins = [...w.elites, ...w.broodElites];
    // Interleave high and low scores so replacing a fixed slice cannot pass.
    const keep = bins.map(bin => {
      bin.forEach((entry, i) => { entry.score = i % 2 ? 80 : 20; });
      return new Set(bin.filter(entry => entry.score === 80));
    });
    w.tick = 598;
    w.step();
    expect(bins.every(bin => bin.every(e => e.score > 0))).toBe(true);
    const copy = deserializeWorld(serializeWorld(w));
    w.step(); copy.step();
    expect(w.immigrantCount).toBe(1);
    for (const [i, bin] of bins.entries()) {
      expect(bin.filter(e => keep[i].has(e))).toHaveLength(bin.length / 2);
      const fresh = bin.filter(e => e.score === 0);
      expect(fresh).toHaveLength(bin.length / 2);
      expect(fresh.every(e => !e.lineId && !e.genome.eliteOrigin && dietBin(e.genome.traits.diet) === i % 3)).toBe(true);
    }
    expect(copy.stateHash()).toBe(w.stateHash());
    expect([...copy.elites, ...copy.broodElites]).toEqual(bins);
  });

  it('repairs oversized unranked slots and bounds their arrivals without shrinking proven fish', () => {
    const w = new World(41);
    const g = contender(26).genome;
    g.traits.size = 10;
    g.traits.biteForce = 1;
    const giant = w.spawnFish(300, 400, g);
    w.elites[1].push({ genome: g, score: 0 }, { genome: g, score: 65 });
    w.broodElites[1].push({ genome: g, score: 0 });
    const loaded = deserializeWorld(serializeWorld(w));
    expect(loaded.fish[0].adultSize).toBe(giant.adultSize);
    expect(loaded.elites[1][1].genome.traits.size).toBe(10);
    expect(loaded.elites[1][0].genome.traits.size).toBe(1);
    expect(loaded.broodElites[1][0].genome.traits.size).toBe(1);
    loaded.elites[1].pop();
    for (let i = 0; i < 200; i++) expect(loaded.spawnImmigrantFish(1).adultSize).toBeLessThanOrEqual(48);
  });

  it('rewards early survivors, successful feeding and better survival odds, never raw births', () => {
    const b = { born: 3, survivors: 2, fed: 1, firstAge: 4, pending: [], genome: null };
    expect(broodScore(b)).toBeGreaterThan(broodScore({ ...b, firstAge: 60 }));
    expect(broodScore(b)).toBeGreaterThan(broodScore({ ...b, fed: 0 }));
    expect(broodScore(b)).toBeGreaterThan(broodScore({ ...b, born: 10 }));
    expect(broodScore({ ...b, survivors: 0, fed: 0, firstAge: null })).toBe(0);
  });

  it('can seed a diet entirely from its brood archive and rejects oversized brood saves', () => {
    const w = new World(93);
    const g = contender(26).genome;
    w.broodElites[1].push({ genome: g, score: 50 });
    // Both paths apply normal immigrant mutation to their chosen genome.
    const regular = new World(93);
    regular.elites[1].push({ genome: g, score: 50 });
    expect(w.spawnImmigrantFish(1).genome).toEqual(regular.spawnImmigrantFish(1).genome);
    const doc = JSON.parse(serializeWorld(w));
    doc.broodElites[1] = Array(21).fill(doc.broodElites[1][0]);
    expect(() => deserializeWorld(JSON.stringify(doc))).toThrow(/brood archive too large/);
    delete doc.broodElites; delete doc.broods;
    expect(deserializeWorld(JSON.stringify(doc)).broodElites).toEqual([[], [], []]);
  });

  it('handles sparse archives and keeps 50 earned slots in each diet through a save', () => {
    const w = new World(38);
    w.elites[0].push({ genome: w.spawnImmigrantFish(0).genome, score: 9 });
    for (let i = 1; i < 10; i++) w.spawnImmigrantFish();
    expect(w.elites[0][0].score).toBe(9);
    expect(w.elites.slice(1)).toEqual([[], []]);
    for (const [diet, bin] of w.elites.entries()) {
      bin.length = 0;
      const actions = diet === 2 ? [30, 31, 32, 35, 28] : [30, 32, 33, 34, 28];
      for (let i = 0; i < 50; i++) {
        const f = contender(26);
        f.genome.traits.diet = [0.1, 0.5, 0.9][diet];
        actions.forEach((id, bit) => { if (i & (1 << bit)) f.genome.nodes[id - 1].bias = 3; });
        f.genome.connections.push({ from: 1 + i % 25, to: i < 25 ? 26 : 27, enabled: true, weight: 1, innovation: i });
        expect(admitFishElite(bin, f)).toBe(true);
      }
    }
    expect(ELITE_BIN_MAX).toBe(100);
    expect(deserializeWorld(serializeWorld(w)).elites.map(bin => bin.length)).toEqual([50, 50, 50]);
  });

  it('rewards equal energy equally regardless of litter count, and equal swimming effort across sizes', () => {
    const a = contender(31);
    const b = contender(31);
    a.offspring = 8; b.offspring = 1;
    a.offspringEnergy = b.offspringEnergy = 120;
    a.weightedDistance = travelCredit(1000, 30);
    b.weightedDistance = travelCredit(500, 60);
    expect(eliteScore(a)).toBeCloseTo(eliteScore(b));
    a.offspringEnergy = 0;
    expect(eliteScore(b) - eliteScore(a)).toBeCloseTo(15);
    b.weightedDistance = travelCredit(1000, 60);
    expect(eliteScore(b) - eliteScore(a)).toBeGreaterThan(15);
  });

  it('compares intake relative to capacity and limits the benefit of a single huge meal', () => {
    const fish = contender(31);
    const large = { ...fish, maxEnergy: 5 * fish.maxEnergy, foodEnergy: 5 * fish.foodEnergy };
    expect(eliteScore(large)).toBeCloseTo(eliteScore(fish));
    const glutton = { ...fish, age: 10, foodEnergy: 1e9 };
    expect(eliteScore({ ...fish, offspringEnergy: 180, weightedDistance: 3000 })).toBeGreaterThan(eliteScore(glutton));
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
    better.offspringEnergy = 150;
    expect(admitFishElite(bin, better)).toBe(true);
    expect(bin).toHaveLength(1);
    expect(bin[0].genome).toBe(better.genome);
    expect(admitFishElite(bin, contender(31))).toBe(true);
    expect(bin).toHaveLength(2);
  });

  it('protects the last specialist in a full bin and ignores appearance when identifying a strategy', () => {
    const specialist = contender(31);
    const bin: EliteEntry[] = [{ genome: specialist.genome, score: 0.1 }];
    // Distinct wiring, two representatives per strategy, leaving the
    // scavenger strategy available for the newcomer.
    while (bin.length < ELITE_BIN_MAX) {
      const { genome } = contender(32);
      const mask = Math.floor(bin.length / 2);
      for (const [bit, id] of [30, 31, 33, 34, 28].entries()) {
        if (mask & (1 << bit)) genome.nodes.find(n => n.id === id)!.bias = 3;
      }
      genome.connections.push({ innovation: bin.length, from: 1 + bin.length % 25, to: bin.length < 25 ? 26 : 27, weight: 1, enabled: true });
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

describe('random starts and saved rankings', () => {
  it('starts from random reproducible genomes with no archive or immigration history', () => {
    const first = createWorld(91);
    const second = createWorld(92);
    expect(first.stats()).toMatchObject({ tick: 0, fish: 120, plants: 48, corals: 24 });
    expect(first.immigrantCount).toBe(0);
    expect([...first.elites, first.plantElites, first.coralElites].flat()).toHaveLength(0);
    expect(serializeWorld(createWorld(91))).toBe(serializeWorld(first));
    for (const kind of ['fish', 'plants', 'corals'] as const) {
      expect(first[kind][0].genome.connections).not.toEqual(second[kind][0].genome.connections);
      expect(first[kind][0].genome.traits).not.toEqual(second[kind][0].genome.traits);
    }
  });

  it('rescales old fish scores once, retaining saved looks and flora scores', () => {
    const w = new World(81);
    w.elites[0].push({ genome: w.spawnImmigrantFish(0).genome, score: 50000 },
      { genome: w.spawnImmigrantFish(0).genome, score: 10000 });
    w.plantElites.push({ genome: w.spawnPlant(80, 0).genome, score: 600 });
    const doc = JSON.parse(serializeWorld(w));
    delete doc.fishScoreVersion;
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
