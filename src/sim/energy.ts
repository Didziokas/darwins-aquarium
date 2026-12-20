import { WORLD_H } from '../core/config';
import type { WorldConfig } from '../core/config';
import type { AmbientGrid, Fish, GroundGrid, Vent } from '../core/types';
import { ADULT_SECONDS } from './elites';

/** Light falls off exponentially with depth: exp(-kLight * y / H) * light. */
export function lightAt(y: number, config: WorldConfig): number {
  return Math.exp((-config.kLight * y) / WORLD_H) * config.light;
}

/**
 * P_move = moveCostK * (1/eta) * 0.5 * m * v^2 over dt, where eta is the
 * computed brain efficiency (derived from compiled brain size: nodes +
 * enabled edges, log-scaled, clamped 0.5..1.5). Swimming displacement is
 * recorded after integration + seek surge + terrain clamps, before the
 * free drift supplied by vents. A focused dragonfly chase in the surface
 * band costs half the usual movement energy at the same speed.
 */
export function moveCost(f: Fish, dt: number, config: WorldConfig): number {
  const eta = f.brain.efficiency;
  const cost = (config.moveCostK * (1 / eta) * 0.5 * f.mass * f.lastSpeed * f.lastSpeed) * dt;
  return f.surfaceChase ? cost * 0.5 : f.herbivoreChase ? cost * 0.75 : cost;
}

/** P_basal = basal * m^0.75 over dt. */
export function basalCost(mass: number, dt: number, config: WorldConfig): number {
  return config.basal * Math.pow(mass, 0.75) * dt;
}

/** Minimum fish upkeep in E/s before resistance, phased in during growth. */
export const FISH_BASAL_FLOOR = 0.16;

export function fishBasalCost(f: Pick<Fish, 'mass' | 'age'>, dt: number, config: WorldConfig): number {
  if (config.basal === 0) return 0;
  const floor = FISH_BASAL_FLOOR * dt * Math.min(1, f.age / ADULT_SECONDS);
  return Math.max(basalCost(f.mass, dt, config), floor);
}

/** Plant basal metabolism uses plantBasal (plants do not swim). */
export function plantBasalCost(mass: number, dt: number, config: WorldConfig): number {
  return config.plantBasal * Math.pow(mass, 0.75) * dt;
}

/**
 * Exponential basal-cost multiplier from toxin carrying and immune upkeep.
 * Equals 1 exactly at toxicity = resistance = 0; rises convexly with either.
 */
export function basalMultiplier(
  toxicity: number,
  resistance: number,
  config: WorldConfig,
): number {
  const tox = config.toxBasalScale * (Math.exp(config.toxBasalK * toxicity) - 1);
  const res = config.resBasalScale * (Math.exp(config.resBasalK * resistance) - 1);
  return 1 + tox + res;
}

/** Sum of vent influence at (x, y): strength * (1 - d/radius) per vent in range. */
export function ventTrickle(vents: Vent[], x: number, y: number): number {
  let total = 0;
  for (let i = 0; i < vents.length; i++) {
    const v = vents[i];
    const dx = x - v.x;
    const dy = y - v.y;
    const d = Math.sqrt(dx * dx + dy * dy);
    if (d < v.radius) total += v.strength * (1 - d / v.radius);
  }
  return total;
}

function cellIndex(grid: AmbientGrid, x: number, y: number): number {
  const cx = Math.min(grid.cols - 1, Math.max(0, Math.floor(x / grid.cell)));
  const cy = Math.min(grid.rows - 1, Math.max(0, Math.floor(y / grid.cell)));
  return cy * grid.cols + cx;
}

export function ambientAt(grid: AmbientGrid, x: number, y: number): number {
  return grid.values[cellIndex(grid, x, y)];
}

export function ambientAdd(grid: AmbientGrid, x: number, y: number, energy: number): void {
  grid.values[cellIndex(grid, x, y)] += energy;
}

function groundIndex(grid: GroundGrid, x: number): number {
  return Math.min(grid.cols - 1, Math.max(0, Math.floor(x / grid.cell)));
}

/** Nutrient energy in the ground grid column containing x. */
export function groundAt(grid: GroundGrid, x: number): number {
  return grid.values[groundIndex(grid, x)];
}

/** Deposit nutrient energy into the ground grid column containing x. */
export function groundAdd(grid: GroundGrid, x: number, energy: number): void {
  grid.values[groundIndex(grid, x)] += energy;
}
