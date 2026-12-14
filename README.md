# Darwin's Aquarium

A 2D evolution aquarium sandbox: fish, plants, and corals live in a 2560×1440 pixel tank, forage,
reproduce, and evolve NEAT-style neural networks under ecological pressure. Procedural pixel-art
creatures are generated from their genes — no external art assets.

**Live version:** https://didziokas.github.io/darwins-aquarium/

## Run it

```bash
npm install      # first time
npm run dev      # Vite dev server — open http://localhost:5173/
```

This host uses portable Node at `C:\Users\au785701\node` — not on PATH. The `vite` shim calls bare
`node`, so in PowerShell set the PATH first or run Vite directly:

```powershell
$env:Path = "C:\Users\au785701\node;$env:Path"
cd "C:\Users\Public\Public Projects\Darwins Aquarium"
C:/Users/au785701/node/npm.cmd run dev -- --port 5180
# or, without npm:
C:/Users/au785701/node/node.exe node_modules/vite/bin/vite.js --port 5180
```

Vite binds IPv6 here — use `http://localhost:PORT`, not `127.0.0.1`. Port 5173 is used by another
process on this machine; 5180 is the recommended port.

Production build: `npm run build` then `npm run preview`.

## Controls

- **Speed**: pause / 1× / 2× / 4× / 8× / 16× / 32× (fixed 60 Hz simulation; 8×–32× run eight to thirty-two
  steps per frame). 32× is a target ceiling, not a guarantee: each frame spends at most 25 ms stepping and
  then drops the unmet backlog, so the app degrades to the machine's sustainable speed instead of freezing.
  On the dev laptop the tuned live starter (which booms to ~200 fish before settling) measures only
  ~1–3× effective at the 32× setting in hardware-rendered headless Edge, and ~0.9× in a
  software-rendered (`--disable-gpu`) headless run at ~170 fish (sim-only ~3.8 ms/step at ~190
  fish); the synthetic 120-fish fixture reaches ~8–9× in Node and the synthetic full 800-fish
  fixture ~0.7× (a live 800-fish tank is slower still). The doubled 400-px seek ranges and larger
  population are the main cost. A faster desktop raises these numbers, but full 4x caps at a true
  32× remains CPU-bound.
- **Fast forward**: the `fast forward` toolbar button stops rendering the tank and puts the
  simulation into a gear as high as the CPU allows: target speeds **100× / 200× / 500×** (default
  100×) with a large population graph (total fish plus herbivore/omnivore/carnivore lines, sampled
  every 60 simulated ticks) and a live legend. The targets are **ceilings, not guarantees** — the
  sim is CPU-bound, so the overlay always shows the honest **effective** multiplier measured over
  rolling 1 s wall-time windows instead of the target (at ~200 fish the sim costs ~3.5 ms/step, so
  even 100× can outrun the machine; expect far less than the target and judge by the measured
  number). Each frame spends at most 90 ms stepping and then drops the unmet backlog, exactly like
  the normal loop drops its backlog at 32×, so the UI never freezes. `return to tank` (or `Escape`,
  or clicking the backdrop) exits fast-forward, restores the previous speed — including pause — and
  repaints the tank with every simulated tick applied. The 30 s synchronous autosave still runs
  during fast-forward and may cause a visible hitch; population history and speed are in-memory
  only and not saved.
- **Light**: global light slider — dimming slows photosynthesis and changes the tank mood.
- **Seed / reseed**: reproducible worlds; the seed is shown in the stats panel.
- **Nutrients**: the `nutrients` button toggles a data-only overlay — flat dark water, a continuous
  green band along the dunes, and smoothed additive-green water density (green = highest density,
  normalized to the live p95). Vent plumes are hidden while the overlay is on so only nutrient
  green is visible.
- **Limits panel** (under the top-left stats): population caps for fish (800), plants (320),
  corals (30), foods (480), corpses (240) plus **continuous minima for fish (30) and plants
  (18)** — fish/plants keep the 4x original ceilings; the coral cap was cut to 30 in the round-20
  P1 pass so reef detritus cannot push the plant stand past 200. Floors are live-editable (a plant
  floor refills at most eight seedlings per 10 s) and the starter population is 4x the
  original starter (120/48/24). Inputs are
  drafts — edit freely, then press
  `apply new limits`; nothing changes until you apply. An **elite generation** master switch plus
  per-type `fish` / `plant` / `coral` switches choose whether random spawns come from the elite
  archive or from fresh random genomes. A **spawn dragonflies** switch (round 19) stops the
  background dragonfly stream when unticked — existing dragonflies age out naturally and manual
  cursor spawns still work; worms are unaffected. The switch writes through live and is saved with
  the world (old saves default to on).
- **Hide UI**: the `hide UI (H)` button (or the `H` key) hides every panel; a small `show UI` corner
  button restores it. The simulation keeps running.
- **Brain popout**: click the inspector's brain graph to open a large 900×520 live view with labeled
  inputs (e.g. `visFood`, `bearFood`, `visSimilar`, `edgeProximity`, `plantDx`, `coralDx`,
  `depth`, and the plant's `fishProximity`/`fishDensity`/`coralProximity`), hidden nodes
  (`h<id>`), and named outputs. A legend under the graph pins the color code (cyan link =
  excitatory weight, red = inhibitory, faint gray = disabled; cyan/red node fill = positive/
  negative activation, intensity = magnitude), a subtitle shows how old the displayed
  activations are (fish think every 2 ticks, flora every 20), and fish get an
  `effective thrust/turn` row that flags `seek override` when a seek behavior rewrote the
  thrust/turn outputs after the last think.
- **Tools**: select, spawn fish/plant/coral/worm/dragonfly/vent, delete vent. Spawns use random
  (bootstrap) genomes or a clone of the selected creature.
- **Click** a creature to open the inspector: live sprite, genes, energy/age, hiding/excreta,
  species, and a live brain graph with node activations.
- **Save / load** (localStorage, autosaved every 30 s) and **export / import** JSON files. Saves
  stay on format v10: old saves without `minPlants` load the 18 default. Flora saved before the
  round-14 size doubling keeps its saved 80–180 px bodies, so it thins under the new `/180`
  photosynthesis term — the cost of not rejecting valid v10 saves.

## Simulation model

- Fixed 60 Hz step, seeded PRNG, fully deterministic: same seed ⇒ identical state.
- **Terrain**: a seeded, smooth heightmap gives the floor rolling dunes; plants, corals, vents, worms,
  feces, and corpses all live on the ground curve, and fish are bounded by the ground under them.
- Energy: `E_max = e·m`; basal `b·m^0.75`; movement `k·(1/η)·½·m·v²`; quadratic drag; bite, toxin,
  and reproduction costs scale with mass. Fish carry no toxicity; toxicity remains a plant/coral
  defense and raises their basal metabolism **exponentially** (≈1.8×/4.5×/20× at 0.2/0.5/1.0), so it
  is only worth evolving when the protection really pays. Fish resistance (vs plant/coral toxins)
  has its own, gentler cost curve.
- **Diet / carnivory (fish only)**: a heritable `diet` gene splits fish into three classes with
  hard food-source gates — herbivores (diet ≤ 0.33: plants, corals and seeds), omnivores
  (0.33 < diet ≤ 0.67: everything edible) and carnivores (diet > 0.67: prey fish, worms and
  dragonflies). Omnivores pay a **50 % gain penalty on every source** (the target loses exactly
  what the omnivore gains — energy stays conserved). Fish bites on fish deal damage only —
  fish-eaters are paid only on a full kill, with 50 % of an **adult** victim's body value +
  50 % of its stored energy (omnivores: half of that), while the other half of the stored energy
  dissolves into the water; **pre-adult victims pay only their stored energy** (a half-size newborn
  must not be worth an adult body), a herbivore kill (possible via `seekPrey`) pays nothing; an
  unrelated carnivore victim is half-value flesh (50 % of the normal reward), and killing a fish
  related within 10 generations (kin-gated cannibalism) pays nothing. Herbivores and
  omnivores also **counter-bite any fish that bites them** automatically: 50 % / 75 % of the normal
  bite cost for the same damage, no energy for herbivores and 10 % of the regular transfer taken
  from the attacker for omnivores. The counter is fish-only and never chains into another defense;
  trigger probability is the evolvable `defense` gene (old saves default 1.0).
  Health scales
  with size and current energy, and a heritable `biteForce` gene raises damage and bite cost while
  making the fish bigger — bigger fish are harder to kill, starving ones die easily.
- **Reproduction (fish)**: two heritable genes shape it — `reproEnergy` scales the invested energy
  from 20 % to 60 % of the parent's adult `maxEnergy`, and `young` sets the litter size 2–4.
  A parent above its `repro` energy threshold pays `invest + cRepro·mass` and spawns its litter at
  its own position; the children split **90 % of the invest** evenly as their starting energy
  (capped by each child's adult storage capacity). **One child is an exact clone of the spawning
  parent** (no mutation); the rest take the normal recombined/mutated path. Every child is born at
  **half the parent's current size** and grows linearly to its adult size (12–48 px, from the
  `size`/`biteForce` genes) over its first 10 s. A third heritable gene, `mutation` (0–1), scales
  the whole offspring mutation pass: **0 = every child an exact clone, 0.5 = the historical rate,
  1 = double the mutation probabilities and standard deviations**. Hand-edited save files missing
  these traits default to `reproEnergy = 0.5`, `young = 0` (a two-child litter, the minimum) and
  `mutation = 0.5` (1×); saves from before the 2x-tank round (format v9) are rejected by version,
  not silently migrated.
- **Overflow-eating offspring (round 20)**: when a fish EATS and the gain would push it past its
  `maxEnergy`, the overflow is no longer wasted at the cap — once per `autoReproAt` cooldown
  (600 ticks, separate from the bite/reproduction cooldown) and while the fish cap allows, the
  overflow funds **one mutated child** born beside the parent at half its size
  (`offspringGenome`, so the `mutation` gene applies: an exact clone at 0). The child is endowed
  `max(overflow, 15 % of the child's maxEnergy)` and the parent pays any top-up above the
  overflow out of its own store, so **parent + child gain equals the bite gain exactly** (energy
  is conserved; an overflow larger than the child's whole pool loses the excess — the child caps
  at its own `maxEnergy`, the parent stays full, nothing is minted). A
  saturated fish therefore drops by up to the 15 % minimum endowment below its cap on an overflow
  birth — reproduction is never free. This applies to every eating gain (plant/coral/food bites,
  passive seed share, dragonfly swallow, predation kill reward, plant collateral) but not to the
  defensive counter-bite; the regular brain-driven reproduce pipeline above is unchanged. The
  plant-collateral site cannot overflow by construction: its transfer is capped at 0.5x the
  regular bite and the fish has just paid that same bite cost, so the gain never exceeds the
  headroom the bite opened.
- **Tank scale**: the world is 2560×1440 (2× the original 1280×720; the canvas CSS-scales to the
  viewport), with adult fish 12–48 px long, plants 80–360 px tall and corals 12–60 px wide. The
  plant and coral sprites roughly doubled in width with their bodies (plant canvas max 47 px vs
  25, coral max 129 px vs 69).
- **Scale-matched ecology (2× tank + round-14 flora pass)**: the starter population is 120 fish /
  48 plants / 24 corals (4× the original starter for the 4× floor area). Fish vision is doubled
  (`48 + vision·232`, was `24 + vision·116`) so relative sight range is preserved on the 2× tank,
  and every seek behavior range-gates at 400 px. Hiding is size-compensated (`0.6 + size/20`).
  Fish mass — and with it fish energy (`E_max = storage·m`) — is 2× the original scale
  (`mass = size²·0.01`); flora/food pools match: plants 80–360 px tall store `16·maxHeight`,
  corals 12–60 px store `2·storagePerMass·mass`, worms 16 and dragonflies 400 energy. Plant bites
  run through a **0.6 graze scale**, so a successful plant bite returns 1.2× the attempt cost
  before the eater's own basal/movement bill; omnivore gains are halved on top and the target
  loses exactly what the eater gains. The **plant floor is live-editable** (`minPlants`, default
  18, clamped to `maxPlants`) like the fish floor, but maintenance tops up at most **eight
  seedlings per 600-tick pass**, each at 10 % height / 1 % energy — a bounded extinction valve, not
  a food faucet. Sparse stands/reefs (below 64 plants / 24 corals) additionally receive a bounded
  external recruitment subsidy — modeled drift from outside the tank — that fades to zero at the
  reference density and is bounded by the spore/larva cooldowns. The fish floor is separate;
  additionally one immigrant enters from a random edge
  every **10 s**, even above the floor, bounded by `maxFish`. Bite costs are purposeful: manual and
  `seekPrey` auto-bites pay the attempt cost and cooldown only when a live target is actually
  bitten (a ≤0-energy fish is refused before cost). `seekPrey` auto-bite is a fish-eater privilege
  in open water — herbivores auto-bite only hidden prey (their 50 % plant-collateral retaliation
  case). Cannibalism is kin-gated: a fish-eater (carnivore or omnivore) that kills a fish related
  within 10 generations (persisted per-fish lineage lists) gets no reward and the carcass takes the
  normal corpse path; unrelated kills keep the normal reward, except that an unrelated carnivore
  victim is half-value flesh (the reward is multiplied by 0.5). Measured communities:
  the committed 3-seed × 3000-tick fish-on soak ends at fish 64–127, plants 60–214, corals 49–74
  with distinct diet mixes (max pairwise L1 0.46); a 60k × 3-seed settled-constant soak holds
  plants > 40 in **every** tail sample with fish 34–37, three diet classes in every window and no
  cap pinning; an adversarial `minPlants=200` world with 400 herbivores peaks at 375 fish and
  settles to 82 — no runaway. Fishless, the committed soaks pin seed 20261 around 90–160 plants /
  15–60 corals by 40k (and 100–173 at 90k) with short, mid and tall plants all present; seed 424242
  stays ≥20 plants / ≥25 corals; the 320 cap is never the equilibrium. Wide variation is expected:
  the two-resource ground/nutrient flux, not the 4–13 px anchors, sets the ceiling below 200. The
  fixed floor cannot sustain anything like 1,400 herbivores: in the 2,000-herbivore adversarial run
  it injects only 3.6 kE total while the population collapses 2,000 → 681.
- **Kin and edge sensing**: fish brains have an evolvable `visSimilar` input — a closeness-weighted
  measure of how visually similar nearby fish look to themselves — plus `edgeProximity` (−1 left
  wall, 0 center, +1 right wall), signed offsets to the closest plant (`plantDx`, `plantDy`) and
  coral (`coralDx`, `coralDy`), and `depth` (0 surface → 1 bottom). Kin recognition, shoaling, mate
  preference, wall avoidance, depth choice, and plant/coral targeting can all evolve without
  hard-coding. A fish inside a plant's foliage senses and bites that plant even when a coral is
  nearer — foliage feeding takes priority for herbivore-leaning diets.
- **Plant light competition**: photosynthesis uses absolute crown height (clamped `height/180`) times
  the depth light gradient, so taller crowns capture more light; plants grow to 80–360 px
  (≈2× the previous maximum), while neighbors shade each other and growth pays back over time.
  Shading is **height-asymmetric** (round 20): a SHORTER neighbor casts no shade on a taller
  plant, a taller neighbor shades a shorter one at (nearly) full strength, and equal-height
  neighbors keep a reduced density shade (25 % of the symmetric term). Long runs therefore no
  longer collapse to all-short stands — tall crowns escape their short neighbors' shade and earn
  their height, while anything under a taller crown pays for it. Plant mass for upkeep and
  reproduction costs scales with the currently **built** height, so a tall-genome sprout is not
  charged for tissue it has not grown yet.
- **Seeds (fish-assisted plant dispersal)**: plants have a fourth brain output, `dropSeed`. A seed
  costs the plant energy; it floats away from the foliage with a small drift. Half its energy is
  food — herbivore/omnivore fish eat seeds passively on contact (no bite; carnivores ignore them) —
  and the other half is the new plant's starting energy. A fish that swallows a seed carries it;
  on its next excretion the seed is planted at the excrement location. Fish also sense the nearest
  seed (`seedDx`, `seedDy`). Seeds that never meet a fish decay, so seed dispersal is a
  fish-dependent strategy; spore reproduction still works in a fishless world.
- **Elite archives (open-ended evolution)**: a diverse hall of fame holds up to 20 genomes per fish
  diet (herbivore/omnivore/carnivore) and 20 each of plants and corals, prepopulated with 10
  candidates each. Round 21 ships a **baked startup hall of fame** (`seed-elites.json`, 50 genomes:
  10 per fish diet bin plus 10 plants and 10 corals) produced by offline designed-archetype worlds
  run for 100k ticks — herbivore grazers/hiders/gobblers/seed-catchers, omnivore mixes, carnivore
  hunters (including a viable dragonfly-catcher), tall/short/toxic/seeding plants and reef coral
  strains. Baked genomes enter through the existing elite switches only (master + per-type), carry
  their offline scores, are never pinned, and better elites that evolve during a run overwrite the
  weakest archive members through the normal admission gate; with the switches off the historical
  random prepopulation runs instead. Genome-less fish spawns draw from one diet bin: half the time
  a single-parent clone+mutate child of one elite (designed nets reproduce true to type), half the
  time a two-parent crossover (fitter first, then mutation); plant/coral spawns do the same within
  their type. Fitness rewards food consumed and offspring first, distance and survival second
  (plants: survival/offspring/height/seeds; corals: survival/offspring/size), and only significantly
  different genomes are admitted. Reproduction/seed planting stops at the population cap instead of
  replacing an existing creature.
- **Two nutrient cycles**: WATER nutrients feed corals; GROUND nutrients feed plant roots. Fish
  convert 50 % of basal-metabolism energy into excreta, which dissolves directly into the local
  ground past a mass-based threshold; plant basal metabolism returns 90 % of its cost to the water;
  coral basal metabolism enriches the ground. A non-predated fish corpse splits 50/50 into water and
  ground where it lands. Fish cannot eat excrement. Round 19: ground nutrients are a SECOND required
  plant resource — uptake fills a per-plant nutrient pool (never its energy), and growth plus both
  reproduction paths (spore, fish-carried seed) spend it, so the ground flux sets the flora's
  carrying capacity (~100 plants fishless; fish excreta/corpses lift that toward ~200). Stored
  nutrient returns to the ground when a plant dies; the plant inspector shows the pool.
- **Light & vents**: depth-attenuated light drives plant photosynthesis (surface area from genes,
  tall plants shade lower ones). Two water-stream vents exist by default, each seated in a floor
  valley and at least 25 % of the tank width apart, enriching the water plume (with a little ground
  diffusion). Worms are rare bottom spawns that crawl along the terrain; dragonflies are plentiful
  high-value meals (400 energy, cap 10, ~12 s spawn interval) that hover and bounce within the top
  visual band.
  Manual worm/dragonfly spawns appear at the cursor and fall/rise into their habitat.
- **Hiding**: aggregate cover — nearby plants and corals contribute cover based on size/proximity;
  a fish hides when summed local cover exceeds `0.6 + size/20`, so several organisms together can
  conceal a larger fish, not just a small fish in one plant. Hidden fish are skipped by predator
  vision and bites. The doubled flora bodies doubled the cover a full plant/coral contributes
  (e.g. a dense crown now gives 4.8, not 2.4), so hiding is easier than before; the settled fish-on
  soaks still retain all three diet classes.
- **Brains**: NEAT with innovation numbers, add-node/add-connection mutation, crossover by
  innovation matching, and compatibility-based species clustering for diversity tracking.
  Structural mutation can also **remove** connections and input/output nodes, and can add
  **optional delta inputs** (`Δ<sensor>`): one per current input, added by structural mutation
  alongside hidden nodes, each
  feeding the brain `current − previous thought` for that sensor (0 on the first thought). Genome
  size feeds back into metabolism: **efficiency is computed from the compiled brain** (nodes +
  enabled edges, log-scaled, clamped 0.5–1.5) instead of a heritable gene, so smaller nets swim
  and photosynthesize cheaper.
  Per-type I/O: fish 25→9 (five vision slots with bearing + internal state + kin similarity + edge
  proximity + plant/coral offsets + depth + seed offsets; outputs thrust/turn/bite/reproduce/
  seekHide/`seekDragonfly`/`seekPrey`/`seekPlant`/`seekSeed`), plants 5→4 (`dropSeed`), corals 5→3.
  All seek outputs are range-gated (400 px). `seekDragonfly` steers and surges at the nearest
  dragonfly and, while active, swallows it directly without spending a bite; otherwise dragonflies
  must be bitten (fish-eaters only). `seekPrey` (all diets) locks onto the nearest small-enough
  fish — hidden prey included — and **auto-bites** it inside the normal bite range without the
  bite output: full bite cost, normal wounds, normal cooldown. If the prey stands inside a plant's
  foliage, that plant takes collateral energy damage — 50 % (herbivore), 25 % (omnivore) or 0 %
  (carnivore) of the regular plant-bite transfer, credited to the biter with the usual plant-toxin
  cost.
  `seekPlant`/`seekSeed` approach plants/seed without auto-biting. Round 20 adds a plant-specific
  foraging aid for plant-eating fish (diet < 0.67): `seekPlant` locks and the `plantDx`/`plantDy`
  directional sensors reach out to `plantSeekRange` (900 px, vs the shared 400 px seek range),
  so grazers can sense and cross to clustered stands on a 2560 px tank (fish-prey and dragonfly
  seek are untouched). The chase surge (35 px/s) pays
  the same quadratic movement energy as ordinary swimming (≈6.2 E/s vs 0.9 cruising).
  Dragonflies are worth 400 energy. A fish that stays below 1 px/s for 20 s while not hiding dies.
- **Flora anchors**: each plant carries an evolvable `anchor` gene mapping to **4–13 px**; a
  plant-plant pair needs `max(candidateGap, residentGap)` in anchor x, while plant-coral and
  coral-coral pairs keep the **2 px** gap, so corals nest between the sparser plant strains; a
  deterministic outward walk prevents same-pixel stacking. Plant sprites render at the true
  80–360 px sim height. Bootstrap genomes give innate foraging/fleeing priors (fish get a forward-thrust
  bias, food-closeness → thrust/bite and bearing → turn, predator avoidance, reproduction), and
  successful bites are net-positive so feeding pays; ecological selection and mutation do the rest.
  The fish population floor is 30, anti-extinction floors keep at least 18 plants and 6 corals
  alive, and population caps are 800 fish / 320 plants / 30 corals (fish/plants 4x the original
  ceilings; the coral cap was cut in the round-20 P1 pass so detritus cannot push plants past 200;
  starter population 4x the original 120/48/24).
  Fish lifespans run 600–2400 s, plants 3600–9000 s, corals 1800–7200 s (heritable). Species are
  shown in the roster by type (fish/plant/coral); reseeding prevents extinction spirals, with new
  fish swimming in from a random screen edge.
- **Sprites**: pure, DOM-free procedural generators (Bollinger-style mirrored masks plus asymmetric
  fins), 1 px hue-shifted outlines, high-contrast eyes, 3–4 frame tail-sway/sway/pulse animation.
  Fish are 12–48 px long (newborns start at half their parent's size and grow over 10 s, and the
  renderer regenerates their sprite per 2 px size bucket as they grow); plants and corals are
  similarly small relative to the 2560×1440 tank. Colors are
  genome-driven from meaningful per-type palettes — 6 fish families, 4 aquatic-plant families
  (kelp green, deep forest, red aquatic, olive gold), 5 coral families (pink, orange, purple, teal,
  gold) — and `patternKind`/`patternHue` paint genome-defined pixel patterns (stripes, spots, veins,
  banding, tip accents) that never break the silhouette. The same RGBA sprites feed the canvas
  renderer and the PNG test galleries.

## Layout

```
src/core/       config, seeded RNG, shared types
src/sim/        world, terrain, entities, physics, energy, genome, brain/ (NEAT, mutation, crossover, species), genetics
src/render/     palette, sprite generation, animation, canvas renderer
src/ui/         panels, tools, inspector, charts, persistence
src/main.ts     fixed-step loop, speed control, input wiring
scripts/png.ts  dependency-free PNG encoder for sprite galleries/tests
tests/          sim, NEAT, persistence, perf, sprites (vitest)
tmp/            research, briefs, visual-eval galleries/screenshots, QA harness
```

## Verification

```bash
npm run typecheck
npm test           # 544 tests: determinism, two-grid nutrients, predation/health/kinship/seek, elites/seeds, delta inputs/brain-size efficiency, diet gates/auto-bite/defense, reproduction/growth, two-child clone litters, evolvable mutation rate, overflow-eating offspring, lineage cannibalism, plant floor/seedling subsidy, 1-per-10s immigration, doubled flora sizes/sprites, two-resource plants (energy+nutrient), evolvable 4–13 px anchors, seed-vs-spore, dragonfly toggle/decay, fast-forward history/diet stats, NEAT/diet/terrain, persistence, sprites, perf, multi-seed ecology soaks, baked seed-elite hall of fame (gates/diversity/overwrite), 50/50 single-parent vs crossover elite spawns, brain-graph color/label/override pins
npm run build
```

- Perf gate: 200 fish + 60 plants + 30 corals + 120 foods, median step < 4.5 ms (measured
  ~3.5 ms median in the round-14 full suite; ~3.7 ms for the 400-fish probe; ~4.8–5.8 ms when
  another test run shares the CPU; the pre-rework sim was ~29 ms/tick). The 4x-cap probe
  (800/320/240/480) has a loose 60 ms median ceiling plus a load-resistant best-step gate < 25 ms
  (measured ~29.4 ms median, best 19.1 ms; the 120-fish fixture runs ~2.2 ms and the live starter
  ~2.1 ms over its first 600 ticks, before the population boom).
- Visual gates: sprite galleries and full-app screenshots were judged by a vision-model reader;
  fish (all sizes, 1×), corals, plants, palette variety, the vent plume/tank scene, the doubled
  plant/coral sprites and the large-flora tank scene, and the inspector all pass. The short-window
  limits layout hides the supplemental history card below 720 px so `apply new limits` stays
  visible.
- Independent verifier (round 14): PASS — 39 files/**478 tests**, tsc/build clean; verified the
  live-editable plant floor (max 8 seedlings per 600-tick pass at floors
  18/200/320; injected 0.48 kE at 18 and 4.65 kE over 160 seedlings at 200/320, versus 464 kE for
  one legacy adult refill — ~100×), the 1,500-herbivore adversarial collapse (1,904 → 492 with only
  3.53 kE of floor energy), exact 1-per-600-tick immigration (cap-bounded, `maxFish:0` fishless),
  `minPlants` persistence clamp/default, plant/coral ranges 80–360 / 12–60 and canvas widths
  47 / 129, the fishless pins (20261 206–212 plants/37–51 corals at 40k; 424242 68–77/9–12 at 45k;
  fresh seed 31415 at 60k 98–112/67–72, finite), two 30k fish-on soaks (peaks 217/176, tails
  30–40 fish with plants above the floor, three diet classes, never near the 800 cap), the
  `minPlants=200` + 400-herbivore adversarial case (482 → 137), and browser QA: the `plant min`
  row edited live 18 → 40, pause frozen, 32× control, selection + defense row, zero console
  errors. Honest 32× ratio was 0.95× in software-rendered headless Edge, within the documented
  ceiling caveat rather than a true 32× at full caps.
- Fast-forward verification (round 15): 41 files/**488 tests**, tsc/build clean
  (`index-DuuZQ0jz.js`, 122.05 kB). Headless-Edge QA: the toolbar button opens the overlay with
  the four-line graph (total/herbivore/omnivore/carnivore), 100×/200×/500× retarget with the active
  button tracked, Return and Escape close it and restore the prior speed (pause included), the tank
  advances by every simulated tick, the overlay fits 1280×760 and 1280×668 with no clipping, and
  zero console errors. Honest effective multipliers in software-rendered headless Edge were
  **2.2× at a 100× target and 3.0× at 500×** on a loaded run (5.6×/6.7× on an earlier run) — far
  below the targets because the sim, not rendering, is the bottleneck. A vision-model pass on four
  screenshots (100×, 500×, returned tank, short window) confirmed the four distinct lines, legend
  counts, readable stat line, and clean exit.
- Reproduction/mutation verification (rounds 17–18): litters are 2–4 with the first child an
  exact parent clone; the evolvable `mutation` gene is 0 (whole litter clones), 0.5 (historical
  1×) or 1 (2× probabilities/SDs). Focused tests: round12.repro 19/19, round17.mutation 5/5,
  stage2 mutation + persistence 81/81 across the related files; fishless pins restored exactly
  (206–212/37–51 and 68–77/9–12); 3-seed ecology fish 94/93/65 with all diet classes. The full
  suite was 41/42 files, with the only red a stale `TRAIT_KEYS` length assertion, fixed to 12 and
  passing; all other 41 files passed.
- Screenshots and galleries live in `tmp/visual-eval/` (round-15 fast-forward shots in
  `tmp/visual-eval/round15/`); verifier screenshots in `tmp/verify-round14/qa/`; the build plan and
  settle records are in `PLAN.md`.
