/**
 * Round-21 baked seed elites: `src/sim/seed-elites.json` bakes 50
 * offline-evolved/designed genomes (10 per fish diet bin + 10 plants + 10
 * corals) and `World.prepopulateElites()` admits them — through the EXISTING
 * `eliteSpawning` master switch plus the `eliteFish`/`elitePlants`/`eliteCorals`
 * per-type switches — as ordinary archive members carrying their evolved
 * scores (NOT pinned): a full bin (`ELITE_BIN_MAX` 20) still swaps out its
 * lowest-scoring member for a higher-scoring diverse runtime candidate.
 *
 * Every baked genome compiles with `createBrain`, sits in its own diet bin,
 * carries speciesId 0, no fish toxicity, and only reserved innovation numbers
 * (>= 100000, which the runtime mutation tracker starting at 0 can never mint,
 * so crossover cannot false-match a baked edge). Archives are pairwise more
 * diverse than `ELITE_MIN_DISTANCE`.
 */
import { describe, expect, it } from 'vitest';
import { SEED_ELITES } from '../src/sim/seed-elites';
import { World } from '../src/sim/world';
import { createBrain } from '../src/sim/brain/brain';
import {
  ELITE_BIN_MAX, ELITE_MIN_DISTANCE, dietBin, eliteAdmit, eliteIsDiverse,
} from '../src/sim/elites';
import { compatibilityDistance } from '../src/sim/brain/species';
import { mutateGenome } from '../src/sim/brain/mutation';
import { makeInnovationTracker, randomGenome, cloneGenome } from '../src/sim/genome';
import type { Genome } from '../src/sim/genome';
import { makeRng } from '../src/core/rng';

/** Every genome in an archive of `kind` whose connections include a baked
 *  (innovation >= 100000) edge. Adapted from the tmp/round21 gate check. */
function hasBaked(w: World, kind: 'fish' | 'plant' | 'coral'): boolean {
  const bins = kind === 'fish' ? w.elites : kind === 'plant' ? [w.plantElites] : [w.coralElites];
  return bins.some((bin) => bin.some((e) =>
    e.genome.type === kind && e.genome.connections.some((c) => c.innovation >= 100_000)));
}

describe('round21 baked seed elite data', () => {
  it('is version 1 with exactly 10 entries in each of the 3 fish bins and 10 plants + 10 corals (50 total)', () => {
    expect(SEED_ELITES.version).toBe(1);
    expect(SEED_ELITES.fish).toHaveLength(3);
    for (let bin = 0; bin < 3; bin++) {
      expect(SEED_ELITES.fish[bin], `fish bin ${bin}`).toHaveLength(10);
    }
    expect(SEED_ELITES.plants).toHaveLength(10);
    expect(SEED_ELITES.corals).toHaveLength(10);
    expect(SEED_ELITES.fish.flat().length + SEED_ELITES.plants.length + SEED_ELITES.corals.length)
      .toBe(50);
  });

  it('every fish entry is a fish in its own diet bin with zero toxicity; flora types match; all speciesId 0', () => {
    for (let bin = 0; bin < 3; bin++) {
      for (const e of SEED_ELITES.fish[bin]) {
        expect(e.genome.type, `bin ${bin} entry type`).toBe('fish');
        expect(dietBin(e.genome.traits.diet), `bin ${bin} diet ${e.genome.traits.diet}`).toBe(bin);
        expect(e.genome.traits.toxicity, `bin ${bin} toxicity`).toBe(0);
        expect(e.genome.speciesId).toBe(0);
      }
    }
    for (const e of SEED_ELITES.plants) {
      expect(e.genome.type).toBe('plant');
      expect(e.genome.speciesId).toBe(0);
    }
    for (const e of SEED_ELITES.corals) {
      expect(e.genome.type).toBe('coral');
      expect(e.genome.speciesId).toBe(0);
    }
  });

  it('every connection innovation sits in the reserved baked range (>= 100000)', () => {
    const all = [...SEED_ELITES.fish.flat(), ...SEED_ELITES.plants, ...SEED_ELITES.corals];
    for (const e of all) {
      for (const c of e.genome.connections) {
        expect(c.innovation, `${e.genome.type} edge ${c.from}->${c.to}`).toBeGreaterThanOrEqual(100_000);
      }
    }
  });

  it('every baked genome compiles with createBrain', () => {
    const all = [...SEED_ELITES.fish.flat(), ...SEED_ELITES.plants, ...SEED_ELITES.corals];
    for (const e of all) {
      const brain = createBrain(cloneGenome(e.genome));
      expect(brain.nodeCount, `${e.genome.type} brain nodes`).toBeGreaterThan(0);
    }
  });

  it('every archive is pairwise more diverse than ELITE_MIN_DISTANCE', () => {
    const archives: Genome[][] = [
      ...SEED_ELITES.fish.map((bin) => bin.map((e) => e.genome)),
      SEED_ELITES.plants.map((e) => e.genome),
      SEED_ELITES.corals.map((e) => e.genome),
    ];
    for (let a = 0; a < archives.length; a++) {
      const bin = archives[a];
      for (let i = 0; i < bin.length; i++) {
        for (let j = i + 1; j < bin.length; j++) {
          expect(
            compatibilityDistance(bin[i], bin[j]),
            `archive ${a} members ${i}/${j}`,
          ).toBeGreaterThan(ELITE_MIN_DISTANCE);
        }
      }
    }
  });
});

describe('round21 baked elites feed the archives only through the existing option gates', () => {
  it('default (eliteSpawning on) fills every archive to 10 with baked innovations', () => {
    const w = new World(12345);
    expect(w.elites.map((b) => b.length)).toEqual([10, 10, 10]);
    expect(w.plantElites).toHaveLength(10);
    expect(w.coralElites).toHaveLength(10);
    expect(hasBaked(w, 'fish')).toBe(true);
    expect(hasBaked(w, 'plant')).toBe(true);
    expect(hasBaked(w, 'coral')).toBe(true);
  });

  it('eliteSpawning false leaves no baked innovations but still random-fills 10 each', () => {
    const w = new World(12345, { eliteSpawning: false });
    // the historical random prepopulation still fills the archives
    expect(w.elites.map((b) => b.length)).toEqual([10, 10, 10]);
    expect(w.plantElites).toHaveLength(10);
    expect(w.coralElites).toHaveLength(10);
    expect(hasBaked(w, 'fish')).toBe(false);
    expect(hasBaked(w, 'plant')).toBe(false);
    expect(hasBaked(w, 'coral')).toBe(false);
  });

  it('each per-type switch gates its own baked archive and leaves the others baked', () => {
    const noFish = new World(12345, { eliteFish: false });
    expect(hasBaked(noFish, 'fish')).toBe(false);
    expect(hasBaked(noFish, 'plant')).toBe(true);
    expect(hasBaked(noFish, 'coral')).toBe(true);

    const noPlants = new World(12345, { elitePlants: false });
    expect(hasBaked(noPlants, 'fish')).toBe(true);
    expect(hasBaked(noPlants, 'plant')).toBe(false);
    expect(hasBaked(noPlants, 'coral')).toBe(true);

    const noCorals = new World(12345, { eliteCorals: false });
    expect(hasBaked(noCorals, 'fish')).toBe(true);
    expect(hasBaked(noCorals, 'plant')).toBe(true);
    expect(hasBaked(noCorals, 'coral')).toBe(false);
  });
});

describe('round21 baked scores are not pinned: a full bin still replaces its worst member', () => {
  it('a higher-scoring diverse runtime candidate replaces a lower-scoring baked entry once the archive is full at ELITE_BIN_MAX', { timeout: 120_000 }, () => {
    // Start from the DEFAULT world's bin 0 (10 baked herbivore members, scores
    // 49713.6 / 26613.45 / eight 0-designed-founders), append scored diverse
    // runtime candidates until the archive is full (each is admitted by
    // eliteAdmit's append path), then admit ONE more high-scoring diverse
    // candidate: at the cap eliteAdmit must swap out the lowest-scoring
    // member — a score-0 baked founder — proving baked scores are not pinned.
    const w = new World(12345);
    const bin = w.elites[0];
    const bakedJsons = new Set(SEED_ELITES.fish[0].map((e) => JSON.stringify(e.genome.connections)));
    const bakedCount = () =>
      bin.filter((e) => bakedJsons.has(JSON.stringify(e.genome.connections))).length;
    expect(bin.length, 'the bin starts below the cap with baked members').toBe(10);
    expect(bakedCount()).toBe(10);

    // mutate-until-diverse fallback (the sim's own prepopulation pattern):
    // random genomes frequently sit inside the diversity distance of a member
    const freshDiverse = (): Genome => {
      const tracker = makeInnovationTracker();
      for (let attempt = 0; attempt < 500; attempt++) {
        const g = randomGenome('fish', makeRng(900_000 + attempt), tracker);
        for (let m = 0; m < 24 && !eliteIsDiverse(g, bin); m++) {
          mutateGenome(g, makeRng(990_000 + attempt * 24 + m), tracker);
        }
        if (eliteIsDiverse(g, bin)) return g;
      }
      throw new Error('no diverse runtime candidate within the attempt budget');
    };

    // fill 10 -> 20 with scored runtime candidates (appended under the cap)
    while (bin.length < ELITE_BIN_MAX) {
      const g = freshDiverse();
      expect(eliteAdmit(bin, g, 50_000 + bin.length)).toBe(true);
    }
    expect(bin, 'the archive reached the cap').toHaveLength(ELITE_BIN_MAX);
    expect(bakedCount(), 'all baked members survived the append phase').toBe(10);

    // the overwrite: one more diverse candidate at a score above every baked
    // score replaces the lowest-scoring member (a score-0 baked founder)
    const before = bakedCount();
    const winner = freshDiverse();
    expect(eliteAdmit(bin, winner, 1_000_000)).toBe(true);
    expect(bin, 'the cap held: replace, never grow').toHaveLength(ELITE_BIN_MAX);
    expect(bakedCount(), 'a baked entry was displaced by the higher-scoring runtime candidate')
      .toBe(before - 1);
    expect(bin.some((e) => e.score === 1_000_000), 'the winner is in the archive with its score').toBe(true);
  });
});
