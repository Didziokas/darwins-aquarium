import type { Coral, Fish, Plant } from '../core/types';
import { creatureSprite } from '../render/renderer';
import { TICK_HZ } from '../core/config';
import { plantAnchorGap, plantMaturityRemaining, PLANT_STARVATION_TICKS } from '../sim/entities/plant';
import { LEGACY_OUTPUT_START, MOTOR, IO } from '../sim/genome';
import { TISSUE_CAP } from '../sim/feeding';
import { broodScore, eligibleFish, eliteScore } from '../sim/elites';
import type { World } from '../sim/world';
import { mountBrainView } from './brain-view';

export { brainLinkColor, brainActivationColor, brainInputLabel, brainOutputLabel,
  BRAIN_POS_RGB, BRAIN_NEG_RGB, BRAIN_OFF_RGB } from './brain-view';

export type Creature = Fish | Plant | Coral;

export function findCreature(world: World, id: number): Creature | null {
  return world.fish.find(e => e.id === id) ?? world.plants.find(e => e.id === id)
    ?? world.corals.find(e => e.id === id) ?? null;
}

export interface InspectorHandle {
  update(world: World, selectionId: number, timeSeconds: number): void;
}

/** Flora think on a staggered 20-tick schedule; fish track their last thought. */
export function brainActivationTick(e: Creature, worldTick: number): number {
  if (e.kind === 'fish') return e.lastActivationTick;
  const age = ((worldTick - 1 - e.id % 20) % 20 + 20) % 20;
  return Math.max(0, worldTick - age);
}

export interface EffectiveFishOutput {
  thrust: number;
  turn: number;
  overridden: boolean;
}

export function effectiveFishOutput(e: Fish): EffectiveFishOutput {
  if (e.out.length === IO.fish.outputs) {
    const dx = e.out[MOTOR.x], dy = e.out[MOTOR.y];
    const diff = dx || dy ? Math.atan2(dy, dx) - e.heading : 0;
    return { thrust: e.out[MOTOR.thrust], turn: Math.atan2(Math.sin(diff), Math.cos(diff)), overridden: false };
  }
  const acts = e.brain.activationMap();
  const thrust = e.out[0] ?? 0;
  const turn = e.out[1] ?? 0;
  return {
    thrust, turn,
    overridden: Math.abs((acts.get(LEGACY_OUTPUT_START) ?? 0) - thrust) > 0.02
      || Math.abs((acts.get(LEGACY_OUTPUT_START + 1) ?? 0) - turn) > 0.02,
  };
}

/** The genome is fixed for the creature's lifetime. */
function showGenes(grid: HTMLElement, e: Creature): void {
  const { traits, appearance } = e.genome;
  grid.replaceChildren();
  function row(name: string, value: string | number): void {
    const label = document.createElement('span');
    const text = document.createElement('span');
    label.textContent = name;
    text.textContent = typeof value === 'number' ? value.toFixed(2) : value;
    grid.append(label, text);
  }
  for (const key of ['size', 'resistance', 'vision', 'repro', 'lifespan', 'mutation'] as const) row(key, traits[key]);
  if (e.kind === 'fish') {
    const { diet, young } = traits;
    const kind = diet <= 0.33 ? 'herbivore' : diet <= 0.67 ? 'omnivore' : 'carnivore';
    row('diet', `${kind} · ${diet.toFixed(2)}`);
    row('bite force', traits.biteForce);
    const pref = traits.preyPreference ?? 0.5;
    row('prey preference', `${pref === 0.5 ? 'nearest' : pref > 0.5 ? 'herbivores' : 'carnivores'} · ${pref.toFixed(2)}`);
    row('defense', traits.defense);
    row('camouflage', traits.camouflage ?? 0.5);
    row('perception', traits.perception ?? 0.5);
    row('repro energy', traits.reproEnergy);
    row('young', `${2 + Math.round(young * 2)} · ${young.toFixed(2)}`);
  } else row('toxicity', traits.toxicity);
  for (const key of ['hue', 'bodyDepth', 'tailKind', 'patternKind'] as const) row(key, appearance[key]);
  if (e.kind === 'plant') row('anchor gap', `${plantAnchorGap(appearance.anchor).toFixed(1)} px`);
}

export function mountInspector(root: HTMLElement, onClear: () => void): InspectorHandle {
  root.innerHTML = `
    <p class="hint">Select a creature to inspect its genes and brain.</p>
    <div class="panel inspector-panel" hidden>
      <div class="panel-title"><span id="ins-kind"></span><button id="clear-selection">Close</button></div>
      <canvas id="sprite-preview" width="240" height="104"></canvas>
      <div id="ins-status"></div>
      <div class="energy-bar"><div id="energy-fill"></div></div>
      <button id="open-brain">Explore brain<canvas id="brain-canvas" width="260" height="156"></canvas></button>
      <p id="ins-brain-tick"></p><p id="ins-brain-eff"></p>
      <div class="panel-title">Genes</div><div class="stat-grid" id="gene-grid"></div>
    </div>`;
  const hint = root.querySelector<HTMLElement>('.hint')!;
  const panel = root.querySelector<HTMLElement>('.inspector-panel')!;
  const kind = root.querySelector<HTMLElement>('#ins-kind')!;
  const status = root.querySelector<HTMLElement>('#ins-status')!;
  const energy = root.querySelector<HTMLElement>('#energy-fill')!;
  const genes = root.querySelector<HTMLElement>('#gene-grid')!;
  const tick = root.querySelector<HTMLElement>('#ins-brain-tick')!;
  const effective = root.querySelector<HTMLElement>('#ins-brain-eff')!;
  const preview = root.querySelector<HTMLCanvasElement>('#sprite-preview')!.getContext('2d')!;
  preview.imageSmoothingEnabled = false;
  const brain = mountBrainView(root);
  root.querySelector<HTMLButtonElement>('#clear-selection')!.onclick = onClear;
  let selected: Creature | null = null;

  return {
    update(world, selectionId, time) {
      const e = selectionId < 0 ? null : findCreature(world, selectionId);
      if (e !== selected) {
        selected = e;
        panel.hidden = !e;
        hint.hidden = !!e;
        brain.select(e);
        if (e) {
          kind.textContent = `${e.kind} · species ${e.genome.speciesId}`;
          showGenes(genes, e);
        }
      }
      if (!e || root.closest('[hidden], .immersive')) return;
      const sprite = creatureSprite(e, time);
      const scale = Math.min(4, 240 / sprite.width, 104 / sprite.height);
      const w = Math.round(sprite.width * scale);
      const h = Math.round(sprite.height * scale);
      preview.clearRect(0, 0, 240, 104);
      preview.drawImage(sprite, Math.floor((240 - w) / 2), Math.floor((104 - h) / 2), w, h);
      const lines = [`Age ${e.age.toFixed(1)} s · Offspring ${e.offspring}`];
      effective.hidden = e.kind !== 'fish';
      if (e.kind === 'fish') {
        lines.push(`Length ${e.size.toFixed(1)} px · ${e.cooldown ? `Feeding in ${(e.cooldown / TICK_HZ).toFixed(2)} s` : 'Ready to feed'}`,
          `Distance ${Math.round(e.distance)} px · Food ${Math.round(e.foodEnergy)} E`,
          `Travel credit ${Math.round(e.weightedDistance)} px · Given to young ${e.offspringEnergy.toFixed(1)} E`,
          `From fish prey: ${e.preyEnergy.toFixed(1)} E · Scavenged: ${e.scavengedEnergy.toFixed(1)} E`,
          `Body tissue: ${e.tissueEnergy.toFixed(2)} / ${(TISSUE_CAP * e.maxEnergy).toFixed(2)} E`,
          `Elite score ${eliteScore(e).toFixed(1)} / 100 · ${eligibleFish(e) ? 'Eligible' : 'Not yet eligible'}`,
          `Hiding: ${e.hiding ? 'yes' : 'no'} · Carrying seed: ${e.carriedSeed ? 'yes' : 'no'}`,
          `Excreta ${e.excreta.toFixed(2)} E · Wounds ${e.wounds.toFixed(2)}`);
        const out = effectiveFishOutput(e);
        const brood = world.broods.get(e.id);
        if (brood) lines.push(`Brood score ${broodScore(brood).toFixed(1)} / 100 · ${brood.survivors}/${brood.born} reached 10 s · ${brood.fed} fed · ${brood.pending.length} growing`);
        effective.textContent = `Face (${e.out[MOTOR.x].toFixed(2)}, ${e.out[MOTOR.y].toFixed(2)}) · Thrust ${out.thrust.toFixed(2)} · Brake ${e.out[MOTOR.brake].toFixed(2)} · Bite ${e.out[MOTOR.bite].toFixed(2)} · Reproduce ${e.out[MOTOR.reproduce].toFixed(2)}`;
      } else if (e.kind === 'plant') {
        const nutrients = e.nutrient > 0 && e.nutrient < 0.01 ? '<0.01' : e.nutrient.toFixed(2);
        lines.push(`Nutrients ${nutrients} / ${Math.round(e.nutrientMax)}`);
        if (e.starvationTicks) {
          const seconds = Math.ceil((PLANT_STARVATION_TICKS - e.starvationTicks) / TICK_HZ);
          lines.push(`Starving · ${seconds} s to recover`);
        }
        const remaining = plantMaturityRemaining(e);
        if (remaining > 0) lines.push(`Matures in ${Math.ceil(remaining)} s`);
      }
      lines.push(`Energy ${Math.round(e.energy)} / ${Math.round(e.maxEnergy)}`);
      status.textContent = lines.join('\n');
      energy.style.width = `${Math.max(0, Math.min(1, e.energy / e.maxEnergy)) * 100}%`;
      const thought = brainActivationTick(e, world.tick);
      tick.textContent = `${e.brain.nodeCount} nodes · ${e.brain.enabledEdgeCount} active links · Efficiency ${e.brain.efficiency.toFixed(2)}\nLast thought: ${thought ? `tick ${thought}` : 'pending'}`;
      brain.update();
    },
  };
}
