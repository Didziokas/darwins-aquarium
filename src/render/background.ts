import { WORLD_H, WORLD_W } from '../core/config';
import { hash32, makeRng, type Rng } from '../core/rng';
import type { World } from '../sim/world';
import { SAND_SPECKLE_DARK, SAND_SPECKLE_LIGHT, SAND_TONES } from './palette';

// Sunlit Lagoon. Paint water on a coarser pixel grid than the foreground.
const W = WORLD_W / 4;
const H = WORLD_H / 4;
const LIGHT = '#e4fff5';
const WATER_FPS = 15;
const TAU = Math.PI * 2;

function surface(width: number, height: number): CanvasRenderingContext2D {
  const c = document.createElement('canvas');
  c.width = width;
  c.height = height;
  const g = c.getContext('2d');
  if (!g) throw new Error('2d context unavailable');
  g.imageSmoothingEnabled = false;
  return g;
}

/** Bake the stepped edges and fading ribbons once. Only the horizontal
 * position and intensity of each shaft change as the surface moves. */
function shaft(origin: number, slope: number, rng: Rng) {
  const radius = rng.float(8, 24);
  const reach = Math.round(H * rng.float(0.58, 1.05));
  const strength = rng.float(0.12, 0.23);
  const ribbons = [
    { offset: 0, width: radius, opacity: 0.64 },
    { offset: -radius * 0.48, width: radius * 0.37, opacity: 0.65 },
    { offset: radius * 0.35, width: 1.5, opacity: 0.52 },
    { offset: radius + rng.int(4, 10), width: rng.int(1, 5), opacity: 0.68 },
  ];
  const margin = Math.ceil((radius + 16) * 2.55);
  const start = margin + Math.ceil(Math.max(0, -slope * reach));
  const g = surface(2 * margin + Math.ceil(Math.abs(slope * reach)), reach);
  g.fillStyle = LIGHT;
  for (let y = 0; y < reach; y++) {
    const spread = 1 + y / reach * 1.55;
    const fade = Math.round(24 * (1 - y / reach) ** 1.5) / 24;
    for (const ribbon of ribbons) {
      const x = start + y * slope + ribbon.offset * spread;
      const half = ribbon.width * spread;
      g.globalAlpha = fade * strength * ribbon.opacity;
      g.fillRect(Math.floor(x - half), y, Math.ceil(2 * half), 1);
    }
  }
  return { image: g.canvas, x: origin - start };
}

/** Preserve the native-resolution rim so it lines up with vent masks and roots. */
function sand(world: World): HTMLCanvasElement {
  const ground = Int32Array.from({ length: WORLD_W }, (_, x) => Math.round(world.groundY(x)));
  const top = Math.min(...ground);
  const g = surface(WORLD_W, WORLD_H - top);
  const img = g.createImageData(WORLD_W, WORLD_H - top);
  for (let x = 0; x < WORLD_W; x++) {
    for (let y = ground[x]; y < WORLD_H; y++) {
      const depth = y - ground[x];
      const dither = (x + y) % 2 === 0 ? 1 : 0;
      const h = hash32(x, y, 91);
      let color = SAND_TONES[depth + dither < 6 ? 0 : depth + dither < 14 ? 1 : 2];
      if (h % 53 === 0) color = SAND_SPECKLE_DARK;
      else if (h % 89 === 0) color = SAND_SPECKLE_LIGHT;
      else if (depth > 1 && hash32(x >> 1, y, 173) % 149 === 0) color = SAND_SPECKLE_DARK;
      const i = ((y - top) * WORLD_W + x) * 4;
      img.data[i] = color[0];
      img.data[i + 1] = color[1];
      img.data[i + 2] = color[2];
      img.data[i + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);
  return g.canvas;
}

function lagoon(world: World) {
  const seed = world.terrain.seed;
  const g = surface(W, H);
  const gradient = g.createLinearGradient(0, 0, 0, H);
  gradient.addColorStop(0, '#78e6df');
  gradient.addColorStop(0.23, '#26adc8');
  gradient.addColorStop(0.55, '#227eae');
  gradient.addColorStop(0.96, '#265584');

  // Render-only streams keep the layout reproducible without using world.rng.
  const sun = makeRng(hash32(seed, 0x51af7));
  const count = sun.int(5, 7);
  const slope = sun.float(0.23, 0.53) * (sun.next() < 0.5 ? -1 : 1);
  const motion = makeRng(hash32(seed, 0x51af8));
  const beams = Array.from({ length: count }, (_, i) => ({
    ...shaft((i + sun.float(0.18, 0.82)) * W / count, slope + sun.float(-0.06, 0.06), sun),
    phase: motion.float(0, TAU), speed: motion.float(0.45, 0.85),
  }));
  const rng = makeRng(hash32(seed, 0xf0a));
  const ripples = Array.from({ length: 165 }, () => ({
    x: rng.int(-30, W), y: Math.floor(rng.next() ** 2 * 37),
    length: rng.int(4, 34), tail: rng.int(2, 12), alpha: rng.float(0.13, 0.65),
    speed: rng.float(1.2, 2.6), phase: rng.float(0, TAU),
  }));
  const motes = Array.from({ length: 360 }, () => ({
    x: rng.int(0, W - 1), y: rng.int(0, H - 1), alpha: rng.float(0.08, 0.35),
    speed: rng.float(1, 4), phase: rng.float(0, TAU),
  }));
  return { seed, g, gradient, beams, ripples, motes, floor: sand(world), frame: -1 };
}

type Lagoon = ReturnType<typeof lagoon>;
let cached: Lagoon | undefined;

function paintWater(scene: Lagoon, frame: number): void {
  const t = frame / WATER_FPS;
  const { g } = scene;
  g.fillStyle = scene.gradient;
  g.fillRect(0, 0, W, H);
  for (const beam of scene.beams) {
    const phase = t * beam.speed + beam.phase;
    const sway = 7 * Math.sin(phase) + 2 * Math.sin(phase * 2.3);
    g.globalAlpha = 0.83 + 0.17 * Math.sin(phase * 1.7);
    g.drawImage(beam.image, Math.round(beam.x + sway), 0);
  }
  g.fillStyle = LIGHT;
  for (const r of scene.ripples) {
    const phase = t * r.speed + r.phase;
    const shimmer = 0.5 + 0.5 * Math.sin(phase);
    const x = r.x + Math.round(5 * Math.cos(phase));
    const width = Math.round(r.length * (0.5 + shimmer * 0.65));
    g.globalAlpha = r.alpha * (1 - r.y / 38) * (0.2 + shimmer * 0.8);
    g.fillRect(x, r.y, width, 1);
    g.fillRect(x + width, r.y + 1, r.tail, 1);
  }
  for (const m of scene.motes) {
    const x = m.x + Math.round(4 * Math.sin(m.phase + t * 0.65));
    const y = H - 1 - Math.floor((m.y + t * m.speed) % H);
    g.globalAlpha = m.alpha;
    g.fillRect(x, y, 1, 1);
  }
  g.globalAlpha = 1;
  scene.frame = frame;
}

export function drawBackground(ctx: CanvasRenderingContext2D, world: World, time: number, nutrients: boolean): void {
  if (cached?.seed !== world.terrain.seed) cached = lagoon(world);
  if (nutrients) {
    ctx.fillStyle = '#0a1a2e';
    ctx.fillRect(0, 0, WORLD_W, WORLD_H);
  } else {
    const frame = Math.floor(time * WATER_FPS);
    if (frame !== cached.frame) paintWater(cached, frame);
    ctx.drawImage(cached.g.canvas, 0, 0, WORLD_W, WORLD_H);
  }
  ctx.drawImage(cached.floor, 0, WORLD_H - cached.floor.height);
}
