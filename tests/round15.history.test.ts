/**
 * Round-15 population history: tick-keyed ring buffers for the fast-forward
 * graph. One sample per 60 simulated ticks, oldest dropped after MAX_SAMPLES.
 */
import { describe, expect, it } from 'vitest';
import { MAX_SAMPLES, SAMPLE_EVERY, createPopulationHistory } from '../src/ui/population-history';
import type { WorldStats } from '../src/core/types';

function stats(tick: number, fish: number, h: number, o: number, c: number): WorldStats {
  return {
    tick, fish, plants: 0, corals: 0, foods: 0, corpses: 0,
    births: 0, deaths: 0, totalFishEnergy: 0,
    fishHerbivore: h, fishOmnivore: o, fishCarnivore: c,
  };
}

describe('round15 population history', () => {
  it('samples at most once per SAMPLE_EVERY ticks and keeps the series aligned', () => {
    const hist = createPopulationHistory();
    hist.record(stats(0, 10, 4, 3, 3));
    hist.record(stats(30, 20, 8, 6, 6)); // ignored: inside the window
    hist.record(stats(60, 30, 12, 9, 9));
    hist.record(stats(90, 40, 16, 12, 12)); // ignored
    hist.record(stats(120, 50, 20, 15, 15));
    expect(hist.count()).toBe(3);
    expect([hist.totalAt(0), hist.totalAt(1), hist.totalAt(2)]).toEqual([10, 30, 50]);
    expect([hist.herbivoreAt(0), hist.herbivoreAt(1), hist.herbivoreAt(2)]).toEqual([4, 12, 20]);
    expect([hist.omnivoreAt(0), hist.omnivoreAt(1), hist.omnivoreAt(2)]).toEqual([3, 9, 15]);
    expect([hist.carnivoreAt(0), hist.carnivoreAt(1), hist.carnivoreAt(2)]).toEqual([3, 9, 15]);
  });

  it('wraps the ring at MAX_SAMPLES and keeps the newest window', () => {
    const hist = createPopulationHistory();
    for (let i = 0; i <= MAX_SAMPLES; i++) {
      hist.record(stats(i * SAMPLE_EVERY, i, 0, 0, 0));
    }
    expect(hist.count()).toBe(MAX_SAMPLES);
    expect(hist.totalAt(0)).toBe(1); // sample 0 was dropped by the MAX+1 st
    expect(hist.totalAt(MAX_SAMPLES - 1)).toBe(MAX_SAMPLES);
  });

  it('reset clears all series and allows the next tick-0 sample again', () => {
    const hist = createPopulationHistory();
    hist.record(stats(0, 5, 1, 2, 2));
    hist.record(stats(60, 6, 1, 2, 3));
    hist.reset();
    expect(hist.count()).toBe(0);
    hist.record(stats(0, 7, 2, 2, 3));
    expect(hist.count()).toBe(1);
    expect(hist.totalAt(0)).toBe(7);
    expect(hist.carnivoreAt(0)).toBe(3);
  });
});
