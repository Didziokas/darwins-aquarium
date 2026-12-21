import { PANEL_CAP_MAX, type World } from '../sim/world';
import { fitFishFloors } from '../core/config';
import { PLANT_SOFT_LIMIT } from '../sim/entities/plant';
import { fishFamily } from '../render/palette';

export interface PanelCallbacks {
  reseed(seed?: number): void;
  setSpeed(speed: number): void;
  save(): void;
  load(): void;
  exportFile(): void;
  importFile(file: File): void;
  setNutrients(on: boolean): void;
  onFastForward(): void;
  notify(message: string): void;
}

export interface PanelHandle {
  refresh(): void;
  setSpeed(speed: number): void;
  setNutrients(on: boolean): void;
  showOverview(): void;
}

const SPEEDS = [0, 1, 2, 4, 8, 16, 32];
const LIMITS = [
  ['maxFish', 'Fish maximum'], ['minHerbivores', 'Herbivore minimum'],
  ['minOmnivores', 'Omnivore minimum'], ['minCarnivores', 'Carnivore minimum'],
  ['maxPlants', 'Plant maximum'], ['minPlants', 'Plant minimum'],
  ['maxCorals', 'Coral maximum'], ['maxFoods', 'Food maximum'], ['maxCorpses', 'Corpse maximum'],
] as const;
const SWITCHES = [
  ['eliteSpawning', 'Spawn from elite genomes'], ['eliteFish', 'Fish'],
  ['elitePlants', 'Plants'], ['eliteCorals', 'Corals'], ['dragonflySpawns', 'Spawn dragonflies'],
] as const;

function pressed(button: HTMLButtonElement, on: boolean): void {
  button.classList.toggle('active', on);
  button.setAttribute('aria-pressed', String(on));
}

export function mountPanels(root: HTMLElement, getWorld: () => World, cb: PanelCallbacks): PanelHandle {
  const byId = <T extends HTMLElement = HTMLElement>(id: string) => root.querySelector<T>('#' + id)!;
  const tabs = Array.from(root.querySelectorAll('nav button'), button => ({
    button: button as HTMLButtonElement, section: byId(button.getAttribute('aria-controls')!),
  }));
  function show(id: string): void {
    for (const { button, section } of tabs) {
      section.hidden = section.id !== id;
      pressed(button, !section.hidden);
      if (!section.hidden) section.scrollTop = 0;
    }
  }
  for (const { button, section } of tabs) button.onclick = () => show(section.id);
  show('overview');

  const restore = document.querySelector<HTMLButtonElement>('.ui-restore')!;
  function hideControls(hidden: boolean): void {
    root.classList.toggle('immersive', hidden);
    restore.hidden = !hidden;
  }
  byId('hide-ui-btn').onclick = () => hideControls(true);
  restore.onclick = () => hideControls(false);
  window.addEventListener('keydown', ev => {
    if (ev.key.toLowerCase() !== 'h' || ev.repeat || ev.ctrlKey || ev.metaKey || ev.altKey) return;
    if (ev.target instanceof HTMLInputElement || document.querySelector('dialog[open]')) return;
    hideControls(restore.hidden === true);
  });

  const speedButtons = SPEEDS.map(speed => {
    const button = document.createElement('button');
    button.textContent = speed ? `${speed}×` : 'Pause';
    button.onclick = () => cb.setSpeed(speed);
    byId('speed-buttons').append(button);
    return button;
  });
  const nutrients = byId<HTMLButtonElement>('nutrients-btn');
  function setNutrients(on: boolean): void {
    pressed(nutrients, on);
    cb.setNutrients(on);
  }
  nutrients.onclick = () => setNutrients(!nutrients.classList.contains('active'));
  byId('ff-open').onclick = cb.onFastForward;
  byId('save-btn').onclick = cb.save;
  byId('load-btn').onclick = cb.load;
  byId('export-btn').onclick = cb.exportFile;
  const file = byId<HTMLInputElement>('import-file');
  byId('import-btn').onclick = () => file.click();
  file.onchange = () => {
    if (file.files?.[0]) cb.importFile(file.files[0]);
    file.value = '';
  };

  const seed = byId<HTMLInputElement>('seed-input');
  byId('reseed-btn').onclick = () => {
    if (seed.reportValidity() && Number.isSafeInteger(seed.valueAsNumber)) cb.reseed(seed.valueAsNumber);
    else cb.notify('Enter a whole number for the seed.');
  };
  byId('random-btn').onclick = () => cb.reseed();
  const light = byId<HTMLInputElement>('light-slider');
  light.oninput = () => { getWorld().config.light = light.valueAsNumber; };

  byId('world').insertAdjacentHTML('beforeend', `
    <div class="panel limits-panel">
      <div class="panel-title">Population limits</div>
      ${LIMITS.map(([key, name]) => `<label>${name}<input id="${key}" type="number" min="0" max="${PANEL_CAP_MAX}" inputmode="numeric"></label>`).join('')}
      <p>After startup, each diet below its minimum can receive one replacement every 5 simulated seconds if there is a safe entry point. Set a minimum to 0 to disable that top-up.</p>
      <p>Below the plant minimum, up to 8 seedlings arrive every 10 simulated seconds. New plants mature in 30–60 seconds.</p>
      <p>Root competition slows reproduction as the tank approaches ${PLANT_SOFT_LIMIT} plants. The plant maximum is a separate hard limit.</p>
      <p>Lowering a maximum removes the oldest excess creatures immediately.</p>
      <button id="apply-limits-btn">Apply limits</button>
    </div>
    <div class="panel"><div class="panel-title">Spawning</div>
      ${SWITCHES.map(([key, name]) => `<label>${name}<input type="checkbox" id="${key}"></label>`).join('')}
    </div>`);
  const limits = LIMITS.map(([key]) => ({ key, input: byId<HTMLInputElement>(key) }));
  const toggles = SWITCHES.map(([key]) => ({ key, input: byId<HTMLInputElement>(key) }));
  function syncFields(world: World): void {
    seed.value = String(world.config.seed);
    light.value = String(world.config.light);
    for (const { key, input } of limits) input.value = String(world.config[key]);
    for (const { key, input } of toggles) input.checked = world.config[key];
    syncEliteTypes();
  }
  function syncEliteTypes(): void {
    for (const { key, input } of toggles) {
      if (key !== 'eliteSpawning' && key !== 'dragonflySpawns') input.disabled = !getWorld().config.eliteSpawning;
    }
  }
  for (const { key, input } of toggles) {
    input.onchange = () => {
      getWorld().config[key] = input.checked;
      syncEliteTypes();
    };
  }
  byId('apply-limits-btn').onclick = () => {
    const world = getWorld();
    const config = world.config;
    for (const { key, input } of limits) {
      const n = input.valueAsNumber;
      if (Number.isFinite(n)) config[key] = Math.max(0, Math.min(PANEL_CAP_MAX, Math.floor(n)));
    }
    const scaled = config.minHerbivores + config.minOmnivores + config.minCarnivores > config.maxFish;
    fitFishFloors(config);
    config.minPlants = Math.min(config.minPlants, config.maxPlants);
    world.enforcePopulationCaps();
    for (const { key, input } of limits) input.value = String(config[key]);
    cb.notify(scaled ? 'Diet minimums scaled to fit the fish maximum.' : 'Population limits applied.');
  };

  const stats = ['tick', 'fish', 'plants', 'corals', 'foods', 'corpses', 'births', 'deaths', 'energy']
    .map(name => byId('stat-' + name));
  const diets = ['herbivores', 'omnivores', 'carnivores'].map(name => byId('stat-' + name));
  const bars = root.querySelectorAll<HTMLElement>('.diet-bar i');
  const overview = byId('overview');
  const roster = byId('roster-rows');
  let rosterKey = '';
  let displayedWorld: World | undefined;
  return {
    showOverview: () => show('overview'),
    setNutrients,
    setSpeed(speed) {
      speedButtons.forEach((button, i) => pressed(button, SPEEDS[i] === speed));
      byId('live-state').textContent = speed ? `Live · ${speed}×` : 'Paused';
    },
    refresh() {
      const world = getWorld();
      if (world !== displayedWorld) {
        displayedWorld = world;
        syncFields(world);
      }
      if (overview.hidden || root.classList.contains('immersive')) return;
      const s = world.stats();
      const values = [`Tick ${s.tick}`, s.fish, s.plants, s.corals, s.foods, s.corpses, s.births, s.deaths, s.totalFishEnergy.toFixed(0)];
      stats.forEach((el, i) => {
        if (el.textContent !== String(values[i])) el.textContent = String(values[i]);
      });
      [s.fishHerbivore, s.fishOmnivore, s.fishCarnivore].forEach((n, i) => {
        if (diets[i].textContent === String(n)) return;
        diets[i].textContent = String(n);
        bars[i].style.flexGrow = String(n);
      });
      const rows = world.speciesRoster().sort((a, b) => b.count - a.count).slice(0, 8);
      const key = rows.map(r => `${r.type}:${r.id}:${r.count}:${r.avgHue.toFixed(3)}`).join(',');
      if (key === rosterKey) return;
      rosterKey = key;
      roster.replaceChildren();
      for (const r of rows) {
        const row = document.createElement('div');
        row.className = 'roster-row';
        const swatch = document.createElement('span');
        swatch.className = 'swatch';
        swatch.style.background = `rgb(${fishFamily(r.avgHue).base.slice(0, 3).join(',')})`;
        const count = document.createElement('strong');
        count.textContent = String(r.count);
        row.append(swatch, `${r.type} · ${r.id}`, count);
        roster.append(row);
      }
    },
  };
}
