import { describe, expect, it } from 'vitest';
import { createBrain } from '../src/sim/brain/brain';
import { extendFishBrain, inputId, IO, makeInnovationTracker, outputId, randomGenome } from '../src/sim/genome';
import { mutateGenome } from '../src/sim/brain/mutation';
import { makeRng } from '../src/core/rng';
import { World } from '../src/sim/world';
import { deserializeWorld, serializeWorld } from '../src/ui/persistence';
import { brainInputLabel, brainOutputLabel } from '../src/ui/brain-view';
import { makeGenome } from './stage2.helpers';

const quiet = { minFish: 0, minPlants: 0, maxCorals: 0, moveCostK: 0, basal: 0 };
function controller(diet: number, biases: Record<number, number> = {}) {
  const g = makeGenome('fish', { inputs: 25, outputs: 17, traits: { vision: 1, defense: 0, diet }, biases, conns: [] });
  extendFishBrain(g);
  return g;
}

describe('expanded fish brains', () => {
  it('migrates living, archived and pending parents once, preserving delta memory and old links', () => {
    const w = new World(98, quiet);
    const g = makeGenome('fish', { inputs: 25, outputs: 10, conns: [{ from: 11, to: 35, weight: -1 }, { from: 11, to: 29, weight: 2 }] });
    g.nodes.push({ id: 10010, type: 'input', bias: 0 });
    g.connections.push({ from: 10010, to: 28, weight: 2, innovation: 99, enabled: true });
    const f = w.spawnFish(80, 90, g);
    const child = w.spawnFish(80, 90, g, f.id);
    w.fish.shift();
    w.elites[0].push({ genome: g, score: 40 });
    w.broodElites[0].push({ genome: g, score: 50 });
    w.broods.set(f.id, { genome: g, born: 1, survivors: 0, fed: 0, firstAge: null, pending: [{ id: child.id, age: 3 }] });
    const doc = JSON.parse(serializeWorld(w));
    doc.fishOutputs = 10;
    doc.fish[0].out = Array(10).fill(0.5);
    doc.fish[0].brainPrev = { inputs: Array(25).fill(0.25), hasPrev: true };
    doc.brainMigrationTick = 0; // a stream export cannot activate the preference on the web
    const loaded = deserializeWorld(JSON.stringify(doc));
    expect(loaded.innovation.onFishMutation).toBeUndefined();
    expect(serializeWorld(loaded)).not.toContain('brainMigrationTick');
    for (const migrated of [loaded.fish[0].genome, loaded.elites[0][0].genome, loaded.broodElites[0][0].genome, loaded.broods.get(f.id)!.genome!]) {
      expect(migrated.connections.slice(0, g.connections.length)).toEqual(g.connections);
      expect(migrated.nodes.filter(n => n.type === 'output')).toHaveLength(6);
      expect(migrated.nodes.find(n => n.id === 29)?.type).toBe('output');
      expect(createBrain(migrated).prevInputs).toHaveLength(IO.fish.inputs);
    }
    const fish = loaded.fish[0];
    expect([...fish.out]).toEqual([0, 0, .5, 0, .5, .5]);
    const inputs = new Float32Array(IO.fish.inputs).fill(.75);
    fish.brain.think(inputs, fish.out);
    expect(fish.out[5]).toBeCloseTo(Math.tanh(1.5));
    expect(fish.brain.activationMap().get(28)).toBeCloseTo(Math.tanh(1));
    expect(fish.brain.activationMap().get(35)).toBeCloseTo(Math.tanh(-.75));
    fish.genome.nodes = fish.genome.nodes.filter(n => n.id !== 42);
    fish.genome.connections = fish.genome.connections.filter(c => c.from !== 42 && c.to !== 42);
    expect(deserializeWorld(serializeWorld(loaded)).fish[0].genome.nodes.some(n => n.id === 42)).toBe(false);
  });

  it('senses separate targets, recognizes a smaller attacker and ignores a large grazer as a threat', () => {
    const w = new World(82, quiet);
    w.spawnFish(50, 50, controller(.1));
    const f = w.spawnFish(600, 150, controller(.5));
    f.heading = 0; f.cooldown = 31; f.wounds = 1;
    const large = w.spawnFish(640, 150, controller(.1));large.size = 50;
    const threat = w.spawnFish(700, 150, controller(.9));threat.vx = -30;
    const fly = w.spawnDragonfly(650, 150);fly.y = 150;
    const worm = w.spawnWorm(630);worm.y = 150;
    w.step();
    const signals = f.brain.activationMap();
    const value = (name: string) => signals.get(inputId('fish', IO.fish.inputNames.indexOf(name)))!;
    expect(value('visThreat')).toBeCloseTo(1 - 100 / 280);
    expect(value('visPredator')).toBeCloseTo(value('visThreat'));
    expect(value('visPrey')).toBeCloseTo(1 - 40 / 280);
    expect(value('visDragonfly')).toBeCloseTo(1 - 50 / 280);
    expect(value('visSmallFood')).toBeCloseTo(1 - 30 / 280);
    expect(value('threatApproaching')).toBeCloseTo(.5);
    expect(value('feedingCooldown')).toBeCloseTo(.5);
    expect(value('woundFraction')).toBeGreaterThan(0);
    expect(value('kinDensity')).toBe(0);
  });

  it('uses the next valid intention and prevents a losing pursuit from consuming a fly', () => {
    const w = new World(83, quiet);
    const f = w.spawnFish(600, 100, controller(.9, { 31: 1, 37: 3, 42: 2 }));
    f.vx = 30; f.out[5] = .8; f.out[11] = 1; f.out[16] = .95;
    const fly = w.spawnDragonfly(602, 100);fly.y = 100;
    w.step();
    expect(f.vx).toBeLessThan(28);expect(f.foodEnergy).toBe(0);
    expect(w.foods).toContain(fly);expect(f.surfaceChase).toBe(false);
  });

  it.each([[36,-1],[37,1],[38,-1],[39,-1],[40,1],[41,1]])('steers output %i toward the correct bearing', (action, sign) => {
    const w = new World(87, quiet);
    const f = w.spawnFish(400, 400, controller(.5, { [action]: 4 }));
    f.heading = 0;f.out[action-26] = 1;
    const other = w.spawnFish(470, 410, controller(.9), action === 37 || action === 38 ? f.id : -1);
    other.heading = -1; other.energy = .8 * other.maxEnergy;
    const worm = w.spawnWorm(460);worm.y = 460;
    w.step();
    expect(sign * f.heading).toBeGreaterThan(0);
  });

  it('keeps new labels and delta sensors in sync with their neural slots', () => {
    IO.fish.inputNames.forEach((name, i) => {
      expect(brainInputLabel('fish', inputId('fish', i))).toBe(name);
      expect(brainInputLabel('fish', 10000 + i)).toBe('Δ' + name);
    });
    IO.fish.outputNames.forEach((name, i) => expect(brainOutputLabel('fish', outputId('fish', i))).toBe(name));
  });

  it('enforces independent hidden, delta and connection caps after repeated strong mutations', () => {
    const rng = makeRng(463), tracker = makeInnovationTracker();
    const g = randomGenome('fish', rng, tracker);
    for (let i=0;i<500;i++) {
      mutateGenome(g,rng,tracker,4);
      expect(g.nodes.filter(n=>n.type==='hidden' && n.id>=1000).length).toBeLessThanOrEqual(16);
      expect(g.nodes.filter(n=>n.type==='output')).toHaveLength(6);
      expect(g.nodes.filter(n=>n.id>=10000).length).toBeLessThanOrEqual(12);
      expect(g.connections.length).toBeLessThanOrEqual(200);
    }
  });
});
