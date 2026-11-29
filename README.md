# Pascal Plugin Plumbing (`@kruschdev/pascal-plugin-plumbing`)

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Pascal Plugin API v1](https://img.shields.io/badge/Pascal_Plugin_API-v1-38bdf8.svg)](https://github.com/pascalorg/editor)
[![Kernel](https://img.shields.io/badge/Kernel-%40kruschdev%2Fpascal--mep--kernel-a78bfa.svg)](https://github.com/kruschdev/pascal-mep-kernel)
[![3D CAD Models](https://img.shields.io/badge/MIT_3D_CAD_Models-47_.glb-10b981.svg)](./docs/CAD-CATALOG.md)
[![IPC Tests](https://img.shields.io/badge/Tests-102%2F102_Passing-22c55e.svg)](./src/__tests__)

An open-source, MIT-licensed **Residential and Light-Commercial IPC / UPC / IFGC / IRC Plumbing** plugin for [Pascal Editor](https://github.com/pascalorg/editor).

I built this as a standalone external plugin implementing Pascal's full Plugin API v1 contract (`E-014`, `E-016`, `E-017`) on top of [`@kruschdev/pascal-mep-kernel`](https://github.com/kruschdev/pascal-mep-kernel) so it coordinates cleanly alongside [`@kruschdev/pascal-plugin-structural`](https://github.com/kruschdev/pascal-plugin-structural), [`@kruschdev/pascal-plugin-hvac`](https://github.com/kruschdev/pascal-plugin-hvac), [`@kruschdev/pascal-plugin-electrical`](https://github.com/kruschdev/pascal-plugin-electrical), [`@kruschdev/pascal-plugin-furnishings`](https://github.com/kruschdev/pascal-plugin-furnishings), and [`@kruschdev/pascal-plugin-catalog`](https://github.com/kruschdev/pascal-plugin-catalog) without requiring upstream core merges.

> [!NOTE]
> **Verification Status:** Verified with `102 / 102` deterministic unit tests (`3,479` assertions across `20` test suites), `5 / 5` entry boundary gates, and audited across `246` real public Pascal buildings (`245 / 246` zero-error, `0` crashes, `0/0/0/0` errors on two-story Aymeric House alongside Structural, HVAC, and Electrical).

## 4-Trade Coordinated Cutaway (Shared `@kruschdev/pascal-mep-kernel`)

![Aymeric House Finished Architecture vs 4-Trade Coordinated MEP Cutaway powered by @kruschdev/pascal-mep-kernel](https://raw.githubusercontent.com/kruschdev/pascal-mep-kernel/main/assets/social-preview.png)

Watch the full two-story Aymeric House finished-to-cutaway walkthrough (Structural -> Plumbing -> Dual-Wing HVAC -> Electrical, `1,412` coordinated nodes, `0/0/0/0` errors) in [`@kruschdev/pascal-mep-kernel`](https://github.com/kruschdev/pascal-mep-kernel).

## Walkthrough Video (Recorded Live in Pascal Editor)

![Live Pascal Editor Walkthrough: One-Click IPC/UPC Auto-Populate on the Furnished Mid-Century California Ranch Community Home (1,980 sq ft) with Real-World Kohler Toilet, Double Vanity, Delta Shower, Kraus Kitchen Sink, GE Gas Range & Fridge, LG Washer & Dryer, and A.O. Smith Gas Water Heater, Orthogonal Red/Blue PEX Home-Runs, Cold Ice-Maker Line, Orange Hot Recirc, Gold Fuel Gas, Green 3" Vent Stack, Interactive 3D PEX Manifold and 2x6 Wet-Wall Cutaway, Live Fixture Schedule, Cross-Trade Electrical Power Handoff, Bones 16" OC Framing Drill List, Priced BOM Calculator, and Zero-Error IPC/IFGC Audit](https://github.com/kruschdev/pascal-plugin-plumbing/releases/download/v0.2.1/demo-walkthrough.gif)

**[Watch Full 720p HD Narrated Walkthrough Video Recorded in Pascal Editor (`assets/demo-walkthrough.mp4`)](https://github.com/kruschdev/pascal-plugin-plumbing/releases/download/v0.2.1/demo-walkthrough.mp4)**

1. **One-Click IPC/UPC Auto-Populate, Real-World Furnishings/Catalog SKU Interop, and Live Auto-Connect**: Scans Pascal room zones, placed real-world `catalog:sku-item` / `furnishings:*` fixtures and appliances (toilets, single and double-basin vanities, kitchen sinks and sink-base cabinets with co-location dedup, tubs, showers, washers, electric/gas dryers, gas ranges, French-door refrigerators, water heaters, and PEX manifolds), and optional `@pascal-app/plugin-bones` anchors. Routes cold-only lines to toilets and refrigerator ice makers, hot and cold rotation-aligned PEX to sinks/vanities/tubs/showers/washers, hot-only lines to dishwashers, IFGC fuel gas to gas ranges/dryers/water heaters, and 4" rigid dryer exhaust to dryers, rendering compact `roughInOnly` angle-stop and flange assemblies behind real SKUs so zero duplicate porcelain Z-fights. Includes one-click **Sync Furnishings & Route Pipes** and **Auto-connect pipes on place** so dropping a new toilet or sink routes all of its water, DWV, and vent lines in one undo step.
2. **Priority #2 MEP Right-of-Way, Wall-Cavity Concealment & Sub-Slab X-Ray Ground**: Plumbing holds first MEP right-of-way (`1. Structural -> 2. Plumbing -> 3. HVAC -> 4. Electrical`) via [`@kruschdev/pascal-mep-kernel`](https://github.com/kruschdev/pascal-mep-kernel) with strict top-plate wall-cavity concealment for vertical risers and overhead supplies/vents under `Full Walls`, an independent **Sub-Slab Drains (X-Ray Ground)** toggle (auto-enabled in `X-Ray Plumbing`) to inspect below-grade sloped DWV runs right through Pascal's opaque ground plane, true monotonic downward gravity pitch (`1/4"/ft` for `<= 2-1/2"`, `1/8"/ft` minimum for `>= 3"`), non-descending vent routing (`IPC 905.5`), automatic detours around rotated structural beams/columns (`structural:beam`, `structural:column`, `beam`, `column`) and 3D door/window opening prisms, concave footprint containment, and enforcement of **NEC 110.26(E) Dedicated Electrical Space** above electrical panels and transformers.
3. **Bones Framing Penetration Solver and 3D Bore Visualization**: Computes the exact 3D `(x, y, z)` crossing of every `16"` or `24"` OC wall stud, sole plate, and double top plate (honoring Priority #1 `structural:assembly` `2x6` overrides; `IRC R502.8` floor-joist boring is not modeled), renders 3D bore-hole collars and galvanized steel nail plates (`IRC R602.6` / `IPC 305.6`) right on pipe runs, and generates a live **Framing Drill List** with exact hole-saw diameters and `% of stud depth`.
4. **Automatic Cross-Trade Electrical Power Coordination**: Every powered plumbing unit (electric/HPWH water heater, tankless gas ignition/blower, sump pump, sewage ejector, recirc pump, water softener, dishwasher, garbage disposal, clothes washer, bidet) publishes a standardized `electricalDemand` payload (`voltage`, `poles`, `breakerAmps`, `loadVa`, `dedicatedCircuit`, `gfciRequired`). When `@kruschdev/pascal-plugin-electrical` runs in the same scene, Electrical automatically allocates the dedicated breakers on the panelboard and routes 3D power runs straight to each plumbing unit.
5. **Interactive 3D PEX Manifold & 2x6 Wet-Wall Cutaway and 47 Clean-Room MIT 3D CAD Models**: Place any of 33 live equipment, manifold, and fixture kinds (`12` equipment units, `3` manifolds, `18` residential and commercial fixtures) from the Plumbing rail or `plumbing_*` agent tools, and inspect the interactive **3D PEX Manifold & 2x6 Wet-Wall Cutaway** (`2x6 Wet-Wall & 3" Stack Cutaway`, `Manifold Cover Off`, `Steel Enclosure Closed`) inside the 6-tab split-pane `Plumbing Schedule` view.
6. **Live Fixture Schedule, DFU/WSFU/Gas Load Calc, IPC/IFGC Audit, and Priced BOM Takeoff**: Calculates `IPC Table 709.1` / `710.1` DFU drain sizing, Modified Hunter's Curve peak GPM, Hazen-Williams head loss and velocity limits (`<= 5 ft/s` hot copper, `<= 8 ft/s` cold/PEX), `IFGC Table 402.4` longest-length fuel-gas sizing, `IRC M1502.4` dryer vent effective length, and live labor/markup/tax BOM exports (CSV) with separate SKU-linked rough-in pricing so fixture porcelain is never double-billed.

## Showcase Gallery

![4-Panel 3D PEX Manifold and 2x6 Wet-Wall Cutaway Showcase: 2x6 Wet-Wall and 3" Stack Cutaway, Zoomed Red/Blue PEX-A Quarter-Turn Ball Valves and IRC R602.6 Nail Plates, 24-Port PEX Manifold Steel Enclosure Closed, and 8-Port CSST Fuel-Gas Manifold](https://github.com/kruschdev/pascal-plugin-plumbing/releases/download/v0.2.1/demo-manifold-cutaway.png)

![Live Pascal Editor Plumbing Rail and X-Ray Sub-Slab Inspection View: Mechanical Room Water Heater and PEX Manifold, Orthogonal Red Hot and Blue Cold PEX-A Home-Runs, Orange Hot Recirculation Loop, Gold IFGC Fuel Gas, Green 3" Vent Stack, and Uniform 1/4"/ft Sloped ABS DWV Drains Dropping to the 3" Building Drain Below Grade](https://github.com/kruschdev/pascal-plugin-plumbing/releases/download/v0.2.1/demo-3d-plumbing-routing.png)

![Split-Pane Pascal Editor 3D Viewport and Live Populated Plumbing Engineering Schedule (IPC-2021) with Linked Real-World Catalog SKUs, 15 DFU, 16.86 GPM Peak Demand, 105 kBTU/h Fuel Gas, and Zero-Error IPC Audit](https://github.com/kruschdev/pascal-plugin-plumbing/releases/download/v0.2.1/demo-plumbing-schedule.png)

![47 Clean-Room MIT Plumbing CAD Material Models (.glb): Water Heaters and Mechanical Equipment, PEX/Copper/CSST Manifolds, Residential and Commercial Fixtures, DWV Fittings and Cleanouts, Supply and Fuel-Gas Valves, Pipe Hangers, and 2x6 Wet-Wall Cutaway](https://github.com/kruschdev/pascal-plugin-plumbing/releases/download/v0.2.1/cad-material-catalog.png)

### 47-Model Clean-Room MIT CAD Library (6 Categories)

| Category | Count | Included Highlights |
|---|---|---|
| **Water Heaters and Mechanical Equipment** | 12 | 50 gal Electric/Gas Tank Water Heaters, Condensing Tankless Gas WH, Hybrid Heat Pump WH (HPWH), 2 gal Thermal Expansion Tank, Main Shutoff + PRV + Gauge, Whole-House Water Softener, Sump Pump Basin, Sealed Sewage Ejector Basin, Hot Water Recirc Pump, Natural Gas Utility Meter, Mainline Backwater Valve |
| **PEX and Fuel-Gas Manifolds** | 4 | 12-Port PEX Home-Run Manifold (Open), 24-Port PEX Manifold w/ Steel Enclosure, Type L Copper Trunk Distribution Header, 8-Port CSST Fuel-Gas Distribution Manifold |
| **Residential and Commercial Fixtures** | 18 | Elongated Water Closet, Vanity Lavatory w/ P-Trap, Undermount Kitchen Sink, Alcove Bathtub, Walk-In Shower, Tub/Shower Combo, Dishwasher Rough-In, Recessed Washer Box & 2" Standpipe, Laundry Sink, Wet-Bar Sink, 2" Floor Drain, Frost-Proof Hose Bibb w/ Vacuum Breaker, Heated Bidet Seat, 3/4 HP Garbage Disposal, Commercial Urinal, Mop Basin, Drinking Fountain, 50 GPM Grease Interceptor |
| **DWV Fittings and Cleanouts** | 7 | Solvent-Weld PVC P-Trap, 3" Vertical Sanitary Tee, 3" 45-Degree Wye/Combo, 3" Long-Sweep 90-Degree Elbow, 3" Two-Way Cleanout Tee w/ Brass Plug, 3" Roof Vent Flashing Boot, Air Admittance Valve (AAV / Studor) |
| **Supply and Fuel-Gas Valves** | 4 | 3/4" Full-Port Brass Ball Valve, Quarter-Turn Chrome Angle Stop, Thermostatic Anti-Scald Mixing Valve, Fuel-Gas Sediment Trap (Drip Leg) & Shutoff |
| **Pipe Runs, Hangers and Cutaway Assemblies** | 2 | Galvanized Clevis Pipe Hanger w/ Threaded Rod, 2x6 Wet-Wall PEX Manifold & 3" PVC Stack Cutaway (plus swept `buildPipeRunCad` with 3D stud bore collars and wall-normal steel nail plates) |

> **Drafting and engineering aid, not stamped engineering.** Always verify calculations, pipe sizing, and local AHJ amendments with a licensed plumbing engineer or master plumber before construction.

## Documentation

| Guide | What It Covers |
|---|---|
| **[Architecture Guide](./docs/ARCHITECTURE.md)** | Layered subpath boundaries, 4 `plumbing:*` node kinds, Bones framing interop, and cross-trade electrical power handoff |
| **[IPC / UPC / IFGC / IRC Engineering Reference](./docs/IPC-REFERENCE.md)** | Every implemented IPC/UPC/IFGC/IRC table and rule (`709.1`, `710.1`, `704.1`, `706.3`, `708.1`, `903.1`, `906.1`, `909.1`, `E103.3`, `504.6`, `607.3`, `608.15.4.2`, `IRC R602.6`, `IFGC 402.4`, `IRC M1502.4`, `NEC 110.26(E)`) |
| **[47-Model MIT 3D CAD Catalog](./docs/CAD-CATALOG.md)** | Full inventory of all 47 procedural `.glb` models across 6 categories and programmatic `./cad` usage |
| **[Agent Tools Reference (`E-016`)](./docs/AGENT-TOOLS.md)** | All 8 pure Zod agent tools and headless scene operations for MCP servers, chat workflows, and detached runtimes |
| **[Media Kit and Launch Copy](./docs/MEDIA-KIT.md)** | Ready-to-share social preview (`1280 x 640`), HD narrated walkthrough video, high-res screenshots, CAD contact sheet, and X / LinkedIn / Show HN / Discord / OSArch launch copy |
| **[Walkthrough Voiceover Script](./docs/WALKTHROUGH-SCRIPT.md)** | Timed ~60-second narration beat sheet and one-command Gemini TTS (`gemini-3.8-flash-tts`) + `ffmpeg` muxing script (`scripts/add-voiceover.sh`) |

## Package Entrypoints

| Entrypoint | Export | Boundary Guarantee |
|---|---|---|
| `.` | `plumbingPlugin`, `plumbingHostPanel`, `plumbingScheduleView`, `plumbingChatExtension` | Full editor integration (`EditorHostPanel`, 6-tab `EditorHostView`, `InspectorExtension`, chat cards) |
| `./render` | `plumbingRenderPlugin` | Editor-free read-only viewer manifest (verified by `bun run check:render`) |
| `./cad` | `PLUMBING_CAD_CATALOG`, `buildPlumbingCadPart`, `buildWiredManifoldCutawayCad`, `buildEquipmentCad`, `buildFixtureCad`, `buildFittingCad`, `buildPipeRunCad` | Editor-free, React-free Three.js CAD part builders for all 47 plumbing models |
| `./ipc` | Pure IPC/UPC/IFGC/IRC sizing, gravity DWV & supply routing, Bones penetration solver, audit, schedule, and BOM functions | Framework-free TypeScript (zero React, Three.js, or `@pascal-app/*`) |
| `./agent-tools` | `plumbingAgentTools` (`PluginAgentTools`, `E-016`) | Pure Zod-only contracts (8 tools + skill) |
| `./agent-operations` | `plumbingAgentOperations` (`AgentOperations`, `E-016`) | Pure scene operations runnable on MCP, detached runtime, or live chat |

## Quick Start in a Pascal Host

```bash
npm install @kruschdev/pascal-plugin-plumbing
```

```ts
import { extendPluginDiscovery } from '@pascal-app/core'
import { registerEditorHostPanel, registerEditorHostView } from '@pascal-app/editor'
import {
  plumbingHostPanel,
  plumbingPlugin,
  plumbingScheduleView,
} from '@kruschdev/pascal-plugin-plumbing'

extendPluginDiscovery(async () => [plumbingPlugin])
registerEditorHostPanel(plumbingHostPanel)
registerEditorHostView(plumbingScheduleView)
```

For read-only viewers (zero `@pascal-app/editor` bundle overhead):

```ts
import { setPluginDiscovery } from '@pascal-app/core'
import { plumbingRenderPlugin } from '@kruschdev/pascal-plugin-plumbing/render'

setPluginDiscovery(async () => [plumbingRenderPlugin])
```

## Development and Verification

```bash
bun install
bun run check                                  # tsc --noEmit + bun test src (102/102 tests) + 5/5 boundary gates + dist/ build
bun run export:cad                             # Regenerate all 47 binary .glb models + catalog.json in assets/cad/
bun scripts/render-cad-thumbnails.ts           # Re-render all 47 thumbnails + 5x10 studio contact sheet
bun scripts/render-manifold-cutaway-closeup.ts # Re-render 4-panel 3D PEX manifold & 2x6 wet-wall cutaway showcase
PASCAL_EDITOR_URL=http://localhost:3210/project/<id> bun run render:walkthrough # Re-render demo-walkthrough.mp4 & .gif
bun scripts/render-social-preview.ts           # Re-render 1280x640 OpenGraph / GitHub Social Preview banner
bash scripts/add-voiceover.sh --voice Charon   # Synthesize & mux Gemini TTS voiceover
```

## License

MIT. Created by Kevin Ruschman ([@kruschdev](https://github.com/kruschdev)).
