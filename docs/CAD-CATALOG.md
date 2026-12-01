# 47-Model Clean-Room MIT 3D Plumbing CAD Catalog

All 47 procedural Three.js CAD parts in `src/cad/catalog.ts` can be instantiated directly at runtime via `@kruschdev/pascal-plugin-plumbing/cad` (`PLUMBING_CAD_CATALOG` / `buildPlumbingCadPart`), or exported from a source repository clone to binary `.glb` assets (`assets/cad/*.glb` + `assets/cad/catalog.json`) via `bun run export:cad` (`scripts/export-cad-catalog.ts`):

- **Water Heaters & Mechanical Equipment (12)**: 50 gal Electric Tank WH, 50 gal Gas Tank WH w/ Flue, Tankless Condensing Gas WH, Hybrid Heat Pump WH, 2 gal Thermal Expansion Tank, Main Shutoff + PRV + Gauge, Whole-House Water Softener, Sump Pump Basin, Sealed Sewage Ejector Basin, Hot Water Recirc Pump, Natural Gas Utility Meter, Mainline Backwater Valve.
- **PEX & Fuel-Gas Manifolds (4)**: 12-Port PEX Home-Run Manifold (Open), 24-Port PEX Manifold w/ Enclosure, Type L Copper Header, 8-Port CSST Gas Manifold.
- **Residential & Commercial Fixtures (18)** *(exported alongside all other categories via `bun run export:cad` in a source checkout)*: Elongated Water Closet, Vanity Lavatory, Kitchen Sink, Alcove Bathtub, Walk-In Shower, Tub/Shower Combo, Dishwasher Rough-In, Washer Outlet Box & Standpipe, Laundry Sink, Bar Sink, Floor Drain, Frost-Proof Hose Bibb, Heated Bidet Seat, Garbage Disposal, Commercial Urinal, Commercial Mop Basin, Commercial Drinking Fountain, Commercial 50 GPM Grease Interceptor.
- **DWV Fittings & Cleanouts (7)**: Solvent-Weld P-Trap, Sanitary Tee, 45° Wye/Combo, Long-Sweep 90°, Two-Way Cleanout Tee, Roof Vent Flashing Boot, Air Admittance Valve (AAV).
- **Supply & Fuel-Gas Valves (4)**: Full-Port Brass Ball Valve, Quarter-Turn Angle Stop, Thermostatic Mixing Valve, Gas Drip Leg & Shutoff.
- **Pipe Runs, Hangers & Cutaway Assemblies (2)**: Galvanized Clevis Pipe Hanger w/ Threaded Rod, 2x6 Wet-Wall PEX Manifold & 3" PVC Stack Cutaway (plus swept `buildPipeRunCad` with 3D stud bore collars and wall-normal steel nail plates).
