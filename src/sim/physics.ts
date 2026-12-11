import { WORLD_H, WORLD_W } from '../core/config';
import type { WorldConfig } from '../core/config';
import type { Fish } from '../core/types';

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export function wrapAngle(h: number): number {
  h %= 2 * Math.PI;
  if (h > Math.PI) h -= 2 * Math.PI;
  else if (h < -Math.PI) h += 2 * Math.PI;
  return h;
}

/**
 * Flat spatial grid: one Int32Array of cell heads plus a per-slot linked-list
 * `next` array, rebuilt each tick. Zero allocation per insert/query; `out` is
 * caller-owned and reused. Coordinates are clamped to the world grid (entities
 * never leave world bounds, but clamping keeps edge coordinates in range).
 */
export class SpatialHash {
  private cellSize: number;
  private cols: number;
  private rows: number;
  private head: Int32Array;
  private links: Int32Array;
  private ids: Int32Array;
  private count = 0;

  constructor(cellSize: number) {
    this.cellSize = cellSize;
    // +1 margin so the clamped world-edge coordinate stays inside the grid
    this.cols = Math.floor(WORLD_W / cellSize) + 1;
    this.rows = Math.floor(WORLD_H / cellSize) + 1;
    this.head = new Int32Array(this.cols * this.rows).fill(-1);
    this.links = new Int32Array(256);
    this.ids = new Int32Array(256);
  }

  private cellIndex(x: number, y: number): number {
    const cx = Math.min(this.cols - 1, Math.max(0, Math.floor(x / this.cellSize)));
    const cy = Math.min(this.rows - 1, Math.max(0, Math.floor(y / this.cellSize)));
    return cy * this.cols + cx;
  }

  clear(): void {
    this.head.fill(-1);
    this.count = 0;
  }

  insert(id: number, x: number, y: number): void {
    if (this.count === this.ids.length) {
      const cap = this.ids.length * 2;
      const grownIds = new Int32Array(cap);
      grownIds.set(this.ids);
      this.ids = grownIds;
      const grownLinks = new Int32Array(cap);
      grownLinks.set(this.links);
      this.links = grownLinks;
    }
    const slot = this.count++;
    this.ids[slot] = id;
    const cell = this.cellIndex(x, y);
    this.links[slot] = this.head[cell];
    this.head[cell] = slot;
  }

  /** Ids whose cell or neighbor cells intersect the circle; resets then fills `out`. */
  query(x: number, y: number, radius: number, out: number[]): void {
    out.length = 0;
    const r = Math.ceil(radius / this.cellSize);
    const cx = Math.min(this.cols - 1, Math.max(0, Math.floor(x / this.cellSize)));
    const cy = Math.min(this.rows - 1, Math.max(0, Math.floor(y / this.cellSize)));
    const x0 = Math.max(0, cx - r);
    const x1 = Math.min(this.cols - 1, cx + r);
    const y0 = Math.max(0, cy - r);
    const y1 = Math.min(this.rows - 1, cy + r);
    for (let gy = y0; gy <= y1; gy++) {
      const rowBase = gy * this.cols;
      for (let gx = x0; gx <= x1; gx++) {
        let slot = this.head[rowBase + gx];
        while (slot !== -1) {
          out.push(this.ids[slot]);
          slot = this.links[slot];
        }
      }
    }
  }
}

/**
 * One fish movement step: turn + thrust (read from f.out, written by the last
 * think), quadratic drag, integration, bounds clamp and heading wrap.
 */
export function integrateFish(f: Fish, dt: number, config: WorldConfig): void {
  const thrust = clamp(f.out[0] ?? 0, 0, 1);
  const turn = clamp(f.out[1] ?? 0, -1, 1);
  f.heading = wrapAngle(f.heading + turn * 1.0 * (12 / (6 + f.size)) * dt);
  const accel = 120 * thrust * (10 / (4 + f.size));
  f.vx += Math.cos(f.heading) * accel * dt;
  f.vy += Math.sin(f.heading) * accel * dt;
  const speed2 = f.vx * f.vx + f.vy * f.vy;
  if (speed2 > 0) {
    // Quadratic drag a = drag * v * |v| / mass; never let drag reverse the velocity.
    const speed = Math.sqrt(speed2);
    const drop = ((config.drag * speed) / f.mass) * speed * dt;
    const scale = drop >= speed ? 0 : 1 - drop / speed;
    f.vx *= scale;
    f.vy *= scale;
  }
  f.x += f.vx * dt;
  f.y += f.vy * dt;
  const half = f.size / 2;
  f.x = clamp(f.x, half, WORLD_W - half);
  f.y = clamp(f.y, half, WORLD_H - half);
}
