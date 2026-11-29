# Walkthrough Voiceover Script (`@kruschdev/pascal-plugin-plumbing`)

Timed narration script synchronized to [`assets/demo-walkthrough.mp4`](https://github.com/kruschdev/pascal-plugin-plumbing/releases/download/v0.2.1/demo-walkthrough.mp4) (`1280 x 720` H.264 @ 24fps, `99.7s` runtime + 48 kHz AAC voiceover via `gemini-3.8-flash-tts` voice `Charon`, singular first-person voice).

## Clean Continuous Narration Text (TTS Input)

```text
This is Pascal Plugin Plumbing, an MIT plugin I built for Pascal Editor, running live on a fully furnished Mid-Century California Ranch with real-world bathroom, kitchen, and laundry SKUs. One click scans every placed toilet, double vanity, shower, apron sink, gas range, refrigerator, washer, dryer, and gas water heater, automatically concealing supply risers and vents inside the wall cavities while routing cold-only lines to toilets and ice makers, hot and cold PEX to sinks and showers, gold fuel gas, rigid dryer exhaust, and sloped ABS drains with zero double geometry.

Switching to Low Walls and X-Ray Plumbing with Sub-Slab X-Ray Ground peels back both the walls and the ground plane so you can inspect rotation-aligned angle stops, orthogonal red and blue PEX home-runs, orange hot recirculation, green three-inch roof vents, and every quarter-inch-per-foot sloped drain dropping to the three-inch building drain below grade.

Next, I open the interactive 3D PEX Manifold and two-by-six wet-wall cutaway right inside Pascal's split pane. Orbit the brass ball valves and three-inch PVC stack, then toggle Manifold Cover Off and Steel Enclosure Closed.

Every real-world fixture feeds live DFU, Hunter's Curve GPM, 105 kBTU fuel gas sizing, cross-trade Electrical power handoffs, and an exact Bones framing drill list.

Adjust labor, markup, and tax in the live priced BOM takeoff, backed by an instant IPC and IFGC audit with zero errors. Everything is MIT licensed on GitHub and npm.
```

## Chapter-by-Chapter Beat Sheet

| Time | Chapter | Visual On Screen | Spoken Line |
|---|---|---|---|
| `0:00 - 0:21` | **1. Furnished Real-SKU Auto-Populate & System Layers** | Furnished Mid-Century California Ranch (Kohler Toilet, 48" Double Vanity, Delta Shower, Kraus Kitchen Sink, GE Gas Range & Fridge, LG Washer & Dryer, A.O. Smith Gas WH) -> One-Click `Auto-Populate Plumbing` -> `DWV Vent Stack` System Layer Toggle | "This is Pascal Plugin Plumbing, an MIT plugin I built for Pascal Editor, running live on a fully furnished Mid-Century California Ranch with real-world bathroom, kitchen, and laundry SKUs. One click scans every placed toilet, double vanity, shower, apron sink, gas range, refrigerator, washer, dryer, and gas water heater, automatically routing cold-only lines to toilets and ice makers, hot and cold PEX to sinks and showers, gold fuel gas, rigid dryer exhaust, and sloped ABS drains with zero double geometry." |
| `0:21 - 0:42` | **2. Low Walls + X-Ray Sub-Slab 1/4"/ft Gravity DWV Orbit & 2D Plan** | `Low Walls` -> `X-Ray Plumbing` + Tightly Zoomed Low-Angle 3D Orbit showing rough-in stub-outs, Red/Blue PEX, Orange Recirc, Gold Gas, Green 3" Vents & every `1/4"/ft` sloped ABS drain dropping to the `3"` building drain below grade -> `2D` Blueprint | "Switching to Low Walls and X-Ray Plumbing peels back the floor slab so you can inspect rotation-aligned angle stops, orthogonal red and blue PEX home-runs, orange hot recirculation, green three-inch roof vents, and every quarter-inch-per-foot sloped drain dropping to the three-inch building drain below grade." |
| `0:42 - 1:00` | **3. Interactive 3D PEX Manifold & 2x6 Wet-Wall Cutaway** | Split-pane `Inspect 3D Manifold & Wet-Wall Cutaway` -> Live 3D Orbit -> `Manifold Cover Off` -> `Steel Enclosure Closed` | "Next, I open the interactive 3D PEX Manifold and two-by-six wet-wall cutaway right inside Pascal's split pane. Orbit the brass ball valves and three-inch PVC stack, then toggle Manifold Cover Off and Steel Enclosure Closed." |
| `1:00 - 1:15` | **4. Fixture Schedule, Loads & Power, and Bones Drill List** | `Fixtures (10)` tab (with linked real-world SKU codes) -> `Loads & Power` tab (`15 DFU`, `16.86 GPM`, `105 kBTU/h` Gas, 4 Electrical Power Handoffs) -> `Drill List` tab | "Every real-world fixture feeds live DFU, Hunter's Curve GPM, 105 kBTU fuel gas sizing, cross-trade Electrical power handoffs, and an exact Bones framing drill list." |
| `1:15 - 1:30` | **5. Live Priced BOM & IPC/IFGC Audit** | `BOM` live Labor/Markup/Tax edits (SKU-linked rough-in pricing) -> `IPC Audit (0/0)` (`0 Errors · 0 Warnings · IPC PASS`) | "Adjust labor, markup, and tax in the live priced BOM takeoff, backed by an instant IPC and IFGC audit with zero errors. Everything is MIT licensed on GitHub and npm." |

## Synthesizing & Muxing Voiceover with Gemini TTS

Run:

```bash
bash scripts/add-voiceover.sh --voice Charon
```

Use `--dry-run` first to validate the exact `gemini-api tts` request offline at zero cost:

```bash
bash scripts/add-voiceover.sh --dry-run
```
