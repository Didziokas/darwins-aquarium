/**
 * Direct behaviour coverage for the behaviour fixes, written against
 * the shipped sim (not implementation internals):
 *
 * - Bootstrap: spawned fish carry the thrust bias 0.6 and the hand-built
 *   instinct edges (visFood->thrust/bite, bearFood->turn) at PRIOR_NOISE_SD
 *   -level weights, and actually swim.
 * - Fish motion: 30 bootstrapped fish displace over 900 ticks and keep their
 *   thrust outputs active (big-world round: flora doubled to feed them).
 * - Herbivory: a stationary herbivore next to a plant nets energy per bite
 *   (transfer = 2x the attempt cost) and drains the plant.
 * - Carnivory: a stationary carnivore next to smaller prey wounds it, kills
 *   it inside the credit window, gains the carcass energy, and leaves no
 *   corpse (dissolve, not corpse).
 * - Food motion: worms hug the terrain and cross 30 px; dragonflies stay in
 *   the top band, cross 30 px, clamp+reverse at x edges and flip at band
 *   bounds.
 * - Dragonfly supply: a fishless world accumulates dragonflies toward the cap
 *   while worms stay rare.
 * - Minimum fish: the per-tick fish floor tops an empty world back up past
 *   MIN_FISH 30 in one step, and the config caps are the shipped
 *   200/80/60/120/60.
 */
import { describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG, WORLD_H, WORLD_W } from '../src/core/config';
import { World } from '../src/sim/world';
import { bootstrapGenome } from '../src/sim/genetics';
import { IO, makeInnovationTracker } from '../src/sim/genome';
import type { Genome, TraitGenes, AppearanceGenes } from '../src/sim/genome';
import { makeRng } from '../src/core/rng';

const ZERO_TRAITS: TraitGenes = {
  size: 0, efficiency: 0, toxicity: 0, resistance: 0, vision: 0, repro: 0, lifespan: 0, diet: 0,
  biteForce: 0, reproEnergy: 0.5, young: 0, defense: 1, mutation: 0.5,
};
const ZERO_APPEARANCE: AppearanceGenes = {
  hue: 0, bodyDepth: 0, taper: 0, tailKind: 0, tailLen: 0, dorsal: 0, finSize: 0,
  patternKind: 0, patternHue: 0, eyeSize: 0, plantLeaf: 0, bushiness: 0, coralShape: 0, surface: 0,
};

type Conn = [from: number, to: number, weight: number];

/** Crafted fish genome: zero inputs, chosen output biases and connections. */
function fishGenome(
  traits: Partial<TraitGenes>,
  conns: Conn[] = [],
  outputBias: Record<number, number> = {},
): Genome {
  const nodes = [];
  for (let i = 1; i <= 25; i++) nodes.push({ id: i, type: 'input' as const, bias: 0 });
  for (let i = 26; i <= 30; i++) nodes.push({ id: i, type: 'output' as const, bias: outputBias[i] ?? 0 });
  return {
    type: 'fish',
    nodes,
    connections: conns.map(([from, to, weight], i) => ({ innovation: i, from, to, weight, enabled: true })),
    traits: { ...ZERO_TRAITS, ...traits },
    appearance: { ...ZERO_APPEARANCE },
    speciesId: 0,
  };
}

/** Crafted plant genome (round-19 IO: 8 inputs, outputs 9..12): toxin-free so
 *  the herbivory ledger tests the bite economics alone (elite-derived default
 *  plants can carry high toxicity, which is a separate equilibrium question). */
function plantGenome(appearance: Partial<AppearanceGenes> = {}, conns: Conn[] = []): Genome {
  const nodes = [];
  for (let i = 1; i <= 8; i++) nodes.push({ id: i, type: 'input' as const, bias: 0 });
  for (let i = 9; i <= 12; i++) nodes.push({ id: i, type: 'output' as const, bias: 0 });
  return {
    type: 'plant',
    nodes,
    connections: conns.map(([from, to, weight], i) => ({ innovation: i, from, to, weight, enabled: true })),
    traits: { ...ZERO_TRAITS },
    appearance: { ...ZERO_APPEARANCE, ...appearance },
    speciesId: 0,
  };
}

/** No background food spawns (tests spawn their own foods explicitly). */
const QUIET = { wormInterval: 1_000_000_000, dragonflyInterval: 1_000_000_000 };

const THRUST_ID = IO.fish.inputs + 1; // output node id 26
const TURN_ID = IO.fish.inputs + 2;   // 27
const BITE_ID = IO.fish.inputs + 3;   // 28

describe('behaviour: bootstrap priors', () => {
  it('spawned fish carry the 0.6 thrust bias and the visFood/bearFood priors on the ~70% prior share', () => {
    const rng = makeRng(31337);
    const tracker = makeInnovationTracker();
    const N = 200;
    let withBias = 0;
    let wThrustSum = 0;
    let wThrustN = 0;
    let wTurnSum = 0;
    let wTurnN = 0;
    let wBiteSum = 0;
    let wBiteN = 0;
    for (let i = 0; i < N; i++) {
      const g = bootstrapGenome('fish', rng, tracker);
      const thrustNode = g.nodes.find((n) => n.id === THRUST_ID)!;
      if (thrustNode.bias === 0.6) {
        withBias++;
        // priors on the bias-carrying share: visFood(1)->thrust(26) ~2.5,
        // bearFood(6)->turn(27) ~2.5, visFood(1)->bite(28) ~3.0. The overlay
        // ADDS onto a pre-existing random edge when one exists, so weights are
        // a mixture around the prior mean; pin mean and spread, not each edge.
        const w = (from: number, to: number): number | undefined =>
          g.connections.find((c) => c.enabled && c.from === from && c.to === to)?.weight;
        const wT = w(1, THRUST_ID);
        const wTu = w(6, TURN_ID);
        const wB = w(1, BITE_ID);
        expect(wT, 'visFood->thrust prior edge').toBeDefined();
        expect(wTu, 'bearFood->turn prior edge').toBeDefined();
        expect(wB, 'visFood->bite prior edge').toBeDefined();
        wThrustSum += wT!; wThrustN++;
        wTurnSum += wTu!; wTurnN++;
        wBiteSum += wB!; wBiteN++;
      }
    }
    // 70% prior share (BOOTSTRAP_RANDOM_SHARE 0.3): the exact count is
    // seed-fixed; a generous band pins the share without re-rolling per run.
    expect(withBias).toBeGreaterThan(N * 0.55);
    expect(withBias).toBeLessThan(N * 0.85);
    // PRIOR_NOISE_SD-level weights: means sit on the prior values, spread is
    // noise-level (0.15 sd) widened only by the add-onto-random-edge mixture.
    const mean = (s: number, n: number) => s / n;
    const spread = (vals: number[], m: number) =>
      Math.sqrt(vals.reduce((s, v) => s + (v - m) ** 2, 0) / vals.length);
    const thrustVals: number[] = [];
    const turnVals: number[] = [];
    const biteVals: number[] = [];
    // re-collect for spread (second pass is cheap and keeps the block simple)
    const rng2 = makeRng(31337);
    const tracker2 = makeInnovationTracker();
    for (let i = 0; i < N; i++) {
      const g = bootstrapGenome('fish', rng2, tracker2);
      if (g.nodes.find((n) => n.id === THRUST_ID)!.bias !== 0.6) continue;
      const w = (from: number, to: number): number =>
        g.connections.find((c) => c.enabled && c.from === from && c.to === to)!.weight;
      thrustVals.push(w(1, THRUST_ID));
      turnVals.push(w(6, TURN_ID));
      biteVals.push(w(1, BITE_ID));
    }
    const mT = mean(wThrustSum, wThrustN);
    const mTu = mean(wTurnSum, wTurnN);
    const mB = mean(wBiteSum, wBiteN);
    expect(mT).toBeGreaterThan(1.8);
    expect(mT).toBeLessThan(3.2);
    expect(mTu).toBeGreaterThan(1.8);
    expect(mTu).toBeLessThan(3.2);
    expect(mB).toBeGreaterThan(2.3);
    expect(mB).toBeLessThan(3.7);
    // noise-level: sd well under the ±4 clamp, consistent with 0.15 sd priors
    // (widened by the random-edge mixture to ~0.7)
    expect(spread(thrustVals, mT)).toBeLessThan(1.2);
    expect(spread(turnVals, mTu)).toBeLessThan(1.2);
    expect(spread(biteVals, mB)).toBeLessThan(1.2);
  });

  it('a bias-carrying bootstrap brain outputs thrust ~tanh(0.6) at zero input and swims toward visible food', () => {
    const rng = makeRng(4242);
    const tracker = makeInnovationTracker();
    let checked = 0;
    for (let i = 0; i < 40 && checked < 5; i++) {
      const g = bootstrapGenome('fish', rng, tracker);
      if (g.nodes.find((n) => n.id === THRUST_ID)!.bias !== 0.6) continue;
      const w = new World(5, QUIET);
      const f = w.spawnFish(320, 180, g);
      const zero = new Float32Array(IO.fish.inputs);
      f.brain.think(zero, f.out);
      // zero input: only the 0.6 bias drives thrust through tanh
      expect(f.out[0]).toBeCloseTo(Math.tanh(0.6), 5);
      // visFood=1 (input 0): the visFood->thrust prior pushes thrust up
      const visFood = new Float32Array(IO.fish.inputs);
      visFood[0] = 1;
      f.brain.think(visFood, f.out);
      expect(f.out[0]).toBeGreaterThan(Math.tanh(0.6));
      // bearFood bearing=+1 (input 5): the bearFood->turn prior pushes turn up
      const bear = new Float32Array(IO.fish.inputs);
      bear[5] = 1;
      f.brain.think(bear, f.out);
      expect(f.out[1]).toBeGreaterThan(0);
      checked++;
    }
    expect(checked).toBe(5);
  });
});

describe('behaviour: fish motion', () => {
  it(
    '30 bootstrapped fish swim: mean displacement > 35 px over 900 ticks, thrust outputs active, all finite',
    { timeout: 120_000 },
    () => {
      const w = new World(77, QUIET);
      const start = new Map<number, { x: number; y: number }>();
      for (let i = 0; i < 30; i++) {
        const f = w.spawnFish(w.rng.float(30, WORLD_W - 30), w.rng.float(30, WORLD_H - 30));
        start.set(f.id, { x: f.x, y: f.y });
      }
      // big-world round: the 1280x720 world needs doubled flora to feed 30 fish
      // (15 plants / 8 corals starved the cohort into lethargy)
      for (let i = 0; i < 30; i++) w.spawnPlant(w.rng.float(10, WORLD_W - 10), WORLD_H);
      for (let i = 0; i < 16; i++) w.spawnCoral(w.rng.float(10, WORLD_W - 10), WORLD_H - 6);

      for (let t = 0; t < 900; t++) w.step();

      expect(w.fish.length, 'some fish still alive after 900 ticks').toBeGreaterThan(0);
      // measure the initial cohort only (the tick-600 maintenance top-up adds
      // fish that have no start position)
      const disp: number[] = [];
      let active = 0;
      let cohort = 0;
      for (const f of w.fish) {
        expect(Number.isFinite(f.x) && Number.isFinite(f.y) && Number.isFinite(f.energy), `fish ${f.id}`).toBe(true);
        const s = start.get(f.id);
        if (!s) continue;
        cohort++;
        disp.push(Math.hypot(f.x - s.x, f.y - s.y));
        if (Math.abs(f.out[0]) > 0.3) active++;
      }
      expect(cohort, 'some of the original 30 fish survive').toBeGreaterThan(0);
      const meanDisp = disp.reduce((s, v) => s + v, 0) / disp.length;
      // round-7 re-measure (was > 60 with fresh bootstrap spawns): genome-less
      // spawns are now crossover/mutate derivatives of the elite archives and
      // swim measurably less far (measured meanDisp 49.05, seed 77)
      expect(meanDisp, 'mean displacement over 900 ticks').toBeGreaterThan(35);
      expect(active / cohort, 'fraction with |out[0]| > 0.3').toBeGreaterThan(0.65);
    },
  );
});

describe('behaviour: plant eating (herbivory)', () => {
  it('a stationary herbivore beside a plant gains energy per bite and drains the plant vs a fish-free control', { timeout: 60_000 }, () => {
    // diet 0.2 (herbivore: full plant transfer — under the round-12 rules a
    // 0.33 < diet <= 0.67 omnivore would net exactly ZERO per bite, since its
    // half transfer equals the attempt cost), zero thrust (stays put), bite
    // pinned high
    const grazer = fishGenome({ diet: 0.2 }, [[1, BITE_ID, 5], [1, THRUST_ID, 5]], { [BITE_ID]: 5 });
    const run = (withFish: boolean): { world: World; plant: ReturnType<World['spawnPlant']>; fish?: ReturnType<World['spawnFish']> } => {
      // maxFish 0 for the fish-free control (no floor fish), maxFish 1 for the
      // fed world (exactly the grazer — the fish floor must not add more)
      const w = new World(808, { ...QUIET, maxFish: withFish ? 1 : 0 });
      // explicit toxin-free genome: the default spawn is elite-derived and can
      // carry high toxicity (bites would be net-negative for reasons unrelated
      // to the bite economics this test pins)
      const plant = w.spawnPlant(320, WORLD_H, plantGenome({ bushiness: 0.5 }));
      let f: ReturnType<World['spawnFish']> | undefined;
      if (withFish) {
        // the grazer is id 3 (the two default vents take ids 1-2), so it thinks
        // from step 2 on; rooted at the rest height (adult size 12 -> bottom
        // bound groundY - size/2 - 1 = groundY - 7) next to the stem
        f = w.spawnFish(320, w.groundY(320) - 7, grazer);
        f.energy = 0.5 * f.maxEnergy;
      }
      return { world: w, plant, fish: f };
    };
    const fed = run(true);
    const bare = run(false);
    const TICKS = 600;
    let netPositiveBites = 0;
    let bites = 0;
    for (let t = 0; t < TICKS; t++) {
      const before = fed.fish!.energy;
      const foodBefore = fed.fish!.foodEnergy;
      fed.world.step();
      bare.world.step();
      if (fed.fish!.foodEnergy > foodBefore) {
        // a bite attempt happened this tick: connected bites are net-positive
        bites++;
        if (fed.fish!.energy > before) netPositiveBites++;
      }
    }
    expect(bites, 'the grazer attempted bites').toBeGreaterThan(10);
    expect(netPositiveBites, 'every successful bite nets energy above the attempt cost').toBe(bites);
    // the fish ends with more energy than it started with (bites beat basal)
    expect(fed.fish!.energy).toBeGreaterThan(0.5 * fed.fish!.maxEnergy);
    // and the grazed plant sits below its untouched twin from the same seed
    expect(fed.plant.energy).toBeLessThan(bare.plant.energy);
  });
});

describe('behaviour: carnivory', () => {
  it('a stationary carnivore wounds, kills and dissolves smaller prey and gains energy on the kill', { timeout: 60_000 }, () => {
    // maxFish 2 = predator + prey: the fish floor must not add bystanders
    const w = new World(909, { ...QUIET, maxFish: 2 });
    // predator first (id 3 — the vents take ids 1-2 — so it thinks from step 2
    // on): bite pinned high, zero thrust. Start at 0.6*maxEnergy (not 0.9):
    // round-20 overflow-eating reproduction would fund a mutated child from a
    // kill gain that overflows maxEnergy, which is its own dedicated coverage
    // (round20.repro) — this test pins the plain kill-reward gain.
    const predator = w.spawnFish(320, 180, fishGenome(
      { diet: 0.9, size: 0.5 },
      [[1, BITE_ID, 5]],
      { [BITE_ID]: 5 },
    ));
    predator.energy = 0.6 * predator.maxEnergy;
    // prey (id 4): smaller (size 6 vs 13, gate 0.75*13 = 9.75), immobile
    const prey = w.spawnFish(326, 180, fishGenome({ size: 0 }));
    prey.energy = 0.5 * prey.maxEnergy;

    let seenWounds = 0;
    let energyBeforeKill = predator.energy;
    let died = -1;
    for (let t = 0; t < 600; t++) {
      energyBeforeKill = predator.energy;
      const corpsesBefore = w.corpses.length;
      w.step();
      if (w.fish.includes(prey)) {
        seenWounds = Math.max(seenWounds, prey.wounds);
      } else {
        died = t;
        // the kill is credited: the predator gains, no corpse is created
        expect(predator.energy, 'predator gains on the kill tick').toBeGreaterThan(energyBeforeKill);
        expect(w.corpses.length, 'no corpse for the predated fish').toBe(corpsesBefore);
        break;
      }
    }
    expect(died, 'prey killed within 600 ticks').toBeGreaterThanOrEqual(0);
    expect(seenWounds, 'prey wounds accumulated before death').toBeGreaterThan(0);
    expect(prey.wounds, 'death was by wounds, not starvation').toBeGreaterThanOrEqual(0.8 * (8 + 1.5 * prey.size) * 0.25);
    // predator ended above its start minus bite costs: the kill paid for them
    expect(predator.energy).toBeGreaterThan(0.5 * predator.maxEnergy);
  });
});

describe('behaviour: food motion', () => {
  it('a worm crawls > 30 px hugging the terrain; a dragonfly flies > 30 px inside the top band', { timeout: 60_000 }, () => {
    // maxFish 0: no floor fish may eat the tracked food items
    const w = new World(1111, { ...QUIET, maxFish: 0 });
    const worm = w.spawnWorm(320);
    const fly = w.spawnDragonfly(320);
    const w0 = { x: worm.x, y: worm.y };
    const f0 = { x: fly.x, y: fly.y };
    for (let t = 0; t < 300; t++) {
      w.step();
      expect(worm.y, `worm y tick ${t}`).toBeCloseTo(w.groundY(worm.x) - 2, 9);
      expect(fly.y, `dragonfly y tick ${t}`).toBeGreaterThanOrEqual(6);
      expect(fly.y, `dragonfly y tick ${t}`).toBeLessThanOrEqual(WORLD_H / 4);
    }
    expect(Math.hypot(worm.x - w0.x, worm.y - w0.y), 'worm displacement').toBeGreaterThan(30);
    expect(Math.hypot(fly.x - f0.x, fly.y - f0.y), 'dragonfly displacement').toBeGreaterThan(30);
  });

  it('over 1200 ticks the worm clamps and reverses at an x edge and the dragonfly flips at a band bound', { timeout: 120_000 }, () => {
    // maxFish 0: no floor fish may eat the tracked food items
    const w = new World(2222, { ...QUIET, maxFish: 0 });
    // spawn next to the right edge heading right (test-level nudge, the
    // bounce/clamp logic under test lives in world.step)
    const worm = w.spawnWorm(WORLD_W - 8);
    worm.vx = 10;
    const fly = w.spawnDragonfly(WORLD_W - 8);
    fly.vx = 12;
    fly.y = WORLD_H / 4 - 1;
    fly.vy = 2;
    let wormReversed = false;
    let flyXReversed = false;
    let flyYFlipped = false;
    let wormEdgeSeen = false;
    let flyEdgeSeen = false;
    for (let t = 0; t < 1200; t++) {
      const wvx = worm.vx;
      const fvx = fly.vx;
      const fvy = fly.vy;
      w.step();
      if (worm.x >= WORLD_W - 1e-9) wormEdgeSeen = true;
      if (wormEdgeSeen && Math.sign(wvx) !== Math.sign(worm.vx)) wormReversed = true;
      if (fly.x >= WORLD_W - 1e-9) flyEdgeSeen = true;
      if (flyEdgeSeen && Math.sign(fvx) !== Math.sign(fly.vx)) flyXReversed = true;
      if (fvy > 0 && fly.vy < 0) flyYFlipped = true;
      if (fvy < 0 && fly.vy > 0) flyYFlipped = true;
      expect(worm.y).toBeCloseTo(w.groundY(worm.x) - 2, 9);
      expect(fly.y).toBeGreaterThanOrEqual(6);
      expect(fly.y).toBeLessThanOrEqual(WORLD_H / 4);
    }
    expect(wormReversed, 'worm hit the x edge and reversed').toBe(true);
    expect(flyXReversed, 'dragonfly hit the x edge and reversed').toBe(true);
    expect(flyYFlipped, 'dragonfly flipped vy at a band bound').toBe(true);
  });
});

describe('behaviour: dragonfly supply and minimum fish', () => {
  it(
    'a 3600-tick fishless world accumulates >= 5 dragonflies (cap 10) while worms stay <= cap 4',
    { timeout: 120_000 },
    () => {
      // maxFish 0 disables the fish maintenance top-up; plants/corals still refresh.
      // Round-20 P1: dragonflyInterval 240 -> 720, so five spawns need 3600
      // ticks (720/1440/2160/2880/3600) — the window extends with the cadence
      // and the >= 5 accumulation gate stays as strong as before.
      const w = new World(3333, { maxFish: 0 });
      let maxFlies = 0;
      let maxWorms = 0;
      for (let t = 0; t < 3600; t++) {
        w.step();
        let flies = 0;
        let worms = 0;
        for (const fd of w.foods) {
          if (fd.foodKind === 'dragonfly') flies++;
          else if (fd.foodKind === 'worm') worms++;
        }
        if (flies > maxFlies) maxFlies = flies;
        if (worms > maxWorms) maxWorms = worms;
      }
      expect(maxFlies, 'dragonfly supply builds toward the cap of 10').toBeGreaterThanOrEqual(5);
      expect(maxWorms, 'worms stay rare (cap 4)').toBeLessThanOrEqual(4);
    },
  );

  it(
    'an empty world stepped past one maintenance interval holds >= 30 fish; caps are 200/80/60/120/60',
    { timeout: 60_000 },
    () => {
      const w = new World(4444);
      expect(w.fish).toHaveLength(0);
      for (let t = 0; t < 660; t++) w.step(); // one MAINTENANCE_INTERVAL plus margin
      expect(w.fish.length, 'MIN_FISH 30 top-up').toBeGreaterThanOrEqual(30);
      expect(w.stats().births).toBeGreaterThanOrEqual(30);
      for (const f of w.fish) {
        expect(Number.isFinite(f.x) && Number.isFinite(f.y) && Number.isFinite(f.energy), `fish ${f.id}`).toBe(true);
      }
      // shipped caps (halved from the big-world round 400/160/120/240/120)
      expect(DEFAULT_CONFIG.maxFish).toBe(200);
      expect(DEFAULT_CONFIG.maxPlants).toBe(80);
      expect(DEFAULT_CONFIG.maxCorals).toBe(60);
      expect(DEFAULT_CONFIG.maxFoods).toBe(120);
      expect(DEFAULT_CONFIG.maxCorpses).toBe(60);
    },
  );
});

describe('behaviour: fish floor', () => {
  it('a world force-reduced to 5 fish recovers to >= 30 within one tick and stays there', { timeout: 60_000 }, () => {
    const w = new World(5555);
    const school: ReturnType<World['spawnFish']>[] = [];
    for (let i = 0; i < 65; i++) {
      school.push(w.spawnFish(w.rng.float(30, WORLD_W - 30), w.rng.float(30, WORLD_H - 30)));
    }
    // the 5 survivors are size-40 adults: the prey size gate (0.75x predator
    // size, so at most 36 < 40) makes them unbiteable, which isolates them
    // from the auto-bite feeding frenzy of the refill wave without weakening
    // the floor intent (they are still ordinary live fish the floor counts).
    // They rest mid-water (60 px above the floor): a fish spawned below the
    // terrain takes its first-step clamp jump as displacement and the
    // displacement-billed move cost can kill it before the floor readout.
    for (let i = 0; i < 5; i++) {
      const sx = w.rng.float(30, WORLD_W - 30);
      school.push(w.spawnFish(sx, w.groundY(sx) - 60, fishGenome({ size: 1 })));
    }
    // force-kill 65 of 70: the mass death resolves in step 14 and the floor
    // (every tick, last) refills within the SAME step
    for (const f of school.slice(0, 65)) f.energy = 0;
    w.step();
    expect(w.fish.length, 'floor refilled within 1 tick of the mass death').toBeGreaterThanOrEqual(30);
    expect(w.fish.length, 'refill stops at MIN_FISH, not maxFish').toBeLessThanOrEqual(30);
    const survivors = school.slice(65).filter((f) => w.fish.includes(f));
    expect(survivors.length, 'the 5 survivors are still present').toBe(5);
    for (let t = 0; t < 10; t++) w.step();
    expect(w.fish.length, 'stays >= MIN_FISH while below maxFish').toBeGreaterThanOrEqual(30);
  });

  it('with maxFish 0 the floor never spawns: a fishless world stays fishless', { timeout: 60_000 }, () => {
    const w = new World(6666, { maxFish: 0 });
    for (let t = 0; t < 700; t++) w.step(); // past a maintenance interval
    expect(w.fish).toHaveLength(0);
  });
});
