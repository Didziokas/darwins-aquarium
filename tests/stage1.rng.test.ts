import { describe, expect, it } from 'vitest';
import { hash32, makeRng } from '../src/core/rng';

describe('stage1 rng: determinism', () => {
  it('same seed produces identical sequences', () => {
    const a = makeRng(123);
    const b = makeRng(123);
    const sa: number[] = [];
    const sb: number[] = [];
    for (let i = 0; i < 1000; i++) {
      sa.push(a.next());
      sb.push(b.next());
    }
    expect(sa).toEqual(sb);
  });

  it('different seeds produce different sequences', () => {
    const a = makeRng(1);
    const b = makeRng(2);
    let differ = false;
    for (let i = 0; i < 100; i++) {
      if (a.next() !== b.next()) {
        differ = true;
        break;
      }
    }
    expect(differ).toBe(true);
  });

  it('next() stays in [0,1)', () => {
    const r = makeRng(7);
    for (let i = 0; i < 5000; i++) {
      const v = r.next();
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }
  });

  it('gauss() is deterministic for the same seed', () => {
    const a = makeRng(23);
    const b = makeRng(23);
    for (let i = 0; i < 100; i++) expect(a.gauss()).toBe(b.gauss());
  });
});

describe('stage1 rng: float()', () => {
  it('stays in [min, max) and never attains max', () => {
    const r = makeRng(11);
    let maxSeen = -Infinity;
    for (let i = 0; i < 5000; i++) {
      const v = r.float(2, 5);
      expect(v).toBeGreaterThanOrEqual(2);
      expect(v).toBeLessThan(5);
      if (v > maxSeen) maxSeen = v;
    }
    expect(maxSeen).toBeLessThan(5);
    expect(maxSeen).toBeGreaterThan(4.9); // the top of the range is actually exercised
  });

  it('defaults to [0,1)', () => {
    const r = makeRng(3);
    let maxSeen = -Infinity;
    for (let i = 0; i < 5000; i++) {
      const v = r.float();
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
      if (v > maxSeen) maxSeen = v;
    }
    expect(maxSeen).toBeGreaterThan(0.9);
  });
});

describe('stage1 rng: int()', () => {
  it('is inclusive on both bounds over many draws', () => {
    const r = makeRng(13);
    const seen = new Set<number>();
    for (let i = 0; i < 4000; i++) {
      const v = r.int(0, 3);
      expect(Number.isInteger(v)).toBe(true);
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(3);
      seen.add(v);
    }
    expect([...seen].sort((a, b) => a - b)).toEqual([0, 1, 2, 3]);
  });

  it('handles negative ranges and degenerate min === max', () => {
    const r = makeRng(17);
    const seen = new Set<number>();
    for (let i = 0; i < 2000; i++) {
      const v = r.int(-2, 2);
      expect(v).toBeGreaterThanOrEqual(-2);
      expect(v).toBeLessThanOrEqual(2);
      seen.add(v);
    }
    expect(seen.size).toBe(5);
    for (let i = 0; i < 50; i++) expect(r.int(5, 5)).toBe(5);
  });
});

describe('stage1 rng: gauss()', () => {
  it('returns finite numbers across many draws', () => {
    const r = makeRng(19);
    for (let i = 0; i < 5000; i++) expect(Number.isFinite(r.gauss())).toBe(true);
    for (let i = 0; i < 1000; i++) expect(Number.isFinite(r.gauss(10, 2))).toBe(true);
  });
});

describe('stage1 rng: fork()', () => {
  it('is reproducible and independent of how much the parent has consumed', () => {
    const fresh = makeRng(9).fork(1);
    const consumed = makeRng(9);
    for (let i = 0; i < 10; i++) consumed.next();
    const child = consumed.fork(1);
    const seqA: number[] = [];
    const seqB: number[] = [];
    for (let i = 0; i < 100; i++) {
      seqA.push(fresh.next());
      seqB.push(child.next());
    }
    expect(seqA).toEqual(seqB);
  });

  it('different tags give different streams; same tag across instances matches', () => {
    const f1 = makeRng(9).fork(1);
    const f2 = makeRng(9).fork(2);
    let differ = false;
    for (let i = 0; i < 100; i++) {
      if (f1.next() !== f2.next()) {
        differ = true;
        break;
      }
    }
    expect(differ).toBe(true);
    const g1 = makeRng(31).fork(4);
    const g2 = makeRng(31).fork(4);
    for (let i = 0; i < 100; i++) expect(g1.next()).toBe(g2.next());
  });

  it('forking does not consume parent state', () => {
    const r = makeRng(5);
    const s0 = r.state();
    r.fork(1);
    r.fork(2);
    expect(r.state()).toBe(s0);
  });

  it('state() reflects consumption', () => {
    const a = makeRng(5);
    const b = makeRng(5);
    a.next();
    expect(a.state()).not.toBe(b.state());
  });
});

describe('stage1 rng: hash32()', () => {
  it('is deterministic and stays an unsigned 32-bit integer', () => {
    expect(hash32(1)).toBe(hash32(1));
    expect(hash32(1, 2, 3)).toBe(hash32(1, 2, 3));
    for (const v of [hash32(0), hash32(1), hash32(-5), hash32(1, 2), hash32(1234567, 89)]) {
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(4294967296);
      expect(Number.isInteger(v)).toBe(true);
    }
  });

  it('is sensitive to every input, including order', () => {
    expect(hash32(1)).not.toBe(hash32(2));
    expect(hash32(1, 2)).not.toBe(hash32(2, 1));
    expect(hash32(1, 2)).not.toBe(hash32(12));
    expect(hash32(0)).not.toBe(hash32(1));
  });
});
