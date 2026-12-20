import { describe, expect, it } from 'vitest';
import { makeRng } from '../src/core/rng';
import { createBrain } from '../src/sim/brain/brain';
import { mutateGenome } from '../src/sim/brain/mutation';
import { FISH_OUTPUT_START, GATE_START, GOALS, inputId, IO, makeInnovationTracker, MOTOR, POSITION_START, randomGenome, REPRODUCE_ID } from '../src/sim/genome';
import { World } from '../src/sim/world';
import { deserializeWorld, serializeWorld } from '../src/ui/persistence';

type Goal = typeof GOALS[number];
const gate = (goal: Goal) => GATE_START + GOALS.indexOf(goal);
const pos = (goal: Goal) => POSITION_START + GOALS.indexOf(goal) * 3;
const empty = () => new World(954, { minFish: 0, minPlants: 0, maxCorals: 0, basal: 0, moveCostK: 0 });

// Specify genes, never motor values or movement overrides. The real network
// must obtain the right sensory values and perform each action in the tank.
function genes(goal?: Goal, drive = 0, bite = false, diet = 0.9) {
  const g = randomGenome('fish', makeRng(217), makeInnovationTracker());
  g.connections = [];
  for (const n of g.nodes) {
    n.bias = 0;
    if (goal && n.id === gate(goal)) n.bias = drive;
    if (n.id === FISH_OUTPUT_START + MOTOR.thrust && goal) n.bias = 4;
    if (n.id === FISH_OUTPUT_START + MOTOR.bite && bite) n.bias = 4;
  }
  Object.assign(g.traits, { diet, size: 0.5, vision: 1, biteForce: 0.7 });
  return g;
}

describe('six-output fish', () => {
  it.each([0.1, 0.33, 0.5, 0.67, 0.9])('being bitten never triggers a bite for diet %s', diet => {
    for (const size of [0.25, 0.5, 0.75]) {
      const w = empty();
      const prey = w.spawnFish(508, 300, genes(undefined, 0, false, diet));
      const g = genes(undefined, 0, true);
      g.traits.size = size;
      const hunter = w.spawnFish(500, 300, g);
      hunter.heading = 0;
      const before = prey.energy = prey.maxEnergy * .8;
      w.step();
      expect(prey.wounds).toBeGreaterThan(0);
      expect(hunter.preyEnergy).toBeGreaterThan(0);
      expect(prey.energy).toBeCloseTo(before - hunter.preyEnergy, 9);
      expect(prey.cooldown).toBe(0);
      expect(prey.foodEnergy).toBe(0);
      expect(hunter.wounds).toBe(0);
    }
  });

  it('discards the retired defense gene on import without changing the saved tank', () => {
    const w = empty();
    w.spawnFish(500, 300, genes());
    const doc = JSON.parse(serializeWorld(w));
    expect(doc.fish[0].genome.traits).not.toHaveProperty('defense');
    const clean = deserializeWorld(JSON.stringify(doc));
    doc.fish[0].genome.traits.defense = 1;
    const migrated = deserializeWorld(JSON.stringify(doc));
    expect(serializeWorld(migrated)).toEqual(serializeWorld(clean));
  });

  it('lets equally well-fed fish choose reproduction independently of movement and biting', () => {
    for (const reproduce of [false, true]) {
      const w = empty(), g = genes();
      g.nodes.find(n => n.id === REPRODUCE_ID)!.bias = reproduce ? 4 : -4;
      const f = w.spawnFish(500, 300, g);
      f.age = 100; f.energy = f.maxEnergy * .95; f.foodEnergy = f.maxEnergy;
      w.step(); w.step();
      expect(f.out[MOTOR.reproduce] > .5).toBe(reproduce);
      expect(f.offspring > 0).toBe(reproduce);
      expect(f.distance).toBe(0);
      expect(f.out[MOTOR.bite]).toBe(0);
      expect(f.reproCooldown > 0).toBe(reproduce);
    }
  });
  it('switches between two simultaneous targets using only energy-sensitive gates', () => {
    const w = empty();
    const g = genes();
    for (const [i, goal] of (['prey', 'dragonfly'] as const).entries()) {
      const direction = i ? -1 : 1;
      g.nodes.find(n => n.id === gate(goal))!.bias = -direction;
      g.connections.push({ from: 11, to: gate(goal), weight: 4 * direction,
        enabled: true, innovation: i });
    }
    // At 25% energy the prey gate is zero. At 75% the fly gate is zero.
    g.nodes.find(n => n.id === gate('dragonfly'))!.bias = 3;
    const f = w.spawnFish(500, 200, g);
    w.spawnFish(580, 200, genes());
    const fly = w.spawnDragonfly(500, 100); fly.vx = fly.vy = 0;
    f.energy = f.maxEnergy / 4;
    w.step(); w.step();
    expect(f.out).toHaveLength(6);
    expect(f.out[MOTOR.y]).toBeLessThan(-0.9);
    expect(f.out[MOTOR.x]).toBeCloseTo(0);
    f.energy = f.maxEnergy * .75;
    w.step(); w.step();
    expect(f.out[MOTOR.x]).toBeGreaterThan(.9);
    expect(f.out[MOTOR.y]).toBeCloseTo(0);
    expect(f.x).toBe(500); expect(f.y).toBe(200); // steering alone cannot accelerate
    w.fish.pop(); w.step(); w.step();
    expect(f.out[MOTOR.x]).toBe(0); // target was removed, no stale vector
  });

  it.each(['prey', 'dragonfly', 'smallFood', 'body', 'plant', 'seed'] as const)(
    'can close a gap and feed on %s using the same motors', goal => {
      const w = empty();
      const plant = goal === 'plant';
      const bottom = plant || goal === 'smallFood';
      const y = bottom ? w.groundY(600) - (plant ? 100 : 25) : 180;
      const f = w.spawnFish(500, y, genes(goal, 4, true, plant || goal === 'seed' ? .1 : .9));
      f.heading = 0; f.autoReproAt = 9999;
      if (goal === 'prey') w.spawnFish(600, y, genes());
      if (goal === 'dragonfly') w.spawnDragonfly(600, y);
      if (goal === 'smallFood') w.spawnWorm(600);
      if (goal === 'plant') {
        const p = w.spawnPlant(600, 0); p.height = 100; p.energy = 200;
      }
      if (goal === 'seed') w.spawnSeed(600, y, randomGenome('plant', w.rng, w.innovation), 10, -1);
      if (goal === 'body') {
        const dead = w.spawnFish(600, y, genes());dead.energy = 0; dead.tissueEnergy = 100;
      }
      for (let i = 0; i < 420 && !f.foodEnergy; i++) w.step();
      expect(f.x).toBeGreaterThan(540);
      expect(f.foodEnergy).toBeGreaterThan(0);
      if (goal === 'prey') expect(f.preyEnergy).toBeGreaterThan(0);
      if (goal === 'body') expect(f.scavengedEnergy).toBeGreaterThan(0);
      if (goal === 'seed') expect(f.carriedSeed).not.toBeNull();
    });

  it.each(['kin', 'alignment', 'mate', 'crowd', 'threat', 'shelter'] as const)(
    'can steer on the %s position channel', goal => {
      const w = empty(), reverse = goal === 'threat' || goal === 'crowd';
      const y = goal === 'shelter' ? w.groundY(550) - 155 : 180;
      const f = w.spawnFish(500, y, genes(goal, reverse ? -4 : 4));f.heading = 0;
      if (goal === 'shelter') { const p = w.spawnPlant(550, 0); p.height = 100; }
      else {
        const peer = w.spawnFish(600, y + 20, genes(), goal === 'kin' || goal === 'alignment' ? f.id : -1);
        peer.energy = peer.maxEnergy * .8; peer.heading = -Math.PI / 2;
      }
      w.step(); w.step();
      expect(f.brain.activationMap().get(inputId('fish', pos(goal) + 2))).toBe(1);
      expect(f.heading * (reverse || goal === 'alignment' ? -1 : 1)).toBeGreaterThan(0);
    });

  it('can brake and track a nearby fly without eating it', () => {
    const w = empty(), g = genes('dragonfly', 4);
    g.nodes.find(n => n.id === FISH_OUTPUT_START + MOTOR.brake)!.bias = 5;
    const f = w.spawnFish(500, 200, g);f.vx = 20;
    const fly = w.spawnDragonfly(506, 200);
    w.step();w.step();w.step();
    expect(f.vx).toBeLessThan(16);expect(w.foods).toContain(fly);expect(f.foodEnergy).toBe(0);
  });

  it('evolves gate weights and biases without pruning the six outputs', () => {
    const g = genes();
    g.connections.push({from:11,to:gate('prey'),weight:1,innovation:800,enabled:true});
    const rng = makeRng(122),tracker = makeInnovationTracker();
    mutateGenome(g,rng,tracker,4);
    expect(g.nodes.find(n => n.id === gate('prey'))!.bias).not.toBe(0);
    expect(g.connections.find(c=>c.innovation===800)?.weight).not.toBe(1);
    expect(g.nodes.filter(n=>n.type==='output')).toHaveLength(6);
    expect(createBrain(g).activationArray.length).toBeGreaterThan(IO.fish.inputs);
  });

  it('resumes between thoughts including the previous steering command and energy discounts', () => {
    const w = empty(), f=w.spawnFish(500,200,genes('dragonfly', 4, true));
    w.config.moveCostK=.0005;f.heading=0;w.spawnDragonfly(610,200);
    w.step();w.step();expect(f.surfaceChase).toBe(true);
    const copy=deserializeWorld(serializeWorld(w));
    for(let i=0;i<200;i++){w.step();copy.step();}
    expect(copy.stateHash()).toBe(w.stateHash());
  });
});
