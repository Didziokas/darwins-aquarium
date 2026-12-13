/**
 * Stage 3 sprite pipeline contract tests (deterministic, node environment).
 *
 * Pins the sprite-generator contract from tmp/briefs/INTERFACES.md (Stage 3)
 * and tmp/research/pixel-art-research.md:
 * - one solid 4-connected component, no enclosed transparent pockets,
 * - family-only colors (transparent 0 allowed),
 * - outline color on the silhouette boundary,
 * - fish eye (black 181425 pupil adjacent to a white ffffff highlight at the
 *   fishEyeAnchor head position) and >= 6 tail-accent pixels,
 * - byte-identical determinism per genome/frame, frame counts 4/3/3 with
 *   stable silhouette (adjacent frames differ by < 25% occupancy),
 * - spriteKey stability/uniqueness,
 * - scripts/png.ts chunk layout and inflated scanline geometry.
 */
import { describe, expect, it } from 'vitest';
import { inflateSync } from 'node:zlib';
import {
  coralSprite, fishEyeAnchor, fishSprite, plantSprite, spriteKey,
} from '../src/render/sprite-gen';
import type { Sprite } from '../src/render/sprite-gen';
import {
  EYE_HIGHLIGHT, EYE_PUPIL, EYE_SCLERA,
  coralFamily, fishFamily, plantFamily, patternAccent,
} from '../src/render/palette';
import type { Rgba } from '../src/render/palette';
import { makeInnovationTracker, randomGenome } from '../src/sim/genome';
import type { Genome } from '../src/sim/genome';
import { makeRng } from '../src/core/rng';
import type { CreatureKind } from '../src/core/types';
import { encodePng } from '../scripts/png';

const KINDS: readonly CreatureKind[] = ['fish', 'plant', 'coral'];
const framesOf = (kind: CreatureKind): number => (kind === 'fish' ? 4 : 3);

/** Quantized runtime sizes the caller would pass for plants/corals. */
const plantHeight = (g: Genome): number => 24 + Math.round(g.traits.size * 40);
const coralSize = (g: Genome): number => 10 + Math.round(g.traits.size * 18);

function spriteFor(kind: CreatureKind, g: Genome, frame: number): Sprite {
  if (kind === 'fish') return fishSprite(g, frame);
  if (kind === 'plant') return plantSprite(g, frame, plantHeight(g));
  return coralSprite(g, frame, coralSize(g));
}

/** 30 reproducible genomes per kind: independent rng + innovation tracker each. */
function sampleGenomes(kind: CreatureKind, count: number, firstSeed: number): Genome[] {
  const master = makeRng(firstSeed);
  const out: Genome[] = [];
  for (let i = 0; i < count; i++) {
    out.push(randomGenome(kind, makeRng(master.int(1, 0x7fffffff)), makeInnovationTracker()));
  }
  return out;
}

function alphaAt(s: Sprite, x: number, y: number): number {
  return s.data[(y * s.w + x) * 4 + 3];
}

function pixelAt(s: Sprite, x: number, y: number): Rgba {
  const i = (y * s.w + x) * 4;
  return [s.data[i], s.data[i + 1], s.data[i + 2], s.data[i + 3]];
}

function sameColor(a: Rgba, b: Rgba): boolean {
  return a[0] === b[0] && a[1] === b[1] && a[2] === b[2] && a[3] === b[3];
}

/** Number of 4-connected components among alpha>0 pixels. */
function componentCount(s: Sprite): number {
  const { w, h } = s;
  const solid = new Uint8Array(w * h);
  let total = 0;
  for (let i = 0; i < w * h; i++) {
    if (s.data[i * 4 + 3] !== 0) { solid[i] = 1; total++; }
  }
  if (total === 0) return 0;
  const seen = new Uint8Array(w * h);
  const stack: number[] = [];
  let comps = 0;
  for (let start = 0; start < w * h; start++) {
    if (!solid[start] || seen[start]) continue;
    comps++;
    seen[start] = 1;
    stack.push(start);
    while (stack.length > 0) {
      const p = stack.pop() as number;
      const x = p % w;
      const y = (p - x) / w;
      for (const [nx, ny] of [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]] as const) {
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const n = ny * w + nx;
        if (solid[n] && !seen[n]) { seen[n] = 1; stack.push(n); }
      }
    }
  }
  return comps;
}

/** True when some transparent pixel cannot 4-reach the raster border. */
function hasEnclosedTransparentHole(s: Sprite): boolean {
  const { w, h } = s;
  const reach = new Uint8Array(w * h);
  const stack: number[] = [];
  const push = (x: number, y: number): void => {
    if (x < 0 || y < 0 || x >= w || y >= h) return;
    const i = y * w + x;
    if (reach[i] || s.data[i * 4 + 3] !== 0) return;
    reach[i] = 1;
    stack.push(i);
  };
  for (let x = 0; x < w; x++) { push(x, 0); push(x, h - 1); }
  for (let y = 0; y < h; y++) { push(0, y); push(w - 1, y); }
  while (stack.length > 0) {
    const p = stack.pop() as number;
    const x = p % w;
    const y = (p - x) / w;
    push(x - 1, y); push(x + 1, y); push(x, y - 1); push(x, y + 1);
  }
  for (let i = 0; i < w * h; i++) {
    if (s.data[i * 4 + 3] === 0 && !reach[i]) return true;
  }
  return false;
}

/** Solid pixels (alpha != 0) as an index set, for occupancy comparison. */
function occupancy(s: Sprite): Set<number> {
  const set = new Set<number>();
  for (let i = 0; i < s.w * s.h; i++) if (s.data[i * 4 + 3] !== 0) set.add(i);
  return set;
}

/** Boundary pixels = solid with a transparent or out-of-raster 4-neighbor. */
function isBoundaryPixel(s: Sprite, x: number, y: number): boolean {
  const solid = (nx: number, ny: number): boolean =>
    nx >= 0 && ny >= 0 && nx < s.w && ny < s.h && alphaAt(s, nx, ny) !== 0;
  return alphaAt(s, x, y) !== 0
    && !(solid(x - 1, y) && solid(x + 1, y) && solid(x, y - 1) && solid(x, y + 1));
}

function countBoundaryPixelsOfColor(s: Sprite, color: Rgba): number {
  let count = 0;
  for (let y = 0; y < s.h; y++) {
    for (let x = 0; x < s.w; x++) {
      if (alphaAt(s, x, y) === 0) continue;
      if (!isBoundaryPixel(s, x, y)) continue;
      if (sameColor(pixelAt(s, x, y), color)) count++;
    }
  }
  return count;
}

function familyColors(kind: CreatureKind, g: Genome): Rgba[] {
  // The pattern accent is selected by patternHue independently of the body
  // hue family, so a sprite may legitimately contain two family palettes
  // (body family + patternAccent) at once.
  const pat = patternAccent(g.appearance.patternHue);
  if (kind === 'fish') {
    const f = fishFamily(g.appearance.hue);
    return [f.outline, f.shadow, f.base, f.belly, f.accent, EYE_PUPIL, EYE_HIGHLIGHT, EYE_SCLERA, pat];
  }
  if (kind === 'plant') {
    const f = plantFamily(g.appearance.hue);
    // highlight is the mid-leaf pixel tone: a8ca58 on the green families, the
    // family's own light tone on red/gold — a legal palette entry alongside
    // the pattern accent
    return [f.outline, f.stem, f.leaf, f.leafLight, f.highlight, f.accent, pat];
  }
  const f = coralFamily(g.appearance.hue);
  return [f.outline, f.base, f.light, f.tip, pat];
}

function byteEqual(a: Sprite, b: Sprite): boolean {
  if (a.w !== b.w || a.h !== b.h) return false;
  for (let i = 0; i < a.data.length; i++) {
    if (a.data[i] !== b.data[i]) return false;
  }
  return true;
}

// ---------------------------------------------------------------------------

describe('stage3 sprites: structural contract (30 random genomes per kind)', () => {
  const FISH = sampleGenomes('fish', 30, 0x51D3);
  const PLANTS = sampleGenomes('plant', 30, 0x9E27);
  const CORALS = sampleGenomes('coral', 30, 0x2C0A1);
  const all: ReadonlyArray<readonly [CreatureKind, Genome[]]> = [
    ['fish', FISH], ['plant', PLANTS], ['coral', CORALS],
  ];

  function forEachSprite(
    kind: CreatureKind,
    genomes: readonly Genome[],
    fn: (g: Genome, s: Sprite, frame: number, idx: number) => void,
  ): void {
    genomes.forEach((g, idx) => {
      for (let f = 0; f < framesOf(kind); f++) fn(g, spriteFor(kind, g, f), f, idx);
    });
  }

  it('produces non-empty RGBA sprites of full w*h*4 buffers with binary alpha', () => {
    for (const [kind, genomes] of all) {
      forEachSprite(kind, genomes, (_g, s, f, idx) => {
        const label = `${kind} #${idx} frame ${f}`;
        expect(s.w, `${label}: width`).toBeGreaterThan(0);
        expect(s.h, `${label}: height`).toBeGreaterThan(0);
        expect(s.data.length, `${label}: buffer size`).toBe(s.w * s.h * 4);
        let solid = 0;
        let partial = 0;
        for (let i = 0; i < s.w * s.h; i++) {
          const a = s.data[i * 4 + 3];
          if (a !== 0 && a !== 255) partial++; // no partial coverage
          if (a !== 0) solid++;
        }
        expect(partial, `${label}: pixels with non-binary alpha`).toBe(0);
        expect(solid, `${label}: has visible pixels`).toBeGreaterThan(0);
      });
    }
  }, 60000);

  it('is exactly one 4-connected component with no enclosed transparent hole', () => {
    for (const [kind, genomes] of all) {
      forEachSprite(kind, genomes, (_g, s, f, idx) => {
        const label = `${kind} #${idx} frame ${f}`;
        expect(componentCount(s), `${label}: connected components`).toBe(1);
        expect(hasEnclosedTransparentHole(s), `${label}: enclosed transparent pocket`).toBe(false);
      });
    }
  });

  it('uses only the sprite palette family colors (plus transparent)', () => {
    for (const [kind, genomes] of all) {
      forEachSprite(kind, genomes, (g, s, f, idx) => {
        const allowed = familyColors(kind, g);
        const seen = new Map<string, number>();
        for (let i = 0; i < s.w * s.h; i++) {
          if (s.data[i * 4 + 3] === 0) continue;
          const p = pixelAt(s, i % s.w, Math.floor(i / s.w));
          const key = p.join(',');
          seen.set(key, (seen.get(key) ?? 0) + 1);
        }
        for (const [key, n] of seen) {
          const rgba = key.split(',').map(Number) as unknown as Rgba;
          expect(
            allowed.some((c) => sameColor(c, rgba)),
            `${kind} #${idx} frame ${f}: off-family color rgba(${key}) x${n}`,
          ).toBe(true);
        }
      });
    }
  });

  it('shows the family outline color on silhouette boundary pixels', () => {
    for (const [kind, genomes] of all) {
      forEachSprite(kind, genomes, (g, s, f, idx) => {
        const outline = familyColors(kind, g)[0];
        const n = countBoundaryPixelsOfColor(s, outline);
        expect(
          n,
          `${kind} #${idx} frame ${f}: outline-colored boundary pixels`,
        ).toBeGreaterThanOrEqual(3);
      });
    }
  });

  it('fish eye: black 181425 pupil within 1 px of a white ffffff pixel at the fishEyeAnchor head position', () => {
    FISH.forEach((g, idx) => {
      const s = fishSprite(g, 0);
      const anchor = fishEyeAnchor(g);
      expect(anchor.x, `fish #${idx}: anchor in bounds x`).toBeGreaterThanOrEqual(0);
      expect(anchor.x, `fish #${idx}: anchor in bounds x`).toBeLessThan(s.w);
      expect(anchor.y, `fish #${idx}: anchor in bounds y`).toBeGreaterThanOrEqual(0);
      expect(anchor.y, `fish #${idx}: anchor in bounds y`).toBeLessThan(s.h);
      const window: Array<{ x: number; y: number; c: Rgba }> = [];
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const x = anchor.x + dx;
          const y = anchor.y + dy;
          if (x < 0 || y < 0 || x >= s.w || y >= s.h) continue;
          window.push({ x, y, c: pixelAt(s, x, y) });
        }
      }
      const pupils = window.filter((p) => sameColor(p.c, EYE_PUPIL));
      const whites = window.filter((p) => sameColor(p.c, EYE_HIGHLIGHT));
      expect(pupils.length, `fish #${idx}: pupil black near anchor`).toBeGreaterThan(0);
      expect(whites.length, `fish #${idx}: white highlight near anchor`).toBeGreaterThan(0);
      const minDist = Math.min(
        ...pupils.map((p) => Math.min(...whites.map((w) => Math.max(Math.abs(p.x - w.x), Math.abs(p.y - w.y))))),
      );
      expect(minDist, `fish #${idx}: pupil adjacent to highlight`).toBeLessThanOrEqual(1);
    });
  });

  it('fish tail: at least 6 accent pixels', () => {
    FISH.forEach((g, idx) => {
      const accent = fishFamily(g.appearance.hue).accent;
      const s = fishSprite(g, 0);
      let count = 0;
      for (let x = 0; x < s.w; x++) {
        for (let y = 0; y < s.h; y++) {
          if (sameColor(pixelAt(s, x, y), accent)) count++;
        }
      }
      expect(count, `fish #${idx}: accent (fins/tail) pixel count`).toBeGreaterThanOrEqual(6);
    });
  });
});

describe('stage3 sprites: determinism', () => {
  it('same genome renders byte-identical sprites for every frame', () => {
    for (const kind of KINDS) {
      const genomes = sampleGenomes(kind, 3, 0xBEEF);
      for (let i = 0; i < genomes.length; i++) {
        for (let f = 0; f < framesOf(kind); f++) {
          const a = spriteFor(kind, genomes[i], f);
          const b = spriteFor(kind, genomes[i], f);
          expect(
            byteEqual(a, b),
            `${kind} #${i} frame ${f}: rebuild must be byte-identical`,
          ).toBe(true);
        }
      }
    }
  });

  it('different genomes produce different sprites across pairs', () => {
    const fish = sampleGenomes('fish', 12, 0xD1FF);
    for (let p = 0; p < 6; p++) {
      const a = fishSprite(fish[2 * p], 0);
      const b = fishSprite(fish[2 * p + 1], 0);
      let differs = a.w !== b.w || a.h !== b.h;
      for (let i = 0; i < Math.min(a.data.length, b.data.length) && !differs; i++) {
        if (a.data[i] !== b.data[i]) differs = true;
      }
      expect(differs, `fish pair ${p}: distinct genomes must not draw identically`).toBe(true);
    }
  });
});

describe('stage3 sprites: frames', () => {
  it('fish exposes 4 frames at indices 0..3 and plants/corals 3; indices wrap cyclically', () => {
    const fish = sampleGenomes('fish', 1, 0xF00D)[0];
    for (let f = 0; f < 4; f++) {
      const s = fishSprite(fish, f);
      expect(s.w * s.h, `fish frame ${f}`).toBeGreaterThan(0);
    }
    expect(byteEqual(fishSprite(fish, 4), fishSprite(fish, 0)), 'fish frame 4 wraps to 0').toBe(true);

    for (const kind of ['plant', 'coral'] as const) {
      const g = sampleGenomes(kind, 1, 0xF00D)[0];
      for (let f = 0; f < 3; f++) {
        const s = spriteFor(kind, g, f);
        expect(s.w * s.h, `${kind} frame ${f}`).toBeGreaterThan(0);
      }
      expect(
        byteEqual(spriteFor(kind, g, 3), spriteFor(kind, g, 0)),
        `${kind} frame 3 wraps to 0`,
      ).toBe(true);
    }
  });

  it('adjacent frames differ by < 25% occupancy while the silhouette stays > 75% stable', () => {
    // "Alpha occupancy" is measured over the sprite raster: the fraction of
    // all w*h pixels whose solid/transparent state differs between the two
    // frames. (Union-Jaccard is a different, much stricter metric; the
    // brief's <25%/ >75% pair is complementary, i.e. one raster denominator.)
    for (const kind of KINDS) {
      const genomes = sampleGenomes(kind, 6, 0x7A3E);
      genomes.forEach((g, idx) => {
        const frames = [];
        for (let f = 0; f < framesOf(kind); f++) frames.push(occupancy(spriteFor(kind, g, f)));
        for (let f = 1; f < frames.length; f++) {
          const a = frames[f - 1];
          const b = frames[f];
          let inter = 0;
          for (const i of a) if (b.has(i)) inter++;
          const union = a.size + b.size - inter;
          expect(union, `${kind} #${idx} frames ${f - 1}-${f}: non-empty`).toBeGreaterThan(0);
          const raster = spriteFor(kind, g, 0).w * spriteFor(kind, g, 0).h;
          const changed = (union - inter) / raster;
          const stable = 1 - changed;
          expect(stable, `${kind} #${idx} frames ${f - 1}-${f}: silhouette stability`).toBeGreaterThan(0.75);
          expect(changed, `${kind} #${idx} frames ${f - 1}-${f}: per-frame change fraction`).toBeLessThan(0.25);
        }
      });
    }
  }, 30000);
});

describe('stage3 spriteKey', () => {
  it('is stable for identical inputs', () => {
    const g = sampleGenomes('fish', 1, 0x51CE)[0];
    expect(spriteKey('fish', g, 2, 3)).toBe(spriteKey('fish', g, 2, 3));
    expect(spriteKey('plant', g, 1, 6)).toBe(spriteKey('plant', g, 1, 6));
  });

  it('differs across kind, frame and sizeBucket', () => {
    const g = sampleGenomes('fish', 1, 0x51CE)[0];
    const kinds = new Set(KINDS.map((k) => spriteKey(k, g, 0, 0)));
    expect(kinds.size).toBe(3);
    const frames = new Set([0, 1, 2, 3].map((f) => spriteKey('fish', g, f, 0)));
    expect(frames.size).toBe(4);
    const buckets = new Set([0, 1, 6].map((b) => spriteKey('plant', g, 0, b)));
    expect(buckets.size).toBe(3);
  });

  it('has no collision across 200 distinct quantized genomes', () => {
    const master = makeRng(0xCA11);
    const keys = new Set<string>();
    for (let i = 0; i < 200; i++) {
      const kind = KINDS[i % 3];
      const g = randomGenome(kind, makeRng(master.int(1, 0x7fffffff)), makeInnovationTracker());
      const bucket = kind === 'fish' ? 0 : Math.round(g.traits.size * 10);
      keys.add(spriteKey(kind, g, 0, bucket));
    }
    expect(keys.size).toBe(200);
  });
});

describe('stage3 encodePng', () => {
  interface Chunk { type: string; data: Uint8Array }

  function parseChunks(png: Buffer): Chunk[] {
    const chunks: Chunk[] = [];
    let off = 8; // signature
    while (off + 8 <= png.length) {
      const len = png.readUInt32BE(off);
      const type = png.toString('ascii', off + 4, off + 8);
      chunks.push({ type, data: png.subarray(off + 8, off + 8 + len) });
      off += 12 + len;
    }
    return chunks;
  }

  function expectValidPng(sprite: Sprite): void {
    const png = encodePng(sprite);
    expect([...png.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    const chunks = parseChunks(png);
    const types = chunks.map((c) => c.type);
    expect(types[0]).toBe('IHDR');
    expect(types).toContain('IDAT');
    expect(types[types.length - 1]).toBe('IEND');

    const ihdr = chunks[0].data;
    expect(ihdr.length).toBe(13);
    const ihdrBuf = Buffer.from(ihdr.buffer, ihdr.byteOffset, ihdr.length);
    expect(ihdrBuf.readUInt32BE(0)).toBe(sprite.w);
    expect(ihdrBuf.readUInt32BE(4)).toBe(sprite.h);
    expect(ihdr[8]).toBe(8); // bit depth
    expect(ihdr[9]).toBe(6); // color type RGBA

    const idat = Buffer.concat(chunks.filter((c) => c.type === 'IDAT').map((c) => c.data));
    const raw = inflateSync(idat);
    const stride = sprite.w * 4 + 1;
    expect(raw.length).toBe(stride * sprite.h);
    for (let y = 0; y < sprite.h; y++) {
      expect(raw[y * stride], `scanline ${y}: filter type`).toBe(0);
      for (let x = 0; x < sprite.w; x++) {
        const si = (y * sprite.w + x) * 4;
        const di = y * stride + 1 + x * 4;
        expect([...raw.subarray(di, di + 4)]).toEqual([...sprite.data.subarray(si, si + 4)]);
      }
    }
  }

  it('emits signature/IHDR/IDAT/IEND with correct dims and scanline geometry', () => {
    // Synthetic sprite with known, non-trivial pixel values.
    const w = 5;
    const h = 4;
    const data = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i++) {
      const on = i % 3 !== 0;
      data[i * 4] = on ? 0x12 : 0;
      data[i * 4 + 1] = on ? 0x4e : 0;
      data[i * 4 + 2] = on ? 0x89 : 0;
      data[i * 4 + 3] = on ? 255 : 0;
    }
    expectValidPng({ w, h, data });
  });

  it('round-trips a real generated fish sprite', () => {
    const g = sampleGenomes('fish', 1, 0x50A7)[0];
    expectValidPng(fishSprite(g, 0));
  });
});

describe('stage3 sprites: tuned palette + size mapping', () => {
  /** A fish genome with pinned appearance/traits for deterministic geometry. */
  function fishWith(over: {
    size?: number; biteForce?: number; tailLen?: number; patternKind?: number; patternHue?: number; hue?: number;
  }): Genome {
    const g = randomGenome('fish', makeRng(3), makeInnovationTracker());
    if (over.size !== undefined) g.traits.size = over.size;
    if (over.biteForce !== undefined) g.traits.biteForce = over.biteForce;
    if (over.tailLen !== undefined) g.appearance.tailLen = over.tailLen;
    if (over.patternKind !== undefined) g.appearance.patternKind = over.patternKind;
    if (over.patternHue !== undefined) g.appearance.patternHue = over.patternHue;
    if (over.hue !== undefined) g.appearance.hue = over.hue;
    return g;
  }

  it('pattern accent comes from patternAccent(patternHue), independent of the body family', () => {
    // body hue 0.05 -> family 0 (teal, accent 2ce8f5); patternHue 0.9 ->
    // accent index 4 (ead4aa): the sprite legitimately carries two palettes
    const g = fishWith({ size: 0.5, patternKind: 1, patternHue: 0.9, hue: 0.05 });
    const s = fishSprite(g, 0);
    const pat = patternAccent(0.9);
    const fam = fishFamily(0.05);
    let patCount = 0;
    let famAccentCount = 0;
    for (let i = 0; i < s.data.length; i += 4) {
      if (s.data[i + 3] === 0) continue;
      if (s.data[i] === pat[0] && s.data[i + 1] === pat[1] && s.data[i + 2] === pat[2]) patCount++;
      if (
        s.data[i] === fam.accent[0] && s.data[i + 1] === fam.accent[1]
        && s.data[i + 2] === fam.accent[2]
      ) famAccentCount++;
    }
    expect(patCount, 'pattern-accent pixels present').toBeGreaterThanOrEqual(1);
    expect(famAccentCount, 'body-family accent (fins/tail) pixels present').toBeGreaterThanOrEqual(1);
    // the two accents are genuinely different tones from different families
    expect(pat).not.toEqual(fam.accent);
  });

  it('fish body length maps L = max(6, round(12 + size*28 + biteForce*8)) into the raster width', () => {
    // with tailLen 0 the tail is its 3 px minimum, and the sprite raster is
    // exactly tailPx + L + 2 columns wide (documented layout in fishGeometry)
    for (const [sizeGene, biteForce, L] of [
      [0, 0, 12], [0.5, 0, 26], [1, 0, 40], [0.5, 1, 34], [1, 1, 48],
    ] as const) {
      const g = fishWith({ size: sizeGene, biteForce, tailLen: 0 });
      const s = fishSprite(g, 0);
      const tailPx = Math.max(3, Math.round(L * 0.15));
      expect(s.w, `size ${sizeGene} biteForce ${biteForce} -> L ${L}`).toBe(tailPx + L + 2);
      expect(L).toBeGreaterThanOrEqual(12);
      expect(L).toBeLessThanOrEqual(48);
    }
  });

  it('the eye is present at the minimum gene length L=12 (compact eye block)', () => {
    const g = fishWith({ size: 0 });
    const s = fishSprite(g, 0);
    const anchor = fishEyeAnchor(g);
    expect(anchor.x).toBeGreaterThanOrEqual(0);
    expect(anchor.x).toBeLessThan(s.w);
    expect(anchor.y).toBeGreaterThanOrEqual(0);
    expect(anchor.y).toBeLessThan(s.h);
    let pupil = 0;
    let highlight = 0;
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const x = anchor.x + dx;
        const y = anchor.y + dy;
        if (x < 0 || y < 0 || x >= s.w || y >= s.h) continue;
        const c = pixelAt(s, x, y);
        if (sameColor(c, EYE_PUPIL)) pupil++;
        if (sameColor(c, EYE_HIGHLIGHT)) highlight++;
      }
    }
    expect(pupil, 'pupil pixels near the anchor at L=12').toBeGreaterThan(0);
    expect(highlight, 'highlight pixels near the anchor at L=12').toBeGreaterThan(0);
  });
});

describe('stage3 plant sprite height clamp', () => {
  it('the rendered plant height clamps to [22, 360] so tiny sprouts and giants both render readably', () => {
    // the clamp pins the VISUAL height only: the sim's plant physics
    // (height derived from the appearance genes) is unchanged. The sprite
    // canvas is clampedH + 4 (a 2 px outline margin above and below the
    // rooted stem), so the canvas heights are 26 / 104 / 364.
    const g = randomGenome('plant', makeRng(9), makeInnovationTracker());
    expect(plantSprite(g, 0, 10).h, 'a sprout below the floor renders at H=22').toBe(26);
    expect(plantSprite(g, 0, 22).h, 'the floor value passes through').toBe(26);
    expect(plantSprite(g, 0, 100).h, 'mid heights pass through').toBe(104);
    expect(plantSprite(g, 0, 360).h, 'the ceiling value passes through').toBe(364);
    expect(plantSprite(g, 0, 500).h, 'a giant renders at H=360').toBe(364);
  });

  it('the doubled plant/coral bodies roughly double the sprite canvas width', () => {
    // Round-14 doubled the sim sizes (plants 80..360 px tall, corals 12..60).
    // Plant width is height-independent, so the leaf spread was doubled:
    // the old max canvas was 25 px wide; the new max is pad*2+3 = 47 px.
    const p = randomGenome('plant', makeRng(10), makeInnovationTracker());
    p.appearance.bushiness = 1;
    p.appearance.plantLeaf = 1;
    const wide = plantSprite(p, 0, 360);
    expect(wide.w, 'plant canvas max width roughly doubles (25 -> 40..55)').toBeGreaterThanOrEqual(40);
    expect(wide.w).toBeLessThanOrEqual(55);
    // Coral arm span scales with S: w = 2*S+9. Old max S=30 -> 69; new
    // max S=60 -> 129, so the canvas width nearly doubles with the body.
    const c = randomGenome('coral', makeRng(11), makeInnovationTracker());
    expect(coralSprite(c, 0, 60).w, 'coral max width at S=60').toBe(129);
  });
});
