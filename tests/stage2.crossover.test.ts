import { describe, expect, it } from 'vitest';
import { cloneGenome, makeInnovationTracker } from '../src/sim/genome';
import type { Genome } from '../src/sim/genome';
import { crossoverGenomes } from '../src/sim/genetics';
import { makeRng } from '../src/core/rng';
import { assertStructurallyValid, makeGenome } from './stage2.helpers';

// Fitter parent a: hidden-node structure plus a disjoint connection b lacks.
const a = makeGenome('fish', {
  inputs: 16,
  outputs: 5,
  hidden: [1000],
  conns: [
    { from: 1, to: 17, weight: 1.0, innovation: 0 },          // matched
    { from: 2, to: 17, weight: -0.5, innovation: 1 },         // matched
    { from: 1, to: 1000, weight: 0.8, innovation: 2 },        // disjoint (a only)
    { from: 1000, to: 17, weight: 1.2, innovation: 3, enabled: false }, // disjoint, disabled
    { from: 3, to: 18, weight: 2.0, innovation: 4 },          // excess (a only)
  ],
});

// Weaker parent b: no hidden node, its own excess connection (innovation 5).
const b = makeGenome('fish', {
  inputs: 16,
  outputs: 5,
  conns: [
    { from: 1, to: 17, weight: -2.0, innovation: 0 }, // matched
    { from: 2, to: 17, weight: 0.3, innovation: 1, enabled: false }, // matched, disabled in b
    { from: 4, to: 19, weight: 0.9, innovation: 5 },  // b-only: must not appear
  ],
});

function childOf(pairA: Genome, pairB: Genome, seed: number): Genome {
  return crossoverGenomes(
    cloneGenome(pairA),
    cloneGenome(pairB),
    makeRng(seed),
    makeInnovationTracker(),
  );
}

describe('stage2 crossover: child is valid for the fitter parent structure', () => {
  const child = childOf(a, b, 42);

  it('nodes come from the fitter parent (including its hidden node), not b', () => {
    expect(JSON.stringify(child.nodes)).toBe(JSON.stringify(a.nodes));
    expect(child.type).toBe('fish');
  });

  it('never contains dangling edges and is structurally valid', () => {
    const ids = new Set(child.nodes.map((n) => n.id));
    for (const c of child.connections) {
      expect(ids.has(c.from), `dangling from ${c.from}`).toBe(true);
      expect(ids.has(c.to), `dangling to ${c.to}`).toBe(true);
    }
    assertStructurallyValid(child);
  });

  it('b-only innovations are dropped; child connections are a subset of a\'s innovations', () => {
    const aInnovations = new Set(a.connections.map((c) => c.innovation));
    for (const c of child.connections) {
      expect(aInnovations.has(c.innovation), `innovation ${c.innovation}`).toBe(true);
    }
    expect(child.connections.some((c) => c.innovation === 5)).toBe(false);
  });

  it('child starts unassigned (speciesId 0)', () => {
    expect(child.speciesId).toBe(0);
  });

  it('a dangling connection in the fitter parent itself is filtered out of the child', () => {
    const dangling = cloneGenome(a);
    dangling.connections.push({ innovation: 99, from: 999, to: 18, weight: 5, enabled: true });
    const child2 = childOf(dangling, b, 3);
    expect(child2.connections.some((c) => c.from === 999 || c.to === 999)).toBe(false);
    assertStructurallyValid(child2);
  });
});

describe('stage2 crossover: weight inheritance', () => {
  it('matching-innovation connections take the weight from one of the parents', () => {
    for (let seed = 0; seed < 20; seed++) {
      const child = childOf(a, b, seed);
      for (const inn of [0, 1]) {
        const c = child.connections.find((x) => x.innovation === inn)!;
        const wa = a.connections.find((x) => x.innovation === inn)!.weight;
        const wb = b.connections.find((x) => x.innovation === inn)!.weight;
        expect(c.weight === wa || c.weight === wb,
          `seed ${seed} innovation ${inn}: ${c.weight}`).toBe(true);
      }
      // disjoint/excess always keep the fitter parent's weight
      for (const inn of [2, 3, 4]) {
        const c = child.connections.find((x) => x.innovation === inn)!;
        expect(c.weight).toBe(a.connections.find((x) => x.innovation === inn)!.weight);
      }
    }
  });

  it('a connection enabled in both parents stays enabled', () => {
    for (let seed = 0; seed < 20; seed++) {
      const child = childOf(a, b, seed);
      expect(child.connections.find((x) => x.innovation === 0)!.enabled).toBe(true);
    }
  });
});

describe('stage2 crossover: determinism and diversity', () => {
  it('same seed => byte-identical child (JSON)', () => {
    for (const seed of [0, 1, 42]) {
      expect(JSON.stringify(childOf(a, b, seed))).toBe(JSON.stringify(childOf(a, b, seed)));
    }
  });

  it('different parent pairs produce different children at least once over several seeds', () => {
    const a2 = makeGenome('fish', {
      inputs: 16,
      outputs: 5,
      hidden: [1001], // different hidden structure than a
      conns: [
        { from: 1, to: 17, weight: 3.0, innovation: 0 },
        { from: 5, to: 20, weight: -1.0, innovation: 6 },
      ],
    });
    const b2 = makeGenome('fish', {
      inputs: 16,
      outputs: 5,
      conns: [{ from: 1, to: 17, weight: 0.1, innovation: 0 }],
    });
    const differs = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].some(
      (seed) => JSON.stringify(childOf(a, b, seed)) !== JSON.stringify(childOf(a2, b2, seed)),
    );
    expect(differs).toBe(true);
  });
});
