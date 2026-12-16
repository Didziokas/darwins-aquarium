import { describe, expect, it } from 'vitest';
import {
  cloneGenome, IO, innovationFor, makeInnovationTracker, randomGenome,
} from '../src/sim/genome';
import type { AppearanceGenes, Genome, TraitGenes } from '../src/sim/genome';
import { makeRng } from '../src/core/rng';
import type { CreatureKind } from '../src/core/types';

const ZERO_TRAITS: TraitGenes = {
  size: 0, efficiency: 0, toxicity: 0, resistance: 0, vision: 0, repro: 0, lifespan: 0, diet: 0,
  biteForce: 0, reproEnergy: 0.5, young: 0, defense: 1, mutation: 0.5,
};
const ZERO_APPEARANCE: AppearanceGenes = {
  hue: 0, bodyDepth: 0, taper: 0, tailKind: 0, tailLen: 0, dorsal: 0, finSize: 0,
  patternKind: 0, patternHue: 0, eyeSize: 0, plantLeaf: 0, bushiness: 0, coralShape: 0, surface: 0,
};

describe('stage1 genome: IO contract', () => {
  it('the expanded fish interface preserves the original sensor and action order', () => {
    expect(IO.fish.inputs).toBe(55);
    expect(IO.fish.outputs).toBe(17);
    expect(new Set(IO.fish.inputNames).size).toBe(IO.fish.inputs);
    expect(IO.fish.inputNames.slice(0, 25)).toEqual([
      'visFood', 'visPredator', 'visCover', 'visCoral', 'visMate',
      'bearFood', 'bearPredator', 'bearCover', 'bearCoral', 'bearMate',
      'energyFrac', 'ageFrac', 'ambientDensity', 'localToxicity', 'neighborDensity', 'hiding',
      'visSimilar', 'edgeProximity',
      'plantDx', 'plantDy', 'coralDx', 'coralDy', 'depth',
      'seedDx', 'seedDy',
    ]);
    expect(IO.fish.outputNames).toEqual(['thrust', 'turn', 'bite', 'reproduce', 'seekHide', 'seekDragonfly', 'seekPrey', 'seekPlant', 'seekSeed', 'seekBodies', 'fleeThreat', 'seekKin', 'alignKin', 'avoidCrowd', 'seekMate', 'seekSmallFood', 'brake']);
  });

  it('plant declares exactly 8 inputs / 4 outputs with the contract names', () => {
    // round-19 symbiosis pass: three faunal sensors widen the plant IO from
    // 5 inputs to 8; node ids are positional (inputs 1..8, outputs 9..12)
    expect(IO.plant.inputs).toBe(8);
    expect(IO.plant.outputs).toBe(4);
    expect(IO.plant.inputNames).toEqual([
      'lightCrown', 'energyFrac', 'sizeFrac', 'crowding', 'ambientToxicity',
      'fishProximity', 'fishDensity', 'coralProximity',
    ]);
    expect(IO.plant.outputNames).toEqual(['grow', 'reproduce', 'toxin', 'dropSeed']);
  });

  it('coral declares exactly 5 inputs / 3 outputs with the contract names', () => {
    expect(IO.coral.inputs).toBe(5);
    expect(IO.coral.outputs).toBe(3);
    expect(IO.coral.inputNames).toEqual(['ambientDensity', 'energyFrac', 'sizeFrac', 'crowding', 'nearbyFish']);
    expect(IO.coral.outputNames).toEqual(['grow', 'spawnLarvae', 'stingPulse']);
  });
});

describe('stage1 genome: randomGenome', () => {
  it('fish: keeps outputs at 26 and puts new sensors after the expanded outputs', () => {
    const g = randomGenome('fish', makeRng(3), makeInnovationTracker());
    expect(g.type).toBe('fish');
    expect(g.speciesId).toBe(0);
    const inputs = g.nodes.filter((n) => n.type === 'input');
    const outputs = g.nodes.filter((n) => n.type === 'output');
    expect(inputs.map(n => n.id)).toEqual(Array.from({ length: 55 }, (_, i) => i < 25 ? i + 1 : i + 18));
    expect(outputs.map(n => n.id)).toEqual(Array.from({ length: 17 }, (_, i) => i + 26));
    expect(g.nodes.some((n) => n.type === 'hidden')).toBe(false);
  });

  it('fish: connections run input->output, enabled, weights clamped, no duplicate pairs', () => {
    for (const seed of [3, 101, 777]) {
      const g = randomGenome('fish', makeRng(seed), makeInnovationTracker());
      const keys = new Set<string>();
      for (const c of g.connections) {
        expect(c.from).toBeGreaterThanOrEqual(1);
        expect(g.nodes[c.from - 1].type).toBe('input');
        expect(c.to).toBeGreaterThanOrEqual(26);
        expect(c.to).toBeLessThanOrEqual(42);
        expect(c.enabled).toBe(true);
        expect(Math.abs(c.weight)).toBeLessThanOrEqual(4);
        keys.add(c.from + '->' + c.to);
      }
      expect(keys.size).toBe(g.connections.length);
      // Sparse initial topology leaves headroom for structural evolution.
      expect(g.connections.length).toBeGreaterThan(0);
      expect(g.connections.length).toBeLessThan(125);
    }
  });

  it('plant and coral genomes have the kind-specific input/output ids', () => {
    for (const kind of ['plant', 'coral'] as const) {
      const g = randomGenome(kind, makeRng(5), makeInnovationTracker());
      expect(g.type).toBe(kind);
      const inputs = g.nodes.filter((n) => n.type === 'input').map((n) => n.id);
      const outputs = g.nodes.filter((n) => n.type === 'output').map((n) => n.id);
      // round-19: plant inputs widened to 8 (ids 1..8), outputs shifted to
      // 9..12 (grow, reproduce, toxin, dropSeed); coral keeps 1..5 / 6..8
      expect(inputs).toEqual(kind === 'plant' ? [1, 2, 3, 4, 5, 6, 7, 8] : [1, 2, 3, 4, 5]);
      expect(outputs).toEqual(kind === 'plant' ? [9, 10, 11, 12] : [6, 7, 8]);
      const keys = new Set(g.connections.map((c) => c.from + '->' + c.to));
      expect(keys.size).toBe(g.connections.length);
      expect(g.connections.length).toBeGreaterThan(0);
      // 8*4 = 32 possible plant edges, 5*3 = 15 possible coral edges
      expect(g.connections.length).toBeLessThan(kind === 'plant' ? 32 : 15);
    }
  });

  it('traits and appearance genes are all in [0,1]', () => {
    for (const kind of ['fish', 'plant', 'coral'] as const) {
      const g = randomGenome(kind, makeRng(9), makeInnovationTracker());
      for (const v of Object.values(g.traits)) {
        expect(v).toBeGreaterThanOrEqual(0);
        expect(v).toBeLessThanOrEqual(1);
      }
      for (const v of Object.values(g.appearance)) {
        expect(v).toBeGreaterThanOrEqual(0);
        expect(v).toBeLessThanOrEqual(1);
      }
    }
  });

  it('is reproducible for the same seed and tracker state', () => {
    const g1 = randomGenome('fish', makeRng(8), makeInnovationTracker());
    const g2 = randomGenome('fish', makeRng(8), makeInnovationTracker());
    expect(g1).toEqual(g2);
  });
});

describe('stage1 genome: innovationFor', () => {
  it('reuses the id for the same (from,to) and mints new ids for new pairs', () => {
    const t = makeInnovationTracker();
    const a = innovationFor(t, 1, 26);
    const b = innovationFor(t, 1, 26);
    expect(b).toBe(a);
    const c = innovationFor(t, 1, 27);
    expect(c).not.toBe(a);
    const d = innovationFor(t, 2, 26);
    expect(d).not.toBe(a);
    expect(d).not.toBe(c);
  });

  it('ids are unique per pair and re-querying does not mint new ids', () => {
    const t = makeInnovationTracker();
    const ids: number[] = [];
    for (let from = 1; from <= 5; from++) {
      for (let to = 26; to <= 34; to++) ids.push(innovationFor(t, from, to));
    }
    expect(new Set(ids).size).toBe(45);
    expect(innovationFor(t, 1, 26)).toBe(ids[0]);
    expect(innovationFor(t, 5, 34)).toBe(ids[44]);
    expect(t.next).toBe(45);
  });
});

describe('stage1 genome: cloneGenome', () => {
  it('deep-copies: mutating the clone leaves the original untouched', () => {
    const g: Genome = {
      type: 'fish' as CreatureKind,
      nodes: [
        { id: 1, type: 'input', bias: 0.1 },
        { id: 24, type: 'output', bias: 0.2 },
      ],
      connections: [{ innovation: 0, from: 1, to: 24, weight: 1.5, enabled: true }],
      traits: { ...ZERO_TRAITS, size: 0.5 },
      appearance: { ...ZERO_APPEARANCE, hue: 0.5 },
      speciesId: 0,
    };
    const snapshot = JSON.parse(JSON.stringify(g));
    const c = cloneGenome(g);
    expect(c).toEqual(g);
    c.nodes[0].bias = 99;
    c.nodes[1].type = 'hidden';
    c.connections[0].weight = -99;
    c.connections[0].enabled = false;
    c.traits.size = 0.9;
    c.appearance.hue = 0.9;
    c.speciesId = 7;
    expect(g).toEqual(snapshot);
  });

  it('mutating the original after cloning leaves the clone untouched', () => {
    const g = randomGenome('fish', makeRng(21), makeInnovationTracker());
    const c = cloneGenome(g);
    const snapshot = JSON.parse(JSON.stringify(c));
    g.nodes[0].bias = 42;
    g.connections[0].weight = -42;
    g.traits.vision = 1;
    g.appearance.tailKind = 1;
    expect(c).toEqual(snapshot);
  });
});
