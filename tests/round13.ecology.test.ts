/**
 * Round-13 ecology soak: the TUNED world (scale-match: fish mass size^2*0.01,
 * flora pools 16*maxHeight / 2*storage*mass, worm 16 / dragonfly 400,
 * seekRange 400, no-whiff manual bites, seekPrey auto-bite gating, kill
 * rewards x0.5 on carnivore victims, kin-within-10 reward 0, defense gene,
 * lineage lists) must sustain a real ecosystem from the PUBLIC starter.
 *
 * Setup mirrors main.ts exactly: PUBLIC_CONFIG (caps 800/320/240/480/240,
 * minFish 30) with a 120 fish / 48 plants / 24 corals starter population
 * spawned through the genome-less (elite/bootstrap) paths, NORMAL background
 * metabolism (worm/dragonfly spawns on, no quiet overrides).
 *
 * MEASURED (2026-12-13, 3 fixed seeds x 3000 ticks, probes) — the bands below
 * are loose floors around that truth, not exact populations:
 *   seed 20261 : fish 193->91, plants 201->214, corals 41->74,
 *                diet mix (h 0.32 / o 0.066 / c 0.615)
 *   seed 424242: fish 223->127, plants 92->60, corals 40->49,
 *                diet mix (h 0.22 / o 0.079 / c 0.70)
 *   seed 777777: fish 154->64, plants 80->72, corals 40->62,
 *                diet mix (h 0.19 / o 0.297 / c 0.52)
 * All sampled checkpoints stayed far above the maintenance floors (fish
 * minimum 64 > 30, plants minimum 60 >= 18, corals minimum 35 >= 6), every
 * entity stayed finite, and the diet mixes diverge: the maximum pairwise L1
 * distance between the three mixes is 0.46 (the seed 777777 omnivore share
 * 0.30 vs 0.066/0.079 elsewhere) — pinned loosely at >= 0.2.
 */
import { describe, expect, it } from 'vitest';
import { PUBLIC_CONFIG, WORLD_H, WORLD_W } from '../src/core/config';
import { World } from '../src/sim/world';

const SEEDS = [20261, 424242, 777777] as const;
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

describe('round13 ecology: the tuned public starter sustains 3 seeds x 3000 ticks', () => {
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
            // loose checkpoints (measured minimum fish 64): the population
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

      // distinct diet mixes: at least two seeds differ materially (measured
      // max pairwise L1 0.46 — the herbivore/carnivore balance shifts and
      // seed 777777 grows a large omnivore share; pinned loosely at 0.2)
      let maxPair = 0;
      for (let i = 0; i < mixes.length; i++) {
        for (let j = i + 1; j < mixes.length; j++) {
          maxPair = Math.max(maxPair, mixDistance(mixes[i], mixes[j]));
        }
      }
      expect(maxPair, 'the diet mixes diverge across seeds (L1 >= 0.2)').toBeGreaterThanOrEqual(0.2);
    },
  );
});
