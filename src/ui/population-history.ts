/**
 * Tick-sampled population history for the fast-forward graph: ring buffers of
 * total fish plus the three diet classes, sampled every SAMPLE_EVERY simulated
 * ticks. Pure and DOM-free; the fast-forward overlay and the main loop both
 * read it. Sampling is keyed to the simulated tick — not wall time — so a
 * 100x+ run still gets one sample per simulated second instead of one per
 * real second (the wall-clock 1 Hz sparkline throttle would under-sample FF
 * runs by orders of magnitude).
 */
import type { WorldStats } from '../core/types';

export const SAMPLE_EVERY = 60; // ticks between samples (1 simulated second)
export const MAX_SAMPLES = 1800; // ring length: 1800 samples = 30 simulated minutes

/** One series ring: newest sample one behind `head`, oldest at `head - len`. */
interface Ring {
  buf: Float32Array;
  len: number;
  head: number;
}

function makeRing(): Ring {
  return { buf: new Float32Array(MAX_SAMPLES), len: 0, head: 0 };
}

function push(r: Ring, v: number): void {
  r.buf[r.head] = v;
  r.head = (r.head + 1) % MAX_SAMPLES;
  if (r.len < MAX_SAMPLES) r.len++;
}

/** i = 0 is the oldest retained sample. */
function at(r: Ring, i: number): number {
  const start = (r.head - r.len + MAX_SAMPLES) % MAX_SAMPLES;
  return r.buf[(start + i) % MAX_SAMPLES];
}

export interface PopulationHistory {
  /** Append a sample, at most one per SAMPLE_EVERY ticks (later calls within
   *  the window are ignored, so callers can offer every step cheaply). */
  record(stats: WorldStats): void;
  /** Drop history (reseed / load). Fast-forward entry keeps it on purpose. */
  reset(): void;
  /** Samples currently retained (0 until the first eligible record). */
  count(): number;
  totalAt(i: number): number;
  herbivoreAt(i: number): number;
  omnivoreAt(i: number): number;
  carnivoreAt(i: number): number;
}

export function createPopulationHistory(): PopulationHistory {
  const total = makeRing();
  const herb = makeRing();
  const omni = makeRing();
  const carn = makeRing();
  // -SAMPLE_EVERY (not -1) so the very first offered sample (tick 0) records.
  let lastTick = -SAMPLE_EVERY;

  return {
    record(stats: WorldStats): void {
      if (stats.tick - lastTick < SAMPLE_EVERY) return;
      push(total, stats.fish);
      push(herb, stats.fishHerbivore);
      push(omni, stats.fishOmnivore);
      push(carn, stats.fishCarnivore);
      lastTick = stats.tick;
    },
    reset(): void {
      total.len = 0; total.head = 0;
      herb.len = 0; herb.head = 0;
      omni.len = 0; omni.head = 0;
      carn.len = 0; carn.head = 0;
      lastTick = -SAMPLE_EVERY;
    },
    count(): number {
      return total.len;
    },
    totalAt(i: number): number { return at(total, i); },
    herbivoreAt(i: number): number { return at(herb, i); },
    omnivoreAt(i: number): number { return at(omni, i); },
    carnivoreAt(i: number): number { return at(carn, i); },
  };
}
