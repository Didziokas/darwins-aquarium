/**
 * Overlay panels: top-left stats + seed controls, bottom toolbar (speed,
 * light, persistence), top-right species roster. Absolutely positioned so the
 * tank stays visible; main.ts drives `refresh` a few times per second.
 */
import type { World } from '../sim/world';
import type { SpeciesRosterEntry } from '../sim/brain/species';
import { fishFamily } from '../render/palette';

export interface PanelCallbacks {
  /** Replace the world with a fresh one from the given seed. */
  reseed(seed: number): void;
  /** Set the simulation speed multiplier (0 = paused). */
  setSpeed(speed: number): void;
  save(): void;
  load(): void;
  exportFile(): void;
  importFile(file: File): void;
  /** Toggle the nutrient heatmap overlay. */
  setNutrients(on: boolean): void;
  /** Enter fast-forward (unrendered stepping with the population overlay). */
  onFastForward(): void;
}

export interface PanelHandle {
  refresh(): void;
  setSpeed(speed: number): void;
  setNutrients(on: boolean): void;
}

const SPEEDS = [0, 1, 2, 4, 8, 16, 32] as const;
const SPEED_LABELS = ['pause', '1x', '2x', '4x', '8x', '16x', '32x'] as const;

/** Live-editable population limits: world.config fields and their panel ids. */
const LIMIT_FIELDS = [
  { key: 'maxFish', label: 'fish max', id: 'limit-max-fish' },
  { key: 'maxPlants', label: 'plants max', id: 'limit-max-plants' },
  { key: 'maxCorals', label: 'corals max', id: 'limit-max-corals' },
  { key: 'maxFoods', label: 'foods max', id: 'limit-max-foods' },
  { key: 'maxCorpses', label: 'corpses max', id: 'limit-max-corpses' },
  { key: 'minFish', label: 'fish min', id: 'limit-min-fish' },
  { key: 'minPlants', label: 'plant min', id: 'limit-min-plant' },
] as const;

type LimitKey = (typeof LIMIT_FIELDS)[number]['key'];

const LIMIT_MAX = 5000;

/** Per-type elite-spawn toggles under the master switch. */
const ELITE_FIELDS = [
  { key: 'eliteFish', label: 'fish', id: 'elite-fish' },
  { key: 'elitePlants', label: 'plant', id: 'elite-plants' },
  { key: 'eliteCorals', label: 'coral', id: 'elite-corals' },
] as const;

type EliteKey = (typeof ELITE_FIELDS)[number]['key'];

export function mountPanels(root: HTMLElement, getWorld: () => World, cb: PanelCallbacks): PanelHandle {
  // ---- top-left: stats + seed ----
  const statsPanel = document.createElement('div');
  statsPanel.className = 'panel stats-panel';
  statsPanel.innerHTML
    = '<div class="panel-title">darwin\u2019s aquarium</div>'
    + '<div class="stat-grid">'
    + '<span>tick</span><span id="stat-tick">0</span>'
    + '<span>fish</span><span id="stat-fish">0</span>'
    + '<span>plants</span><span id="stat-plants">0</span>'
    + '<span>corals</span><span id="stat-corals">0</span>'
    + '<span>food</span><span id="stat-foods">0</span>'
    + '<span>corpses</span><span id="stat-corpses">0</span>'
    + '<span>births</span><span id="stat-births">0</span>'
    + '<span>deaths</span><span id="stat-deaths">0</span>'
    + '<span>energy</span><span id="stat-energy">0</span>'
    + '</div>'
    + '<label>seed <input id="seed-input" type="number" step="1" /></label>'
    + '<button id="reseed-btn" type="button">reseed</button>';
  root.appendChild(statsPanel);

  // ---- below stats: live population limits + hide-UI toggle ----
  const limitsPanel = document.createElement('div');
  limitsPanel.className = 'panel limits-panel';
  limitsPanel.innerHTML
    = '<div class="panel-title">limits</div>'
    + '<div class="limit-grid">'
    + LIMIT_FIELDS.map((f) =>
      '<label for="' + f.id + '">' + f.label + '</label>'
      + '<input id="' + f.id + '" type="number" step="1" min="0" max="' + LIMIT_MAX + '" />').join('')
    + '</div>'
    + '<div class="elite-toggles">'
    + '<label class="elite-master"><input id="elite-spawning" type="checkbox" checked /> generate from elite list</label>'
    + '<div class="elite-types" id="elite-types">'
    + ELITE_FIELDS.map((f) =>
      '<label><input id="' + f.id + '" type="checkbox" checked /> ' + f.label + '</label>').join('')
    + '</div>'
    + '<label class="elite-master"><input id="dragonfly-spawns" type="checkbox" checked /> spawn dragonflies</label>'
    + '</div>'
    + '<button id="apply-limits-btn" type="button">apply new limits</button>'
    + '<button id="hide-ui-btn" type="button">hide UI (H)</button>';
  root.appendChild(limitsPanel);

  // ---- bottom toolbar ----
  const toolbar = document.createElement('div');
  toolbar.className = 'panel toolbar';
  toolbar.innerHTML
    = '<div class="toolbar-row" id="speed-buttons"></div>'
    + '<label>light <input id="light-slider" type="range" min="0" max="1" step="0.01" value="1" /></label>'
    + '<div class="toolbar-row">'
    + '<button id="ff-open" type="button">fast forward</button>'
    + '<button id="nutrients-btn" type="button">nutrients</button>'
    + '<button id="save-btn" type="button">save</button>'
    + '<button id="load-btn" type="button">load</button>'
    + '<button id="export-btn" type="button">export</button>'
    + '<button id="import-btn" type="button">import</button>'
    + '<input id="import-file" type="file" accept="application/json,.json" hidden />'
    + '</div>';
  root.appendChild(toolbar);

  // ---- top-right: species roster ----
  const rosterPanel = document.createElement('div');
  rosterPanel.className = 'panel roster-panel';
  rosterPanel.innerHTML = '<div class="panel-title">species</div><div id="roster-rows"></div>';
  root.appendChild(rosterPanel);

  const $ = (id: string): HTMLElement => {
    const el = statsPanel.querySelector('#' + id) ?? limitsPanel.querySelector('#' + id)
      ?? toolbar.querySelector('#' + id) ?? rosterPanel.querySelector('#' + id);
    if (!el) throw new Error('missing panel element #' + id);
    return el as HTMLElement;
  };

  const speedRow = $('speed-buttons');
  const speedButtons = SPEEDS.map((s, i) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = SPEED_LABELS[i];
    b.addEventListener('click', () => cb.setSpeed(s));
    speedRow.appendChild(b);
    return b;
  });

  $('reseed-btn').addEventListener('click', () => {
    const raw = ($('seed-input') as HTMLInputElement).value.trim();
    const seed = Number.parseInt(raw, 10);
    cb.reseed(Number.isFinite(seed) ? seed : 0);
  });

  // ---- live population limits (drafts, committed by "apply new limits") ----
  const limitInputs = new Map<LimitKey, HTMLInputElement>();
  const limitDirty = new Map<LimitKey, boolean>();
  for (const field of LIMIT_FIELDS) {
    const input = $(field.id) as HTMLInputElement;
    limitInputs.set(field.key, input);
    limitDirty.set(field.key, false);
    input.addEventListener('input', () => limitDirty.set(field.key, true));
    input.addEventListener('change', () => limitDirty.set(field.key, true));
  }

  function clampLimit(n: number): number {
    return Math.min(LIMIT_MAX, Math.max(0, Math.floor(n)));
  }

  /** Clear drafts and show the committed config values. */
  function syncLimitInputs(): void {
    const world = getWorld();
    for (const field of LIMIT_FIELDS) {
      const input = limitInputs.get(field.key);
      if (!input) continue;
      input.value = String(world.config[field.key]);
      limitDirty.set(field.key, false);
      if (field.key === 'minFish') input.max = String(world.config.maxFish);
      if (field.key === 'minPlants') input.max = String(world.config.maxPlants);
    }
  }

  $('apply-limits-btn').addEventListener('click', () => {
    const world = getWorld();
    const drafts = new Map<LimitKey, number>();
    for (const field of LIMIT_FIELDS) {
      const input = limitInputs.get(field.key)!;
      const parsed = Number.parseInt(input.value, 10);
      // A blank/garbled draft keeps the committed value instead of writing NaN.
      drafts.set(field.key, clampLimit(Number.isFinite(parsed) ? parsed : world.config[field.key]));
    }
    // Resolve the floors against the new caps: lowering a cap pulls its floor
    // down with it; a floor can never exceed its cap.
    drafts.set('minFish', Math.min(drafts.get('minFish')!, drafts.get('maxFish')!));
    drafts.set('minPlants', Math.min(drafts.get('minPlants')!, drafts.get('maxPlants')!));
    for (const field of LIMIT_FIELDS) {
      world.config[field.key] = drafts.get(field.key)!;
    }
    syncLimitInputs();
  });

  // ---- elite generation toggles (write through immediately) ----
  const eliteMaster = $('elite-spawning') as HTMLInputElement;
  const eliteTypes = $('elite-types');
  const eliteInputs = new Map<EliteKey, HTMLInputElement>();
  for (const field of ELITE_FIELDS) {
    const input = $(field.id) as HTMLInputElement;
    eliteInputs.set(field.key, input);
    input.addEventListener('change', () => {
      getWorld().config[field.key] = input.checked;
    });
  }

  /** Per-type boxes stay visible but disabled while the master switch is off. */
  function syncEliteDisabled(): void {
    const on = eliteMaster.checked;
    eliteTypes.classList.toggle('disabled', !on);
    for (const field of ELITE_FIELDS) {
      const input = eliteInputs.get(field.key);
      if (input) input.disabled = !on;
    }
  }

  eliteMaster.addEventListener('change', () => {
    getWorld().config.eliteSpawning = eliteMaster.checked;
    syncEliteDisabled();
  });
  syncEliteDisabled();

  // ---- background dragonfly toggle (round-19): writes through live, so a
  // stopped stream leaves existing dragonflies to age out naturally
  const dragonflyToggle = $('dragonfly-spawns') as HTMLInputElement;
  dragonflyToggle.addEventListener('change', () => {
    getWorld().config.dragonflySpawns = dragonflyToggle.checked;
  });

  // ---- hide-UI overlay toggle ----
  const restoreBtn = document.createElement('button');
  restoreBtn.type = 'button';
  restoreBtn.className = 'panel ui-restore';
  restoreBtn.textContent = 'show UI';
  restoreBtn.hidden = true;
  document.body.appendChild(restoreBtn);

  let uiHidden = false;
  function setUiHidden(hidden: boolean): void {
    uiHidden = hidden;
    root.style.display = hidden ? 'none' : '';
    restoreBtn.hidden = !hidden;
  }

  $('hide-ui-btn').addEventListener('click', () => setUiHidden(true));
  restoreBtn.addEventListener('click', () => setUiHidden(false));
  window.addEventListener('keydown', (ev: KeyboardEvent) => {
    if (ev.key !== 'h' && ev.key !== 'H') return;
    if (ev.ctrlKey || ev.metaKey || ev.altKey) return;
    const target = ev.target;
    if (target instanceof HTMLElement && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;
    setUiHidden(!uiHidden);
  });

  const lightSlider = $('light-slider') as HTMLInputElement;
  lightSlider.addEventListener('input', () => {
    getWorld().config.light = Number(lightSlider.value);
  });

  let nutrientsOn = false;
  const nutrientsBtn = $('nutrients-btn');
  nutrientsBtn.addEventListener('click', () => {
    nutrientsOn = !nutrientsOn;
    nutrientsBtn.classList.toggle('active', nutrientsOn);
    cb.setNutrients(nutrientsOn);
  });

  $('save-btn').addEventListener('click', () => cb.save());
  $('load-btn').addEventListener('click', () => cb.load());
  $('ff-open').addEventListener('click', () => cb.onFastForward());
  $('export-btn').addEventListener('click', () => cb.exportFile());
  const fileInput = $('import-file') as HTMLInputElement;
  $('import-btn').addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', () => {
    const f = fileInput.files?.[0];
    if (f) cb.importFile(f);
    fileInput.value = '';
  });

  let lastRosterKey = '';

  function rosterKey(rows: SpeciesRosterEntry[]): string {
    return rows.map((r) => r.type + ':' + r.id + ':' + r.count + ':' + r.avgHue.toFixed(3)).join(',');
  }

  function renderRoster(rows: SpeciesRosterEntry[]): void {
    const container = $('roster-rows');
    const key = rosterKey(rows);
    if (key === lastRosterKey) return;
    lastRosterKey = key;
    container.replaceChildren();
    // Only disambiguate with " (sp id)" when a type holds several species.
    const typeCounts = new Map<string, number>();
    for (const r of rows) typeCounts.set(r.type, (typeCounts.get(r.type) ?? 0) + 1);
    for (const r of rows.slice(0, 8)) {
      const row = document.createElement('div');
      row.className = 'roster-row';
      const swatch = document.createElement('span');
      swatch.className = 'swatch';
      const c = fishFamily(r.avgHue).base;
      swatch.style.background = 'rgb(' + c[0] + ',' + c[1] + ',' + c[2] + ')';
      const label = document.createElement('span');
      let name = r.type;
      if ((typeCounts.get(r.type) ?? 0) > 1) name += ' (sp ' + r.id + ')';
      label.textContent = name + ' \u00d7 ' + r.count;
      row.appendChild(swatch);
      row.appendChild(label);
      container.appendChild(row);
    }
    if (rows.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'roster-row muted';
      empty.textContent = 'no species';
      container.appendChild(empty);
    }
  }

  const ids = ['tick', 'fish', 'plants', 'corals', 'foods', 'corpses', 'births', 'deaths', 'energy'];

  return {
    refresh(): void {
      const world = getWorld();
      const s = world.stats();
      const values: string[] = [
        String(s.tick),
        String(s.fish),
        String(s.plants),
        String(s.corals),
        String(s.foods),
        String(s.corpses),
        String(s.births),
        String(s.deaths),
        s.totalFishEnergy.toFixed(0),
      ];
      for (let i = 0; i < ids.length; i++) {
        $('stat-' + ids[i]).textContent = values[i];
      }
      // Sort by count descending, top 8.
      const roster = world.speciesRoster().sort((a, b) => b.count - a.count);
      renderRoster(roster);
      const seedInput = $('seed-input') as HTMLInputElement;
      if (document.activeElement !== seedInput) seedInput.value = String(world.config.seed);
      if (document.activeElement !== lightSlider) lightSlider.value = String(world.config.light);
      for (const field of LIMIT_FIELDS) {
        const input = limitInputs.get(field.key);
        if (!input) continue;
        // Unsaved drafts belong to the user until "apply new limits" is hit.
        if (!limitDirty.get(field.key)) input.value = String(world.config[field.key]);
        if (field.key === 'minFish') input.max = String(world.config.maxFish);
        if (field.key === 'minPlants') input.max = String(world.config.maxPlants);
      }
      if (document.activeElement !== eliteMaster) eliteMaster.checked = world.config.eliteSpawning;
      for (const field of ELITE_FIELDS) {
        const input = eliteInputs.get(field.key);
        if (input && document.activeElement !== input) input.checked = world.config[field.key];
      }
      syncEliteDisabled();
      // reflect live/save-loaded worlds (a loaded save carries its own flag)
      if (document.activeElement !== dragonflyToggle) dragonflyToggle.checked = world.config.dragonflySpawns;
    },
    setSpeed(speed: number): void {
      for (let i = 0; i < SPEEDS.length; i++) {
        speedButtons[i].classList.toggle('active', SPEEDS[i] === speed);
      }
    },
    setNutrients(on: boolean): void {
      nutrientsOn = on;
      nutrientsBtn.classList.toggle('active', on);
    },
  };
}
