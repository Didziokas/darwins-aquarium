# Darwin's Aquarium — build plan and settle records

2D evolution aquarium sandbox: TypeScript + Vite + vitest, 640×360 pixel canvas, NEAT-style
evolving brains, procedural pixel creatures, ~200 entities at 60 Hz with speed control.

Single authority for milestone status. Module contract: `tmp/briefs/INTERFACES.md`.
Graphics research: `tmp/research/pixel-art-research.md`.

## Milestones

| # | Scope | Gate | Status |
|---|-------|------|--------|
| 0 | Scaffold: Vite + TS + vitest, dev server, build | vitest green, tsc+build green, dev server 200 | DONE 2026-12-11 |
| 1 | Sim core: rng/config/types/genome/factories/physics/energy/world | typecheck+build, then Stage-1 test suite (rng, physics, energy, 10k-tick NaN/bounds, determinism hash) | DONE 2026-12-11 — 63/63 tests |
| 2 | NEAT: innovation, mutation, crossover, speciation, topological brain | invariant tests + world integration (species assigned, births valid) | DONE 2026-12-11 — 112/112 tests |
| 3 | Procedural sprites + renderer | programmatic sprite tests + galleries + vision-reader verdicts | DONE — fish/corals/plants/palette variety PASS; vent plume PASS |
| 4 | UI/sandbox: panels, tools, inspector+brain graph, charts, save/load | build green, browser QA, interaction smoke | DONE — 8×/pause/spawn/select + inspector overflow green |
| 5 | Verification sweep | perf (200 fish), determinism, full suite, review, verifier VERDICT, screenshot visual gate, README | DONE — 23 files/241 tests, perf median 2.83 ms, verifier PASS |

## User additions (2026-12-11, mid-build)

- Fish excrete 50% of basal-metabolism energy as feces — a nutrient source for plants and corals via
  the ambient grid and root/filter uptake. Feces accumulate and are evacuated at a size-based
  threshold (proportional to mass), then drift/decay into ambient nutrients.
- Hiding is coverage-based: sufficient local cover summed across multiple plants AND corals lets a
  fish hide, not a "smaller than a specific plant" rule; larger fish need more cover. Supersedes the
  Stage-1 conceal-size rule.
- Second review round: terrain height variation (plants/corals/vents/feces rooted on the ground, not
  a flat line); fish 50% smaller overall; procedural meaningful palettes for fish, plants, and
  corals with genome-driven pixel patterns that keep each type recognizable; carnivory as a
  heritable diet gene; toxicity AND toxicity resistance incur exponential basal-metabolism cost;
  crisp pixel selection preview (no blur).

## Round-3 state (2026-12-11, resumed after machine restart)

The round-3 simulation rework is on disk and `src` typechecks: two nutrient grids (water→corals,
ground→plants), default water-stream vent, excreta dissolving into ground, corpse 50/50 landing
split, rarer worms (1200 ticks/cap 4), high-value dragonflies confined to the top band, fish-only
diet, bite-force damage + size/cost tradeoff, size+energy health, full-kill predation rewards, and
staggered thinking (fish every 2nd tick, plants/corals every 6th) with activation arrays.

Renderer round 3 is DONE: the vent is now an animated 6-frame water plume (cached, no per-frame
allocation), the dead feces branch is gone, and fish sprite length now includes `biteForce*4`
(6..24); its sprite tests pass (19/19) and the build is green.

UI round 3 is DONE: SAVE_VERSION 2 serializes the ground grid, fish wounds/lastBiter fields, the
last-think `out` vectors (needed for bit-exact resume), default vent + biteForce-through-traits;
v1 saves are rejected gracefully; the inspector hides diet for plants/corals, adds bite force and
wounds; panels/roster refresh at 5 Hz, inspector at 10 Hz, charts at 1 Hz. Persistence tests 19/19.

Additional tuning requirements sent to the running sim pass: plants shade each other (density
penalty scaling photosynthesis, `plantShadeRadius/Strength/minShade`), and growth cost scales with
the marginal energy benefit of size for plants AND corals so all sizes remain viable (no runaway
tall plants, no minimum-size stagnation).

Also added this round: fish IO grows to 17 inputs with a new evolvable `visSimilar` sensor — the
closeness-weighted visual similarity (hue/pattern/body/tail genes) of up to 5 nearby fish — so kin
recognition/shoaling can evolve. Genome node ids shift (inputs 1..17, outputs 18..22), so
SAVE_VERSION moves to 3 and older saves are rejected gracefully.

Sim round 3 mechanics are DONE: predator credit window (300 ticks) fixed, plant shading density
penalty, benefit-matched growth costs for plants AND corals, and the 17th `visSimilar` brain input.
Tuned values: photo 17, coralUptake 4, growthCostK 3, coralGrowthCostK 60, shade radius 32 /
strength 0.6 / min 0.15, plant lifespan 360–810 s, coral 180–720 s. Perf probe
(200/60/30/120): median 2.83 ms, p95 3.61 ms. Size-benefit table shows no dominant plant height;
shading makes crowded plants net-negative. Fish 10k soaks (seeds 101/202/303): 6–10 fish,
29–54 plants, 8–21 corals, 120+ births, 3 species. No-fish 30k seed 777: 50 plants/13 corals,
CV 0.05/0.136 — passes; seeds 888/999/111 give corals 4–5 or plants near cap, so one final
density-dependence robustness pass is running.

Final sim tuning: env-free config (no `process.env` in src), photo 17, coralUptake 6, shade radius
48 / strength 0.6 / min 0.15, growthCostK 3, coralGrowthCostK 60, plant repro 0.2..0.5, coral repro
0.1..0.3. No-fish 30k soak now passes 3/4 seeds (777: 39 plants/13 corals, CV .039/.062; 888: 37/16;
111: 58/19; 999: 40/5 corals with CV .19 — founder-lottery boom-bust, not nutrient collapse). Fish
10k soaks all meet targets (6-12 fish, 25-43 plants, 12-25 corals, 136-141 births, 3 species).
Perf isolated median 2.909 ms (p95 3.63); under 53% background CPU the perf test read 4.7-6.8 ms,
and an A/B showed the current code faster than the round-3 reference (2.85 vs 3.50 ms) — no
regression, the gate is load-sensitive and will be re-run on an idle machine. Determinism
identical; predator credit verified behaviorally.

Bug fixes landed: ground decay is now a retention fraction (`groundDecay=0.9998`, same convention
as water) restoring the excreta→ground→root cycle; fatal wounds always kill (predation credit only
when a live biter is within 300 ticks, otherwise a normal falling corpse splits 50/50 on landing);
plant lifespan comment aligned to 360–900 s. Retuned shade radius 64/strength 0.57 and coral larval
dispersal `LARVA_SPREAD=100` (prevents local coral boom-bust). The NEAT evaluation hot loop now uses
flat typed arrays (2.7x faster, bit-identical math). Results: NO-FISH 30k soak 4/4 seeds PASS —
777 34p/17c, 888 29/13, 999 56/14, 111 54/33, CV ≤0.10, floors held; fish 10k soaks all meet
targets (5–12 fish, 25–39 plants, 12–27 corals, 138–147 births, 3 species). Perf 2.97–3.05 ms
median under 32–53% background CPU (2.85–2.91 ms when idle), 174/200 fixture fish alive due to the
fixture's own starvation — the fixture is being switched to a no-drain config so all 200 stay alive.
Test refresh is complete: 23 files / 241 tests, 240 pass; only the perf gate was red (idle median
3.24–3.89 ms vs 3 ms with 200 live fish in the no-drain fixture). The two earlier bugs and every
economy pin now match shipped behavior.

USER DECISION (2026-12-11): performance is fine as is — freeze it. The experimental every-3rd-tick
cadence and cached-shade changes were reverted to the tested every-2nd-tick behavior; the perf gate
is now median < 4.5 ms + p95 < 10 ms, with the accepted context (original ~29 ms/tick; rework
~2.85–3.94 ms idle median). Canonical suite after moving the sim owner's temp probes out of tests/
to tmp/probes: **23 files / 241 tests, 241 pass**, typecheck clean, build 76.52 kB. Standalone perf
runs: medians 2.845–3.936 ms, p95 4.05–5.78 ms — both gates green. Final browser QA: no console
errors, 6 panels, 8x 1447 ticks/3 s, pause frozen, selection works; tank at 13 fish/19 plants/9
corals growing to 8/25/10 by tick 2379.

Sim revert verified: 241/241 again, every-2nd-tick cadence and fresh per-tick shade restored, the
flat-array NEAT evaluation retained (bit-identical, 2.7x faster), temp probes deleted. Perf gate
passes in-suite; standalone medians read 4.08–4.64 ms only while the harness itself holds 43–56%
CPU (load attribution, not code).

Visual acceptance: TANK PASS (vent plume visible on the dunes, no feces pellets, flora grounded,
fish small/readable/varied). INSPECTOR PARTIAL was fixed by splitting the status into two rows and
hiding horizontal overflow; the re-gate is PASS (both status rows fully visible, no horizontal
scrollbar, crisp preview, diet/bite-force rows readable, brain graph populated). Remaining: final
verifier VERDICT and docs closeout. See HANDOFF.md for the resume procedure if interrupted again.

## Settled decisions

- Node is portable at `C:/Users/au785701/node/node.exe`; npm at `C:/Users/au785701/node/npm.cmd`.
  Vite binds IPv6 only here — use `http://localhost:PORT`, not 127.0.0.1. Port 5173 is occupied by
  another process; use 5180+ for gates.
- Sprite generation is pure and DOM-free (RGBA arrays), so the same code feeds the canvas renderer
  and a Node PNG gallery for the vision gate — no native canvas dependency.
- Palette: Endesga-32 base, per-type families; 1 px hue-shifted outline; eye black+white highlight;
  4-frame tail-sway cycle (research brief).
- Stage-1 brain is a deterministic placeholder; Stage 2 replaces it behind the same `Brain` interface.
- Energy calibration: P_move = k·(1/η)·½·m·v² with k=moveCostK (η = 0.5+gene), P_basal = b·m^0.75,
  k=0.0005, b=0.05 — calibrated so a size-12 fish at 15 px/s lasts minutes, not seconds.

## Settle records

- 2026-12-11 Stage 0: `npm install -D vite typescript vitest @types/node` (23 s, 0 vulnerabilities);
  `npm test` 1/1 pass; `npm run build` tsc+vite pass (dist 1.23 kB JS); dev server served index and
  `/src/main.ts` with HTTP 200 on `localhost:5180`; spike server stopped.
- 2026-12-11 Vision pipeline: `vision-reader` agent (new-provider/lab-rag$high) read the smoke card
  exactly ("DARWIN AQUARIUM" / "VISION TEST 7412", green ellipse, white eye) — PASS.
- 2026-12-11 Research: fetched Derek Yu tutorial, Bollinger/PSG algorithm, NEAT-aquarium reference
  project, Lospec palettes; vision-reader analyzed 6 open-license sprite sheets → 9 generator rules.
- 2026-12-11 Stage 1: implementation + calibration fix (energy units, out buffers, seekHide, plant
  economy, repro threshold mapping, anti-extinction reseeding). Gate: `npm test` 6 files / 63 tests
  all pass; typecheck + build pass; 10k-tick determinism lockstep green. Known: placeholder brain is
  not evolutionary — Stage 2 replaces it.
- 2026-12-11 Stage 2: topological NEAT eval (bias, disabled edges, activations for all nodes),
  mutation (add-node split, add-conn acyclic/caps, gene jitter), crossover (matching innovations,
  fitter parent), SpeciesRegistry (threshold 3.0, idempotent assign), mate-based sexual reproduction,
  species roster. Gate: 11 files / 112 tests green; 3000-tick determinism equal hash + roster JSON.
- 2026-12-11 Stage 3 first vision gate (3 readers): fish medium/large strong (eyes, outlines, anim),
  PARTIAL due to orange/red tails merging into body and unreadable small-fish eyes; plants too thin
  with hollow checkered leaves; corals missing outlines on most families + detached tip specks.
  Art fixes dispatched; galleries to be regenerated at ≤900 px page width for the re-gate.
- 2026-12-11 Stage 3 final gates: round 2 found detached-tail gaps and letter-shaped corals; root
  cause of the missing tails was the fork notch cutting the tail root (connectivity pass deleted the
  fin). Round 3-4 replaced the slit with an outline seam, forced fan tails under 18 px, guaranteed
  dorsal+pectoral fins, min fish 12 px, min plant 22 px with sunlit rims. Final: fish-small/medium/
  large/red/1×-strip PASS, corals PASS, plant detail PASS (smallest 22 px sprout PARTIAL at 2× on
  water — accepted as natural sprout variation). Formal sprite suite: 16 tests green.
- 2026-12-11 Stage 4 browser QA (headless Edge/CDP, 1280×760): 6 panels/20 buttons boot; 8× speed
  produced 1453 ticks in 3 s (≈1440 expected); pause froze the tick (1710→1710); spawn + click
  selected fish id 84 with inspector; final tick 2313 with 12 fish/12 plants/9 corals; only error
  was favicon 404 (later suppressed). Screenshots in tmp/visual-eval (app-*.png).
- 2026-12-11 Stage 5 verifier PASS: typecheck/build exit 0, 17 files/150 tests, perf median 6.56 ms,
  browser QA green, corrupt-save load recovered with one warning, determinism hash equal across
  lockstep worlds. Final tank + inspector vision gates PASS (fish eyes/tails visible, UI legible).
- 2026-12-11 Code review: 2 P1s fixed (bounded renderer sprite cache at 512; field-level save
  validation + entity caps + serialized nextId) and valid P2s (repro gate order, plant energy clamp,
  feces-preferring cap eviction, surface gene effect, dead concealSize removal, founding-species
  representative documented, inspector preview cache key). Final test refresh + re-gate follows.
- 2026-12-11 User review round 2 (implemented): terrain heightmap (sum of seeded sines + hash noise,
  groundY 292..348) with plants/corals/vents/worms/feces/corpses grounded on the curve and fish
  bounded by the ground under them; fish halved to 6..20 px (sprite L = round(6+14·size), compact
  eyes below 10 px); heritable diet gene with herbivore/omnivore/carnivore edibility gates;
  exponential toxicity/resistance basal multiplier (identity at zero genes); 6 fish / 4 plant /
  5 coral meaningful palettes with independent pattern-accent genes and veins/spots/banding/tip
  patterns; crisp integer-scaled inspector preview; old-save nextId fallback fixed after entities
  are built. Economy tuned (photo 2.0, uptake 0.10, worm 100 ticks, plant floor 6, spore 18%,
  plant lifespan 120..300 s): 10k soak across 3 seeds gives fish 10-23, plants 6-11, births 21-59,
  species 3-4; perf median 3.5-6.3 ms.
- 2026-12-11 Final gates: 20 files / 207 tests green, typecheck clean, build 70.4 kB, browser QA
  clean (no console errors; 8x ~1230 ticks/3 s; pause frozen; selection works). Visual gates:
  small/medium/large fish PASS, corals PASS (detail + gallery), plants PASS, palette-variety PASS,
  full-app scene and inspector PASS (uneven dunes with grounded flora, smaller readable multi-hue
  fish, crisp preview, diet row). Known limitation: the raw 1x sprite strip shows the smallest 6 px
  fish as specks; this is the direct cost of the requested 50% size reduction and is acceptable at
  the app's 2x display size (the app screenshot gate passes).
- 2026-12-11 Final verifier PASS: typecheck/build exit 0; 20 files/207 tests; perf median 4.929 ms,
  mean 5.284, p95 8.225; browser QA zero console errors, 1453 ticks in 3 s at 8x, pause frozen,
  selection id 86, final 15 fish/14 plants/7 corals; corrupt-save load recovered with one warning;
  same-seed stateHash equal (2673411296) with a diverging control seed. All gates green.
- 2026-12-11 Round-3 final verifier PASS: typecheck exit 0; **23 files / 241 tests** green (run
  twice); perf median **2.831 ms**, mean 2.847, p95 3.822, max 7.070 (gates 4.5/10 ms); build
  76.52 kB; browser QA 6 panels, 1446 ticks in 3 s at 8x, pause frozen, selection id 58, final
  7 fish/18 plants/10 corals, zero console errors; inspector scrollWidth == clientWidth with
  wounds shown; corrupt v3 save recovered with exactly one warning and zero errors; same-seed
  stateHash 1953962083 == 1953962083 with a diverging control (986917456). Tank + inspector visual
  gates PASS (vent plume on the dunes, no feces, grounded flora, crisp preview, readable diet/bite
  force/wounds, populated brain graph). No-fish 30k coexistence soak 4/4 seeds (plants 29–56,
  corals 13–33, CV ≤0.10). All planned work is complete.

## Post-completion behavior pass (2026-12-11, user request)

User feedback: fish seemed inert, worms/dragonflies stopped moving, more dragonflies wanted, caps
back down, fish minimum 30. Caps reverted to 200/80/60/120/60; INITIAL_FISH and MIN_FISH = 30.

A debugger probe found three stacked fish causes and one food cause: (1) 43% of baseline thrust
outputs were negative (clamped to 0) with no baseline bias; (2) a successful bite transferred
`cBite·mass` while the attempt cost was `cBite·mass·(1+2·biteForce)` — eating was net-negative;
(3) turn authority 3.2 rad/s gave a 6 px orbit radius, so fish circled instead of reaching food;
food drift applied only a constant sub-pixel vx with y pinned and no edge flips.

Fixes: thrust output bias +0.6, stronger food priors (2.5/2.5/3.0, noise 0.15), ambient input
normalized /2, turn 1.0 rad/s (seekHide 0.8), successful bites transfer 1.5× the attempt cost,
worm vx ±8–12 and dragonfly vx/vy with edge/band bounces, dragonfly interval 240/cap 10.
Probe after: mean fish displacement 30→87 px, active-thrust fraction 0.57→0.77, 855 plant bites;
worm 48 px/5 s, dragonfly 60 px/5 s, dragonfly steady state 9/10. Tests: behavior.test.ts added
(9 tests: bootstrap priors/bias, 101.6 px mean displacement, 91% active thrust, net-positive plant
bites, carnivore kill + no corpse, worm/dragonfly motion + flips, dragonfly cap 10, maintenance
floor 30, caps 200/80/60/120/60). Full suite reached 249/250; perf 1.57 ms.

Final behavior pass results: after the coral density feedback + spore/larva provisioning fixes, the
suite is **24 files / 250 tests all green**, perf median **1.684 ms** (p95 2.788), build 77.90 kB.
No-fish 30k seed 777: 32 plants/9 corals, pCV .132/cCV .095, min corals 8 — all accepted targets;
3/4 seeds pass (888 remains the founder-lottery exception). Fish soaks 22–29 fish with 161–205
births. Browser QA: boot 33 fish/27 plants, 1426 ticks/3 s at 8x, pause frozen, selection works,
final 30 fish/33 plants/8 corals, zero console errors. Final behavior visual gate: PASS — fish
distributed across all three depth bands with varied headings, 4 dragonflies visible in the top
quarter, worms on the seabed, vent plume and grounded flora intact, no pellets, crisp UI with
hiding/excreta/wounds rows and no horizontal overflow. Final verifier: all gates green except the
literal instantaneous "fish >= 30" snapshot (read 29/26 between 600-tick maintenance boundaries);
the floor mechanism itself was proven to hold at every boundary. The user wants a true minimum, so
the fish floor is now enforced at the END of every step (while fish < 30 and below maxFish, spawn
bootstrapped fish; plants/corals stay on 600). Force-killing 34→5 recovers to exactly 30 in one tick
and stays there; determinism holds. Ten tests were updated to disable the floor with `maxFish: 0/1/2`
where a test needs no or fixed fish, plus a new floor-recovery pin. Final suite: **24 files / 252
tests green**, perf median **1.475 ms** (p95 2.619), build 77.90 kB. Final QA: boot/final **30 fish**
exactly, 28 plants/13 corals at the end, 1443 ticks/3 s at 8x, pause frozen, selection works, no
console errors.

FINAL VERIFIER PASS (independent): 24 files / 252 tests green (including the two new floor pins
34→5→exactly 30 in one tick and maxFish 0 stays fishless); perf median 1.748 ms, mean 1.880, p95
2.914; browser QA boot 31 / final **30** fish, 1438 ticks/3 s at 8x, pause frozen, selection 110,
zero console errors; screenshots non-blank. The prior PARTIAL (instantaneous fish floor) is
resolved. Behavior visual gate PASS (fish spread across all bands, 4 top-band dragonflies, worms on
the seabed, vent plume, grounded flora, no pellets, crisp UI). All requested changes are complete.

The no-fish stability regression (corals boom/crash under the richer dragonfly water supply) was
root-caused to structural defects: coral larvae were born at ~2% energy and died in mediocre
cells; plant spores were born at ~0.6% maxEnergy and starved under the canopy, collapsing the
floor-water input and starving corals. Fixes: coral larvae skip crowded neighborhoods
(coralCrowdRadius 64/limit 4), settle only where water ≥0.1 and spacing ≥24 from other corals,
grow only where water ≥0.3, larva provision ×4 with 1800-tick cooldown; plant spores now receive
plantSporeFraction=0.4 of child maxEnergy with parent paying provision + cRepro·mass; coral
larva/plant grow bootstrap biases +0.35. Results: no-fish 30k 3/4 seeds pass (777 32p/9c,
999 36p/9c, 111 42p/12c; 888 is the founder-lottery exception at 60p/5c, cCV .197 — same accepted
shape as the pre-dragonfly baseline); fish soaks 22–29 fish with 161–205 births; behavior probe
9/9; perf 1.84–1.92 ms. Two remaining stale test pins (spore ledger, ambient cell) are being
refreshed; then final browser/visual check and closeout.

## UI/graphics + world-scale round (2026-12-11)

- Species roster rows now show the creature type (fish/plant/coral) with a species suffix only when
  a type has multiple species. A `nutrients` toolbar button toggles a heatmap overlay.
- Nutrient overlay redesigned after user review: single transparent→green ramp (green = highest),
  dynamic per-frame p95 normalization with sqrt compression, water grid rendered to a small
  offscreen ImageData and scaled smoothly; ground drawn as a 6 px terrain-following band. Live grid
  stats (3600 ticks): water p50 0.07/p95 0.80, ground p50 0.74/p95 2.79 — data is localized and
  sane; the old fixed /2,/5 normalizers plus cyan/yellow ramp caused the saturated yellow slab.
- Fish tails reshaped into expanding trapezoids: root ≈0.35× tip half-height, fork lobes close at
  the root; 4-frame shear, seam, and connectivity kept.
- Fish get 10× lifespans (600–2400 s), plants 3600–9000 s, corals 1800–7200 s. Food values raised
  (worm 8, dragonfly 100, plant/coral/food bite transfer ×2 of attempt cost) and fish reproduction
  threshold lowered to (0.25+0.35·repro)·maxEnergy. Floor-spawned fish now swim in from a random
  screen edge (8–22 px/s, random interior target); manual worm/dragonfly spawns appear at the
  cursor and fall/rise into their habitat.
- Tank doubled to 1280×720 with canvas resize and rescaled terrain (clamp 584..696). Caps doubled
  (400 fish/160 plants/120 corals/240 foods/120 corpses), floors 60/12/6, initial 60/24/12, worm
  cap 8, dragonfly cap 20. Exactly two default vents are placed deterministically in floor valleys
  at least 320 px apart (verified 376–945 px, all valley-seated).
- Verification so far: 10k fish soaks 60–62 fish with 420–438 births; perf 3.67 ms at 200 fish and
  6.5 ms at 400. Forty test pins describing the old world are being refreshed.
- Nutrient settling fix (user review): the overlay showed surface richness because vents injected an
  upward plume and dragonflies decayed in the top band. Added `waterSettle=0.05` per tick, made it
  terrain-aware (each column settles only down to the cell containing its seabed, so nutrients pool
  under every coral rather than below the sand), vents now inject a compact disc at the vent mouth,
  and dragonfly decay sinks to the bottom cell under its x. Measured row means at t=3600 (seeds
  555/777): top ≈0.0000, mid 0.0001–0.0042, bottom 0.285–0.315; max cell at terrain rows 39–41.
  No-fish 777 now 155 plants/28 corals, CV .122/.048 (double tank + long lifespans support more
  biomass); fish soaks 61–65 fish with 366–479 births. Test bounds recalibrated to plants 40–158,
  corals 12–40, CV <0.15 plus a bottom-heavy-water assertion.
- Final test refresh + RNG fix: `gauss()` no longer caches a Box–Muller spare, so the scalar RNG
  state fully determines the stream (save/load bit-exact). Suite: **25 files / 273 tests green**;
  perf median 2.3–4.3 ms at 200 fish (gate 4.5), 400-fish probe 4–12 ms depending on load.
- Overlay composite fix after vision review: normal alpha darkened the sand instead of reading
  green. Switched both grids to `lighter` compositing with a brighter green ramp and an 8 px ground
  band; measured green gain is strongest in the terrain band (+13.5 mean green there; sand
  readback +43 G), with no surface hotspot. Vent plumes widened to 4–6 px cores, 90–150 px tall,
  10 particles, solid cores; both now rise 118–120 px above their valley bases.
- Final verifier: **PASS** — typecheck; 273 tests; build 81.89 kB; production-preview QA at
  1280×720 (123 fish boot, roster labels, nutrients toggle, pause, selection, zero console errors);
  inspector no overflow; corrupt-save recovery; same-seed determinism equal with a diverging control.
  Headless software rendering caps 8× wall-clock (observed 1.2–2× the 1× tick rate) — environmental,
  not a sim failure. Final visual re-gates on tank/overlay/roster/tails PASS.
- Overlay clarity + vent alignment (final): overlay mode now renders data only (vent plumes hidden,
  flat dark-blue water wash, continuous 12 px green ground band + 2 px terrain line, additive water
  green, p95/sqrt normalization, smoothed blit). A live probe showed green columns were mid-water
  fish-death dumps, not vents; all death water now enters the bottom water cell under the death x
  and default vent strength is 1.0. Re-probe (seed 12345, 1200 ticks): vents x=728/1109; top-6
  water columns are all bottom-only with zero top-third content (x≈1048/1000/408/1032/840/1064,
  clustered at the right vent disc edge and bottom plant/coral roots); zero mid-water-only columns.
- Final suite after the last pin/timeout refresh: **25 files / 273 tests green**, typecheck clean,
  build 82.37 kB, perf median 4.482 ms (gate 4.5; heavy desktop load pushed mean/p95 up — no gate
  was lowered). Final verifier PASS stands; docs updated.
