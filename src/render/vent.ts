import { hash32 } from '../core/rng';
import type { Vent } from '../core/types';
import type { World } from '../sim/world';

// Chunky basalt ledges, mineral deposits and a dark open throat. Each cell
// is three tank pixels so the rim is still visible when the tank fits a phone.
const ROCK = [
  '         #########',
  '        #ssttttthh#',
  '        #th#####ht#',
  '        #hsstttthd#',
  '         #hmhhmdd#',
  '         #hmmdmd#',
  '        #thmddmd#',
  '     ## #hhmddmdd#',
  '    #sh##hmmmdmdd# ##',
  '   #hhmd#mmddmhmd##th#',
  '   #hmmd#hmdmhmmdd#hmd#',
  '  #tmmddhmddhmmdddhmdd#',
  '  #hmdmhmdmmmdmddmmmdmh#',
  ' #shmmdd##thhmmdd##hhmdd#',
  '#hmmd##shmmddd##hmmmdmddd#',
  '##dddhmmdmddd#tmmdmdd###s#',
  '  ##s####dd###hmd##s#',
  '         ##  ####',
];
const STONE: Record<string, string> = {
  '#': '#181425', d: '#30334e', m: '#515d79', h: '#8797ac',
  s: '#e8b796', t: '#b9dbe1',
};
const MOUTH_Y = 37;
const PLUME_WIDTH = 144;
const FRAMES = 36;
const frames: HTMLCanvasElement[] = [];
let chimney: HTMLCanvasElement | undefined;

function surface(width: number, height: number): CanvasRenderingContext2D {
  const c = document.createElement('canvas');
  c.width = width;
  c.height = height;
  const g = c.getContext('2d');
  if (!g) throw new Error('2d context unavailable');
  return g;
}

function drawChimney(ctx: CanvasRenderingContext2D, x: number, y: number): void {
  if (!chimney) {
    const g = surface(26, ROCK.length);
    ROCK.forEach((row, py) => {
      for (let px = 0; px < row.length; px++) {
        if (row[px] === ' ') continue;
        g.fillStyle = STONE[row[px]];
        g.fillRect(px, py, 1, 1);
      }
    });
    chimney = g.canvas;
  }
  ctx.drawImage(chimney, x - 39, y - MOUTH_Y - 7, 78, ROCK.length * 3);
}

// Flow starts narrow at the opening, splitting into a broad, translucent
// current. Use the same wave for the suspended particles and the water.
function drift(rise: number, phase: number): number {
  return rise * (5 * Math.sin(10 * rise - phase) + 3 * Math.sin(24 * rise - phase * 2));
}

function plumeFrame(frame: number): HTMLCanvasElement {
  const height = 220;
  const g = surface(72, height);
  const t = frame / FRAMES;
  const phase = t * Math.PI * 2;
  for (let row = 0; row < height; row++) {
    const rise = row / height;
    const y = height - 1 - row;
    const middle = 36 + drift(rise, phase);
    const width = 4 + Math.sqrt(rise) * (14 + 3 * Math.sin(rise * 28 - phase * 2));
    const fade = (1 - rise) ** 2;
    g.globalAlpha = 0.32 * fade;
    g.fillStyle = '#73bed3';
    g.fillRect(Math.round(middle - width), y, Math.round(width * 2), 1);
    for (let jet = -1; jet <= 1; jet++) {
      const offset = jet * 0.55 + 0.18 * Math.sin(rise * 36 + jet * 2 - phase * 3);
      const jetWidth = Math.round(width * 0.35);
      g.globalAlpha = fade * (0.32 + 0.14 * Math.sin(rise * 42 - phase * 4 + jet));
      g.fillStyle = jet ? '#73bed3' : '#adf4fa';
      g.fillRect(Math.round(middle + offset * width - jetWidth / 2), y, jetWidth, 1);
    }
  }

  // Pixel bubbles: a shaded lower lip, clear center and glint at upper left.
  // Offsets are stable across the loop, independent of the simulation RNG.
  for (let i = 0; i < 80; i++) {
    const rise = (hash32(i, 1) % 1000 / 1000 + t) % 1;
    const lane = (hash32(i, 2) % 201 - 100) / 100;
    const spread = 3 + Math.sqrt(rise) * 20;
    const x = Math.round(36 + drift(rise, phase) + lane * spread + Math.sin(rise * 23 + i) * 2);
    const y = height - 1 - Math.round(rise * height);
    g.globalAlpha = Math.min(1, (1 - rise) * 3);
    if (i % 4 === 0) {
      g.fillStyle = '#73bed3';
      g.fillRect(x - 1, y + 2, 3, 1);
      g.fillRect(x + 2, y - 1, 1, 3);
      g.fillStyle = '#cffaff';
      g.fillRect(x - 2, y - 1, 1, 3);
      g.fillRect(x - 1, y - 2, 3, 1);
      g.fillRect(x - 1, y - 1, 1, 1);
    } else {
      g.fillStyle = i % 2 ? '#cffaff' : '#73bed3';
      const size = i % 3 ? 1 : 2;
      g.fillRect(x, y, size, size);
    }
  }
  return g.canvas;
}

function drawPlume(
  ctx: CanvasRenderingContext2D, x: number, y: number, strength: number, time: number, id: number,
): void {
  // All vents share one bounded animation; offset their phases and scale at draw time.
  const frame = (Math.floor(time * 14) + id * 13) % FRAMES;
  const image = frames[frame] ??= plumeFrame(frame);
  const height = Math.round(Math.min(520, 120 + strength * 40));
  ctx.drawImage(image, x - PLUME_WIDTH / 2, y - MOUTH_Y - height, PLUME_WIDTH, height);
}

// Vents are fixed to the floor. Trace just the columns under each vent once,
// matching the rounded pixel edge used when painting the sand.
const waterMasks = new WeakMap<Vent, Path2D>();

export function drawVent(
  ctx: CanvasRenderingContext2D, world: World, vent: Vent, time: number, showNutrients: boolean,
): void {
  const x = Math.round(vent.x);
  const y = Math.round(vent.y);
  let mask = waterMasks.get(vent);
  if (!mask) {
    mask = new Path2D();
    const left = x - PLUME_WIDTH / 2;
    const right = left + PLUME_WIDTH;
    mask.moveTo(left, 0);
    for (let col = left; col < right; col++) {
      const floor = Math.round(world.groundY(col));
      mask.lineTo(col, floor);
      mask.lineTo(col + 1, floor);
    }
    mask.lineTo(right, 0);
    mask.closePath();
    waterMasks.set(vent, mask);
  }
  ctx.save();
  ctx.clip(mask);
  drawChimney(ctx, x, y);
  if (!showNutrients) drawPlume(ctx, x, y, vent.strength, time, vent.id);
  ctx.restore();
}
