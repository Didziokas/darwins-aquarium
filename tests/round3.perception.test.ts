/**
 * Round-3 perception: the `visSimilar` fish input (index 16, node id 17)
 * carries the closeness-weighted average visual similarity to the up-to-5
 * nearest fish in vision range: d = 0.35*circDist(hue) + 0.10*|bodyDepth|
 * + 0.05*|taper| + 0.15*|tailKind| + 0.05*|tailLen| + 0.20*|patternKind|
 * + 0.10*circDist(patternHue), similarity = 1 - d; 0 when no fish is nearby.
 * It is bounded to 0..1 like every other input. (Round 5 appended
 * `edgeProximity` as the 18th input — visSimilar keeps index 16.)
 */
import { describe, expect, it } from 'vitest';
import { World } from '../src/sim/world';
import type { AppearanceGenes, Genome, TraitGenes } from '../src/sim/genome';
import type { Fish } from '../src/core/types';

const ZERO_TRAITS: TraitGenes = {
  size: 0, efficiency: 0, toxicity: 0, resistance: 0, vision: 0, repro: 0, lifespan: 0, diet: 0,
  biteForce: 0, reproEnergy: 0.5, young: 0, defense: 1, mutation: 0.5,
};
const ZERO_APPEARANCE: AppearanceGenes = {
  hue: 0, bodyDepth: 0, taper: 0, tailKind: 0, tailLen: 0, dorsal: 0, finSize: 0,
  patternKind: 0, patternHue: 0, eyeSize: 0, plantLeaf: 0, bushiness: 0, coralShape: 0, surface: 0,
};

function fishGenome(
  traits: Partial<TraitGenes>,
  appearance: Partial<AppearanceGenes>,
): Genome {
  const nodes = [];
  for (let i = 1; i <= 25; i++) nodes.push({ id: i, type: 'input' as const, bias: 0 });
  for (let i = 26; i <= 30; i++) nodes.push({ id: i, type: 'output' as const, bias: 0 });
  return {
    type: 'fish',
    nodes,
    connections: [],
    traits: { ...ZERO_TRAITS, ...traits },
    appearance: { ...ZERO_APPEARANCE, ...appearance },
    speciesId: 0,
  };
}

const QUIET = {
  wormInterval: 1_000_000_000,
  dragonflyInterval: 1_000_000_000,
  maxPlants: 0, maxCorals: 0,
  // maxFish is set per test to the exact intended population: MIN_FISH 30
  // would otherwise floor-fill every small world with immigrant fish
};

/**
 * The two default valley vents consume entity ids 1 and 2, so the first
 * spawned fish is id 3 (odd) and would only think on step 2. This static
 * dummy takes id 3 so the fish spawned afterwards think on step 1.
 */
function spawnParityDummy(w: World): void {
  w.spawnFish(20, 20, fishGenome({}, {}));
}

/** visSimilar input of `f` after its last think (input slot 16 = node id 17). */
function visSimilarOf(f: Fish): number {
  const map = f.brain.activationMap();
  expect(map.has(17), 'visSimilar node id 17 exists').toBe(true);
  expect(f.brain.nodeIds[16]).toBe(17); // inputs occupy slots 0..16 in id order
  return f.brain.activationArray[16];
}

describe('round3 visSimilar input', () => {
  it('is exactly 0 when no other fish is within vision range', () => {
    const w = new World(801, { ...QUIET, maxFish: 3 }); // dummy + observer + far
    spawnParityDummy(w);
    // the observer is spawned second (id 4): fish think when
    // id % 2 === (tick-1) % 2, so id 4 thinks on step 1
    const observer = w.spawnFish(320, 180, fishGenome({ vision: 0.5 }, {}));
    // a far-away fish keeps the world non-degenerate but out of vision range
    const far = w.spawnFish(60, 60, fishGenome({}, {}));
    far.energy = far.maxEnergy;
    w.step();
    expect(visSimilarOf(observer)).toBe(0);
  });

  it('is 1 for an identical-looking neighbor (similarity 1, single neighbor weighting cancels)', () => {
    const w = new World(802, { ...QUIET, maxFish: 3 }); // dummy + observer + neighbor
    spawnParityDummy(w);
    const look = { hue: 0.3, bodyDepth: 0.6, taper: 0.2, tailKind: 0.4, tailLen: 0.7, patternKind: 0.5, patternHue: 0.8 };
    const observer = w.spawnFish(320, 180, fishGenome({ vision: 0.5 }, look)); // id 4
    const neighbor = w.spawnFish(350, 180, fishGenome({ vision: 0.5 }, look)); // id 5
    neighbor.energy = neighbor.maxEnergy;
    w.step();
    // one neighbor at distance 30 < range 82: the closeness weight cancels out
    expect(visSimilarOf(observer)).toBeCloseTo(1, 12);
  });

  it('is lower for a dissimilar neighbor and matches the contract distance formula', () => {
    const w = new World(803, { ...QUIET, maxFish: 3 }); // dummy + observer + neighbor
    spawnParityDummy(w);
    // neighbor differs in hue (circular distance 1) and patternKind (1):
    // d = 0.35 * 1 + 0.20 * 1 = 0.55 -> similarity 0.45
    const observer = w.spawnFish(320, 180, fishGenome({ vision: 0.5 }, {})); // id 4
    const neighbor = w.spawnFish(350, 180, fishGenome(
      { vision: 0.5 },
      { hue: 0.5, patternKind: 1 },
    )); // id 5
    neighbor.energy = neighbor.maxEnergy;
    w.step();
    // the activation array is float32: the input is stored as the rounded value
    expect(visSimilarOf(observer)).toBe(Math.fround(0.45));
    // and it is strictly below the similar-appearance case
    expect(visSimilarOf(observer)).toBeLessThan(1);
  });

  it('stays within [0, 1] for every fish across a mixed-population run', () => {
    const w = new World(804, { ...QUIET, maxFish: 11 }); // dummy + 10 swimmers
    spawnParityDummy(w);
    // Explicit full-IO genomes: the mixed run must exercise the input math on
    // every fish, and round-21 baked-elite archives mean a genome-less spawn
    // can carry a pruned brain whose node 17 was never grown (nodeIds[16] is
    // then not 17) — a positional assumption the assertion is not about.
    for (let i = 0; i < 10; i++) {
      w.spawnFish(40 + i * 50, 80 + (i % 2) * 120, fishGenome({}, {
        hue: (i * 0.09) % 1, bodyDepth: (i * 0.13) % 1, taper: (i * 0.17) % 1,
        tailKind: i % 2, tailLen: (i * 0.23) % 1, patternKind: i % 3 / 2,
        patternHue: (i * 0.31) % 1,
      }));
    }
    for (let t = 0; t < 100; t++) w.step();
    for (const f of w.fish) {
      const v = visSimilarOf(f);
      expect(v, `fish ${f.id}`).toBeGreaterThanOrEqual(0);
      expect(v, `fish ${f.id}`).toBeLessThanOrEqual(1);
      expect(Number.isFinite(v), `fish ${f.id} finite`).toBe(true);
    }
  });

  it('keeps node 17 activations bounded even in brains that pruned it (baked elite check)', () => {
    // A pruned baked-elite genome has no input node 17 at all: its brain never
    // produces a visSimilar slot. Whatever the archive holds, every spawned
    // fish's visSimilar-equivalent activation (0 when the input is absent)
    // must stay within [0, 1] — the input math cannot leak outside the band
    // through an evolutionary pruned input either.
    const w = new World(805, { ...QUIET, maxFish: 11 });
    spawnParityDummy(w);
    // one baked-elite-derived spawn (genome-less) plus explicit full-IO fish
    w.spawnFish(300, 200);
    for (let i = 0; i < 9; i++) {
      w.spawnFish(340 + i * 40, 80 + (i % 2) * 120, fishGenome({}, { hue: (i * 0.11) % 1 }));
    }
    for (let t = 0; t < 100; t++) w.step();
    for (const f of w.fish) {
      const map = f.brain.activationMap();
      const v = map.has(17) ? f.brain.activationArray[f.brain.nodeIds.indexOf(17)] : 0;
      expect(v, `fish ${f.id}`).toBeGreaterThanOrEqual(0);
      expect(v, `fish ${f.id}`).toBeLessThanOrEqual(1);
      expect(Number.isFinite(v), `fish ${f.id} finite`).toBe(true);
    }
  });
});
