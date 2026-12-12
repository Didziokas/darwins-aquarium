import { describe, expect, it } from 'vitest';
import { DT, TICK_HZ, WORLD_H, WORLD_W } from '../src/core/config';

describe('toolchain', () => {
  it('runs vitest against the source tree', () => {
    expect(WORLD_W).toBe(2560);
    expect(WORLD_H).toBe(1440);
    expect(TICK_HZ * DT).toBeCloseTo(1, 12);
  });
});
