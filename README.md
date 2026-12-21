# Darwin’s Aquarium

[**Open the aquarium**](https://didziokas.github.io/darwins-aquarium/) · [Run locally](#run-locally) · [Explore the code](#explore-the-code)

Watch fish forage, hide, hunt and reproduce in a living pixel-art ecosystem. Each creature inherits a genome that shapes its appearance and its neural network. You can follow one fish’s decisions or fast-forward to see which diets survive as the habitat changes.

![Darwin’s Aquarium showing a school of fish above planted dunes, with population and energy charts beside the tank](.github/aquarium.png)

## Try it

1. **Pick a fish.** Pause the tank and click or tap a fish. On a phone, use **+** to zoom, swipe to pan and choose **Fit** to see the whole tank again.
2. **Follow a decision.** Open **Explore brain**. Hover over a node to isolate its incoming and outgoing links. Click or tap to pin it, then watch its activation as the fish moves. Select it again or choose **All links** to reset. Cyan indicates positive values, red negative values and gray disabled links.
3. **Change the habitat.** Under **World**, dim the light or adjust population limits. Toggle **Nutrients** to see where resources accumulate. Use **Tools** to add creatures, food or vents, then switch back to **Select** to inspect them.
4. **Compare populations.** Open **Fast forward** to track herbivores, omnivores and carnivores over time. **Return to tank** or `Esc` restores your previous speed, including pause.

Use **Hide UI** or `H` for an unobstructed view. **Show UI** brings the controls back.

The **Sunlit Lagoon** background is generated from the world seed. Pixelated sunbeams sway beneath shimmering surface ripples, and suspended particles drift through the water. The animation follows simulation time and freezes on pause.

## How evolution works

- **Brains:** NEAT-style networks turn sensory inputs into actions. Offspring can inherit different weights, connections and nodes. Larger networks cost more energy to run.
- **Fish senses:** Up to 93 base inputs include the original 55 senses, the fish’s own heading X/Y, and 12 groups of X, Y and presence signals. Positions are relative to the fish in tank coordinates (right and down are positive), scaled by sensing range. The groups cover shelter, dragonflies, fish prey, plants, seeds, bodies, threats, nearby kin, kin heading, crowding, mates and small food. An absent target has no position contribution.
- **Decisions:** Six outputs control facing X/Y, thrust, brake, bite and reproduction. Twelve internal neurons gate position pairs into the facing vector. A positive gate follows a direction, a negative gate reverses it and a closed gate blocks it. Stronger signals dominate the blend; evolved wiring can offset it or set facing directly. Turning is bounded by size. Gates alone cannot propel a fish or trigger an attack. The independent `reproduce` signal must exceed 0.5 for ordinary litters, alongside the energy, investment and recovery requirements. Fish can evolve up to 16 additional hidden nodes, 12 change sensors and 200 links.
- **Older tanks:** Importing a 9-, 10- or 17-output save converts fish, archived elites and pending brood parents once. Old seek neurons become internal position gates. Existing delta memory is retained, but behavior can change. In **Explore brain**, gold lines indicate position routes. Select a gate to see its current activation and incoming weights.
- **Size:** Fish can evolve beyond the founders’ 48-pixel maximum. Mass and adult energy capacity scale with the square of body length. Bigger fish pay more to move, bite and reproduce.
- **Metabolism:** All fish pay the higher of their mass-based upkeep and a minimum of 0.16 energy per simulated second. The minimum rises linearly from zero during the first 10 simulated seconds. Resistance multiplies this base cost, and swimming costs extra.
- **Hunting:** Carnivores and omnivores can attack fish of any size. Being bitten never triggers an automatic attack. Nonlethal bites transfer a small meal from the prey’s reserves. Surviving, unrelated fish eaters split the final reward in proportion to damage dealt in the last five simulated seconds. Omnivores assimilate 65% of meals from live prey.
- **Body tissue:** Newborns start with an empty reserve. Fish bank 20% of positive meal gains after direct bite costs and toxins, up to 150% of adult energy capacity. This reserve cannot fund movement or births. The inspector shows it separately. A live kill pays the prey’s actual tissue plus a share of its remaining stomach energy: 75% for herbivore prey, 50% for omnivores and 25% for carnivores.
- **Scavenging:** A body retains at most 75% of adult capacity as tissue. Excess tissue returns to the water. A fish dying of old age also leaves its remaining stomach energy. Edible bodies sink and release nutrients into the water over two simulated minutes. The body position sensor reports the nearest body whose first mouthful should cover the trip, accounting for sinking, decay and feeding recovery. Fish can still eat scraps within reach. Scavenged energy goes entirely to spendable stores and cannot build more tissue.
- **Grazing:** Herbivores and omnivores of equal mass and bite force take the same amount from a plant. For a base bite cost of 10 energy, a full mouthful transfers 12 energy. Herbivores pay 10 and net 2; omnivores pay 11 and net 1. If only 3 energy is edible, they pay a quarter of the cost (2.50 and 2.75 respectively). Toxins can still turn a bite into a loss. While building tissue, fish bank 20% of any surplus after costs.
- **Surface hunting:** A dragonfly arrives every 8 simulated seconds, up to 15. Each starts with 400 energy and loses 4% of its remaining energy per second. At 200 energy it releases the remainder into the water and a fresh fly replaces it if spawning is enabled and there is room. Swallowed flies leave a vacancy until the next arrival. Fish pursuing only a dragonfly in the top quarter of the tank spend half the usual movement energy.
- **Hiding:** Each plant or coral can hide three fish. Overlapping cover adds up, but each fish competes for a spot at its strongest shelter. Crowded shelters redraw spots every three simulated seconds. The shelter position sensor ignores full shelters until a spot opens. Hunters can damage cover.
- **Spotting:** Every 60 simulation ticks (one simulated second), each observer has a separate chance to spot a sheltered fish: `(1 − camouflage + perception / 2)³`, capped at 100%. Camouflage belongs to the hidden fish, perception to the observer. Both genes evolve from 0 to 1. Older saves default both to 0.5 (42.1875% detection). The same result applies to sensing, pursuit and bites until the next check. A fish that leaves cover is visible immediately.
- **Feeding rhythm:** Small fish recover faster between comparable bites. Stronger bites take longer, while a meal a quarter of the eater’s length or smaller allows another bite on the next tick. Reproduction has its own recovery timer.
- **Ecology:** Plants compete for light and ground nutrients. Corals feed from the water. Waste and decay return nutrients to the tank, and fish can disperse seeds. Vent plumes gently lift passing fish without spending their energy. Plants and corals settle clear of vent openings.
- **Fish minimums:** Under **World → Population limits**, each diet defaults to 10. The starting population fills immediately. After that, each deficient diet can receive one replacement every 300 ticks (5 simulated seconds) as space permits. The game checks up to 40 edge and interior locations and chooses the safest one more than 40 pixels beyond every fish eater’s bite range. If no site qualifies, that diet waits another 5 seconds. A minimum of 0 disables that diet’s top-up. Combined minimums scale down to the fish maximum.
- **Arrivals:** An extra fish arrives every 300 ticks (5 simulated seconds) when there is room, even above the diet minimums. Herbivore immigrants enter in the bottom third of the tank. Carnivores and omnivores can enter at any depth, including along the seabed. New plants take 30–60 simulated seconds to mature before releasing spores or seeds. Below the plant minimum, the tank adds up to eight seedlings every 10 simulated seconds.
- **Plant immigration:** Every tenth fish immigrant brings one extra seedling, even above the plant minimum. Scheduled arrivals and diet top-ups share the same saved count. If the plant cap is full or vents cover the entire seabed, that arrival is skipped.
- **Nutrient starvation:** A plant that runs out of nutrients stops photosynthesizing, growing and reproducing. It has 10 simulated seconds to rebuild one nutrient unit before it dies. Select a plant to see its reserves and recovery countdown.
- **Root competition:** Around 180 plants, root upkeep and the cost of establishing new plants rise sharply. Taller canopies can draw more from rich soil and store up to 4% of capacity in tough roots. If exposed energy cannot fill a bite, roots lose up to 30% of the missing portion. The grazer eats up to 10% of that missing portion and the remaining damaged tissue returns to the soil beneath the plant. Repeated grazing can kill the plant. Shorter plants need less tissue upkeep. Crowded stands can overshoot and thin out as reserves run low. The maximum in **World** sets the hard ceiling (320 by default).
- **Inheritance:** Traits affect diet, size, vision, camouflage and reproduction. A world seed determines the first generation’s random traits, appearance and neural wiring. Restarting the same seed reproduces that generation.
- **Time:** The simulation advances at 60 ticks per simulated second. Higher speeds are targets; fast-forward skips tank rendering and reports the measured speed. Starting the same seed with the same settings reproduces the initial world.

## What makes a fish an elite?

New tanks start with 120 random fish, 48 plants and 24 corals. All archives start empty. Creatures can earn a place at death, and their genomes can then supply future arrivals. Loading an existing save keeps its recorded archives.

Each diet has **100 lifetime slots and 20 brood slots**. With elite fish spawning enabled, the first scheduled pass fills vacancies with random genomes. Every 600 ticks (10 simulated seconds), each list is ranked by its current scores. Its best half survives. The lowest 50 lifetime and 10 brood entries per diet are replaced by new random genomes with zero score and no inherited lineage. Ties favor the later slots, rotating untested candidates. This runs even when the tank is full.

**Brood score:** A parent that ate and raised at least one young to adult size (10 simulated seconds) can qualify even if it died earlier. Both litters and overflow births count for the parent that funded them. The simulation waits until the parent has died and each young has either died or reached 10 seconds. A save preserves pending outcomes; older saves begin tracking at the next birth.

- Up to 50 points for survivors (25 for two), plus 25 times the fraction of all young that survived.
- Up to 15 points for survivors that ate by adulthood (7.5 for one). Inherited energy is not a meal.
- Up to 10 points for early reproduction (5 if the parent was 30 seconds old when its first survivor was born). Dying early earns no bonus.

Scheduled arrivals alternate between a random candidate at 300 ticks and an earned line at 600 ticks, repeating each cycle. Diet top-ups and manual spawns choose between the two with equal probability. If only one source is available, it supplies the arrival. Within a source and diet, one in six draws uses the brood track when both tracks are available.

Random candidates enter as generated, without preset instincts. They can earn a score and survive the next ranking. Untested candidates do not count toward earned family or strategy limits.

**Direct descendants:** A spawn from one elite can take over that elite’s slot with any strictly higher qualifying score, even a fraction of a point. Cloned and mutated descendants keep this right across generations and saves. They compete against the current score in that same archive. Crossing two parents ends the direct line; mixed offspring compete normally. An unrelated replacement or random refresh starts a new line. Older saves start tracking from the next single-elite spawn.

Select a fish to see its current score. All deaths, including predation and removals above the population cap, qualify for consideration if the fish lived at least 10 simulated seconds and either ate a quarter of its energy capacity or both fed and funded offspring. The score gives up to 40 points for food relative to capacity, 30 for energy delivered to newborns, 20 for survival and 10 for size-adjusted travel. Each contribution has diminishing returns.

Both ordinary litters and overflow births count only energy the young actually receive. A total of 120 E earns 15 points regardless of how many young share it. For travel, every pixel is weighted by the fish’s current length divided by 30. A 60 px fish swimming 500 px earns the same credit as a 30 px fish swimming 1,000 px. Later growth never increases credit for earlier swims. Older saves approximate past travel using saved size; offspring energy starts counting when the save is upgraded.

The simulation tests a copy of the fish’s brain in five situations, checking feeding, threat, movement and social responses. Up to three entries can share a strategy, and up to three can belong to a closely related brain family. A new strategy from an uncrowded family needs a one-point lead to replace an incumbent; other replacements need four points. Lifetime slots protect the last representative of each strategy. In the smaller brood archive a new strategy may replace a singleton. Each strategy has an equal chance to supply the first parent for an elite arrival, with higher scores favored within that strategy.

When loading a nine-output save, the simulation adds `seekBodies` and keeps the strongest distinct archive entries that fit these limits. Vacant slots fill as fish qualify.

## Save a tank

The browser autosaves every 30 seconds and resumes the latest autosave on startup. **Saves → Save** creates a separate manual checkpoint; **Load** restores it. Both use local browser storage.

Use **Export** for a portable JSON backup and **Import** to open it on another device. Loading, importing or starting a seed replaces the current tank. Graph history and playback speed are session-only.

## Run locally

Use Node.js 24 and npm.

```sh
git clone https://github.com/Didziokas/darwins-aquarium.git
cd darwins-aquarium
npm ci
npm run dev
```

Open the URL Vite prints in the terminal, usually `http://localhost:5173`. To test on a phone on the same local network, run `npm run dev -- --host` and open the **Network** URL on the phone.

| Command | Purpose |
| --- | --- |
| `npm run typecheck` | Check TypeScript without emitting files |
| `npm test` | Run the Vitest suite, including ecology and performance checks |
| `npm run build` | Type-check and build the static site in `dist/` |
| `npm run preview` | Serve the production build locally |

## Explore the code

| Path | Responsibility |
| --- | --- |
| [`src/main.ts`](src/main.ts) | Fixed-step loop, playback, input and rendering |
| [`src/core/`](src/core/) | Configuration, seeded randomness and shared types |
| [`src/sim/`](src/sim/) | World, terrain, ecology, genetics and neural networks |
| [`src/render/`](src/render/) | Pixel-art generation, animation and Canvas rendering |
| [`src/ui/`](src/ui/) | Controls, inspector, brain view, charts and persistence |
| [`tests/`](tests/) | Simulation, save compatibility, sprite and performance tests |

The [GitHub Pages workflow](.github/workflows/deploy.yml) builds and deploys `dist/` on pushes to `main`. The pixel lettering uses [Silkscreen](https://github.com/googlefonts/silkscreen), bundled locally under the SIL Open Font License 1.1.
