/**
 * Canvas renderer: precomputed water background, environment props, and
 * cached-sprite drawing for plants/corals/fish. All draw positions are
 * integers; imageSmoothingEnabled stays under main.ts control.
 */
import { WORLD_H, WORLD_W } from '../core/config';
import type { World } from '../sim/world';
import type { Genome } from '../sim/genome';
import type { Fish, Plant, Coral } from '../core/types';
import { coralFrame, fishFrame, plantFrame } from './animation';
import {
  CORPSE_TONES, DRAGONFLY_BODY, DRAGONFLY_WING, LARVA_TONE, SAND_SPECKLE_DARK,
  SAND_SPECKLE_LIGHT, SAND_TONES, SELECTION_COLOR, VENT_GLOW_CORE, VENT_GLOW_MID,
  WATER_BANDS, WATER_SHAFT, hexToRgba,
} from './palette';
import type { Rgba } from './palette';
import { coralSprite, fishSprite, plantSprite, spriteKey } from './sprite-gen';
import type { Sprite } from './sprite-gen';
import { hash32 } from '../core/rng';

const PLANT_BUCKET = 6; // px per plant-height / coral-size sprite bucket
const FISH_BUCKET = 2;  // px per fish-size sprite bucket (growth is gradual)

// ---- background -----------------------------------------------------------

const bgCache = new Map<number, HTMLCanvasElement>();

function mix(a: Rgba, b: Rgba, t: number): Rgba {
  return [
    Math.round(a[0] + (b[0] - a[0]) * t),
    Math.round(a[1] + (b[1] - a[1]) * t),
    Math.round(a[2] + (b[2] - a[2]) * t),
    255,
  ];
}

/**
 * Water bands above the terrain, then sand from the groundY(x) curve down to
 * the bottom: 1 px light rim on the curve's top edge, three sand tones with
 * dithered boundaries, deterministic speckles and 2 px pebbles. Cached per
 * terrain seed (ground curves are pure functions of the seed).
 */
function background(seed: number, groundAt: (x: number) => number): HTMLCanvasElement {
  const hit = bgCache.get(seed);
  if (hit) return hit;
  const c = document.createElement('canvas');
  c.width = WORLD_W;
  c.height = WORLD_H;
  const g = c.getContext('2d');
  if (!g) throw new Error('2d context unavailable');
  const img = g.createImageData(WORLD_W, WORLD_H);
  const d = img.data;

  const b1 = Math.round(WORLD_H * 0.34);
  const b2 = Math.round(WORLD_H * 0.62);
  const b3 = Math.round(WORLD_H * 0.8);
  const bandAt = (y: number): number => (y < b1 ? 0 : y < b2 ? 1 : y < b3 ? 2 : 3);
  const ground: number[] = [];
  for (let x = 0; x < WORLD_W; x++) ground.push(Math.round(groundAt(x)));

  for (let y = 0; y < WORLD_H; y++) {
    for (let x = 0; x < WORLD_W; x++) {
      const gy = ground[x];
      let color: Rgba;
      if (y >= gy) {
        // Sand: light rim on the curve, then dithered tone boundaries.
        const depth = y - gy;
        const tone = depth === 0 ? SAND_TONES[0] : depth < 6 ? SAND_TONES[0] : depth < 14 ? SAND_TONES[1] : SAND_TONES[2];
        const edge = depth === 5 || depth === 13;
        color = edge && (x + y) % 2 === 0 ? (depth < 10 ? SAND_TONES[1] : SAND_TONES[2]) : tone;
        const h = hash32(x, y, 91);
        if (h % 53 === 0) color = SAND_SPECKLE_DARK;
        else if (h % 89 === 0) color = SAND_SPECKLE_LIGHT;
        else if (hash32(x >> 1, y, 173) % 149 === 0 && depth > 1) color = SAND_SPECKLE_DARK; // 2 px pebble
      } else {
        let band = bandAt(y);
        // 2-row checkerboard dither at each band edge.
        for (let k = 0; k < 3; k++) {
          const edge = k === 0 ? b1 : k === 1 ? b2 : b3;
          if (y === edge - 1 || y === edge) {
            band = (x + y) % 2 === 0 ? band : band + 1;
          }
        }
        color = WATER_BANDS[Math.min(3, band)];
      }
      const i = (y * WORLD_W + x) * 4;
      d[i] = color[0];
      d[i + 1] = color[1];
      d[i + 2] = color[2];
      d[i + 3] = 255;
    }
  }

  // Faint diagonal light shafts, fading with depth (baked, deterministic);
  // they stop at the terrain surface.
  for (let s = 0; s < 5; s++) {
    const h = hash32(0x51af7, s);
    const x0 = h % WORLD_W;
    const width = 8 + (h % 17);
    const slant = 0.15 + (h % 10) / 40;
    const strength = 0.05 + (h % 7) / 100;
    for (let y = 0; y < Math.round(WORLD_H * 0.8); y++) {
      const cx = x0 + y * slant;
      const fade = strength * (1 - y / (WORLD_H * 0.8));
      for (let x = Math.round(cx - width / 2); x <= Math.round(cx + width / 2); x++) {
        if (x < 0 || x >= WORLD_W || y >= ground[x]) continue;
        const edge = Math.abs(x - cx) / (width / 2);
        const t = fade * (1 - edge * edge);
        if (t <= 0) continue;
        const i = (y * WORLD_W + x) * 4;
        const blended = mix(
          [d[i], d[i + 1], d[i + 2], 255] as Rgba, WATER_SHAFT, Math.min(1, t),
        );
        d[i] = blended[0];
        d[i + 1] = blended[1];
        d[i + 2] = blended[2];
      }
    }
  }

  g.putImageData(img, 0, 0);
  // Only one tank is displayed. Each full-size background is about 14 MiB.
  bgCache.clear();
  bgCache.set(seed, c);
  return c;
}

// ---- sprite cache ---------------------------------------------------------

const cache = new Map<string, HTMLCanvasElement>();
// Living genomes are immutable. Reuse their frame keys until growth moves
// them to another bucket, without retaining any additional sprite canvases.
const frameKeys = new WeakMap<Genome, { bucket: number; keys: string[] }>();

// Cache bound: long sessions mutate genomes, so the genome x frame key space
// grows without limit; at the cap the oldest cached canvases (insertion order)
// are evicted to bound memory. The cap must hold the live working set: the app
// runs up to 800 fish / 320 plants / 240 corals and each entity draws one of 4
// animation-frame sprite keys per frame, so even 120 fish / 48 plants / 24
// corals cycle ~768 distinct keys — at a 512-entry cap the FIFO cache evicted
// sprites before reuse and regenerated pixel art every frame. 8192 entries
// fits the full 4x population working set (~1360 entities x 4 frames ~ 5440
// keys); it is a CEILING, not a no-churn guarantee — plant size buckets and
// genome mutations grow the key space beyond the live working set, so some
// eviction churn remains in long sessions. Round-14 doubled flora bodies grew
// the canvases ~3-4x in area: at the full caps the flora working set alone is
// roughly 85-120 MB (320 plants x 4 frames x ~68 KB + 240 corals x 4 x ~37 KB),
// bounded by this cap. Lookup stays a plain Map.get.
const CACHE_CAP = 8192;

function spriteCanvas(key: string, make: () => Sprite): HTMLCanvasElement {
  let c = cache.get(key);
  if (c) return c;
  const s = make();
  c = document.createElement('canvas');
  c.width = s.w;
  c.height = s.h;
  const g = c.getContext('2d');
  if (!g) throw new Error('2d context unavailable');
  const im = g.createImageData(s.w, s.h);
  im.data.set(s.data);
  g.putImageData(im, 0, 0);
  while (cache.size >= CACHE_CAP) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
  cache.set(key, c);
  return c;
}

/** Use the same frame and growth bucket in the tank and inspector. */
export function creatureSprite(e: Fish | Plant | Coral, t: number): HTMLCanvasElement {
  const step = e.kind === 'fish' ? FISH_BUCKET : PLANT_BUCKET;
  const bucket = Math.round((e.kind === 'plant' ? e.height : e.size) / step) * step;
  const frame = e.kind === 'plant' ? plantFrame(t, e.swayPhase)
    : e.kind === 'coral' ? coralFrame(t, e.pulsePhase)
    : fishFrame(t, e.id * 0.75 + Math.hypot(e.vx, e.vy) * 3);
  let frames = frameKeys.get(e.genome);
  if (!frames || frames.bucket !== bucket) {
    frames = { bucket, keys: [] };
    frameKeys.set(e.genome, frames);
  }
  const key = frames.keys[frame] ??= spriteKey(e.kind, e.genome, frame, bucket);
  const make = e.kind === 'plant' ? plantSprite : e.kind === 'coral' ? coralSprite : fishSprite;
  return spriteCanvas(key, () => make(e.genome, frame, bucket));
}

// ---- vents ----------------------------------------------------------------

const glowCache = new Map<number, HTMLCanvasElement>();

// Plume frames: PLUME_FRAMES precomputed canvases per vent id/height, cycled
// by time — nothing is allocated per frame. Height is quantized so mutating
// strength cannot grow the key space; entries are evicted oldest-first.
const PLUME_FRAMES = 6;
const PLUME_CACHE_CAP = 32;
const plumeCache = new Map<string, HTMLCanvasElement[]>();
// Plume tones are deliberately CYAN/BLUE (never green): the rising water
// stream must not be mistakable for the green nutrient overlay. Core keeps
// the bright aqua, the soft edge and the rising specks go blue/white-cyan.
const PLUME_MID = hexToRgba('73bed3');
const PLUME_SPECK = hexToRgba('cffaff');

// Seeds: pale green/yellow drifting pellets with a soft olive outline —
// deliberately NOT the overlay's saturated green, and distinct from the tan
// worms and gray corpses. Strings are precomputed (no per-frame allocation).
const SEED_OUTLINE_STYLE = 'rgba(96,116,66,0.6)';
const SEED_BODY_STYLE = css(hexToRgba('b9cf7d'));
const SEED_HIGHLIGHT_STYLE = css(hexToRgba('eef3c0'));

// Dim neutral-gray glow tones for nutrient-overlay mode: the plume is hidden
// there so nothing but the green field can read as nutrient data.
const VENT_DIM_CORE = hexToRgba('9ea2a6');
const VENT_DIM_MID = hexToRgba('6c7076');
const dimGlowCache = new Map<number, HTMLCanvasElement>();

function ventGlow(
  radius: number,
  core: Rgba = VENT_GLOW_CORE,
  mid: Rgba = VENT_GLOW_MID,
  cache: Map<number, HTMLCanvasElement> = glowCache,
): HTMLCanvasElement {
  let c = cache.get(radius);
  if (c) return c;
  const r = Math.max(4, Math.round(radius));
  const size = r * 2 + 2;
  c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const g = c.getContext('2d');
  if (!g) throw new Error('2d context unavailable');
  const cx = size / 2;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dist = Math.hypot(x - cx, y - cx);
      if (dist > r) continue;
      const strength = 1 - dist / r;
      const checker = (x + y) % 2 === 0;
      let color: Rgba | null = null;
      if (strength > 0.6 && checker) color = core;
      else if (strength > 0.35 && checker) color = mid;
      else if (strength > 0.15 && (x * 3 + y * 5) % 7 === 0) color = mid;
      if (!color) continue;
      g.fillStyle = `rgb(${color[0]},${color[1]},${color[2]})`;
      g.fillRect(x, y, 1, 1);
    }
  }
  cache.set(radius, c);
  return c;
}

/**
 * One plume frame: a 4-6 px light aqua column rising h px from the base row,
 * swaying with a deterministic sine wave that widens toward the top, dithered
 * out as it fades, plus ten 1 px particles cycling upward. Frame f advances
 * the wave phase and the particle heights so cycling frames reads as flow.
 */
function plumeFrame(h: number, f: number): HTMLCanvasElement {
  const W = 17;
  const cx = 8;
  const H = h + 2;
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const g = c.getContext('2d');
  if (!g) throw new Error('2d context unavailable');
  const phase = (f / PLUME_FRAMES) * Math.PI * 2;
  for (let up = 0; up < h; up++) {
    const y = H - 1 - up; // base row at the bottom edge of the canvas
    const bx = cx + Math.round(Math.sin(up * 0.12 + phase) * (0.5 + (up / h) * 2.5));
    const width = up < 8 ? 6 : up < Math.round(h * 0.6) ? 5 : 4;
    const fade = 1 - up / h;
    for (let dx = 0; dx < width; dx++) {
      const x = bx + dx - 3;
      const edge = dx === 0 || dx === width - 1;
      // Inner core columns read as a solid bright strip through the lower
      // two-thirds (a 50% hash dither made the old plume invisible); edges
      // and the fading top dither away.
      const on = edge
        ? hash32(x, y, f) % 3 === 0
        : fade > 0.35 || hash32(x, y, f + 9) % 3 !== 0;
      if (!on) continue;
      g.fillStyle = css(edge ? PLUME_MID : VENT_GLOW_CORE);
      g.fillRect(x, y, 1, 1);
    }
  }
  for (let i = 0; i < 10; i++) {
    const rise = (f * (h / PLUME_FRAMES) + i * (h / 10)) % h;
    const y = H - 1 - Math.round(rise);
    const x = cx + Math.round(Math.sin(rise * 0.12 + i * 1.7) * 3);
    g.fillStyle = css(PLUME_SPECK);
    g.fillRect(x, y, 1, 1);
  }
  return c;
}

function plumeFrames(id: number, h: number): HTMLCanvasElement[] {
  const key = `${id}:${h}`;
  const hit = plumeCache.get(key);
  if (hit) return hit;
  const frames: HTMLCanvasElement[] = [];
  for (let f = 0; f < PLUME_FRAMES; f++) frames.push(plumeFrame(h, f));
  while (plumeCache.size >= PLUME_CACHE_CAP) {
    const oldest = plumeCache.keys().next().value;
    if (oldest === undefined) break;
    plumeCache.delete(oldest);
  }
  plumeCache.set(key, frames);
  return frames;
}

// ---- nutrient density overlay ----------------------------------------------

// One green ramp for the WATER grid: 7bed9f floor -> 9bf6b0 bright hotspot,
// green = highest density, composited additively ('lighter') over the blue
// veil so real water density glows above the seabed. (The ground band uses
// its own source-over strip below.)
const NUTRIENT_GREEN_LO = [123, 237, 159] as const; // 7bed9f
const NUTRIENT_GREEN_HI = [155, 246, 176] as const; // 9bf6b0
const NUTRIENT_ALPHA_LO = 0.02;
const NUTRIENT_ALPHA_HI = 0.45;
// The ground band is drawn source-over as a dark-green strip (3e8948) so it
// reads as a solid green band on the tan sand. It is CONTINUOUS: every
// terrain column gets the base alpha (0.18), brightening up to 0.7 with
// density, so the band hugs the whole dune line instead of isolated blobs.
const GROUND_NUTRIENT_RGB = '62,137,72'; // 3e8948
const GROUND_ALPHA_LO = 0.3;
const GROUND_ALPHA_HI = 0.7;
// Cells below ~2% of the frame's reference density stay clear (water grid).
const NUTRIENT_SKIP = 0.02;
const GROUND_BAND_PX = 12;
const NUTRIENT_RAMP_STYLES = 16;
// 1 px bright green line on the terrain surface on EVERY column: minimum
// alpha 0.35, brightening to 0.9 with density, so the contour reads as an
// unbroken line along the dunes.
const GROUND_LINE_RGB = '123,237,159'; // 7bed9f
const GROUND_LINE_ALPHA_LO = 0.45;
const GROUND_LINE_ALPHA_HI = 0.9;
// Near-opaque flat dark-blue water wash drawn between the background and
// the overlay when the heatmap is on: fills the water column from the
// surface down to the terrain with ONE flat color (no bands, no gradient),
// so the background's green/teal depth slabs cannot be mistaken for the
// heatmap. Sand below the terrain is left untouched; entities are drawn
// after it and stay fully opaque.
const NUTRIENT_WASH_STYLE = 'rgba(10,26,46,0.9)';

// Precomputed ground-band and terrain-line fill styles (index 0 faint ->
// 15 dense); the water grid writes its own additive ramp into ImageData
// bytes. Module-level, so per-frame drawing allocates nothing.
const GROUND_NUTRIENT_STYLES: string[] = [];
const GROUND_LINE_STYLES: string[] = [];
for (let i = 0; i < NUTRIENT_RAMP_STYLES; i++) {
  const t = i / (NUTRIENT_RAMP_STYLES - 1);
  GROUND_NUTRIENT_STYLES.push(
    `rgba(${GROUND_NUTRIENT_RGB},${(GROUND_ALPHA_LO + (GROUND_ALPHA_HI - GROUND_ALPHA_LO) * t).toFixed(3)})`,
  );
  GROUND_LINE_STYLES.push(
    `rgba(${GROUND_LINE_RGB},${(GROUND_LINE_ALPHA_LO + (GROUND_LINE_ALPHA_HI - GROUND_LINE_ALPHA_LO) * t).toFixed(3)})`,
  );
}

// Histogram scratch for the per-frame robust reference (no allocation).
const NUTRIENT_HIST_BUCKETS = 64;
const nutrientHist = new Uint32Array(NUTRIENT_HIST_BUCKETS);

/**
 * Robust high-value reference for one grid: the p95 of the non-zero values
 * (via a small max-normalized histogram), falling back to the max. A single
 * huge outlier then cannot wash out the rest of the tank; 0 means empty.
 */
function nutrientRef(values: Float32Array): number {
  let max = 0;
  for (let i = 0; i < values.length; i++) if (values[i] > max) max = values[i];
  if (max <= 0) return 0;
  nutrientHist.fill(0);
  let count = 0;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (v <= 0) continue;
    nutrientHist[Math.min(NUTRIENT_HIST_BUCKETS - 1, ((v / max) * NUTRIENT_HIST_BUCKETS) | 0)]++;
    count++;
  }
  if (count === 0) return 0;
  const target = Math.ceil(count * 0.95);
  let acc = 0;
  for (let b = 0; b < NUTRIENT_HIST_BUCKETS; b++) {
    acc += nutrientHist[b];
    if (acc >= target) return ((b + 1) / NUTRIENT_HIST_BUCKETS) * max;
  }
  return max;
}

interface NutrientLayer {
  canvas: HTMLCanvasElement;
  g: CanvasRenderingContext2D;
  img: ImageData;
}

// Offscreen grid-resolution layers (cols x rows), cached per size; drawn
// scaled up with smoothing for a soft falloff at no per-pixel cost.
const nutrientLayers = new Map<string, NutrientLayer>();

function nutrientLayer(cols: number, rows: number): NutrientLayer {
  const key = `${cols}x${rows}`;
  const hit = nutrientLayers.get(key);
  if (hit) return hit;
  const canvas = document.createElement('canvas');
  canvas.width = cols;
  canvas.height = rows;
  const g = canvas.getContext('2d');
  if (!g) throw new Error('2d context unavailable');
  const layer: NutrientLayer = { canvas, g, img: g.createImageData(cols, rows) };
  nutrientLayers.set(key, layer);
  return layer;
}

/** Ramp color/alpha bytes for one cell at normalized density `norm`. */
function nutrientBytes(norm: number, out: Uint8ClampedArray, i: number): void {
  const t = Math.sqrt(Math.min(1, Math.max(0, norm))); // gamma: faint lows
  out[i] = Math.round(NUTRIENT_GREEN_LO[0] + (NUTRIENT_GREEN_HI[0] - NUTRIENT_GREEN_LO[0]) * t);
  out[i + 1] = Math.round(NUTRIENT_GREEN_LO[1] + (NUTRIENT_GREEN_HI[1] - NUTRIENT_GREEN_LO[1]) * t);
  out[i + 2] = Math.round(NUTRIENT_GREEN_LO[2] + (NUTRIENT_GREEN_HI[2] - NUTRIENT_GREEN_LO[2]) * t);
  out[i + 3] = Math.round(255 * (NUTRIENT_ALPHA_LO + (NUTRIENT_ALPHA_HI - NUTRIENT_ALPHA_LO) * t));
}

/**
 * Nutrient heatmap under the entities. First a near-opaque flat dark-blue
 * water wash replaces the background's water column (surface down to the
 * terrain, one flat color, no bands) so its green/teal depth slabs cannot be
 * mistaken for the heatmap. Then the water grid composites additively
 * ('lighter', restored after the pass): the ambient grid is painted into a
 * cols x rows offscreen ImageData (one green-ramp pixel per cell) and drawn
 * scaled to the tank with smoothing enabled (restored afterwards), so there
 * is no hard cell mosaic. The ground is a 12 px dark-green source-over band
 * hugging the terrain, one 1 px column at a time, capped by a 1 px bright
 * green line exactly on the terrain surface. Both grids normalize per frame
 * against the p95 of their non-zero values with sqrt compression; an empty
 * grid draws nothing.
 */
function drawNutrientOverlay(world: World, ctx: CanvasRenderingContext2D): void {
  // Flat water wash: one dark-blue column per x from the surface to the
  // terrain curve; the sand below stays visible.
  ctx.fillStyle = NUTRIENT_WASH_STYLE;
  for (let x = 0; x < WORLD_W; x++) {
    const gy = Math.round(world.groundY(x + 0.5));
    const h = Math.min(gy, WORLD_H);
    if (h > 0) ctx.fillRect(x, 0, 1, h);
  }
  const amb = world.ambient;
  const waterRef = nutrientRef(amb.values);
  if (waterRef > 0) {
    const layer = nutrientLayer(amb.cols, amb.rows);
    const d = layer.img.data;
    let any = false;
    for (let r = 0; r < amb.rows; r++) {
      for (let c = 0; c < amb.cols; c++) {
        const norm = amb.values[r * amb.cols + c] / waterRef;
        const i = (r * amb.cols + c) * 4;
        if (norm < NUTRIENT_SKIP) {
          d[i + 3] = 0;
          continue;
        }
        nutrientBytes(norm, d, i);
        any = true;
      }
    }
    if (any) {
      layer.g.putImageData(layer.img, 0, 0);
      const prevSmoothing = ctx.imageSmoothingEnabled;
      const prevComposite = ctx.globalCompositeOperation;
      ctx.imageSmoothingEnabled = true;
      ctx.globalCompositeOperation = 'lighter';
      ctx.drawImage(layer.canvas, 0, 0, WORLD_W, WORLD_H);
      ctx.globalCompositeOperation = prevComposite;
      ctx.imageSmoothingEnabled = prevSmoothing;
    }
  }

  const gnd = world.ground;
  const groundRef = nutrientRef(gnd.values);
  if (groundRef > 0) {
    // Source-over: a dark-green strip that reads on the tan sand. Every
    // column draws (base alpha), so the band hugs the whole dune line.
    for (let c = 0; c < gnd.cols; c++) {
      const norm = gnd.values[c] / groundRef;
      const t = Math.sqrt(Math.min(1, Math.max(0, norm)));
      ctx.fillStyle = GROUND_NUTRIENT_STYLES[Math.min(NUTRIENT_RAMP_STYLES - 1, (t * NUTRIENT_RAMP_STYLES) | 0)];
      const x0 = c * gnd.cell;
      for (let x = x0; x < x0 + gnd.cell && x < WORLD_W; x++) {
        const y = Math.round(world.groundY(x + 0.5));
        if (y >= WORLD_H) continue;
        ctx.fillRect(x, y, 1, Math.min(GROUND_BAND_PX, WORLD_H - y));
      }
    }
    // Crisp 2 px bright green line on the terrain surface on every column.
    for (let x = 0; x < WORLD_W; x++) {
      const c = Math.min(gnd.cols - 1, (x / gnd.cell) | 0);
      const norm = gnd.values[c] / groundRef;
      const t = Math.sqrt(Math.min(1, Math.max(0, norm)));
      ctx.fillStyle = GROUND_LINE_STYLES[Math.min(NUTRIENT_RAMP_STYLES - 1, (t * NUTRIENT_RAMP_STYLES) | 0)];
      const y = Math.round(world.groundY(x + 0.5));
      if (y < WORLD_H) ctx.fillRect(x, y, 1, Math.min(2, WORLD_H - y));
    }
  }
}

// ---- main entry -----------------------------------------------------------

/**
 * Draws one frame of the world onto ctx. selectionId highlights a matching
 * entity with a 1 px dashed cyan ring; pass -1 (default) for none.
 * showNutrients draws a translucent green nutrient-density heatmap (smoothed
 * water grid + ground band) between the background and the entities.
 */
export function render(
  world: World,
  ctx: CanvasRenderingContext2D,
  timeSeconds: number,
  selectionId = -1,
  showNutrients = false,
): void {
  const t = timeSeconds;

  ctx.drawImage(background(world.terrain.seed, (x) => world.groundY(x)), 0, 0);

  if (showNutrients) drawNutrientOverlay(world, ctx);

  // Vents: a small dithered ground glow plus an animated water plume rising
  // from the terrain curve (drawn here so plants and fish pass in front).
  // In nutrient-overlay mode the plume is hidden and only a dim neutral-gray
  // glow marks the vent, so nothing but the green field reads as nutrients.
  for (const v of world.vents) {
    const gy = Math.round(world.groundY(v.x));
    if (showNutrients) {
      const glow = ventGlow(14 + 10 * v.strength, VENT_DIM_CORE, VENT_DIM_MID, dimGlowCache);
      ctx.drawImage(glow, Math.round(v.x - glow.width / 2), gy - glow.height + 2);
      continue;
    }
    const glow = ventGlow(14 + 10 * v.strength); // radius 14..24
    ctx.drawImage(glow, Math.round(v.x - glow.width / 2), gy - glow.height + 2);
    const h = 90 + Math.round((v.strength * 60) / 10) * 10; // 90..150 px, quantized
    const frames = plumeFrames(v.id, h);
    const frame = Math.floor(t * 8 + v.id) % PLUME_FRAMES;
    const c = frames[frame];
    ctx.drawImage(c, Math.round(v.x) - ((c.width - 1) >> 1), gy - (c.height - 1));
  }

  // Corpses: small gray shapes.
  for (const c of world.corpses) {
    const x = Math.round(c.x) - 1;
    const y = Math.round(c.y) - 1;
    ctx.fillStyle = css(CORPSE_TONES[1]);
    ctx.fillRect(x, y, 3, 2);
    ctx.fillStyle = css(CORPSE_TONES[0]);
    ctx.fillRect(x + 1, y, 1, 1);
  }

  // Plants behind fish (bottom-aligned at the root y).
  for (const p of world.plants) {
    const c = creatureSprite(p, t);
    ctx.drawImage(c, Math.round(p.x - c.width / 2), Math.round(p.y - c.height) + 1);
  }

  // Corals behind fish (bottom-aligned at y).
  for (const cc of world.corals) {
    const c = creatureSprite(cc, t);
    ctx.drawImage(c, Math.round(cc.x - c.width / 2), Math.round(cc.y - c.height) + 1);
  }

  // Foods: worms (tan squiggles), dragonflies (body + 1 px wings), larvae (dots).
  for (const fd of world.foods) {
    const x = Math.round(fd.x);
    const y = Math.round(fd.y);
    if (fd.foodKind === 'worm') {
      const flip = Math.floor(t * 2 + fd.id) % 2 === 0;
      ctx.fillStyle = css(SAND_TONES[0]);
      ctx.fillRect(x, y + (flip ? 0 : 1), 1, 1);
      ctx.fillRect(x + 1, y + 1, 1, 1);
      ctx.fillRect(x + 2, y + (flip ? 1 : 0), 1, 1);
    } else if (fd.foodKind === 'dragonfly') {
      ctx.fillStyle = css(DRAGONFLY_BODY);
      ctx.fillRect(x, y - 1, 1, 3);
      ctx.fillStyle = css(DRAGONFLY_WING);
      ctx.fillRect(x - 1, y - 1, 1, 1);
      ctx.fillRect(x - 2, y, 1, 1);
      ctx.fillRect(x + 1, y - 1, 1, 1);
      ctx.fillRect(x + 2, y, 1, 1);
    } else {
      ctx.fillStyle = css(LARVA_TONE);
      ctx.fillRect(x, y, 1, 1);
    }
  }

  // Seeds: small drifting pellets, drawn just before fish so fish pass in
  // front of them. A 3x3 soft olive outline holds a pale-green cross body
  // with a pale-yellow highlight center; a gentle per-seed bob sells drift.
  for (const s of world.seeds) {
    const x = Math.round(s.x);
    const y = Math.round(s.y + Math.sin(t * 2 + s.id) * 1.5);
    ctx.fillStyle = SEED_OUTLINE_STYLE;
    ctx.fillRect(x - 1, y - 1, 3, 3);
    ctx.fillStyle = SEED_BODY_STYLE;
    ctx.fillRect(x, y - 1, 1, 3);
    ctx.fillRect(x - 1, y, 3, 1);
    ctx.fillStyle = SEED_HIGHLIGHT_STYLE;
    ctx.fillRect(x, y, 1, 1);
  }

  // Fish, flipped horizontally when heading points left. Hidden fish draw at
  // 60% alpha so cover is visible to the observer without hiding the fish.
  for (const f of world.fish) {
    const c = creatureSprite(f, t);
    const dx = Math.round(f.x - c.width / 2);
    const dy = Math.round(f.y - c.height / 2);
    ctx.globalAlpha = f.hiding ? 0.6 : 1;
    if (Math.cos(f.heading) < 0) {
      ctx.save();
      ctx.translate(dx + c.width, dy);
      ctx.scale(-1, 1);
      ctx.drawImage(c, 0, 0);
      ctx.restore();
    } else {
      ctx.drawImage(c, dx, dy);
    }
  }
  ctx.globalAlpha = 1;

  if (selectionId >= 0) drawSelection(world, ctx, selectionId);
}

function css(c: Rgba): string {
  return `rgb(${c[0]},${c[1]},${c[2]})`;
}

function drawSelection(world: World, ctx: CanvasRenderingContext2D, id: number): void {
  let x = 0;
  let y = 0;
  let w = 8;
  let h = 8;
  const f = world.fish.find((e) => e.id === id);
  const p = world.plants.find((e) => e.id === id);
  const cc = world.corals.find((e) => e.id === id);
  const fd = world.foods.find((e) => e.id === id);
  if (f) {
    w = f.size + 6;
    h = f.size + 6;
    x = Math.round(f.x - w / 2);
    y = Math.round(f.y - h / 2);
  } else if (p) {
    const bucket = Math.round(p.height / PLANT_BUCKET) * PLANT_BUCKET;
    const c = spriteCanvas(spriteKey('plant', p.genome, 0, bucket), () => plantSprite(p.genome, 0, bucket));
    w = c.width + 2;
    h = c.height + 2;
    x = Math.round(p.x - c.width / 2) - 1;
    y = Math.round(p.y - c.height);
  } else if (cc) {
    const bucket = Math.round(cc.size / PLANT_BUCKET) * PLANT_BUCKET;
    const c = spriteCanvas(spriteKey('coral', cc.genome, 0, bucket), () => coralSprite(cc.genome, 0, bucket));
    w = c.width + 2;
    h = c.height + 2;
    x = Math.round(cc.x - c.width / 2) - 1;
    y = Math.round(cc.y - c.height);
  } else if (fd) {
    x = Math.round(fd.x) - 3;
    y = Math.round(fd.y) - 3;
  } else {
    return;
  }
  ctx.strokeStyle = css(SELECTION_COLOR);
  ctx.lineWidth = 1;
  ctx.setLineDash([2, 2]);
  ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
  ctx.setLineDash([]);
}
