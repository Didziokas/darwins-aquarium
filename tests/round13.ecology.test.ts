/**
 * Round-13 ecology soak: the TUNED world (scale-match: fish mass size^2*0.01,
 * flora pools 16*maxHeight / 2*storage*mass, worm 16 / dragonfly 400,
 * seekRange 400, no-whiff manual bites, seekPrey auto-bite gating, kill
 * rewards x0.5 on carnivore victims, kin-within-10 reward 0, defense gene,
 * lineage lists) must sustain a real ecosystem from the PUBLIC starter.
 *
 * Setup mirrors main.ts exactly: PUBLIC_CONFIG (caps 800/320/30/480/240 —
 * round-20 P1a drops the public coral cap to 30, minFish 30) with a
 * 120 fish / 48 plants / 24 corals starter population spawned through the
 * genome-less (elite/bootstrap) paths, NORMAL background metabolism
 * (worm/dragonfly spawns on, no quiet overrides).
 *
 * Vent clearance changes settlement near the richest nutrient cells. Use
 * four starts to check cross-seed divergence as well as within-tank diversity.
 */
import { describe, expect, it } from 'vitest';
import { PUBLIC_CONFIG, WORLD_H, WORLD_W } from '../src/core/config';
import { World } from '../src/sim/world';
import { fishStrategy } from '../src/sim/elites';

const SEEDS = [20261, 424242, 777777, 12345] as const;
const TICKS = 3000;
const SAMPLE_EVERY = 500;

/** Diet-band mix of the live fish (herbivore / omnivore / carnivore fractions),
 *  using the source's own band edges (0.33 / 0.67, strict gates). */
function dietMix(w: World): [number, number, number] {
  let herb = 0;
  let omni = 0;
  let carn = 0;
  for (const f of w.fish) {
    const d = f.genome.traits.diet;
    if (d <= 0.33) herb++;
    else if (d <= 0.67) omni++;
    else carn++;
  }
  const n = w.fish.length || 1;
  return [herb / n, omni / n, carn / n];
}

/** L1 distance between two mixes. */
function mixDistance(a: [number, number, number], b: [number, number, number]): number {
  return Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]);
}

/** Every live entity must be finite with non-negative energy. */
function assertFinite(e: { id: number; x: number; y: number; energy: number }, label: string): void {
  expect(Number.isFinite(e.x), `${label} ${e.id} x`).toBe(true);
  expect(Number.isFinite(e.y), `${label} ${e.id} y`).toBe(true);
  expect(Number.isFinite(e.energy), `${label} ${e.id} energy`).toBe(true);
  expect(e.energy, `${label} ${e.id} energy >= 0`).toBeGreaterThanOrEqual(0);
}

describe('round13 ecology: the tuned public starter sustains 4 seeds x 3000 ticks', () => {
  it(
    'fish stay above the floor at every checkpoint, flora stay above their floors, state stays finite, and diet mixes diverge',
    { timeout: 900_000 },
    () => {
      const finals: Array<{ seed: number; fish: number; plants: number; corals: number; mix: [number, number, number] }> = [];
      const mixes: [number, number, number][] = [];
      for (const seed of SEEDS) {
        const w = new World(seed, { ...PUBLIC_CONFIG });
        // the main.ts starter: 120/48/24 through the genome-less spawn paths
        for (let i = 0; i < 120; i++) {
          w.spawnFish(w.rng.float(40, WORLD_W - 40), w.rng.float(40, WORLD_H - 60));
        }
        for (let i = 0; i < 48; i++) w.spawnPlant(w.rng.float(20, WORLD_W - 20), WORLD_H);
        for (let i = 0; i < 24; i++) w.spawnCoral(w.rng.float(20, WORLD_W - 20), WORLD_H);

        for (let t = 1; t <= TICKS; t++) {
          w.step();
          if (t % SAMPLE_EVERY === 0) {
            // loose checkpoints (round-20 P1-final finals 48..69 fish): the population
            // sits ABOVE the maintenance floor, never merely at it
            expect(w.fish.length, `seed ${seed} fish at t=${t}`).toBeGreaterThan(30);
            expect(w.plants.length, `seed ${seed} plants at t=${t}`).toBeGreaterThanOrEqual(18);
            expect(w.corals.length, `seed ${seed} corals at t=${t}`).toBeGreaterThanOrEqual(6);
          }
        }
        // finite state everywhere at the end of the soak
        for (const f of w.fish) assertFinite(f, `seed ${seed} fish`);
        for (const p of w.plants) assertFinite(p, `seed ${seed} plant`);
        for (const c of w.corals) assertFinite(c, `seed ${seed} coral`);
        for (const fd of w.foods) assertFinite(fd, `seed ${seed} food`);
        for (const c of w.corpses) assertFinite(c, `seed ${seed} corpse`);
        for (const s of w.seeds) assertFinite(s, `seed ${seed} seed`);
        for (const v of w.ambient.values) expect(Number.isFinite(v), `seed ${seed} ambient`).toBe(true);
        for (const v of w.ground.values) expect(Number.isFinite(v), `seed ${seed} ground`).toBe(true);

        const m = dietMix(w);
        // every seed must end with real diet diversity: all three classes
        // alive with a material share (> 0.05), not merely divergent mixes
        expect(m[0], `seed ${seed} herbivore share`).toBeGreaterThan(0.05);
        expect(m[1], `seed ${seed} omnivore share`).toBeGreaterThan(0.05);
        expect(m[2], `seed ${seed} carnivore share`).toBeGreaterThan(0.05);
        mixes.push(m);
        finals.push({
          seed,
          fish: w.fish.length,
          plants: w.plants.length,
          corals: w.corals.length,
          mix: m,
        });
      }

      // eslint-disable-next-line no-console
      console.log(
        '[round13 ecology] '
        + finals.map((f) => `seed ${f.seed}: fish ${f.fish} / plants ${f.plants} / corals ${f.corals}, `
          + `diet h=${f.mix[0].toFixed(3)} o=${f.mix[1].toFixed(3)} c=${f.mix[2].toFixed(3)}`).join(' | '),
      );

      // At least two seeds should differ materially despite shared elite archives.
      let maxPair = 0;
      for (let i = 0; i < mixes.length; i++) {
        for (let j = i + 1; j < mixes.length; j++) {
          maxPair = Math.max(maxPair, mixDistance(mixes[i], mixes[j]));
        }
      }
      expect(maxPair, 'the diet mixes diverge across seeds (L1 >= 0.15)').toBeGreaterThanOrEqual(0.15);
    },
  );

  it(
    'public fish-on 60k equilibrium: plants stay under 200, vent openings remain clear and all diets persist',
    { timeout: 1_200_000 },
    () => {
      // With strategy-aware selection the measured tails are 128..130 and
      // 112..113. Check that the stand and distinct strategies both persist.
      for (const seed of [20261, 424242]) {
        const w = new World(seed, { ...PUBLIC_CONFIG });
        const founders = new Set(w.elites.flat().map(e => e.genome));
        const initial = w.elites.map(bin => new Set(bin.map(e => fishStrategy(e.genome))));
        for (let i = 0; i < 120; i++) {
          w.spawnFish(w.rng.float(40, WORLD_W - 40), w.rng.float(40, 400));
        }
        for (let i = 0; i < 48; i++) w.spawnPlant(w.rng.float(20, WORLD_W - 20), WORLD_H);
        for (let i = 0; i < 24; i++) w.spawnCoral(w.rng.float(20, WORLD_W - 20), WORLD_H);
        const tail: number[] = [];
        for (let t = 1; t <= 60_000; t++) {
          w.step();
          if (t > 55_000) tail.push(w.plants.length);
        }
        for (const [i, bin] of w.elites.entries()) {
          const retained = new Set(bin.map(e => fishStrategy(e.genome)));
          for (const strategy of initial[i]) expect(retained.has(strategy)).toBe(true);
          expect(bin.some(e => !founders.has(e.genome)), `seed ${seed} diet ${i} admitted a successor`).toBe(true);
        }
        expect(Math.min(...tail), `seed ${seed} tail plants`).toBeGreaterThanOrEqual(110);
        expect(Math.max(...tail), `seed ${seed} tail plants`).toBeLessThanOrEqual(135);
        for (const e of [...w.plants, ...w.corals]) expect(w.ventAtAnchor(e.x)).toBe(false);
        expect(w.fish.length, `seed ${seed} fish above the floor`).toBeGreaterThan(30);
        const mix = dietMix(w);
        expect(mix[0], `seed ${seed} herbivores persist`).toBeGreaterThan(0);
        expect(mix[1], `seed ${seed} omnivores persist`).toBeGreaterThan(0);
        expect(mix[2], `seed ${seed} carnivores persist`).toBeGreaterThan(0);
        expect(w.corals.length, `seed ${seed} reef rides the 30 cap`).toBe(30);
        // eslint-disable-next-line no-console
        console.log(`[round13 fish-on 60k] seed ${seed}: tail plants `
          + `${Math.min(...tail)}..${Math.max(...tail)}, fish ${w.fish.length}, `
          + `diet h=${mix[0].toFixed(3)} o=${mix[1].toFixed(3)} c=${mix[2].toFixed(3)}`);
      }
    },
  );
});
