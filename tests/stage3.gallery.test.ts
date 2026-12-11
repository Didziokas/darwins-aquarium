/**
 * Stage 3 visual-acceptance gallery: renders canonical fish/plant/coral rows
 * at 4x into tmp/visual-eval/sprite-sheet.png for human/vision inspection.
 * Deterministic seeds only; the file is the artifact the verifier inspects.
 */
import { describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { coralSprite, fishSprite, plantSprite } from '../src/render/sprite-gen';
import type { Sprite } from '../src/render/sprite-gen';
import { WATER_BANDS } from '../src/render/palette';
import { makeInnovationTracker, randomGenome } from '../src/sim/genome';
import type { Genome } from '../src/sim/genome';
import type { CreatureKind } from '../src/core/types';
import { makeRng } from '../src/core/rng';
import { encodePng, scaleSprite, tileSprites } from '../scripts/png';

const OUT_PATH = fileURLToPath(new URL('../tmp/visual-eval/sprite-sheet.png', import.meta.url));

function genomeOf(kind: CreatureKind, seed: number): Genome {
  return randomGenome(kind, makeRng(seed), makeInnovationTracker());
}

/** All frames of one genome, scaled up for the sheet. */
function framesScaled(kind: CreatureKind, g: Genome, frames: number): Sprite[] {
  const out: Sprite[] = [];
  for (let f = 0; f < frames; f++) {
    const s = kind === 'fish'
      ? fishSprite(g, f)
      : kind === 'plant'
        ? plantSprite(g, f, 24 + Math.round(g.traits.size * 40))
        : coralSprite(g, f, 10 + Math.round(g.traits.size * 18));
    out.push(scaleSprite(s, 4));
  }
  return out;
}

describe('stage3 visual gallery', () => {
  it('writes tmp/visual-eval/sprite-sheet.png with fish/plant/coral rows at 4x (> 5 KB)', () => {
    const bg = WATER_BANDS[1]; // deep water backdrop (193c3e)
    const gap = 8;

    const fish: Sprite[] = [];
    for (const seed of [0x0F1, 0x0F2]) fish.push(...framesScaled('fish', genomeOf('fish', seed), 4));
    const plants: Sprite[] = [];
    for (const seed of [0x0F3, 0x0F4, 0x0F5]) plants.push(...framesScaled('plant', genomeOf('plant', seed), 3));
    const corals: Sprite[] = [];
    for (const seed of [0x0F6, 0x0F7, 0x0F8]) corals.push(...framesScaled('coral', genomeOf('coral', seed), 3));

    const rowFish = tileSprites(fish, fish.length, gap, bg);
    const rowPlants = tileSprites(plants, plants.length, gap, bg);
    const rowCorals = tileSprites(corals, corals.length, gap, bg);
    const sheet = tileSprites([rowFish, rowPlants, rowCorals], 1, gap, bg);

    mkdirSync(fileURLToPath(new URL('../tmp/visual-eval/', import.meta.url)), { recursive: true });
    const png = encodePng(sheet);
    writeFileSync(OUT_PATH, png);

    expect(existsSync(OUT_PATH)).toBe(true);
    const bytes = statSync(OUT_PATH).size;
    expect(bytes, 'gallery PNG size in bytes').toBeGreaterThan(5120);
    // eslint-disable-next-line no-console
    console.log(`sprite-sheet.png: ${sheet.w}x${sheet.h}, ${bytes} bytes`);
  });
});
