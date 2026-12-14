import { expect, it } from 'vitest';
import { makeRng } from '../src/core/rng';
import { discardPlantMutation } from '../src/sim/brain/mutation';
import { offspringGenome } from '../src/sim/genetics';
import { makeInnovationTracker, randomGenome } from '../src/sim/genome';

it('keeps discarded offspring in lockstep with full mutation, including structural innovations', () => {
  const normal = makeRng(4321);
  const fast = makeRng(4321);
  const tracker = makeInnovationTracker();
  const fastTracker = makeInnovationTracker();
  const setup = makeRng(1234);
  let skipped = 0;
  for (const mutation of [0, 0.1, 0.5, 0.8, 1]) {
    const parent = randomGenome('plant', setup, makeInnovationTracker());
    parent.traits.mutation = mutation;
    for (let i = 0; i < 500; i++) {
      offspringGenome(parent, null, normal, tracker);
      if (discardPlantMutation(parent, fast)) skipped++;
      else offspringGenome(parent, null, fast, fastTracker);
      expect(fast.state()).toBe(normal.state());
    }
  }
  expect(fastTracker).toEqual(tracker);
  expect(skipped).toBeGreaterThan(500);
  expect(skipped).toBeLessThan(2500);
});
