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

/** Index vertical plant stems by column and by every row they cross. A
 * rectangle query intersects the two sets of plant indices, so a tall plant
 * appears only once and floating-point sums keep their original array order. */
export class StemIndex {
  private readonly columns: Uint32Array;
  private readonly rows: Uint32Array;
  private readonly stride: number;
  private readonly lastColumn: number;
  private readonly lastRow: number;
  private words = 0;

  constructor(private readonly cell: number, capacity: number) {
    this.stride = Math.ceil(capacity / 32);
    this.lastColumn = Math.floor(WORLD_W / cell);
    this.lastRow = Math.floor(WORLD_H / cell);
    this.columns = new Uint32Array((this.lastColumn + 1) * this.stride);
    this.rows = new Uint32Array((this.lastRow + 1) * this.stride);
  }

  clear(): void {
    this.columns.fill(0);
    this.rows.fill(0);
    this.words = 0;
  }

  insert(index: number, x: number, y: number, height: number): void {
    const word = index >>> 5;
    if (word >= this.stride) throw new RangeError('Plant index exceeds capacity');
    const bit = 1 << (index & 31);
    this.words = Math.max(this.words, word + 1);
    const col = clamp(Math.floor(x / this.cell), 0, this.lastColumn);
    this.columns[col * this.stride + word] |= bit;
    const first = clamp(Math.floor((y - height) / this.cell), 0, this.lastRow);
    const last = clamp(Math.floor(y / this.cell), 0, this.lastRow);
    for (let r = first; r <= last; r++) this.rows[r * this.stride + word] |= bit;
  }

  query(x: number, y: number, radius: number, out: Int32Array): number {
    const r = Math.ceil(radius / this.cell);
    const col = clamp(Math.floor(x / this.cell), 0, this.lastColumn);
    const row = clamp(Math.floor(y / this.cell), 0, this.lastRow);
    const left = Math.max(0, col - r) * this.stride;
    const right = Math.min(this.lastColumn, col + r) * this.stride;
    const top = Math.max(0, row - r) * this.stride;
    const bottom = Math.min(this.lastRow, row + r) * this.stride;
    let count = 0;
    for (let word = 0; word < this.words; word++) {
      let rows = 0;
      for (let i = top; i <= bottom; i += this.stride) rows |= this.rows[i + word];
      if (!rows) continue;
      let cols = 0;
      for (let i = left; i <= right; i += this.stride) cols |= this.columns[i + word];
      let hits = rows & cols;
      while (hits) {
        out[count++] = (word << 5) + 31 - Math.clz32(hits & -hits);
        hits &= hits - 1;
      }
    }
    return count;
  }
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
  /** Per-row occupancy bitmask over columns (valid while cols <= 32). */
  private rowMask: Uint32Array;
  private count = 0;

  constructor(cellSize: number) {
    this.cellSize = cellSize;
    // +1 margin so the clamped world-edge coordinate stays inside the grid
    this.cols = Math.floor(WORLD_W / cellSize) + 1;
    this.rows = Math.floor(WORLD_H / cellSize) + 1;
    this.head = new Int32Array(this.cols * this.rows).fill(-1);
    this.rowMask = new Uint32Array(this.rows);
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
    this.rowMask.fill(0);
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
    if (this.cols <= 32) {
      const cy = (cell / this.cols) | 0;
      this.rowMask[cy] |= 1 << (cell - cy * this.cols);
    }
  }

  /**
   * Allocation-free variant of `query` for the hot path: fills the caller's
   * preallocated `out` with stored ids/indices and returns the count (no
   * push, no clear, no per-query garbage). Same cell coverage as `query`: the
   * covered square always extends at least ceil(radius / cellSize) * cellSize
   * past the query point on every side, so anything within `radius` is found.
   */
  queryCount(x: number, y: number, radius: number, out: Int32Array): number {
    if (this.count === 0) return 0; // empty index: no cell scan at all
    const r = Math.ceil(radius / this.cellSize);
    const cx = Math.min(this.cols - 1, Math.max(0, Math.floor(x / this.cellSize)));
    const cy = Math.min(this.rows - 1, Math.max(0, Math.floor(y / this.cellSize)));
    const x0 = Math.max(0, cx - r);
    const x1 = Math.min(this.cols - 1, cx + r);
    const y0 = Math.max(0, cy - r);
    const y1 = Math.min(this.rows - 1, cy + r);
    let n = 0;
    if (this.cols > 32) {
      // bitmask per row impossible: general nested scan
      for (let gy = y0; gy <= y1; gy++) {
        const rowBase = gy * this.cols;
        for (let gx = x0; gx <= x1; gx++) {
          let slot = this.head[rowBase + gx];
          while (slot !== -1) {
            // defensive capacity guard (buffers are sized from the population
            // caps by the caller, so this never triggers in practice)
            if (n >= out.length) return n;
            out[n++] = this.ids[slot];
            slot = this.links[slot];
          }
        }
      }
      return n;
    }
    // occupied-column bitmask per row: visit only occupied cells of the query
    // rectangle, in the same ascending-gx-per-row order as the nested scan
    const width = x1 - x0 + 1;
    const xmask = width >= 32 ? -1 : ((1 << width) - 1) << x0;
    for (let gy = y0; gy <= y1; gy++) {
      let mask = this.rowMask[gy] & xmask;
      const rowBase = gy * this.cols;
      while (mask !== 0) {
        const bit = mask & -mask;
        mask ^= bit;
        let slot = this.head[rowBase + (31 - Math.clz32(bit))];
        while (slot !== -1) {
          if (n >= out.length) return n;
          out[n++] = this.ids[slot];
          slot = this.links[slot];
        }
      }
    }
    return n;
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
export function integrateFish(f: Fish, dt: number, config: WorldConfig, power?: number): void {
  const thrust = power ?? clamp(f.out[0] ?? 0, 0, 1);
  if (power === undefined) {
    const turn = clamp(f.out[1] ?? 0, -1, 1);
    f.heading = wrapAngle(f.heading + turn * (12 / (6 + f.size)) * dt);
  }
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
  const halfX = Math.min(f.size, WORLD_W) / 2;
  const halfY = Math.min(f.size, WORLD_H) / 2;
  f.x = clamp(f.x, halfX, WORLD_W - halfX);
  f.y = clamp(f.y, halfY, WORLD_H - halfY);
}
