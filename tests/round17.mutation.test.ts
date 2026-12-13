/**
 * Round-17 mutation gene: a heritable 0..1 mutation level. 0 returns exact
 * parent clones, 0.5 is the historical 1x mutation pass, 1 doubles the
 * probabilities and standard deviations of the same pass.
 */
import { describe, expect, it } from 'vitest';
import { cloneGenome, mutationScale, mutateGenome, offspringGenome } from '../src/sim/genetics';
import { makeInnovationTracker, randomGenome } from '../src/sim/genome';
import { makeRng } from '../src/core/rng';

describe('round17 mutation gene', () => {
  it('maps 0 -> 0, 0.5 -> 1x, 1 -> 2x, and clamps', () => {
    expect(mutationScale(0)).toBe(0);
    expect(mutationScale(0.25)).toBe(0.5);
    expect(mutationScale(0.5)).toBe(1);
    expect(mutationScale(1)).toBe(2);
    expect(mutationScale(-1)).toBe(0);
    expect(mutationScale(2)).toBe(2);
  });

  it('mutation 0 returns an exact parent clone even with a mate', () => {
    const parent = randomGenome('fish', makeRng(101), makeInnovationTracker());
    parent.traits.mutation = 0;
    const mate = randomGenome('fish', makeRng(102), makeInnovationTracker());
    const child = offspringGenome(parent, mate, makeRng(103), makeInnovationTracker());
    expect(JSON.stringify(child)).toBe(JSON.stringify(parent));
  });

  it('0.5 uses exactly the historical 1x mutation pass', () => {
    const base = randomGenome('fish', makeRng(104), makeInnovationTracker());
    const a = cloneGenome(base);
    const b = cloneGenome(base);
    mutateGenome(a, makeRng(105), makeInnovationTracker()); // default scale = 1
    mutateGenome(b, makeRng(105), makeInnovationTracker(), mutationScale(0.5));
    expect(JSON.stringify(b)).toBe(JSON.stringify(a));
  });

  it('0.5 mutates (not a clone) while 0 does not', () => {
    const base = randomGenome('fish', makeRng(106), makeInnovationTracker());
    base.traits.mutation = 0.5;
    const mutated = offspringGenome(base, null, makeRng(107), makeInnovationTracker());
    expect(JSON.stringify(mutated)).not.toBe(JSON.stringify(base));
  });

  it('random genomes carry a mutation gene in [0, 1]', () => {
    for (let i = 0; i < 20; i++) {
      const g = randomGenome('fish', makeRng(200 + i), makeInnovationTracker());
      expect(g.traits.mutation).toBeGreaterThanOrEqual(0);
      expect(g.traits.mutation).toBeLessThanOrEqual(1);
    }
  });
});
