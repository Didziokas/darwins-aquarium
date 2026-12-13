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
 * MEASURED (2026-12-13, round-20 P1 final source — plantUptake 0.2,
 * excretionFrac 0.35, maxCorals 30, decay leaks at the food's own position —
 * 3 fixed seeds x 3000 ticks) — the bands below are loose floors around that
 * truth, not exact populations:
 *   seed 20261 : fish 69, plants 148, corals 30, diet h=0.319 o=0.159 c=0.522
 *   seed 424242: fish 68, plants 121, corals 30, diet h=0.176 o=0.309 c=0.515
 *   seed 777777: fish 48, plants 149, corals 30, diet h=0.188 o=0.250 c=0.563
 * The reef now rides the 30-coral public cap in all three seeds (the P1a cap,
 * not a collapse: the maintenance floor is 6). All sampled checkpoints stayed
 * above the maintenance floors, every entity stayed finite, and the diet
 * mixes diverge: the maximum pairwise L1 distance between the three mixes is
 * 0.300 (the seed 20261 carnivore share 0.522 vs 0.563 elsewhere) — pinned
 * loosely at >= 0.2.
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
      // round-20 P1-final max pairwise L1 0.300 — the herbivore/carnivore
      // balance shifts across seeds (20261 c=0.522 vs 777777 c=0.563); pinned
      // loosely at 0.2)
      let maxPair = 0;
      for (let i = 0; i < mixes.length; i++) {
        for (let j = i + 1; j < mixes.length; j++) {
          maxPair = Math.max(maxPair, mixDistance(mixes[i], mixes[j]));
        }
      }
      expect(maxPair, 'the diet mixes diverge across seeds (L1 >= 0.2)').toBeGreaterThanOrEqual(0.2);
    },
  );

  it(
    'the PUBLIC fish-on 60k equilibrium: seed 20261 tail 193..198 plants (one 209 transient at 50k), seed 424242 tail 78..81, all three diet classes persist',
    { timeout: 1_200_000 },
    () => {
      // MEASURED (2026-12-13, round-20 P1 final source, per-tick tail
      // samples): seed 20261 settles 209 / 197 / 193 at the 50k / 55k / 60k
      // checkpoints with a per-tick 55k-60k tail of 193..198 (the 209 at 50k
      // is a single decaying transient, documented, NOT the equilibrium);
      // seed 424242 holds 78..81 (final 78). Fish ride the 30 floor
      // throughout (30..35) with all three diet classes alive at the end
      // (20261 END h4/o3/c28, 424242 END h5/o12/c14), corals pinned at the
      // 30-coral public cap in every checkpoint. Upper bound 199 enforces the
      // user's "below 200" ceiling; the measured max is 198.
      for (const [seed, lo, hi] of [[20261, 185, 199], [424242, 70, 90]] as const) {
        const w = new World(seed, { ...PUBLIC_CONFIG });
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
        expect(Math.min(...tail), `seed ${seed} tail plants`).toBeGreaterThanOrEqual(lo);
        expect(Math.max(...tail), `seed ${seed} tail plants`).toBeLessThanOrEqual(hi);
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
