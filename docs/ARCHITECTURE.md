# Architecture

```
            ┌─────────────── src/sim (pure, deterministic) ───────────────┐
 input ──►  │ actions.ts ──► GameState ◄── sim.step() @ 10 Hz fixed tick  │
 (game/)    │   place/link/research      power.ts  flow  heat  workloads  │
            │                            events  contracts  objectives    │
            │ market.ts  demand, serving, models   operations.ts  wear     │
            │ data/*.ts  (content)                                        │
            └───────┬───────────────────────────────┬─────────────────────┘
                    │ reads state                   │ state.signals[] (build, era, ignite…)
            ┌───────▼────────┐               ┌──────▼──────────┐
            │ src/render     │               │ src/ui + audio  │
            │ Three.js layers│               │ DOM HUD, WebAudio│
            └────────────────┘               └─────────────────┘
```

## Simulation (`src/sim`)

- **Determinism.** `step(s)` advances exactly 0.1 s. All randomness comes from `s.rng`, a serialisable `Rng`. Nothing in `sim/` touches the DOM, `Math.random` or wall-clock time, so a save plus N steps always gives the same result (there is a test for this).
- **The world** is generated from a seed (`world.ts`). It has terraced levels chosen by height percentiles, biomes from temperature and moisture noise, clustered deposits with guaranteed starter clusters, and props. The world is never saved; it is regenerated from the seed.
- **A tick runs in five passes** (`sim.ts`):
  1. **Hubs** set a per-building `boost`.
  2. **Wants and generation.** Each building's desired activity (inputs available, output space) determines its power demand. Generators report output from sun, wind and firm sources.
  3. **Local grids.** For each grid component: variable generation first, then firm (gas or fusion), then battery discharge. Surplus charges batteries. Every consumer gets the grid's satisfaction `sat` (a brownout scales everyone).
  4. **Production.** Recipes, extractors (scaled by deposit richness), IT heat (coolant → heat → throttle), workloads (research, training, inference, engine) and switches.
  5. **Flow.** For each source item, demand is split proportionally across its outgoing links. Each link is limited by its capacity and the destination's buffer space. Storage (the Core and Depots) is both a sink (delivery adds to the stockpile) and a source (links out of storage ship stockpiled goods). Link `state` is `idle`, `ok`, `saturated` or `blocked`, and the renderer and overlays show it.
- **Compute is a non-storable flow.** It carries three tags along links: inference quality (Q), training quality (T) and the fiber fraction (F). This is how pod modes and the "fiber trains 2× better" rule work without per-packet entities.
- **Power grids** (`power.ts`) are rebuilt only when something changes (`gridDirty`). Nodes are poles, substations, generators, batteries and the Core, joined by union-find; wires form a spanning forest sorted by distance. A consumer attaches to the nearest node whose radius covers its footprint.
- **Every status explains itself.** `Building.status` and `statusItem` feed `ui/status.ts`, which turns them into a title, a glyph and an explanation.
- **Progression.** Each era has objectives (`data/eras.ts`) with progress functions. When an era's objectives are all done, it is scored (efficiency = pace + PUE, reliability = demand-weighted grid health, footprint = clean energy share), the frontier radius grows, and new content unlocks.
- **Economy** (`economy.ts`, numbers in `data/economy.ts`). `GameState.econ` holds the balance and cumulative income and cost lines. `econTick()` runs at the end of every step (power bought and sold at the Core, fuel, water, upkeep, interest, stipend); `econSecond()` runs once per second (exports above the keep level, emergency grant). Capex is charged in `actions.place()` and refunded in `demolish()`. `unitEcon()` and `liveByType()` feed the ledger and tooltips.
- **Market** (`market.ts`, numbers in `data/market.ts`). `GameState.market` holds the frontier, reputation, the model shelf, the deployed model and the current training run. Every tick `marketTrain()` adds the Training Cores' output to the run (and ships a model when it is done); once per second `marketSecond()` opens the market in Era III, grows the frontier, follows gateway uptime and calls `allocate()`, which serves the five segments from the gateways' compute (`stats.inferenceRate`) and pays the revenue into `econ.income.market`. `estimate()` runs the same allocation for any shelf model (UI and auto-deploy).
- **Operations** (`operations.ts`, numbers in `data/operations.ts`). `opsTick()` runs at the start of every step (peak curtailment flag; the Core's import is `importCap()`), `opsSecond()` once per second: queued grid upgrades, the fixed-price contract, then `wearSecond()` (service coverage into `Building.serviced`, wear, breakdown rolls on `s.rng`). `GameState.ops` holds the grid level and power deals; wear and the pod tier live on each `Building`.
- **Saves** (`save.ts`) use a versioned JSON schema. `migrate()` applies stepwise migrations (v1 → v2 → v3 → v4 → v5 are implemented and tested), and the loader rebuilds derived state.

## Rendering (`src/render`)

- `fx.ts` holds **one shared uniform block `U`** (time, night, sun, sky, clouds, wind, mist, frontier, light pools, overlay focus) and the `worldMaterial()` factory. Every surface in the world is a `MeshStandardMaterial` patched by it, so cloud shadows, sky reflections, coloured light on the ground and mist work everywhere. New materials pass small GLSL snippets (`fColor`, `fRough`, `fNormal`, `fEmissive`, `vPos`) and a unique `key`. `SD_LOW` is defined in the Performance profile.
- `noise.ts` generates the one tiling noise texture (plus slopes) that all shaders read. There are no image files.
- `scene.ts` sets up the orthographic isometric camera rig, sun, moon and sky light, and shadows that follow the view. `setTimeOfDay(tod, era)` drives light, sky, exposure, bloom and the glow level.
- `post.ts` is our own post chain: scene (HDR, MSAA) → ambient occlusion → soft copy for the tilt-shift → bloom pyramid → one final pass (exposure, split toning, contrast, vignette, aurora, tone curve, sRGB).
- `ground.ts` builds the land from the smooth outline of every terrace level (marching squares on a quarter-tile grid) with cliffs and beaches; colour and relief come from the shader. `standAt()` gives the visible land height for decoration. `terrain.ts` keeps the shared heights and the slab around the world. `water.ts` draws water with depth colour, foam from a shore-distance texture and sun glints.
- `flora.ts` places trees, rocks, deposits, grass and flowers (instanced, in chunks). Grass reads its colour from the ground function.
- `mapfx.ts` keeps two top-down textures: building occupancy (paved ground, no grass under buildings, darker soil) and the light pools at night.
- **Overlays** are a 128×128 DataTexture read by the ground shader. Alpha parity marks emissive tiles. The same texture draws build hints (deposits, shoreline, power coverage) and the power, heat and service overlays. The network and flow overlays also set `U.uFocus`, which greys out every material except the links marked `loud`.
- `geom.ts` is the modelling kit (bevelled boxes, tubes, lathes) that writes the vertex attribute `aMat` (roughness, metalness, pattern, occlusion). `buildmat.ts` turns it into finishes. `models.ts` has one builder per building type, with a shorter version for the Performance profile.
- `buildings.ts` uses **one InstancedMesh per type and part** (body, glow, spinning part) with an instance attribute for wear, heat and snow. Glow instance colours encode status and activity, plus the dusk "lights-on" wave and the finale flash wave. It also draws retaining walls under buildings that stand on a slope.
- `links.ts` draws instanced belts, pipes, data cables and power lines with posts, plus **instanced goods per shape**. Goods spawn from each link's cumulative `total` delta, so visual density equals real flow; fluids show as light running in the pipe. Blocked links queue their goods and blink red. The fiber sync pulse is the era 4 wow moment.
- `particles.ts` is a single `THREE.Points` draw for steam, smoke, sparks, build dust, fireflies and finale bursts; puffs are lit by the sun and the light pools. `ambient.ts` adds birds, hub drones, fireflies and pollen.
- `finale.ts` provides the Dawn Engine light column, halo and expanding flash wave.
- `world.ts` owns all layers, the placement hologram with its building grid, selection rings and overlays.
- `game/showcase.ts` builds the base behind the title screen: the player's autosave when it has at least 25 buildings, else a fixed Era IV layout.

- `quality.ts` holds the two graphics profiles (Performance, Quality) as data and a `QualityManager` that applies one to the renderer (pixel ratio, MSAA samples, shadow map, bloom size, ambient occlusion, tilt-shift, shader and model detail, grass share, particle density, tree shadows) and paces frames: `Game.frame` asks `shouldRender()` first, which caps the frame rate, slows down when the game is paused and nothing moves, and skips hidden tabs. `SlowWatch` lets Automatic step down to Performance on a slow computer.

## Input

- Mouse and keyboard live in `game/game.ts`. Touch and pen pointers go to `game/touch.ts` (pan, pinch, twist, tap, long-press), which calls small public hooks on `Game` (`tap`, `panScreen`, `zoomAt`, `rotateBy`, `fling`, `pointAt`). `Game.touchMode` (and `body.touch`) switch off hover tooltips and show the touch rail (`ui/touchbar.ts`).

## UI and audio

- Telemetry (`ui/telemetry.ts`) watches the live state from `Hud.update()` (era changes, breakdowns, grants, models, events, a sample per sim-minute), keeps the last 5 run logs in local storage, and with consent upserts a run summary through the same Apps Script web app as cloud save (ops `telemetry`, `score`, `scores`). The score rule is pure (`sim/score.ts`).
- The Market & Models modal (`B`) and the sidebar market card with special orders live in `ui/market.ts` and `ui/market.css`; `hud.ts` only hooks them in.
- The ledger (`ui/ledger.ts`, `ui/ledger.css`) renders the credits chip, the ledger modal (`K`) and the money rows in build tooltips; `hud.ts` only hooks it in.
- The DOM HUD (`ui/hud.ts`) has heavy parts throttled to 4 Hz, and the badges follow buildings every frame. Badges are colour-blind safe: an octagon ✕ means severe, a triangle ▲ means a warning, plus a glyph.
- Menu rows for graphics live in `ui/settings.ts`. Cloud save (`ui/cloudsave.ts`) treats the save as an opaque string from `Game.saveJson()`, gzips it and posts it as `text/plain` to the owner's Apps Script web app (`tools/apps-script/Code.gs`, which stores it in 40,000-character Sheet rows).
- Audio (`audio/audio.ts`) is all procedural: sound effects come from oscillators and noise with envelopes and a convolver reverb. The ambient bed is layered (wind, pad, mains hum, fans, choir, crickets) and its gains follow building count, power, compute, night and era. A sequencer plays an era-specific scale and gets denser with compute.

## Extending

- **New building:** add an entry to `data/buildings.ts` and a model builder in `render/models.ts` (its icon is rendered from the model). Most behaviour comes from the data fields (`inputs`, `outputs`, `power`, `node`, `battery`, `it`, `workload`, `hub`).
- **New resource:** add it to `ItemId` and `ITEMS` (colour, shape, link kind, packet size).
- **New objective, event or tech:** add data only. Tech effects are additive fields on `TechEffects`.
- Keep the sim pure, and add a Vitest test for any new rule.
