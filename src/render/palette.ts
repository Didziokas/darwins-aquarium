/**
 * Endesga-32 palette and per-creature color families.
 * Hex values from tmp/research/pixel-art-research.md (Lospec Endesga-32).
 * All sprite colors must come from these families; outline is clearly darkest,
 * belly/light clearly lightest, no near-duplicate adjacent tones.
 */

export type Rgba = readonly [number, number, number, number];

export function hexToRgba(hex: string): Rgba {
  const n = parseInt(hex.replace(/^#/, ''), 16);
  return [(n >>> 16) & 255, (n >>> 8) & 255, n & 255, 255];
}

/** The full Endesga-32 hex list, kept for reference/inspection tooling. */
export const ENDESGA32: readonly string[] = [
  'be4a2f', 'd77643', 'ead4aa', 'e4a672', 'b86f50', '733e39', '3e2731', 'a22633',
  'e43b44', 'f77622', 'feae34', 'fee761', '63c74d', '3e8948', '265c42', '193c3e',
  '124e89', '0099db', '2ce8f5', 'ffffff', 'c0cbdc', '8b9bb4', '5a6988', '3a4466',
  '262b44', '181425', 'ff0044', '68386c', 'b55088', 'f6757a', 'e8b796', 'c28569',
];

// ---- fish ----

/**
 * outline doubles as the default shading tone; when the outline is the pupil
 * black (181425) a distinct `shadow` tone is used for back shading so the eye
 * always stands out (vision pass 2). Eye colors are shared.
 */
export interface FishFamily {
  outline: Rgba; // darkest of the family, the enclosing outline ring
  shadow: Rgba;  // back shading; never the pupil black
  base: Rgba;
  belly: Rgba;   // clearly lightest
  accent: Rgba;  // fins / tail / patterns
}

/**
 * Six hue families selected by AppearanceGenes.hue (0..1 -> bucket of 1/6):
 * teal/blue, green, gold/yellow, red/pink, purple, silver/steel. Blue/teal
 * and purple use the near-black outline (vision pass 2, contrast fix).
 * patternHue independently indexes the same list for pattern-pixel accents.
 */
const FISH_FAMILIES: readonly FishFamily[] = [
  { outline: hexToRgba('181425'), shadow: hexToRgba('262b44'), base: hexToRgba('124e89'), belly: hexToRgba('0099db'), accent: hexToRgba('2ce8f5') },
  { outline: hexToRgba('193c3e'), shadow: hexToRgba('193c3e'), base: hexToRgba('3e8948'), belly: hexToRgba('63c74d'), accent: hexToRgba('fee761') },
  { outline: hexToRgba('733e39'), shadow: hexToRgba('a22633'), base: hexToRgba('feae34'), belly: hexToRgba('fee761'), accent: hexToRgba('f77622') },
  { outline: hexToRgba('733e39'), shadow: hexToRgba('733e39'), base: hexToRgba('e43b44'), belly: hexToRgba('f6757a'), accent: hexToRgba('b55088') },
  { outline: hexToRgba('181425'), shadow: hexToRgba('3e2731'), base: hexToRgba('68386c'), belly: hexToRgba('b55088'), accent: hexToRgba('f6757a') },
  { outline: hexToRgba('3a4466'), shadow: hexToRgba('262b44'), base: hexToRgba('8b9bb4'), belly: hexToRgba('c0cbdc'), accent: hexToRgba('ead4aa') },
];

export function fishFamily(hue: number): FishFamily {
  const i = Math.min(5, Math.max(0, Math.floor(hue * 6)));
  return FISH_FAMILIES[i];
}

// ---- plants ----

export interface PlantFamily {
  outline: Rgba;
  stem: Rgba;
  leaf: Rgba;
  leafLight: Rgba; // sunlit rim tone on exposed upper-left leaf edges
  highlight: Rgba; // mid-leaf highlight pixel (a8ca58 where it fits)
  accent: Rgba;    // growing tip / flower bud
}

/**
 * Four meaningful aquatic-plant families selected by AppearanceGenes.hue
 * (0..1 -> bucket of 1/4): kelp green, deep forest, red aquatic, olive gold.
 * Greens keep the a8ca58 highlight; red/gold families rim in their own light
 * tone. Outline is the near-black 181425 so the silhouette survives water.
 */
const PLANT_FAMILIES: readonly PlantFamily[] = [
  { outline: hexToRgba('181425'), stem: hexToRgba('3e8948'), leaf: hexToRgba('63c74d'), leafLight: hexToRgba('a8ca58'), highlight: hexToRgba('a8ca58'), accent: hexToRgba('fee761') },
  { outline: hexToRgba('181425'), stem: hexToRgba('265c42'), leaf: hexToRgba('3e8948'), leafLight: hexToRgba('63c74d'), highlight: hexToRgba('a8ca58'), accent: hexToRgba('feae34') },
  { outline: hexToRgba('181425'), stem: hexToRgba('733e39'), leaf: hexToRgba('e43b44'), leafLight: hexToRgba('f6757a'), highlight: hexToRgba('f6757a'), accent: hexToRgba('fee761') },
  { outline: hexToRgba('181425'), stem: hexToRgba('733e39'), leaf: hexToRgba('feae34'), leafLight: hexToRgba('fee761'), highlight: hexToRgba('fee761'), accent: hexToRgba('f77622') },
];

/** Four aquatic-plant families (kelp, forest, red, olive gold) by hue. */
export function plantFamily(hue: number): PlantFamily {
  const i = Math.min(3, Math.max(0, Math.floor(hue * 4)));
  return PLANT_FAMILIES[i];
}

// ---- corals ----

export interface CoralFamily {
  outline: Rgba;
  base: Rgba;
  light: Rgba;
  tip: Rgba; // tip highlight, brightest of the family
}

/**
 * Five coral families (pink, orange, purple, teal, gold) selected by hue
 * (0..1 -> bucket of 1/5). Bases are bright so the dark outline and the navy
 * background both leave clear contrast; tips are light family tones, never
 * pure white (vision pass 2), and pink (ff0044) / purple (b55088) bases stay
 * distinguishable.
 */
const CORAL_FAMILIES: readonly CoralFamily[] = [
  { outline: hexToRgba('68386c'), base: hexToRgba('ff0044'), light: hexToRgba('f6757a'), tip: hexToRgba('f6757a') },
  { outline: hexToRgba('3e2731'), base: hexToRgba('f77622'), light: hexToRgba('feae34'), tip: hexToRgba('fee761') },
  { outline: hexToRgba('181425'), base: hexToRgba('b55088'), light: hexToRgba('f6757a'), tip: hexToRgba('f6757a') },
  { outline: hexToRgba('181425'), base: hexToRgba('265c42'), light: hexToRgba('0099db'), tip: hexToRgba('2ce8f5') },
  { outline: hexToRgba('733e39'), base: hexToRgba('feae34'), light: hexToRgba('fee761'), tip: hexToRgba('ead4aa') },
];

/** Five coral families (pink, orange, purple, teal, gold) selected by hue. */
export function coralFamily(hue: number): CoralFamily {
  const i = Math.min(4, Math.max(0, Math.floor(hue * 5)));
  return CORAL_FAMILIES[i];
}

/** Accent tones for plant/coral genome patterns, indexed by patternHue. */
const PATTERN_ACCENTS: readonly Rgba[] = [
  hexToRgba('fee761'), hexToRgba('f6757a'), hexToRgba('2ce8f5'),
  hexToRgba('feae34'), hexToRgba('ead4aa'),
];

/** Pattern accent color selected independently by AppearanceGenes.patternHue. */
export function patternAccent(hue: number): Rgba {
  const i = Math.min(4, Math.max(0, Math.floor(hue * 5)));
  return PATTERN_ACCENTS[i];
}

// ---- eye + environment ----

export const EYE_PUPIL: Rgba = hexToRgba('181425');
export const EYE_HIGHLIGHT: Rgba = hexToRgba('ffffff');
export const EYE_SCLERA: Rgba = hexToRgba('c0cbdc');

/** Water background bands, top (light) to bottom (deep navy). */
export const WATER_BANDS: readonly Rgba[] = [
  hexToRgba('124e89'),
  hexToRgba('193c3e'),
  hexToRgba('262b44'),
  hexToRgba('181425'),
];

/** Color shafts are tinted toward. */
export const WATER_SHAFT: Rgba = hexToRgba('2ce8f5');

/** Sand floor: three tones light-to-dark plus the two speckle tones. */
export const SAND_TONES: readonly Rgba[] = [
  hexToRgba('e8b796'),
  hexToRgba('c28569'),
  hexToRgba('b86f50'),
];
export const SAND_SPECKLE_DARK: Rgba = hexToRgba('733e39');
export const SAND_SPECKLE_LIGHT: Rgba = hexToRgba('e4a672');

/** Vent glow tones, bright core outward. */
export const VENT_GLOW_CORE: Rgba = hexToRgba('2ce8f5');
export const VENT_GLOW_MID: Rgba = hexToRgba('0099db');

/** Food / corpse tones. */
export const WORM_TONES: readonly Rgba[] = [hexToRgba('e8b796'), hexToRgba('c28569')];
export const DRAGONFLY_BODY: Rgba = hexToRgba('feae34');
export const DRAGONFLY_WING: Rgba = hexToRgba('c0cbdc');
export const LARVA_TONE: Rgba = hexToRgba('ead4aa');
export const CORPSE_TONES: readonly Rgba[] = [hexToRgba('8b9bb4'), hexToRgba('5a6988')];

/** Selection ring cyan. */
export const SELECTION_COLOR: Rgba = hexToRgba('2ce8f5');
