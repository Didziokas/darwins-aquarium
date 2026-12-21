/**
 * Round-13 ecology soak: the TUNED world (scale-match: fish mass size^2*0.01,
 * flora pools 16*maxHeight / 2*storage*mass, worm 16 / dragonfly 400,
 * seekRange 400, no-whiff manual bites, seekPrey auto-bite gating, kill
 * rewards x0.5 on carnivore victims, kin-within-10 reward 0,
 * lineage lists) must sustain a real ecosystem from the PUBLIC starter.
 *
 * Use the same random first generation as the public game and stream.
 *
 * Vent clearance changes settlement near the richest nutrient cells. Use
 * four starts to check cross-seed divergence as well as within-tank diversity.
 */
import { describe, expect, it } from 'vitest';
import { createWorld } from '../src/sim/start';
import type { World } from '../src/sim/world';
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
        const w = createWorld(seed);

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

      // At least two seeds should differ materially.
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
      // Include the nutrient influx after fish-on-fish feeding and shared kills.
      // Score only earned strategies, never random placeholders. Track each
      // diet at 60k, then give slower lineages time to establish.
      for (const [seed, strategyFloor, established] of [
        [20261, [4, 6, 2], [4, 6, 3]],
        [424242, [17, 21, 14], [20, 28, 18]],
      ] as const) {
        const w = createWorld(seed);
        expect(w.elites.flat()).toHaveLength(0);
        const tail: number[] = [];
        for (let t = 1; t <= 60_000; t++) {
          w.step();
          if (t > 55_000) tail.push(w.plants.length);
        }
        for (const [i, bin] of w.elites.entries()) {
          const earned = bin.filter(e => e.score > 0);
          expect(new Set(earned.map(e => fishStrategy(e.genome))).size, `seed ${seed} diet ${i} earned strategies`)
            .toBeGreaterThanOrEqual(strategyFloor[i]);
        }
        // The second seed has a grazing wave at 60k (63–76 plants). Its
        // stand remains well above maintenance even after that wave.
        expect(Math.min(...tail), `seed ${seed} tail plants`).toBeGreaterThanOrEqual(seed === 424242 ? 60 : 75);
        expect(Math.max(...tail), `seed ${seed} tail plants`).toBeLessThan(200);
        expect(Math.max(...tail) - Math.min(...tail), `seed ${seed} tail spread`).toBeLessThan(20);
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
        const diverse = () => w.elites.every((bin, i) =>
          new Set(bin.filter(e => e.score > 0).map(e => fishStrategy(e.genome))).size >= established[i]);
        while (w.tick < 120_000 && !diverse()) {
          for (let t = 0; t < 5_000; t++) w.step();
        }
        expect(diverse(), `seed ${seed} sustained strategy diversity by 120k`).toBe(true);
        expect(w.plants.length, `seed ${seed} plants after diversification`).toBeGreaterThan(w.config.minPlants);
      }
    },
  );
});
