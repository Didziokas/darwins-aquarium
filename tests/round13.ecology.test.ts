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
 * MEASURED (2026-12-14, WITH the round-21 baked-elite archives AND the
 * round-21 50/50 clone/crossover genome-less spawn — the 3 fixed seeds x
 * 3000 ticks; the shared baked hall of fame reduces between-seed divergence
 * because the genome-less starter spawns now draw from the SAME 50 baked
 * genomes on every seed) — the bands below are loose floors around that
 * truth, not exact populations:
 *   seed 20261 : fish 88, plants 148, corals 30, diet h=0.205 o=0.216 c=0.580
 *   seed 424242: fish 81, plants 140, corals 30, diet h=0.210 o=0.185 c=0.605
 *   seed 777777: fish 86, plants 202, corals 30, diet h=0.140 o=0.267 c=0.593
 * The reef still rides the 30-coral public cap in all three seeds (the P1a
 * cap, not a collapse: the maintenance floor is 6). All sampled checkpoints
 * stayed above the maintenance floors, every entity stayed finite, and the
 * diet mixes still diverge — but less than before: the maximum pairwise L1
 * distance between the three mixes is now 0.164 (seed 424242 c=0.605 vs
 * 777777 c=0.593 with h 0.210 vs 0.140) — pinned at >= 0.15, and every seed
 * must still have ALL THREE diet classes alive (each fraction > 0.05) so the
 * pin proves real diet diversity, not just one shifted mix.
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

      // distinct diet mixes: at least two seeds differ materially (measured
      // round-21 max pairwise L1 0.164 — the SHARED baked hall of fame now
      // seeds every archive identically, which pulls the genome-less starter
      // spawns toward the same diet balance and reduces between-seed
      // divergence; 424242 h=0.210 vs 777777 h=0.140 — pinned at >= 0.15,
      // alongside the per-seed all-three-classes gate above)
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
    'the PUBLIC fish-on 60k equilibrium: seed 20261 tail 172..175 plants, seed 424242 tail 133..134 plants — both under the 200 ceiling, all three diet classes persist',
    { timeout: 1_200_000 },
    () => {
      // MEASURED (2026-12-14, WITH the round-21 baked-elite archives AND the
      // round-21 50/50 clone/crossover genome-less spawn, per-tick 55k-60k
      // tail samples): seed 20261 settles at a stable 172..175-plant stand
      // (final 175, fish 55); seed 424242 settles at a stable 133..134-plant
      // stand (final 134, fish 41). Both are UNDER the user's <200 ceiling —
      // the interim bake-only stream had pushed 424242 to ~310 (near the 320
      // cap); the 50/50 clone/crossover spawn mix restored a mid-tank grazer
      // pressure and the equilibrium. Fish ride the 30 floor throughout with
      // all three diet classes alive at the end (20261 END h=0.400 o=0.091
      // c=0.509, 424242 END h=0.146 o=0.098 c=0.756); the reef finishes at
      // the 30-coral public cap in both seeds (the fish-on world rides the
      // P1a cap, as at 3k above).
      for (const [seed, lo, hi] of [[20261, 170, 199], [424242, 128, 139]] as const) {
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
