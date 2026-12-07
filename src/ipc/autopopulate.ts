/**
 * One-Click IPC/UPC Auto-Populate & Bones Schematic Ingestion (`src/ipc/autopopulate.ts`).
 *
 * Scans Pascal scene rooms, walls, slabs, placed Pascal `item`/`cabinet` fixtures,
 * and optional `@pascal-app/plugin-bones` (`bones:framing`, `bones:service`) anchors to generate
 * a complete, code-compliant 3D plumbing network:
 *   - Main water entry (shutoff + PRV + backflow)
 *   - Water heater (tank / tankless / HPWH) + thermal expansion tank
 *   - PEX Home-Run Manifold (or Copper/PEX Trunk-and-Branch)
 *   - Wet-wall fixture rough-ins + minimum 2 exterior frost-proof hose bibbs
 *   - Gravity-sloped DWV drains (1/4"/ft / 1/8"/ft), 3" main vent stack, dry re-vents (>= 6" above flood rim), & cleanouts
 *   - Optional Fuel Gas (IFGC) & Rigid 4" Dryer Vent (IRC M1502.4)
 *   - Full `electricalDemand` payloads on every powered unit for automatic Electrical Panel coordination!
 *
 * Framework-free: zero React, Three.js, or `@pascal-app/*` imports.
 */

import {
  type LegalCavityGraph,
  compileBuildingAnatomy,
  compileLegalCavityGraph,
  evaluatePlacementCandidate,
} from '@kruschdev/pascal-mep-kernel'
import {
  type ElectricalPowerDemand,
  type SceneNodeLike,
  type Vec3,
  belongsToLevel,
  checkWetWallPipeFit,
  extractBonesPlumbingContext,
  getEquipmentElectricalDemand,
  getFixtureElectricalDemand,
  getLowerWalledLevelIds,
  isGroundOrLowestWalledLevel,
  resolveBonesAnchorPosition,
  resolveEffectiveWallThicknessM,
} from './framing-interop'

export { isGroundOrLowestWalledLevel } from './framing-interop'
import {
  type PlumbingCavityContext,
  type RoomPolygon2D,
  type WallOpeningSpan,
  type WallSegment2D,
  countPathElbows,
  detectPlumbingClashes,
  extractRoomPolygons,
  extractWallSegments,
  mapCanonicalWallsToOpenings,
  mapOccupancyObstaclesToPlumbing,
  nearestWallToPoint,
  pointInPolygon2D,
  resolveLevelHeightM,
  routeDwvDrainRun,
  routePressurizedPipeRun,
  routeVentRun,
} from './routing'
import { IPC_RULE_THRESHOLDS, getIpcRuleById } from './rules'
import {
  type FuelGasGraphSegment,
  checkDryerVentRun,
  computeFuelGasDevelopedLengths,
  sizeBuildingDrain,
  sizeDrainBranch,
  sizeFuelGasPipe,
  sizeSupplyPipe,
  sizeVentStack,
  sizeWaterHeater,
  wsfuToGpm,
} from './sizing'
import {
  type CodeEdition,
  type EquipmentKind,
  FIXTURE_SPECS,
  type FixtureKind,
  type FoundationType,
  METERS_TO_FEET,
  type ManifoldKind,
  type OccupancyType,
  PIPE_NOMINAL_INCHES,
  type PipeMaterial,
  type PipeNominalSize,
  type PlumbingSystem,
  type SupplyTopology,
  comparePipeSizes,
  getFixtureDfu,
  getFixtureWsfu,
  getPipeOuterDiameterM,
  round2,
} from './tables'

export type BonesIngestionMode = 'auto' | 'import-only' | 'ignore'

export type PlumbingAutoPopulateOptions = {
  levelId?: string | null
  occupancy?: OccupancyType
  codeEdition?: CodeEdition
  supplyTopology?: SupplyTopology
  supplyMaterial?: 'pex-a' | 'pex-b' | 'copper-l' | 'cpvc'
  dwvMaterial?: 'pvc-dwv' | 'abs-dwv' | 'cast-iron'
  foundationType?: FoundationType
  waterHeaterKind?:
    | 'water-heater-tank-electric'
    | 'water-heater-tank-gas'
    | 'water-heater-tankless-gas'
    | 'water-heater-hpwh'
  includeFuelGas?: boolean
  includeDryerVent?: boolean
  includeHotRecirc?: boolean
  bonesMode?: BonesIngestionMode
}

export type PlannedEquipmentSpec = {
  id: string
  name: string
  equipmentKind: EquipmentKind
  position: Vec3
  rotation: number
  roomName: string
  capacityGal?: number
  gasBtuh?: number
  watts?: number
  hasDrainPan?: boolean
  hasTpDischarge?: boolean
  hasExpansionTank?: boolean
  electricalDemand?: ElectricalPowerDemand | null
  furnishingSourceId?: string
  catalogSku?: string
  roughInOnly?: boolean
}

export type PlannedManifoldSpec = {
  id: string
  name: string
  manifoldKind: ManifoldKind
  position: Vec3
  rotation: number
  portCount: number
  supplyMaterial: PipeMaterial
  coverRemoved: boolean
  furnishingSourceId?: string
  catalogSku?: string
  roughInOnly?: boolean
}

export type PlannedFixtureSpec = {
  id: string
  name: string
  fixtureKind: FixtureKind
  position: Vec3
  rotation: number
  roomName: string
  wallId?: string
  dfu: number
  wsfuCold: number
  wsfuHot: number
  wsfuTotal: number
  trapSize: PipeNominalSize | null
  drainSize: PipeNominalSize | null
  ventSize: PipeNominalSize | null
  supplySize: PipeNominalSize | null
  hasVacuumBreaker: boolean
  hasPTrap: boolean
  electricalDemand?: ElectricalPowerDemand | null
  furnishingSourceId?: string
  catalogSku?: string
  roughInOnly?: boolean
}

export type PlannedPipeRunSpec = {
  id: string
  name: string
  system: PlumbingSystem
  material: PipeMaterial
  nominalSize: PipeNominalSize
  path: Vec3[]
  slopeInPerFt: number
  dfuLoad: number
  wsfuLoad: number
  gasBtuh: number
  sourceNodeId?: string
  targetNodeId?: string
  hasCleanout: boolean
  hasSedimentTrap: boolean
  hasShutoffWithin6Ft: boolean
  isHorizontalSanTee: boolean
  isMainVentStack: boolean
  trapArmLengthFt?: number
  wallId?: string
}

export type PlumbingAutoPopulatePlan = {
  levelId: string | null
  codeEdition: CodeEdition
  supplyTopology: SupplyTopology
  foundationType: FoundationType
  equipment: PlannedEquipmentSpec[]
  manifolds: PlannedManifoldSpec[]
  fixtures: PlannedFixtureSpec[]
  pipeRuns: PlannedPipeRunSpec[]
  bonesAnchorsUsed: string[]
  summary: string
}

export type FurnishingPlumbingRole =
  | {
      role: 'fixture'
      fixtureKind: FixtureKind
      basins: 1 | 2
      priority: 1 | 2
      widthM: number
      sku?: string
      label: string
    }
  | {
      role: 'water-heater'
      equipmentKind:
        | 'water-heater-tank-electric'
        | 'water-heater-tank-gas'
        | 'water-heater-tankless-gas'
        | 'water-heater-hpwh'
      capacityGal: number
      sku?: string
      label: string
    }
  | {
      role: 'manifold'
      portCount: number
      sku?: string
      label: string
    }
  | {
      role: 'gas-appliance'
      btuh: number
      sku?: string
      label: string
    }
  | {
      role: 'ice-maker'
      wsfuCold: number
      sku?: string
      label: string
    }
  | {
      role: 'dryer'
      isGas: boolean
      sku?: string
      label: string
    }

const FURNISHING_DISCOVERY_NODE_TYPES = new Set([
  'item',
  'cabinet',
  'procedural-item',
  'catalog:sku-item',
  'furnishings:item',
  'furnishings:electronics',
])

function rotateLocal2D(cx: number, cz: number, lx: number, lz: number, rot: number): [number, number] {
  const cos = Math.cos(rot)
  const sin = Math.sin(rot)
  return [round2(cx + lx * cos + lz * sin), round2(cz - lx * sin + lz * cos)]
}

/**
 * Compute rotation-aware cold or hot supply stub-out world coordinates for a fixture so
 * N/S/E/W-facing fixtures always receive properly aligned side-by-side angle-stop connections.
 */
export function getFixtureSupplyPoint(
  fix: Pick<PlannedFixtureSpec, 'fixtureKind' | 'position' | 'rotation'>,
  side: 'cold' | 'hot',
): Vec3 {
  const rot = typeof fix.rotation === 'number' && Number.isFinite(fix.rotation) ? fix.rotation : 0
  if (fix.fixtureKind === 'hose-bibb') {
    const [px, pz] = rotateLocal2D(fix.position[0], fix.position[2], 0, -0.14, rot)
    return [px, fix.position[1], pz]
  }
  if (fix.fixtureKind === 'water-closet') {
    // Standard US rear-left toilet cold angle stop (-0.12m local X, -0.16m local Z)
    const [px, pz] = rotateLocal2D(fix.position[0], fix.position[2], -0.12, -0.16, rot)
    return [px, fix.position[1], pz]
  }
  const lx = side === 'cold' ? 0.08 : -0.08
  const [px, pz] = rotateLocal2D(fix.position[0], fix.position[2], lx, 0, rot)
  return [px, fix.position[1], pz]
}

function resolveNodeWidthMeters(node: SceneNodeLike, fallbackM: number): number {
  if (typeof node.widthM === 'number' && Number.isFinite(node.widthM) && node.widthM > 0.2 && node.widthM <= 5) {
    return node.widthM
  }
  const dimsMm = node.dimensionsMm as ReadonlyArray<number> | undefined
  if (
    Array.isArray(dimsMm) &&
    typeof dimsMm[0] === 'number' &&
    Number.isFinite(dimsMm[0]) &&
    dimsMm[0] > 200 &&
    dimsMm[0] <= 5000
  ) {
    return dimsMm[0] / 1000
  }
  const name = String(node.name ?? '')
  const inMatch = name.match(/\b(\d{2})\s*(?:"|in\b|-?inch)/i)
  if (inMatch) {
    const inches = Number(inMatch[1])
    if (inches >= 18 && inches <= 96) return round2(inches * 0.0254)
  }
  return fallbackM
}

/**
 * Inspect any native Pascal `item`/`cabinet`/`procedural-item`, `@kruschdev/pascal-plugin-catalog`
 * `catalog:sku-item`, or `@kruschdev/pascal-plugin-furnishings` node and classify its plumbing role
 * (fixture, water heater, PEX manifold, fuel-gas range/dryer, refrigerator ice-maker, or dryer vent).
 */
export function inferCatalogOrFurnishingPlumbingRole(node: SceneNodeLike): FurnishingPlumbingRole | null {
  if (node.visible === false || !FURNISHING_DISCOVERY_NODE_TYPES.has(node.type)) return null

  const meta = (node.metadata as Record<string, unknown> | undefined) ?? undefined
  const sku = typeof node.sku === 'string' && node.sku.trim() ? node.sku.trim() : undefined
  const recipeId = String(node.customRecipeId ?? meta?.recipeId ?? '').trim().toLowerCase()
  const trade = String(node.customTrade ?? meta?.trade ?? '').trim().toLowerCase()
  const rawName = String(node.name ?? (node.asset as { name?: string } | undefined)?.name ?? '').trim()
  const hay = `${rawName} ${sku ?? ''} ${recipeId} ${String(node.assetId ?? '')} ${String(node.category ?? '')} ${String(node.kind ?? '')} ${String(node.itemKind ?? '')}`.toLowerCase()

  // Strict negative guards: never misclassify lighting bars ("Vanity Bar"), non-sink cabinets,
  // structural/fenestration/surface SKUs, furniture, electronics, or bath decor as plumbing fixtures.
  if (
    trade === 'lighting' ||
    trade === 'surfaces' ||
    trade === 'structural' ||
    trade === 'fenestration' ||
    trade === 'outdoor' ||
    trade === 'electrical' ||
    trade === 'hvac' ||
    recipeId.startsWith('lighting-') ||
    recipeId.startsWith('surfaces-') ||
    recipeId.startsWith('structural-') ||
    recipeId.startsWith('door-') ||
    recipeId.startsWith('window-') ||
    recipeId.startsWith('outdoor-') ||
    recipeId === 'cabinet-base-shaker' ||
    recipeId === 'cabinet-drawer-base' ||
    recipeId === 'cabinet-wall-shaker' ||
    recipeId === 'cabinet-tall-pantry' ||
    recipeId === 'millwork-stair-flight' ||
    (recipeId === 'cabinet-kitchen-island' && !/\bsink\b|wet.?bar|prep.?sink/.test(hay))
  ) {
    return null
  }
  if (
    /\b(sconce|chandelier|pendant|vanity\s*(?:bar|light)|ceiling\s*fan|lantern|lamp|recessed\s*(?:light|can|downlight|troffer)|under[- ]?cabinet)\b/.test(
      hay,
    )
  ) {
    return null
  }
  if (
    /\brug\b|\bmat\b|towel|curtain|\bpaper\b|\broll\b|brush|holder|caddy|soap|dispenser|sculpture|statue|ornate|mirror|\bshelf\b|hamper|basket|\bplant(?:er|s)?\b|artwork|pillow|\bsofa\b|\bchair\b|\bdesk\b|nightstand|dresser|bookcase|\btv\b|television|speaker|monitor|laptop|projector/.test(
      hay,
    )
  ) {
    return null
  }

  // 1. Real-world Water Heater SKU (`fixture-water-heater`, Rheem/AO Smith, etc.)
  if (
    recipeId === 'fixture-water-heater' ||
    (sku && /^(AOS-GCR|RHM-PROPH|RHM-XE|RHM-XG)/i.test(sku)) ||
    /\bwater.?heater\b/.test(hay)
  ) {
    const equipmentKind:
      | 'water-heater-tank-electric'
      | 'water-heater-tank-gas'
      | 'water-heater-tankless-gas'
      | 'water-heater-hpwh' = /hpwh|heat.?pump|proph/.test(hay)
      ? 'water-heater-hpwh'
      : /tankless/.test(hay)
        ? 'water-heater-tankless-gas'
        : /\bgas\b|gcr|xg\d/.test(hay)
          ? 'water-heater-tank-gas'
          : 'water-heater-tank-electric'
    const galMatch = hay.match(/\b(\d{2,3})\s*-?\s*gal/) ?? (sku ? sku.match(/(?:gcr|proph|xe|xg)(\d{2})/i) : null)
    const capacityGal = galMatch ? Math.max(20, Math.min(200, Number(galMatch[1]))) : 50
    return {
      role: 'water-heater',
      equipmentKind,
      capacityGal,
      ...(sku ? { sku } : {}),
      label: rawName || 'Water Heater',
    }
  }

  // 2. Real-world PEX Manifold SKU (`plumbing-pex-manifold`, Sioux Chief)
  if (recipeId === 'plumbing-pex-manifold' || (sku && /^SC-PEX-MAN/i.test(sku))) {
    const portMatch = hay.match(/\b(\d{1,2})\s*-?\s*port/) ?? (sku ? sku.match(/MAN-?(\d{1,2})/i) : null)
    const portCount = portMatch ? Math.max(4, Math.min(36, Number(portMatch[1]))) : 12
    return {
      role: 'manifold',
      portCount,
      ...(sku ? { sku } : {}),
      label: rawName || 'PEX Distribution Manifold',
    }
  }

  // 3. Gas Range / Cooktop -> IFGC Fuel-Gas Target (65 kBTU/hr)
  if (
    (recipeId === 'appliance-range-30in' || /\b(?:gas\s*(?:range|stove|cooktop|oven)|slide-in\s*gas\s*range)\b/.test(hay)) &&
    /\bgas\b/.test(hay) &&
    !/\b(electric|induction|microwave)\b/.test(hay)
  ) {
    return {
      role: 'gas-appliance',
      btuh: 65000,
      ...(sku ? { sku } : {}),
      label: rawName || 'Gas Range',
    }
  }

  // 4. French-Door Refrigerator -> 1/2" Cold-Water Ice-Maker Supply Line (no hot, no drain)
  if (
    (recipeId === 'appliance-french-fridge' || /\b(?:refrigerator|fridge|ice.?maker)\b/.test(hay)) &&
    !/\b(?:mini[- ]?fridge|wine[- ]?(?:fridge|cooler)|beverage)\b/.test(hay)
  ) {
    return {
      role: 'ice-maker',
      wsfuCold: 0.5,
      ...(sku ? { sku } : {}),
      label: rawName || 'Refrigerator Ice Maker',
    }
  }

  // 5. Dedicated Clothes Dryer (NOT a washer or washer-dryer combo) -> 4" Rigid Dryer Vent (+ gas if gas dryer)
  // Check name/SKU directly so shared recipeId `appliance-washer-dryer` never masks dedicated dryer SKUs like LG-DLEX4000B.
  const nameAndSku = `${rawName} ${sku ?? ''}`.toLowerCase()
  if (
    !(/\b(?:hair|blow|hand)\s*dryer\b/.test(hay)) &&
    ((/\bdryer\b/.test(nameAndSku) && !/\bwasher\b|washing/.test(nameAndSku)) ||
      Boolean(sku && /^(LG-DLEX|LG-DLGX|SAM-DVE|SAM-DVG|WHP-WED|WHP-WGD)/i.test(sku)))
  ) {
    return {
      role: 'dryer',
      isGas: /\bgas\b|dlgx|dvg|wgd/.test(nameAndSku),
      ...(sku ? { sku } : {}),
      label: rawName || 'Clothes Dryer',
    }
  }

  // 6. Authoritative Catalog Recipe Fixture Mapping (before generic keyword fallback)
  if (recipeId === 'fixture-toilet-two-piece') {
    return { role: 'fixture', fixtureKind: 'water-closet', basins: 1, priority: 2, widthM: resolveNodeWidthMeters(node, 0.45), ...(sku ? { sku } : {}), label: rawName || 'Toilet' }
  }
  if (recipeId === 'cabinet-vanity-sink') {
    const isDouble = /double.?basin|double.?sink|dual.?basin|dual.?vanity/.test(hay) || Boolean(sku && /-\d{2}D$/i.test(sku))
    return {
      role: 'fixture',
      fixtureKind: 'lavatory',
      basins: isDouble ? 2 : 1,
      priority: 2,
      widthM: resolveNodeWidthMeters(node, isDouble ? 1.22 : 0.76),
      ...(sku ? { sku } : {}),
      label: rawName || 'Bathroom Vanity',
    }
  }
  if (recipeId === 'fixture-kitchen-sink') {
    return { role: 'fixture', fixtureKind: 'kitchen-sink', basins: 1, priority: 2, widthM: resolveNodeWidthMeters(node, 0.84), ...(sku ? { sku } : {}), label: rawName || 'Kitchen Sink' }
  }
  if (recipeId === 'cabinet-sink-base-farmhouse') {
    return { role: 'fixture', fixtureKind: 'kitchen-sink', basins: 1, priority: 1, widthM: resolveNodeWidthMeters(node, 0.91), ...(sku ? { sku } : {}), label: rawName || 'Sink Base Cabinet' }
  }
  if (recipeId === 'fixture-alcove-bathtub') {
    const kind: FixtureKind = /combo|shower/.test(hay) ? 'tub-shower-combo' : 'bathtub'
    return { role: 'fixture', fixtureKind: kind, basins: 1, priority: 2, widthM: resolveNodeWidthMeters(node, 1.52), ...(sku ? { sku } : {}), label: rawName || 'Alcove Bathtub' }
  }
  if (recipeId === 'fixture-walkin-shower') {
    return { role: 'fixture', fixtureKind: 'shower', basins: 1, priority: 2, widthM: resolveNodeWidthMeters(node, 1.22), ...(sku ? { sku } : {}), label: rawName || 'Walk-In Shower' }
  }
  if (recipeId === 'appliance-washer-dryer') {
    return { role: 'fixture', fixtureKind: 'clothes-washer', basins: 1, priority: 2, widthM: resolveNodeWidthMeters(node, 0.69), ...(sku ? { sku } : {}), label: rawName || 'Front-Load Washer' }
  }

  // 7. Generic keyword fallback (native Pascal items/cabinets + custom SKUs)
  let kind: FixtureKind | null = null
  if (/toilet|water.?closet|\bwc\b/.test(hay)) kind = 'water-closet'
  else if (/urinal/.test(hay)) kind = 'urinal'
  else if (/bidet/.test(hay)) kind = 'bidet'
  else if (/tub.*shower|shower.*tub|(?:bath|tub|shower).{0,16}combo|combo.{0,16}(?:bath|tub|shower)/.test(hay)) {
    kind = 'tub-shower-combo'
  } else if (/bathtub|soaking.?tub|\btub\b/.test(hay)) kind = 'bathtub'
  else if (/shower/.test(hay)) kind = 'shower'
  else if (/kitchen.?sink|sink.?base/.test(hay)) kind = 'kitchen-sink'
  else if (/laundry.?sink|utility.?sink|mop.?sink/.test(hay)) kind = /mop/.test(hay) ? 'mop-sink' : 'laundry-sink'
  else if (/bar.?sink/.test(hay)) kind = 'bar-sink'
  else if (/vanity|lavatory|basin|bathroom.?sink|\bsink\b/.test(hay)) kind = 'lavatory'
  else if (/dishwasher/.test(hay)) kind = 'dishwasher'
  else if (!/\b(?:pressure|bottle|glass)\s*washer\b/.test(hay) && /washing.?machine|clothes.?washer|\bwasher\b/.test(hay)) {
    kind = 'clothes-washer'
  }
  else if (/disposal|disposer/.test(hay)) kind = 'garbage-disposal'
  else if (/floor.?drain/.test(hay)) kind = 'floor-drain'
  else if (/grease.?(?:trap|interceptor)/.test(hay)) kind = 'grease-interceptor'
  else if (/hose.?bib|spigot|sillcock/.test(hay)) kind = 'hose-bibb'

  if (!kind) return null
  const isDoubleLav = kind === 'lavatory' && /double.?basin|double.?sink|dual.?basin|dual.?vanity/.test(hay)
  return {
    role: 'fixture',
    fixtureKind: kind,
    basins: isDoubleLav ? 2 : 1,
    priority: /sink.?base/.test(hay) ? 1 : 2,
    widthM: resolveNodeWidthMeters(node, FIXTURE_SPECS[kind].dimensionsM[0]),
    ...(sku ? { sku } : {}),
    label: rawName || FIXTURE_SPECS[kind].label,
  }
}

/**
 * Count real-world catalog/furnishing plumbing fixtures & appliances on a level and how many
 * are still waiting to be connected to the plumbing network.
 */
export function countDetectedFurnishingFixtures(
  nodes: Readonly<Record<string, SceneNodeLike>>,
  levelId: string | null = null,
): { total: number; unlinked: number } {
  const linkedSourceIds = new Set<string>()
  const existingFixtures: Array<{ kind: FixtureKind; x: number; z: number }> = []
  for (const n of Object.values(nodes)) {
    if (!belongsToLevel(nodes, n, levelId)) continue
    if (typeof n.furnishingSourceId === 'string' && n.furnishingSourceId) {
      linkedSourceIds.add(n.furnishingSourceId)
    }
    if (n.type === 'plumbing:pipe-run' && typeof n.targetNodeId === 'string' && n.targetNodeId) {
      linkedSourceIds.add(n.targetNodeId)
    }
    if (n.type === 'plumbing:pipe-run' && typeof n.sourceNodeId === 'string' && n.sourceNodeId) {
      linkedSourceIds.add(n.sourceNodeId)
    }
    if (
      n.type === 'plumbing:fixture' &&
      typeof n.fixtureKind === 'string' &&
      Array.isArray(n.position) &&
      n.position.length >= 3
    ) {
      existingFixtures.push({
        kind: n.fixtureKind as FixtureKind,
        x: Number(n.position[0]),
        z: Number(n.position[2]),
      })
    }
  }
  let total = 0
  let unlinked = 0
  for (const n of Object.values(nodes)) {
    if (!belongsToLevel(nodes, n, levelId)) continue
    const role = inferCatalogOrFurnishingPlumbingRole(n)
    if (!role) continue
    total += 1
    if (linkedSourceIds.has(n.id)) continue
    // Co-located same-kind fixture (e.g. sink-base cabinet directly under an apron kitchen sink) is already covered
    if (
      role.role === 'fixture' &&
      Array.isArray(n.position) &&
      n.position.length >= 3 &&
      existingFixtures.some(
        (ef) =>
          ef.kind === role.fixtureKind &&
          Math.hypot(ef.x - Number(n.position![0]), ef.z - Number(n.position![2])) < 0.65,
      )
    ) {
      continue
    }
    unlinked += 1
  }
  return { total, unlinked }
}

function defaultFixturesForRoom(room: RoomPolygon2D): FixtureKind[] {
  switch (room.category) {
    case 'master-bath':
      return ['water-closet', 'lavatory', 'lavatory', 'shower', 'bathtub']
    case 'bathroom':
      return ['water-closet', 'lavatory', 'tub-shower-combo']
    case 'half-bath':
      return ['water-closet', 'lavatory']
    case 'commercial-restroom':
      return ['water-closet', 'water-closet', 'urinal', 'lavatory', 'lavatory', 'floor-drain']
    case 'kitchen':
      return ['kitchen-sink', 'dishwasher', 'garbage-disposal']
    case 'commercial-kitchen':
      return ['kitchen-sink', 'dishwasher', 'mop-sink', 'grease-interceptor', 'floor-drain']
    case 'laundry':
      return ['clothes-washer', 'laundry-sink']
    case 'utility':
      return ['floor-drain']
    default:
      return []
  }
}

function yawFacingRoom(wall: WallSegment2D, roomCentroid: readonly [number, number]): number {
  const mx = (wall.start[0] + wall.end[0]) / 2
  const mz = (wall.start[1] + wall.end[1]) / 2
  const toCx = roomCentroid[0] - mx
  const toCz = roomCentroid[1] - mz
  const dot = toCx * wall.nx + toCz * wall.nz
  const nx = dot >= 0 ? wall.nx : -wall.nx
  const nz = dot >= 0 ? wall.nz : -wall.nz
  return round2(Math.atan2(nx, nz))
}

function sceneBounds(walls: ReadonlyArray<WallSegment2D>, rooms: ReadonlyArray<RoomPolygon2D>): {
  minX: number
  maxX: number
  minZ: number
  maxZ: number
  cx: number
  cz: number
} {
  let minX = Infinity
  let maxX = -Infinity
  let minZ = Infinity
  let maxZ = -Infinity
  // Always derive building envelope from actual walled footprint when walls exist,
  // so outer yard / terrace / pool / balcony / spawn zones never inflate indoor bounds.
  if (walls.length > 0) {
    for (const w of walls) {
      minX = Math.min(minX, w.start[0], w.end[0])
      maxX = Math.max(maxX, w.start[0], w.end[0])
      minZ = Math.min(minZ, w.start[1], w.end[1])
      maxZ = Math.max(maxZ, w.start[1], w.end[1])
    }
  } else {
    const nonExterior = rooms.filter((r) => r.category !== 'exterior')
    const roomPool = nonExterior.length > 0 ? nonExterior : rooms
    for (const r of roomPool) {
      for (const [x, z] of r.polygon) {
        minX = Math.min(minX, x)
        maxX = Math.max(maxX, x)
        minZ = Math.min(minZ, z)
        maxZ = Math.max(maxZ, z)
      }
    }
  }
  if (!Number.isFinite(minX)) {
    return { minX: -4, maxX: 4, minZ: -3, maxZ: 3, cx: 0, cz: 0 }
  }
  return {
    minX,
    maxX,
    minZ,
    maxZ,
    cx: (minX + maxX) / 2,
    cz: (minZ + maxZ) / 2,
  }
}

function isFiniteVec3(pos: unknown): pos is Vec3 {
  return (
    Array.isArray(pos) &&
    pos.length >= 3 &&
    Number.isFinite(Number(pos[0])) &&
    Number.isFinite(Number(pos[1])) &&
    Number.isFinite(Number(pos[2]))
  )
}

function distancePointToPolygon2D(px: number, pz: number, poly: ReadonlyArray<readonly [number, number]>): number {
  if (poly.length < 3) return Infinity
  if (pointInPolygon2D(px, pz, poly)) return 0
  let best = Infinity
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]!
    const b = poly[(i + 1) % poly.length]!
    const dx = b[0] - a[0]
    const dz = b[1] - a[1]
    const lenSq = dx * dx + dz * dz
    const t = lenSq > 1e-8 ? Math.max(0, Math.min(1, ((px - a[0]) * dx + (pz - a[1]) * dz) / lenSq)) : 0
    const cx = a[0] + dx * t
    const cz = a[1] + dz * t
    const d = Math.hypot(px - cx, pz - cz)
    if (d < best) best = d
  }
  return best
}

function resolveIndoorRoomForPoint(
  px: number,
  pz: number,
  indoorRooms: ReadonlyArray<RoomPolygon2D>,
  nearWall: { wall: WallSegment2D } | null | undefined,
): RoomPolygon2D | undefined {
  const direct = indoorRooms.find((r) => pointInPolygon2D(px, pz, r.polygon))
  if (direct) return direct
  // Wall-hosted or wall-flush furnishings can land right on a zone boundary; probe ±0.25 m along wall normal.
  if (nearWall) {
    const { nx, nz } = nearWall.wall
    for (const sign of [1, -1] as const) {
      const probeX = px + nx * sign * 0.25
      const probeZ = pz + nz * sign * 0.25
      const hit = indoorRooms.find((r) => pointInPolygon2D(probeX, probeZ, r.polygon))
      if (hit) return hit
    }
  }
  let bestRoom: RoomPolygon2D | undefined
  let bestDist = 0.30
  for (const r of indoorRooms) {
    const d = distancePointToPolygon2D(px, pz, r.polygon)
    if (d <= bestDist) {
      bestDist = d
      bestRoom = r
    }
  }
  return bestRoom
}

function resolveVentOriginForFixture(
  pos: Vec3,
  wallId: string | undefined,
  wallById: ReadonlyMap<string, WallSegment2D>,
  walls: ReadonlyArray<WallSegment2D>,
  hitsOpening?: (x: number, z: number) => boolean,
): Vec3 {
  const hostWall = wallId ? wallById.get(wallId) : undefined
  if (hostWall) {
    const hostSnap = nearestWallToPoint(pos[0], pos[2], [hostWall])
    if (
      hostSnap &&
      hostSnap.distanceM > 0.03 &&
      hostSnap.distanceM <= 1.05 &&
      (!hitsOpening || !hitsOpening(hostSnap.point[0], hostSnap.point[1]))
    ) {
      return [round2(hostSnap.point[0]), pos[1], round2(hostSnap.point[1])]
    }
  }
  const ventWallSnap = nearestWallToPoint(pos[0], pos[2], walls)
  if (
    ventWallSnap &&
    ventWallSnap.distanceM > 0.03 &&
    ventWallSnap.distanceM <= 1.05 &&
    (!hitsOpening || !hitsOpening(ventWallSnap.point[0], ventWallSnap.point[1]))
  ) {
    return [round2(ventWallSnap.point[0]), pos[1], round2(ventWallSnap.point[1])]
  }
  return pos
}

function inferFoundationFromSupplyPipes(levelPipes: ReadonlyArray<SceneNodeLike>): FoundationType {
  let sawSubFloorHoriz = false
  for (const p of levelPipes) {
    if (p.system !== 'cold-water' && p.system !== 'hot-water') continue
    if (!Array.isArray(p.path) || p.path.length < 2) continue
    const pts = p.path as ReadonlyArray<Vec3>
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1]!
      const b = pts[i]!
      if (!isFiniteVec3(a) || !isFiniteVec3(b)) continue
      const horiz = Math.hypot(Number(b[0]) - Number(a[0]), Number(b[2]) - Number(a[2]))
      const dy = Math.abs(Number(b[1]) - Number(a[1]))
      if (horiz > 0.25 && dy < 0.05) {
        const y = (Number(a[1]) + Number(b[1])) / 2
        if (y > 1.2) return 'slab'
        if (y < 0.0) sawSubFloorHoriz = true
      }
    }
  }
  if (sawSubFloorHoriz) return 'crawlspace'
  const sampleSupply = levelPipes.find((p) => p.system === 'cold-water' || p.system === 'hot-water')
  const sampleSupplyY =
    Array.isArray(sampleSupply?.path) && sampleSupply.path.length >= 2
      ? Number((sampleSupply.path[Math.floor(sampleSupply.path.length / 2)] as Vec3 | undefined)?.[1] ?? -0.16)
      : null
  return sampleSupplyY !== null && sampleSupplyY > 1.2 ? 'slab' : 'crawlspace'
}

/**
 * Plan a complete IPC/UPC/IFGC plumbing layout for a Pascal level.
 */
export function planPlumbingAutoPopulate(
  nodes: Readonly<Record<string, SceneNodeLike>>,
  options: PlumbingAutoPopulateOptions = {},
): PlumbingAutoPopulatePlan {
  const {
    levelId = null,
    occupancy = 'residential',
    codeEdition = 'IPC-2021',
    supplyTopology = 'manifold',
    supplyMaterial = 'pex-a',
    dwvMaterial = 'pvc-dwv',
    foundationType: explicitFoundationType,
    waterHeaterKind = 'water-heater-tank-electric',
    includeDryerVent = true,
    includeHotRecirc = false,
    bonesMode = 'auto',
  } = options

  // Read canonical lowest-elevation `structural:assembly.foundationSystem` when caller does not override `foundationType`
  const structuralAssemblies = Object.values(nodes).filter(
    (n) => n.type === 'structural:assembly' && n.visible !== false,
  )
  const asmElevationOf = (n: SceneNodeLike): number => {
    const pid = typeof n.parentId === 'string' ? n.parentId : null
    const lvl = pid ? nodes[pid] : undefined
    if (lvl && typeof lvl.elevation === 'number' && Number.isFinite(lvl.elevation)) return lvl.elevation
    if (lvl && typeof lvl.level === 'number' && Number.isFinite(lvl.level)) return lvl.level
    return 0
  }
  const structuralAsmForFoundation =
    structuralAssemblies.sort((a, b) => asmElevationOf(a) - asmElevationOf(b))[0]
  const asmFoundationSys = typeof structuralAsmForFoundation?.foundationSystem === 'string'
    ? structuralAsmForFoundation.foundationSystem
    : undefined
  const asmFloorSys = typeof structuralAsmForFoundation?.floorSystem === 'string'
    ? structuralAsmForFoundation.floorSystem
    : undefined
  const foundationType: FoundationType =
    explicitFoundationType ??
    (asmFoundationSys === 'monolithic-slab' ||
    ((asmFoundationSys === 'auto' || !asmFoundationSys) && asmFloorSys === 'slab-on-grade')
      ? 'slab'
      : asmFoundationSys === 'basement'
        ? 'basement'
        : 'crawlspace')

  const sceneGasAppliances: Array<{ id: string; name: string; pos: Vec3; btuh: number }> = []
  const sceneGasIds = new Set<string>()
  const pushGasAppliance = (entry: { id: string; name: string; pos: Vec3; btuh: number }) => {
    if (sceneGasIds.has(entry.id)) return
    sceneGasIds.add(entry.id)
    sceneGasAppliances.push(entry)
  }
  for (const n of Object.values(nodes)) {
    if (!belongsToLevel(nodes, n, levelId)) continue
    if (
      (n.type === 'hvac:equipment' || (n.type === 'plumbing:equipment' && n.equipmentKind !== 'gas-meter')) &&
      typeof n.gasBtuh === 'number' &&
      n.gasBtuh > 0 &&
      isFiniteVec3(n.position)
    ) {
      pushGasAppliance({
        id: n.id,
        name: typeof n.name === 'string' && n.name ? n.name : n.id,
        pos: [Number(n.position[0]), Math.max(0.45, Number(n.position[1]) + 0.45), Number(n.position[2])],
        btuh: n.gasBtuh,
      })
    }
  }

  const walls = extractWallSegments(nodes, levelId)
  const wallById = new Map<string, WallSegment2D>(walls.map((w) => [w.id, w]))
  const rooms = extractRoomPolygons(nodes, levelId, occupancy)
  const levelH = resolveLevelHeightM(nodes, levelId)
  const wetWallFitRule = getIpcRuleById('irc-r602-6-wet-wall-fit')
  const dryerVentRule = getIpcRuleById('irc-m1502-4-dryer-vent')
  const dryerVentMaterialRule = getIpcRuleById('irc-m1502-4-1-dryer-vent-material')

  // Layer 2 — Shared WeakMap-cached BuildingAnatomy, LegalCavityGraph & TradeOccupancyGrid
  const anatomy = compileBuildingAnatomy(nodes)
  const subFloorElevationM = foundationType === 'slab' ? -0.35 : -0.24
  const legalCavityGraph: LegalCavityGraph | undefined =
    walls.length > 0
      ? compileLegalCavityGraph(anatomy, levelId, {
          roofClearanceM: 0.1,
          subFloorElevationM,
        })
      : undefined
  const occupancyGrid = anatomy.createOccupancyGrid(levelId, { forTrade: 'plumbing' })
  const obstacles = mapOccupancyObstaclesToPlumbing(occupancyGrid.obstacles)
  const cavityContext: PlumbingCavityContext = {
    nodes,
    levelId,
    anatomy,
    ...(legalCavityGraph ? { graph: legalCavityGraph } : {}),
    occupancy: occupancyGrid,
  }
  const wallOpenings = mapCanonicalWallsToOpenings(anatomy.getWalls(levelId))
  const openingsByWall = new Map<string, WallOpeningSpan[]>()
  for (const op of wallOpenings) {
    let list = openingsByWall.get(op.wallId)
    if (!list) {
      list = []
      openingsByWall.set(op.wallId, list)
    }
    list.push(op)
  }
  const bones =
    bonesMode === 'ignore'
      ? null
      : extractBonesPlumbingContext(nodes, levelId)
  const bounds = sceneBounds(walls, rooms)
  const lowerWalledLevelIds = getLowerWalledLevelIds(nodes, levelId)
  const isGroundStory = isGroundOrLowestWalledLevel(nodes, levelId)
  const lowerWaterHeater = !isGroundStory
    ? (Object.values(nodes).find(
        (n) =>
          n.type === 'plumbing:equipment' &&
          typeof n.equipmentKind === 'string' &&
          n.equipmentKind.startsWith('water-heater-') &&
          lowerWalledLevelIds.some((lid) => belongsToLevel(nodes, n, lid)),
      ) ?? null)
    : null
  const emitMainShutoff = isGroundStory
  const emitWaterHeater = isGroundStory || !lowerWaterHeater
  const clampToBoundsXZ = (x: number, z: number, margin = 0.15): readonly [number, number] => {
    const minX = bounds.minX + margin
    const maxX = bounds.maxX - margin
    const minZ = bounds.minZ + margin
    const maxZ = bounds.maxZ - margin
    return [
      round2(minX <= maxX ? Math.max(minX, Math.min(maxX, x)) : bounds.cx),
      round2(minZ <= maxZ ? Math.max(minZ, Math.min(maxZ, z)) : bounds.cz),
    ]
  }

  // Filter out exterior zones (pools, patios, terraces, balconies, yards, outdoor spawns) and
  // any zone whose centroid sits outside the walled building envelope.
  const indoorRooms = rooms.filter((r) => {
    if (r.category === 'exterior') return false
    if (walls.length > 0) {
      const [cx, cz] = r.centroid
      if (
        cx < bounds.minX - 0.15 ||
        cx > bounds.maxX + 0.15 ||
        cz < bounds.minZ - 0.15 ||
        cz > bounds.maxZ + 0.15
      ) {
        return false
      }
    }
    return true
  })

  // Determine roof clearance envelope (explicit roof-segment + pitched/flat fallback) for the active level
  // so indoor supply & re-vent pipes stay strictly below the roof plane (only Main DWV Stack penetrates).
  const levelAssembly = Object.values(nodes).find(
    (n) => n.type === 'structural:assembly' && belongsToLevel(nodes, n, levelId),
  )
  const roofPitchRise =
    typeof levelAssembly?.roofPitchRise === 'number' &&
    Number.isFinite(levelAssembly.roofPitchRise) &&
    levelAssembly.roofPitchRise >= 0
      ? levelAssembly.roofPitchRise
      : 6
  const maxRoofYAt = anatomy.getRoofShell(levelId, {
    wallBounds: bounds,
    fallbackPitchRiseOver12: roofPitchRise,
    clampOverhangToEave: true,
  }).roofEnvelopeY

  // Spatial clearance predicates covering ALL structural obstacles (floor girders, door/window headers,
  // ceiling/ridge beams, structural columns) + NEC 110.26(E) dedicated electrical spaces + Pascal wall openings.
  const floorBeamsForNudge = obstacles.filter((o) => o.category === 'structural' && o.box.minY < 0.15)
  const hitsFloorBeamXZ = (cx: number, cz: number, pad = 0.28): boolean =>
    floorBeamsForNudge.some(
      (b) =>
        cx >= b.box.minX - pad &&
        cx <= b.box.maxX + pad &&
        cz >= b.box.minZ - pad &&
        cz <= b.box.maxZ + pad,
    )
  const hitsAnyObstacleXZ = (cx: number, cz: number, pad = 0.28): boolean =>
    obstacles.some(
      (o) =>
        cx >= o.box.minX - pad &&
        cx <= o.box.maxX + pad &&
        cz >= o.box.minZ - pad &&
        cz <= o.box.maxZ + pad,
    )
  const hitsWallOpening = (
    wallId: string,
    alongM: number,
    pad = 0.28,
    allowWindows = false,
  ): boolean => {
    const ops = openingsByWall.get(wallId)
    if (!ops || ops.length === 0) return false
    return ops.some((op) => {
      if (allowWindows && op.kind === 'window') return false
      return alongM >= op.startU - pad && alongM <= op.endU + pad
    })
  }
  const hitsAnyWallOpeningXZ = (
    cx: number,
    cz: number,
    pad = 0.28,
    allowWindows = false,
  ): boolean => {
    for (const w of walls) {
      const ops = openingsByWall.get(w.id)
      if (!ops || ops.length === 0) continue
      const dx = cx - w.start[0]
      const dz = cz - w.start[1]
      const along = dx * w.ux + dz * w.uz
      const perp = Math.abs(dx * w.nx + dz * w.nz)
      if (perp > w.thicknessM / 2 + pad) continue
      if (
        ops.some(
          (op) =>
            !(allowWindows && op.kind === 'window') &&
            along >= op.startU - pad &&
            along <= op.endU + pad,
        )
      ) {
        return true
      }
    }
    return false
  }
  const nudgeOffFloorGirder = (
    x: number,
    z: number,
    pad = 0.16,
    maxShifts: ReadonlyArray<number> = [0.22, -0.22, 0.36, -0.36, 0.52, -0.52],
    roomPoly?: ReadonlyArray<readonly [number, number]>,
  ): readonly [number, number] => {
    if (floorBeamsForNudge.length === 0 || !hitsFloorBeamXZ(x, z, pad)) return [round2(x), round2(z)]
    const isValidNudge = (nx: number, nz: number): boolean => {
      if (
        nx < bounds.minX + 0.12 ||
        nx > bounds.maxX - 0.12 ||
        nz < bounds.minZ + 0.12 ||
        nz > bounds.maxZ - 0.12
      ) {
        return false
      }
      if (roomPoly && roomPoly.length >= 3 && !pointInPolygon2D(nx, nz, roomPoly)) {
        return false
      }
      return true
    }
    for (const d of maxShifts) {
      if (isValidNudge(x + d, z) && !hitsFloorBeamXZ(x + d, z, pad)) return [round2(x + d), round2(z)]
      if (isValidNudge(x, z + d) && !hitsFloorBeamXZ(x, z + d, pad)) return [round2(x), round2(z + d)]
    }
    for (const d of maxShifts) {
      if (isValidNudge(x + d, z + d) && !hitsFloorBeamXZ(x + d, z + d, pad)) return [round2(x + d), round2(z + d)]
      if (isValidNudge(x + d, z - d) && !hitsFloorBeamXZ(x + d, z - d, pad)) return [round2(x + d), round2(z - d)]
    }
    return [round2(x), round2(z)]
  }

  const equipment: PlannedEquipmentSpec[] = []
  const manifolds: PlannedManifoldSpec[] = []
  const fixtures: PlannedFixtureSpec[] = []
  const pipeRuns: PlannedPipeRunSpec[] = []
  const bonesAnchorsUsed: string[] = []

  const seq = { eq: 1, man: 1, fix: 1, pipe: 1 }
  const allocId = (prefix: string, key: keyof typeof seq) => {
    while (nodes[`${prefix}_${seq[key]}`]) seq[key] += 1
    return `${prefix}_${seq[key]++}`
  }
  const nextEqId = () => allocId('plumbeq_auto', 'eq')
  const nextManId = () => allocId('plumbman_auto', 'man')
  const nextFixId = () => allocId('plumbfix_auto', 'fix')
  const nextPipeId = () => allocId('plumbpipe_auto', 'pipe')

  // 1. Discover placed real-world catalog SKUs (`catalog:sku-item`), furnishings (`furnishings:*`),
  //    and native Pascal `item` / `cabinet` / `procedural-item` fixtures, appliances & mechanical units first.
  type PlacedFixtureCandidate = {
    kind: FixtureKind
    pos: Vec3
    roomName: string
    roomId?: string
    rot: number
    wallId?: string
    priority: 1 | 2
    furnishingSourceId: string
    catalogSku?: string
    labelSuffix?: string
  }
  const rawPlacedFixtures: PlacedFixtureCandidate[] = []
  let placedWaterHeaterSku: {
    sourceId: string
    equipmentKind:
      | 'water-heater-tank-electric'
      | 'water-heater-tank-gas'
      | 'water-heater-tankless-gas'
      | 'water-heater-hpwh'
    capacityGal: number
    pos: Vec3
    rot: number
    roomName: string
    sku?: string
    label: string
  } | null = null
  let placedManifoldSku: {
    sourceId: string
    portCount: number
    pos: Vec3
    rot: number
    roomPolygon?: ReadonlyArray<readonly [number, number]>
    sku?: string
    label: string
  } | null = null
  const discoveredIceMakers: Array<{
    sourceId: string
    name: string
    pos: Vec3
    rot: number
    wsfuCold: number
    roomName: string
    sku?: string
  }> = []
  const discoveredDryers: Array<{
    sourceId: string
    name: string
    pos: Vec3
    rot: number
    isGas: boolean
    roomName: string
    sku?: string
  }> = []

  for (const n of Object.values(nodes)) {
    if (!belongsToLevel(nodes, n, levelId)) continue
    const role = inferCatalogOrFurnishingPlumbingRole(n)
    if (!role) continue
    if (!isFiniteVec3(n.position)) continue
    let rawPx = Number(n.position[0])
    let rawPz = Number(n.position[2])
    const hostWall = typeof n.parentId === 'string' ? wallById.get(n.parentId) : undefined
    if (hostWall) {
      // Wall-parented Pascal items (e.g. wall-mounted showerheads / sinks) store wall-local [u, y, localZ].
      const uClamped = Math.max(0.05, Math.min(hostWall.lengthM - 0.05, rawPx))
      const localZ = Math.max(-0.5, Math.min(0.5, rawPz))
      rawPx = hostWall.start[0] + hostWall.ux * uClamped + hostWall.nx * localZ
      rawPz = hostWall.start[1] + hostWall.uz * uClamped + hostWall.nz * localZ
      if (walls.length > 0) {
        const [clampedX, clampedZ] = clampToBoundsXZ(rawPx, rawPz, 0.15)
        rawPx = clampedX
        rawPz = clampedZ
      }
    } else if (
      walls.length > 0 &&
      (rawPx < bounds.minX - 0.15 ||
        rawPx > bounds.maxX + 0.15 ||
        rawPz < bounds.minZ - 0.15 ||
        rawPz > bounds.maxZ + 0.15)
    ) {
      // Skip outdoor items located outside the walled building envelope
      continue
    }
    const nearWall = hostWall
      ? { wall: hostWall, t: 0.5, point: [rawPx, rawPz] as const, distanceM: 0 }
      : nearestWallToPoint(rawPx, rawPz, walls)
    const room = resolveIndoorRoomForPoint(rawPx, rawPz, indoorRooms, nearWall)
    const rot =
      typeof n.rotation === 'number' && Number.isFinite(n.rotation)
        ? n.rotation
        : Array.isArray(n.rotation) && n.rotation.length >= 2 && Number.isFinite(Number(n.rotation[1]))
          ? Number(n.rotation[1])
          : nearWall && room
            ? yawFacingRoom(nearWall.wall, room.centroid)
            : 0
    const roomLabel = room?.name ?? (typeof n.roomName === 'string' && n.roomName.trim() ? n.roomName.trim() : 'Main')

    if (role.role === 'water-heater') {
      if (!placedWaterHeaterSku) {
        const [whX, whZ] = nudgeOffFloorGirder(rawPx, rawPz, 0.25, undefined, room?.polygon)
        placedWaterHeaterSku = {
          sourceId: n.id,
          equipmentKind: role.equipmentKind,
          capacityGal: role.capacityGal,
          pos: [round2(whX), 0, round2(whZ)],
          rot,
          roomName: roomLabel,
          ...(role.sku ? { sku: role.sku } : {}),
          label: role.label,
        }
      }
      continue
    }

    if (role.role === 'manifold') {
      if (!placedManifoldSku) {
        placedManifoldSku = {
          sourceId: n.id,
          portCount: role.portCount,
          pos: [round2(rawPx), 1.35, round2(rawPz)],
          rot,
          ...(room?.polygon ? { roomPolygon: room.polygon } : {}),
          ...(role.sku ? { sku: role.sku } : {}),
          label: role.label,
        }
      }
      continue
    }

    if (role.role === 'gas-appliance') {
      const [gx, gz] = rotateLocal2D(rawPx, rawPz, 0, -0.22, rot)
      const [cx, cz] = walls.length > 0 ? clampToBoundsXZ(gx, gz, 0.12) : [gx, gz]
      pushGasAppliance({
        id: n.id,
        name: role.sku ? `${roomLabel} ${role.label} [${role.sku}]` : `${roomLabel} ${role.label}`,
        pos: [cx, 0.45, cz],
        btuh: role.btuh,
      })
      continue
    }

    if (role.role === 'ice-maker') {
      const [ix, iz] = rotateLocal2D(rawPx, rawPz, 0, -0.24, rot)
      const [cx, cz] = walls.length > 0 ? clampToBoundsXZ(ix, iz, 0.12) : [ix, iz]
      discoveredIceMakers.push({
        sourceId: n.id,
        name: role.sku ? `${roomLabel} Refrigerator Ice Maker [${role.sku}]` : `${roomLabel} Refrigerator Ice Maker`,
        pos: [cx, 0.45, cz],
        rot,
        wsfuCold: role.wsfuCold,
        roomName: roomLabel,
        ...(role.sku ? { sku: role.sku } : {}),
      })
      continue
    }

    if (role.role === 'dryer') {
      discoveredDryers.push({
        sourceId: n.id,
        name: role.label,
        pos: [round2(rawPx), 0.35, round2(rawPz)],
        rot,
        isGas: role.isGas,
        roomName: roomLabel,
        ...(role.sku ? { sku: role.sku } : {}),
      })
      if (role.isGas) {
        const [gx, gz] = rotateLocal2D(rawPx, rawPz, 0, -0.22, rot)
        const [cx, cz] = walls.length > 0 ? clampToBoundsXZ(gx, gz, 0.12) : [gx, gz]
        pushGasAppliance({
          id: n.id,
          name: role.sku ? `${roomLabel} Gas Dryer [${role.sku}]` : `${roomLabel} Gas Dryer`,
          pos: [cx, 0.45, cz],
          btuh: 22000,
        })
      }
      continue
    }

    // Fixture role (single basin or double-basin vanity)
    const spec = FIXTURE_SPECS[role.fixtureKind]
    if (role.basins === 2) {
      const halfSpan = Math.min(0.42, Math.max(0.24, role.widthM * 0.25))
      // Nudge the vanity center once and apply the same delta to both basins so symmetric spacing is preserved.
      const [centerX, centerZ] = nudgeOffFloorGirder(rawPx, rawPz, 0.12, undefined, room?.polygon)
      const sides: ReadonlyArray<{ sign: -1 | 1; suffix: string }> = [
        { sign: -1, suffix: 'Left Basin' },
        { sign: 1, suffix: 'Right Basin' },
      ]
      for (const s of sides) {
        const [bx, bz] = rotateLocal2D(centerX, centerZ, s.sign * halfSpan, 0, rot)
        rawPlacedFixtures.push({
          kind: role.fixtureKind,
          pos: [round2(bx), spec.roughInHeightM, round2(bz)],
          roomName: roomLabel,
          roomId: room?.id,
          rot,
          wallId: nearWall?.wall.id,
          priority: role.priority,
          furnishingSourceId: n.id,
          ...(role.sku ? { catalogSku: role.sku } : {}),
          labelSuffix: s.suffix,
        })
      }
    } else {
      const [px, pz] = nudgeOffFloorGirder(rawPx, rawPz, 0.14, undefined, room?.polygon)
      rawPlacedFixtures.push({
        kind: role.fixtureKind,
        pos: [round2(px), spec.roughInHeightM, round2(pz)],
        roomName: roomLabel,
        roomId: room?.id,
        rot,
        wallId: nearWall?.wall.id,
        priority: role.priority,
        furnishingSourceId: n.id,
        ...(role.sku ? { catalogSku: role.sku } : {}),
      })
    }
  }

  // De-duplicate co-located same-kind placed fixtures (e.g. apron `fixture-kitchen-sink` resting on
  // `cabinet-sink-base-farmhouse` within 0.65m -> keep higher-priority sink SKU, never double-plumb!).
  rawPlacedFixtures.sort((a, b) => b.priority - a.priority)
  const placedFixtures: PlacedFixtureCandidate[] = []
  for (const cand of rawPlacedFixtures) {
    const dup = placedFixtures.some(
      (existing) =>
        existing.kind === cand.kind &&
        existing.furnishingSourceId !== cand.furnishingSourceId &&
        Math.hypot(existing.pos[0] - cand.pos[0], existing.pos[2] - cand.pos[2]) < 0.65,
    )
    if (!dup) placedFixtures.push(cand)
  }

  const resolvedWaterHeaterKind =
    options.waterHeaterKind ?? placedWaterHeaterSku?.equipmentKind ?? waterHeaterKind
  const hasGasWaterHeater =
    resolvedWaterHeaterKind === 'water-heater-tank-gas' || resolvedWaterHeaterKind === 'water-heater-tankless-gas'
  const includeFuelGas = options.includeFuelGas ?? (hasGasWaterHeater || sceneGasAppliances.length > 0)

  // 2. Supplement wet rooms that lack placed Pascal items (or fallback residential core if empty scene)
  const existingKindsByRoomKey = new Map<string, FixtureKind[]>()
  for (const pf of placedFixtures) {
    const rk = pf.roomId ?? pf.roomName
    let list = existingKindsByRoomKey.get(rk)
    if (!list) {
      list = []
      existingKindsByRoomKey.set(rk, list)
    }
    list.push(pf.kind)
  }
  const wetRooms = indoorRooms.filter((r) => defaultFixturesForRoom(r).length > 0)

  const targetWetRooms: RoomPolygon2D[] =
    wetRooms.length > 0
      ? wetRooms
      : placedFixtures.length === 0
        ? [
            {
              id: 'synth_bath',
              name: 'Bathroom',
              category: 'bathroom',
              polygon: [
                [bounds.minX + 0.5, bounds.minZ + 0.5],
                [bounds.cx, bounds.minZ + 0.5],
                [bounds.cx, bounds.cz],
                [bounds.minX + 0.5, bounds.cz],
              ],
              centroid: [(bounds.minX + bounds.cx) / 2, (bounds.minZ + bounds.cz) / 2],
              areaSqm: 5.5,
              areaSqft: 60,
            },
            {
              id: 'synth_kitchen',
              name: 'Kitchen',
              category: 'kitchen',
              polygon: [
                [bounds.cx, bounds.minZ + 0.5],
                [bounds.maxX - 0.5, bounds.minZ + 0.5],
                [bounds.maxX - 0.5, bounds.cz],
                [bounds.cx, bounds.cz],
              ],
              centroid: [(bounds.cx + bounds.maxX) / 2, (bounds.minZ + bounds.cz) / 2],
              areaSqm: 12,
              areaSqft: 130,
            },
          ]
        : []

  const flushType: 'flush-tank' | 'flushometer' = occupancy === 'commercial' ? 'flushometer' : 'flush-tank'

  const placedKitchenSinkByRoomId = new Map<string, PlannedFixtureSpec>()
  for (const pf of placedFixtures) {
    const spec = FIXTURE_SPECS[pf.kind]
    const wsfu = getFixtureWsfu(pf.kind, occupancy)
    const suffixPart = pf.labelSuffix ? ` (${pf.labelSuffix})` : ''
    const skuPart = pf.catalogSku ? ` [${pf.catalogSku}]` : ''
    const plannedFix: PlannedFixtureSpec = {
      id: nextFixId(),
      name: `${pf.roomName} ${spec.label}${suffixPart}${skuPart}`,
      fixtureKind: pf.kind,
      position: pf.pos,
      rotation: pf.rot,
      roomName: pf.roomName,
      wallId: pf.wallId,
      dfu: getFixtureDfu(pf.kind, codeEdition),
      wsfuCold: wsfu.cold,
      wsfuHot: wsfu.hot,
      wsfuTotal: wsfu.total,
      trapSize: spec.minTrapIn,
      drainSize: spec.minDrainIn,
      ventSize: spec.minVentIn,
      supplySize: spec.supplySizeIn,
      hasVacuumBreaker: pf.kind === 'hose-bibb',
      hasPTrap: spec.needsPTrap,
      electricalDemand: getFixtureElectricalDemand(pf.kind),
      furnishingSourceId: pf.furnishingSourceId,
      ...(pf.catalogSku ? { catalogSku: pf.catalogSku } : {}),
      roughInOnly: true,
    }
    fixtures.push(plannedFix)
    if (pf.kind === 'kitchen-sink' && pf.roomId && !placedKitchenSinkByRoomId.has(pf.roomId)) {
      placedKitchenSinkByRoomId.set(pf.roomId, plannedFix)
    }
  }

  if (bonesMode !== 'import-only') {
    for (const room of targetWetRooms) {
      const existingInRoom = [
        ...(existingKindsByRoomKey.get(room.id) ?? existingKindsByRoomKey.get(room.name) ?? []),
      ]
      const defaults = defaultFixturesForRoom(room)
      const missing = defaults.filter((k) => {
        const idx = existingInRoom.indexOf(k)
        if (idx >= 0) {
          existingInRoom.splice(idx, 1)
          return false
        }
        // Smart bath dedup: a placed alcove bathtub or walk-in shower satisfies a generic tub-shower-combo default,
        // and a placed tub-shower-combo satisfies a standalone bathtub/shower default.
        if (k === 'tub-shower-combo') {
          const altIdx = existingInRoom.findIndex((e) => e === 'bathtub' || e === 'shower')
          if (altIdx >= 0) {
            existingInRoom.splice(altIdx, 1)
            return false
          }
        }
        if ((k === 'bathtub' || k === 'shower') && existingInRoom.includes('tub-shower-combo')) {
          return false
        }
        return true
      })
      if (missing.length === 0) continue

      const nearWall = nearestWallToPoint(room.centroid[0], room.centroid[1], walls)
      const count = missing.length
      const placedKitchenSinkInRoom =
        placedKitchenSinkByRoomId.get(room.id) ??
        fixtures.find((f) => f.fixtureKind === 'kitchen-sink' && f.roomName === room.name && f.furnishingSourceId)

      for (let i = 0; i < count; i++) {
        const kind = missing[i]!
        const spec = FIXTURE_SPECS[kind]
        const wsfu = getFixtureWsfu(kind, occupancy)
        const allowUnderWindow = kind === 'kitchen-sink'
        const minFixSepM = kind === 'garbage-disposal' ? 0.18 : 0.48
        let px = room.centroid[0]
        let pz = room.centroid[1]
        let chosenWall = nearWall?.wall
        let rot = chosenWall ? yawFacingRoom(chosenWall, room.centroid) : 0

        // Tuck garbage disposal directly beneath a placed real-world kitchen sink and place dishwasher neatly beside it
        if (kind === 'garbage-disposal' && placedKitchenSinkInRoom) {
          fixtures.push({
            id: nextFixId(),
            name: `${room.name} ${spec.label}`,
            fixtureKind: kind,
            position: [placedKitchenSinkInRoom.position[0], spec.roughInHeightM, placedKitchenSinkInRoom.position[2]],
            rotation: placedKitchenSinkInRoom.rotation,
            roomName: room.name,
            wallId: placedKitchenSinkInRoom.wallId,
            dfu: getFixtureDfu(kind, codeEdition),
            wsfuCold: wsfu.cold,
            wsfuHot: wsfu.hot,
            wsfuTotal: wsfu.total,
            trapSize: spec.minTrapIn,
            drainSize: spec.minDrainIn,
            ventSize: spec.minVentIn,
            supplySize: spec.supplySizeIn,
            hasVacuumBreaker: false,
            hasPTrap: spec.needsPTrap,
            electricalDemand: getFixtureElectricalDemand(kind),
          })
          continue
        }
        if (kind === 'dishwasher' && placedKitchenSinkInRoom) {
          const [dwLeftX, dwLeftZ] = rotateLocal2D(
            placedKitchenSinkInRoom.position[0],
            placedKitchenSinkInRoom.position[2],
            -0.68,
            0,
            placedKitchenSinkInRoom.rotation,
          )
          const [dwRightX, dwRightZ] = rotateLocal2D(
            placedKitchenSinkInRoom.position[0],
            placedKitchenSinkInRoom.position[2],
            0.68,
            0,
            placedKitchenSinkInRoom.rotation,
          )
          const dwCand = [
            [dwRightX, dwRightZ] as const,
            [dwLeftX, dwLeftZ] as const,
          ].find(
            ([cx, cz]) =>
              (room.polygon.length < 3 || pointInPolygon2D(cx, cz, room.polygon)) &&
              !hitsAnyObstacleXZ(cx, cz, 0.24) &&
              !hitsAnyWallOpeningXZ(cx, cz, 0.2, false) &&
              !fixtures.some((f) => Math.hypot(cx - f.position[0], cz - f.position[2]) < 0.45),
          )
          if (dwCand) {
            const [dwX, dwZ] = nudgeOffFloorGirder(dwCand[0], dwCand[1], 0.14, undefined, room.polygon)
            fixtures.push({
              id: nextFixId(),
              name: `${room.name} ${spec.label}`,
              fixtureKind: kind,
              position: [dwX, spec.roughInHeightM, dwZ],
              rotation: placedKitchenSinkInRoom.rotation,
              roomName: room.name,
              wallId: placedKitchenSinkInRoom.wallId,
              dfu: getFixtureDfu(kind, codeEdition),
              wsfuCold: wsfu.cold,
              wsfuHot: wsfu.hot,
              wsfuTotal: wsfu.total,
              trapSize: spec.minTrapIn,
              drainSize: spec.minDrainIn,
              ventSize: spec.minVentIn,
              supplySize: spec.supplySizeIn,
              hasVacuumBreaker: false,
              hasPTrap: spec.needsPTrap,
              electricalDemand: getFixtureElectricalDemand(kind),
            })
            continue
          }
        }

        if (nearWall) {
          const wall = nearWall.wall
          const span = Math.min(wall.lengthM * 0.72, Math.max(0.8, count * 0.65))
          const frac = count === 1 ? 0.5 : i / (count - 1)
          const offsetAlong = (frac - 0.5) * span
          const baseT = Math.max(0.15, Math.min(0.85, nearWall.t))
          let alongM = Math.max(0.28, Math.min(wall.lengthM - 0.28, wall.lengthM * baseT + offsetAlong))
          const toCx = room.centroid[0] - (wall.start[0] + wall.ux * alongM)
          const toCz = room.centroid[1] - (wall.start[1] + wall.uz * alongM)
          const dot = toCx * wall.nx + toCz * wall.nz
          const sign = dot >= 0 ? 1 : -1
          const inward = wall.thicknessM / 2 + Math.min(0.28, spec.dimensionsM[2] / 2)
          px = wall.start[0] + wall.ux * alongM + wall.nx * sign * inward
          pz = wall.start[1] + wall.uz * alongM + wall.nz * sign * inward

          const hitsExistingFixture = (cx: number, cz: number): boolean =>
            fixtures.some((f) => {
              if (kind === 'garbage-disposal' && f.fixtureKind === 'kitchen-sink') return false
              if (f.fixtureKind === 'garbage-disposal' && kind === 'kitchen-sink') return false
              return Math.hypot(cx - f.position[0], cz - f.position[2]) < minFixSepM
            })

          const isFixtureSpotBlocked = (
            w: WallSegment2D,
            candAlong: number,
            cx: number,
            cz: number,
            pad: number,
            allowWin: boolean,
          ): boolean =>
            hitsExistingFixture(cx, cz) ||
            hitsAnyObstacleXZ(cx, cz, pad) ||
            hitsWallOpening(w.id, candAlong, pad, allowWin) ||
            hitsAnyWallOpeningXZ(cx, cz, Math.min(0.2, pad), allowWin)

          // Keep vertical fixture risers & rough-ins strictly inside `room.polygon` and clear of ALL
          // structural beams (floor girders AND door/window headers), columns, existing fixtures, and wall openings.
          const initialOutsideRoom = room.polygon.length >= 3 && !pointInPolygon2D(px, pz, room.polygon)
          if (initialOutsideRoom || isFixtureSpotBlocked(wall, alongM, px, pz, 0.26, allowUnderWindow)) {
            let foundClear = false
            const maxStep = Math.ceil(wall.lengthM / 0.25)
            // Pass 1: stay strictly inside room.polygon and clear of ALL obstacles + doors/windows on primary wall
            for (let step = 1; step <= maxStep && !foundClear; step++) {
              for (const dir of [1, -1] as const) {
                const candAlong = alongM + dir * step * 0.25
                if (candAlong < 0.28 || candAlong > wall.lengthM - 0.28) continue
                const cx = wall.start[0] + wall.ux * candAlong + wall.nx * sign * inward
                const cz = wall.start[1] + wall.uz * candAlong + wall.nz * sign * inward
                if (room.polygon.length >= 3 && !pointInPolygon2D(cx, cz, room.polygon)) continue
                if (!isFixtureSpotBlocked(wall, candAlong, cx, cz, 0.26, allowUnderWindow)) {
                  alongM = candAlong
                  px = cx
                  pz = cz
                  foundClear = true
                  break
                }
              }
            }
            // Pass 2: if primary wall sits directly over a floor girder or is full of openings, try other nearby walls
            if (!foundClear && walls.length > 1) {
              const altWalls = walls
                .filter((w) => w.id !== wall.id && w.lengthM >= 0.7)
                .map((w) => {
                  const proj = nearestWallToPoint(room.centroid[0], room.centroid[1], [w])!
                  return { wall: w, t: proj.t, dist: proj.distanceM }
                })
                .filter((c) => c.dist <= Math.max(4.5, nearWall.distanceM + 2.5))
                .sort((a, b) => a.dist - b.dist)

              for (const alt of altWalls) {
                const w = alt.wall
                const baseA = Math.max(0.28, Math.min(w.lengthM - 0.28, w.lengthM * alt.t + offsetAlong * 0.5))
                const aToCx = room.centroid[0] - (w.start[0] + w.ux * baseA)
                const aToCz = room.centroid[1] - (w.start[1] + w.uz * baseA)
                const aSign = aToCx * w.nx + aToCz * w.nz >= 0 ? 1 : -1
                const aInward = w.thicknessM / 2 + Math.min(0.28, spec.dimensionsM[2] / 2)
                const steps = Math.ceil(w.lengthM / 0.25)
                for (let step = 0; step <= steps && !foundClear; step++) {
                  const dirs = step === 0 ? ([0] as const) : ([1, -1] as const)
                  for (const dir of dirs) {
                    const candAlong = baseA + dir * step * 0.25
                    if (candAlong < 0.28 || candAlong > w.lengthM - 0.28) continue
                    const cx = w.start[0] + w.ux * candAlong + w.nx * aSign * aInward
                    const cz = w.start[1] + w.uz * candAlong + w.nz * aSign * aInward
                    if (room.polygon.length >= 3 && !pointInPolygon2D(cx, cz, room.polygon)) {
                      continue
                    }
                    if (!isFixtureSpotBlocked(w, candAlong, cx, cz, 0.24, allowUnderWindow)) {
                      chosenWall = w
                      rot = yawFacingRoom(w, room.centroid)
                      px = cx
                      pz = cz
                      foundClear = true
                      break
                    }
                  }
                }
                if (foundClear) break
              }
            }
            // Pass 3: keep fixture inside room.polygon & off doorways, staggered by fixture index, then nudge off girders
            if (!foundClear) {
              if (
                (room.polygon.length >= 3 && !pointInPolygon2D(px, pz, room.polygon)) ||
                hitsWallOpening(wall.id, alongM, 0.24, allowUnderWindow) ||
                hitsExistingFixture(px, pz)
              ) {
                const angle = (i * Math.PI * 2) / Math.max(1, count)
                const candX = room.centroid[0] + Math.cos(angle) * 0.45
                const candZ = room.centroid[1] + Math.sin(angle) * 0.45
                if (room.polygon.length < 3 || pointInPolygon2D(candX, candZ, room.polygon)) {
                  px = candX
                  pz = candZ
                } else {
                  px = room.centroid[0]
                  pz = room.centroid[1]
                }
              }
              const [nx, nz] = nudgeOffFloorGirder(px, pz, 0.22, undefined, room.polygon)
              px = nx
              pz = nz
            }
          }
        } else {
          px = room.centroid[0] + (i - (count - 1) / 2) * 0.75
          if (room.polygon.length >= 3 && !pointInPolygon2D(px, pz, room.polygon)) {
            px = room.centroid[0]
            pz = room.centroid[1]
          }
          const [nx, nz] = nudgeOffFloorGirder(px, pz, 0.22, undefined, room.polygon)
          px = nx
          pz = nz
        }
        fixtures.push({
          id: nextFixId(),
          name: `${room.name} ${spec.label}`,
          fixtureKind: kind,
          position: [round2(px), spec.roughInHeightM, round2(pz)],
          rotation: rot,
          roomName: room.name,
          wallId: chosenWall?.id,
          dfu: getFixtureDfu(kind, codeEdition),
          wsfuCold: wsfu.cold,
          wsfuHot: wsfu.hot,
          wsfuTotal: wsfu.total,
          trapSize: spec.minTrapIn,
          drainSize: spec.minDrainIn,
          ventSize: spec.minVentIn,
          supplySize: spec.supplySizeIn,
          hasVacuumBreaker: kind === 'hose-bibb',
          hasPTrap: spec.needsPTrap,
          electricalDemand: getFixtureElectricalDemand(kind),
        })
      }
    }

    // 3. Minimum 2 Frost-Proof Exterior Hose Bibbs (Front & Rear per IPC / best practice)
    // Ground / lowest walled story only: never place exterior frost-proof hose bibbs on upper stories!
    // Always snap flush onto an actual exterior wall segment (never floating in concave L-cutouts or U-courtyards),
    // and keep the hose bibb + cold supply tap (+0.06m X) clear of floor girders, headers, and openings.
    if (isGroundStory) {
      const hoseBibbSpec = FIXTURE_SPECS['hose-bibb']
      const hoseWsfu = getFixtureWsfu('hose-bibb', occupancy)
      const pickClearHoseBibbOnSide = (
        side: 'front' | 'rear',
      ): { position: Vec3; rotation: number; wallId?: string } => {
        const targetZ = side === 'front' ? bounds.maxZ : bounds.minZ
        const defaultZOffset = side === 'front' ? 0.08 : -0.08
        const defaultRot = side === 'front' ? 0 : Math.PI

        const horizCandidates = walls
          .filter((w) => w.lengthM >= 0.6 && Math.abs(w.uz) < 0.35)
          .map((w) => {
            const midZ = (w.start[1] + w.end[1]) / 2
            const onSide = side === 'front' ? midZ >= bounds.cz - 0.1 : midZ <= bounds.cz + 0.1
            return { wall: w, distToTarget: Math.abs(midZ - targetZ), onSide }
          })
          .filter((c) => c.onSide)
          .sort((a, b) => a.distToTarget - b.distToTarget || b.wall.lengthM - a.wall.lengthM)

        const angledFallback = walls
          .filter((w) => w.lengthM >= 0.6)
          .map((w) => {
            const extZ = side === 'front' ? Math.max(w.start[1], w.end[1]) : Math.min(w.start[1], w.end[1])
            return { wall: w, distToTarget: Math.abs(extZ - targetZ) }
          })
          .sort((a, b) => a.distToTarget - b.distToTarget || b.wall.lengthM - a.wall.lengthM)

        const rankedWalls: Array<{ wall: WallSegment2D; distToTarget: number }> = []
        const seenWallIds = new Set<string>()
        for (const c of horizCandidates) {
          if (!seenWallIds.has(c.wall.id)) {
            seenWallIds.add(c.wall.id)
            rankedWalls.push({ wall: c.wall, distToTarget: c.distToTarget })
          }
        }
        for (const c of angledFallback) {
          if (!seenWallIds.has(c.wall.id)) {
            seenWallIds.add(c.wall.id)
            rankedWalls.push({ wall: c.wall, distToTarget: c.distToTarget })
          }
        }

        const resolveOutwardNormal = (w: WallSegment2D): { outNx: number; outNz: number; rot: number } => {
          if (Math.abs(w.uz) < 0.35 && Math.abs(w.nz) > 0.25) {
            const desiredZ = side === 'front' ? 1 : -1
            const sign = w.nz * desiredZ >= 0 ? 1 : -1
            const outNx = w.nx * sign
            const outNz = w.nz * sign
            const rot = Math.abs(outNx) < 1e-3 ? (outNz >= 0 ? 0 : Math.PI) : round2(Math.atan2(outNx, outNz))
            return { outNx, outNz, rot }
          }
          const mx = (w.start[0] + w.end[0]) / 2
          const mz = (w.start[1] + w.end[1]) / 2
          const sign = (mx - bounds.cx) * w.nx + (mz - bounds.cz) * w.nz >= 0 ? 1 : -1
          const outNx = w.nx * sign
          const outNz = w.nz * sign
          return { outNx, outNz, rot: round2(Math.atan2(outNx, outNz)) }
        }

        const isClearAt = (
          x: number,
          z: number,
          w: WallSegment2D | null,
          alongM: number,
          pad: number,
        ): boolean =>
          !indoorRooms.some((r) => r.polygon.length >= 3 && pointInPolygon2D(x, z, r.polygon)) &&
          !hitsFloorBeamXZ(x, z, pad) &&
          !hitsFloorBeamXZ(x + 0.06, z, pad) &&
          !hitsAnyObstacleXZ(x, z, pad * 0.7) &&
          !hitsAnyObstacleXZ(x + 0.06, z, pad * 0.7) &&
          (!w || !hitsWallOpening(w.id, alongM, 0.22, false)) &&
          !hitsAnyWallOpeningXZ(x, z, 0.22, false)

        if (rankedWalls.length > 0) {
          const minDist = rankedWalls[0]!.distToTarget
          const outerBand = rankedWalls.filter((c) => c.distToTarget <= minDist + 0.5).map((c) => c.wall)
          const innerFallback = rankedWalls.filter((c) => c.distToTarget > minDist + 0.5).map((c) => c.wall)

          const sampleWall = (
            w: WallSegment2D,
            pad: number,
          ): { position: Vec3; rotation: number; wallId: string } | null => {
            const { outNx, outNz, rot } = resolveOutwardNormal(w)
            const outOffset = Math.max(0.08, Math.min(0.14, w.thicknessM / 2))
            const margin = Math.min(0.35, w.lengthM * 0.25)
            const projAlong = (bounds.cx - w.start[0]) * w.ux + (targetZ - w.start[1]) * w.uz
            const baseAlong = Math.max(margin, Math.min(w.lengthM - margin, projAlong))
            for (const shift of [0, 0.55, -0.55, 0.95, -0.95, 1.4, -1.4, 2.0, -2.0, 2.6, -2.6]) {
              const candAlong = Math.max(margin, Math.min(w.lengthM - margin, baseAlong + shift))
              const bx = round2(w.start[0] + w.ux * candAlong + outNx * outOffset)
              const bz = round2(w.start[1] + w.uz * candAlong + outNz * outOffset)
              if (isClearAt(bx, bz, w, candAlong, pad)) {
                return {
                  position: [bx, hoseBibbSpec.roughInHeightM, bz],
                  rotation: rot,
                  wallId: w.id,
                }
              }
            }
            return null
          }

          // Prefer outer exterior facade walls before any recessed wall segments
          for (const wallGroup of [outerBand, innerFallback]) {
            for (const pad of [0.30, 0.16]) {
              for (const w of wallGroup) {
                const hit = sampleWall(w, pad)
                if (hit) return hit
              }
            }
          }

          // Guaranteed wall-snapped fallback on the closest exterior wall segment (avoiding openings when possible)
          const firstWall = outerBand[0] ?? rankedWalls[0]!.wall
          const { outNx, outNz, rot } = resolveOutwardNormal(firstWall)
          const outOffset = Math.max(0.08, Math.min(0.14, firstWall.thicknessM / 2))
          const margin = Math.min(0.35, firstWall.lengthM * 0.25)
          const projAlong = (bounds.cx - firstWall.start[0]) * firstWall.ux + (targetZ - firstWall.start[1]) * firstWall.uz
          let fallbackAlong = Math.max(margin, Math.min(firstWall.lengthM - margin, projAlong))
          if (hitsWallOpening(firstWall.id, fallbackAlong, 0.22, false)) {
            for (const shift of [0.55, -0.55, 1.0, -1.0, 1.5, -1.5, 2.2, -2.2]) {
              const cand = Math.max(margin, Math.min(firstWall.lengthM - margin, fallbackAlong + shift))
              if (!hitsWallOpening(firstWall.id, cand, 0.22, false)) {
                fallbackAlong = cand
                break
              }
            }
          }
          return {
            position: [
              round2(firstWall.start[0] + firstWall.ux * fallbackAlong + outNx * outOffset),
              hoseBibbSpec.roughInHeightM,
              round2(firstWall.start[1] + firstWall.uz * fallbackAlong + outNz * outOffset),
            ],
            rotation: rot,
            wallId: firstWall.id,
          }
        }

        // Wall-less scene fallback
        const wallZ = round2(targetZ + defaultZOffset)
        const minX = bounds.minX + 0.35
        const maxX = bounds.maxX - 0.35
        const baseX = bounds.cx
        for (const pad of [0.30, 0.16]) {
          for (const shift of [0, 0.55, -0.55, 0.95, -0.95, 1.4, -1.4, 2.0, -2.0, 2.6, -2.6]) {
            const cx = round2(Math.max(minX, Math.min(maxX, baseX + shift)))
            if (isClearAt(cx, wallZ, null, 0, pad)) {
              return { position: [cx, hoseBibbSpec.roughInHeightM, wallZ], rotation: defaultRot }
            }
          }
        }
        return { position: [round2(baseX), hoseBibbSpec.roughInHeightM, wallZ], rotation: defaultRot }
      }
      const frontBibb = pickClearHoseBibbOnSide('front')
      const rearBibb = pickClearHoseBibbOnSide('rear')
      fixtures.push(
        {
          id: nextFixId(),
          name: 'Exterior Front Hose Bibb (Frost-Proof)',
          fixtureKind: 'hose-bibb',
          position: frontBibb.position,
          rotation: frontBibb.rotation,
          roomName: 'Exterior Front',
          wallId: frontBibb.wallId,
          dfu: 0,
          wsfuCold: hoseWsfu.cold,
          wsfuHot: 0,
          wsfuTotal: hoseWsfu.total,
          trapSize: null,
          drainSize: null,
          ventSize: null,
          supplySize: '1/2"',
          hasVacuumBreaker: true,
          hasPTrap: false,
          electricalDemand: null,
        },
        {
          id: nextFixId(),
          name: 'Exterior Rear Hose Bibb (Frost-Proof)',
          fixtureKind: 'hose-bibb',
          position: rearBibb.position,
          rotation: rearBibb.rotation,
          roomName: 'Exterior Rear',
          wallId: rearBibb.wallId,
          dfu: 0,
          wsfuCold: hoseWsfu.cold,
          wsfuHot: 0,
          wsfuTotal: hoseWsfu.total,
          trapSize: null,
          drainSize: null,
          ventSize: null,
          supplySize: '1/2"',
          hasVacuumBreaker: true,
          hasPTrap: false,
          electricalDemand: null,
        },
      )
    }
  }

  // 4. Place Mechanical Core: Water Entry (PRV + Shutoff), Water Heater, Expansion Tank, PEX Manifold, optional Gas Meter
  // Prefer a dedicated Utility/Garage/Laundry room; when none exists, tuck the mechanical core cleanly into
  // a corner alcove of the wet core (Kitchen/Bath) instead of dropping a water heater in the middle of a Living Room,
  // and stay strictly inside the walled building bounds and clear of floor HVAC / NEC 110.26 panels.
  const dedicatedMechRoom =
    indoorRooms.find((r) => r.category === 'utility' || r.category === 'garage' || r.category === 'laundry') ?? null
  const mechRoom =
    dedicatedMechRoom ??
    indoorRooms.find((r) => r.category === 'kitchen' || r.category === 'commercial-kitchen') ??
    indoorRooms.find((r) => r.category === 'bathroom' || r.category === 'master-bath' || r.category === 'commercial-restroom') ??
    indoorRooms[0] ??
    null

  const crossTradeFloorEquip: Array<{ x: number; z: number; minClearM: number }> = []
  for (const n of Object.values(nodes)) {
    if (!belongsToLevel(nodes, n, levelId)) continue
    if (!Array.isArray(n.position) || n.position.length < 3) continue
    const ny = Number(n.position[1] ?? 0)
    // Ignore attic/roof-mounted HVAC equipment (y >= levelH - 0.1) so floor plumbing can stack neatly below an attic core
    if (n.type === 'hvac:equipment' && ny < levelH - 0.1) {
      crossTradeFloorEquip.push({ x: Number(n.position[0]), z: Number(n.position[2]), minClearM: 1.05 })
    } else if (n.type === 'electrical:panel') {
      crossTradeFloorEquip.push({ x: Number(n.position[0]), z: Number(n.position[2]), minClearM: 1.0 })
    }
  }

  const minClearCrossTrade = (cx: number, cz: number): number => {
    let best = Infinity
    for (const eq of crossTradeFloorEquip) {
      const d = Math.hypot(cx - eq.x, cz - eq.z) - eq.minClearM
      if (d < best) best = d
    }
    for (const f of fixtures) {
      const d = Math.hypot(cx - f.position[0], cz - f.position[2]) - 0.65
      if (d < best) best = d
    }
    return best
  }

  const pickWallTuckedMechCorner = (room: RoomPolygon2D | null): [number, number] => {
    if (!room || room.polygon.length < 3) {
      // When no indoor zone polygons exist, anchor near the first indoor fixture (tucked inward)
      // or cleanly inside the walled building bounds.
      const indoorFix = fixtures.find((f) => f.fixtureKind !== 'hose-bibb')
      if (indoorFix) {
        const nw = nearestWallToPoint(indoorFix.position[0], indoorFix.position[2], walls)
        if (nw) {
          const w = nw.wall
          const toCx = bounds.cx - nw.point[0]
          const toCz = bounds.cz - nw.point[1]
          const sign = toCx * w.nx + toCz * w.nz >= 0 ? 1 : -1
          const [cx, cz] = clampToBoundsXZ(
            nw.point[0] + w.nx * sign * 0.45,
            nw.point[1] + w.nz * sign * 0.45,
            0.25,
          )
          return [cx, cz]
        }
        const [cx, cz] = clampToBoundsXZ(indoorFix.position[0], indoorFix.position[2], 0.25)
        return [cx, cz]
      }
      const [cx, cz] = clampToBoundsXZ(bounds.minX + 0.55, bounds.minZ + 0.55, 0.25)
      return [cx, cz]
    }
    const inset = 0.42
    const candidates: Array<readonly [number, number]> = []
    for (let i = 0; i < room.polygon.length; i++) {
      const a = room.polygon[i]!
      const b = room.polygon[(i + 1) % room.polygon.length]!
      const dxC = room.centroid[0] - a[0]
      const dzC = room.centroid[1] - a[1]
      const lenC = Math.hypot(dxC, dzC)
      if (lenC > inset * 1.1) {
        candidates.push([round2(a[0] + (dxC / lenC) * inset), round2(a[1] + (dzC / lenC) * inset)])
      }
      const mx = (a[0] + b[0]) / 2
      const mz = (a[1] + b[1]) / 2
      const dxM = room.centroid[0] - mx
      const dzM = room.centroid[1] - mz
      const lenM = Math.hypot(dxM, dzM)
      if (lenM > inset * 1.1) {
        candidates.push([round2(mx + (dxM / lenM) * inset), round2(mz + (dzM / lenM) * inset)])
      }
    }
    let best: [number, number] | null = null
    let bestScore = -Infinity
    for (const [cx, cz] of candidates) {
      if (!pointInPolygon2D(cx, cz, room.polygon)) continue
      if (cx < bounds.minX + 0.2 || cx > bounds.maxX - 0.2 || cz < bounds.minZ + 0.2 || cz > bounds.maxZ - 0.2) continue
      const beamPenalty = hitsFloorBeamXZ(cx, cz, 0.35) ? -80 : 40
      const obstaclePenalty = hitsAnyObstacleXZ(cx, cz, 0.32) ? -100 : 0
      const openingPenalty = hitsAnyWallOpeningXZ(cx, cz, 0.42, false) ? -120 : 0
      const clear = minClearCrossTrade(cx, cz)
      const clearScore = clear >= 0 ? 60 + Math.min(1.5, clear) * 10 : clear * 60
      // Prefer exterior wall corners for short water-entry / condensate / flue runs
      const extDist = Math.min(
        Math.abs(cx - bounds.minX),
        Math.abs(bounds.maxX - cx),
        Math.abs(cz - bounds.minZ),
        Math.abs(bounds.maxZ - cz),
      )
      const score = beamPenalty + obstaclePenalty + openingPenalty + clearScore - extDist * 2.5
      if (score > bestScore) {
        bestScore = score
        best = [cx, cz]
      }
    }
    if (best) return best
    const [fx, fz] = clampToBoundsXZ(room.centroid[0], room.centroid[1], 0.2)
    return [fx, fz]
  }

  const mechNudgeShifts: ReadonlyArray<number> = [0.55, -0.55, 0.95, -0.95]

  const [cornerWhX, cornerWhZ] = pickWallTuckedMechCorner(mechRoom)
  let whPos: Vec3 = [cornerWhX, 0, cornerWhZ]
  if (placedWaterHeaterSku) {
    whPos = placedWaterHeaterSku.pos
  } else if (bones?.waterHeaterAnchor) {
    const resolved = resolveBonesAnchorPosition(nodes, bones.waterHeaterAnchor, 0)
    if (resolved) {
      whPos = [round2(resolved[0]), 0, round2(resolved[2])]
      bonesAnchorsUsed.push(`water-heater (${bones.waterHeaterAnchor.nodeId})`)
    }
  } else {
    const [nx, nz] = nudgeOffFloorGirder(whPos[0], whPos[2], 0.35, mechNudgeShifts, mechRoom?.polygon)
    const [cx, cz] = clampToBoundsXZ(nx, nz, 0.15)
    whPos = [cx, 0, cz]
  }

  // Snap West-side service entries (Main Water Shutoff / Gas Meter) onto the West exterior wall segment
  // closest to whPos[2] so concave L/U footprints and collinear split walls stay on a real West wall span.
  const westBandWalls = walls
    .filter((w) => Math.abs(w.start[0] - w.end[0]) < 0.25 && Math.abs(w.end[1] - w.start[1]) >= 0.8)
    .map((w) => ({
      x: (w.start[0] + w.end[0]) / 2,
      minZ: Math.min(w.start[1], w.end[1]),
      maxZ: Math.max(w.start[1], w.end[1]),
    }))
    .filter((w) => Math.abs(w.x - bounds.minX) < 0.5)
  const distToWestSpan = (z: number, w: { minZ: number; maxZ: number }) =>
    z < w.minZ ? w.minZ - z : z > w.maxZ ? z - w.maxZ : 0
  const westOuterWall =
    westBandWalls.sort(
      (a, b) =>
        distToWestSpan(whPos[2], a) - distToWestSpan(whPos[2], b) ||
        Math.abs(a.x - bounds.minX) - Math.abs(b.x - bounds.minX),
    )[0] ?? null
  const westMinZ = westOuterWall ? westOuterWall.minZ + 0.25 : bounds.minZ + 0.15
  const westMaxZ = westOuterWall ? westOuterWall.maxZ - 0.25 : bounds.maxZ - 0.15
  const clampWestZ = (z: number): number =>
    round2(westMinZ <= westMaxZ ? Math.max(westMinZ, Math.min(westMaxZ, z)) : (westMinZ + westMaxZ) / 2)

  let waterEntryPos: Vec3 = [round2((westOuterWall ? westOuterWall.x : bounds.minX) + 0.15), 0.75, clampWestZ(whPos[2])]
  if (emitMainShutoff) {
    if (bones?.waterEntryAnchor) {
      const resolved = resolveBonesAnchorPosition(nodes, bones.waterEntryAnchor, 0.75)
      if (resolved) {
        waterEntryPos = [
          round2(resolved[0]),
          round2(Number.isFinite(resolved[1]) ? resolved[1] : 0.75),
          round2(resolved[2]),
        ]
        bonesAnchorsUsed.push(`water-entry (${bones.waterEntryAnchor.nodeId})`)
      }
    } else {
      const [nx, nz] = nudgeOffFloorGirder(waterEntryPos[0], waterEntryPos[2], 0.35, mechNudgeShifts)
      const [ex, ez] = clampToBoundsXZ(nx, westOuterWall ? clampWestZ(nz) : nz, 0.15)
      waterEntryPos = [ex, 0.75, ez]
    }
  }

  // Ground-story building sewer exit: snap onto actual East exterior wall span on concave L/U footprints
  // so the horizontal sewer exit never crosses an empty L-cutout, and keep strictly below slab (y <= -0.45m).
  const eastWalls = walls
    .filter((w) => Math.abs(w.start[0] - w.end[0]) < 0.25 && Math.abs(w.end[1] - w.start[1]) >= 0.8)
    .map((w) => ({
      x: (w.start[0] + w.end[0]) / 2,
      minZ: Math.min(w.start[1], w.end[1]),
      maxZ: Math.max(w.start[1], w.end[1]),
    }))
    .sort((a, b) => Math.abs(a.x - bounds.maxX) - Math.abs(b.x - bounds.maxX))
  const eastOuterWall = eastWalls[0] && Math.abs(eastWalls[0].x - bounds.maxX) < 0.5 ? eastWalls[0] : null
  const sewerMinZ = eastOuterWall ? eastOuterWall.minZ + 0.35 : bounds.minZ + 0.35
  const sewerMaxZ = eastOuterWall ? eastOuterWall.maxZ - 0.35 : bounds.maxZ - 0.35
  const sewerBaseZ = sewerMinZ <= sewerMaxZ ? Math.max(sewerMinZ, Math.min(sewerMaxZ, bounds.cz)) : bounds.cz
  let sewerExitZ = round2(sewerBaseZ)
  if (isGroundStory && !bones?.sewerExitAnchor && sewerMinZ <= sewerMaxZ && hitsFloorBeamXZ(bounds.maxX, sewerExitZ, 0.35)) {
    for (const shift of [0.65, -0.65, 1.15, -1.15, 1.75, -1.75]) {
      const cz = round2(Math.max(sewerMinZ, Math.min(sewerMaxZ, sewerBaseZ + shift)))
      if (!hitsFloorBeamXZ(bounds.maxX, cz, 0.35)) {
        sewerExitZ = cz
        break
      }
    }
  }
  let sewerExitPos: Vec3 = [round2(bounds.maxX + 1.2), foundationType === 'slab' ? -0.55 : -0.45, sewerExitZ]
  if (isGroundStory && bones?.sewerExitAnchor) {
    const resolved = resolveBonesAnchorPosition(nodes, bones.sewerExitAnchor, -0.45)
    if (resolved) {
      sewerExitPos = [round2(resolved[0]), foundationType === 'slab' ? -0.55 : -0.45, round2(resolved[2])]
      bonesAnchorsUsed.push(`sewer-exit (${bones.sewerExitAnchor.nodeId})`)
    }
  }

  const wcCount = fixtures.filter((f) => f.fixtureKind === 'water-closet').length
  const totalDfu = fixtures.reduce((s, f) => s + f.dfu, 0)
  const iceMakerWsfu = discoveredIceMakers.reduce((s, im) => s + im.wsfuCold, 0)
  const totalWsfu = round2(fixtures.reduce((s, f) => s + f.wsfuTotal, 0) + iceMakerWsfu)
  const totalHotWsfu = round2(fixtures.reduce((s, f) => s + f.wsfuHot, 0))
  const hotPeakDemandGpm = wsfuToGpm(totalHotWsfu, 'flush-tank')
  const whFuel =
    resolvedWaterHeaterKind === 'water-heater-tank-gas'
      ? 'gas'
      : resolvedWaterHeaterKind === 'water-heater-tankless-gas'
        ? 'tankless-gas'
        : resolvedWaterHeaterKind === 'water-heater-hpwh'
          ? 'hpwh'
          : 'electric'
  const whSizing = sizeWaterHeater({
    bathrooms: Math.max(1, wcCount),
    bedrooms: Math.max(2, wcCount + 1),
    occupancy,
    fuelType: whFuel,
    peakGpm: totalHotWsfu > 0 ? hotPeakDemandGpm : totalWsfu > 0 ? 0 : undefined,
  })
  const resolvedWhCapGal =
    resolvedWaterHeaterKind === 'water-heater-tankless-gas'
      ? 0
      : Math.max(whSizing.recommendedTankGal, placedWaterHeaterSku?.capacityGal ?? 0)

  let waterEntryId: string | undefined
  if (emitMainShutoff) {
    waterEntryId = nextEqId()
    equipment.push({
      id: waterEntryId,
      name: 'Main Water Shutoff, PRV & Check Valve',
      equipmentKind: 'main-shutoff-prv',
      position: waterEntryPos,
      rotation: 0,
      roomName: mechRoom?.name ?? placedWaterHeaterSku?.roomName ?? 'Utility',
      electricalDemand: null,
    })
  }

  let whId: string | undefined
  if (emitWaterHeater) {
    whId = nextEqId()
    const skuTag = placedWaterHeaterSku?.sku ? ` [${placedWaterHeaterSku.sku}]` : ''
    equipment.push({
      id: whId,
      name:
        resolvedWaterHeaterKind === 'water-heater-tankless-gas'
          ? `Tankless Gas Water Heater (${whSizing.recommendedTanklessGpm} GPM)${skuTag}`
          : resolvedWaterHeaterKind === 'water-heater-hpwh'
            ? `Hybrid Heat Pump Water Heater (${resolvedWhCapGal} gal)${skuTag}`
            : `${whFuel === 'gas' ? 'Gas' : 'Electric'} Water Heater (${resolvedWhCapGal} gal)${skuTag}`,
      equipmentKind: resolvedWaterHeaterKind,
      position: whPos,
      rotation: placedWaterHeaterSku?.rot ?? 0,
      roomName: placedWaterHeaterSku?.roomName ?? mechRoom?.name ?? 'Utility',
      capacityGal: resolvedWhCapGal,
      gasBtuh: whSizing.gasBtuh,
      watts: whSizing.electricalLoadWatts,
      hasDrainPan: true,
      hasTpDischarge: true,
      hasExpansionTank: true,
      electricalDemand: getEquipmentElectricalDemand(resolvedWaterHeaterKind, whSizing.electricalLoadWatts),
      ...(placedWaterHeaterSku
        ? {
            furnishingSourceId: placedWaterHeaterSku.sourceId,
            ...(placedWaterHeaterSku.sku ? { catalogSku: placedWaterHeaterSku.sku } : {}),
            roughInOnly: true,
          }
        : {}),
    })
  }

  const pickInwardDir = (distM: number): readonly [number, number] => {
    const dirs: ReadonlyArray<readonly [number, number]> = [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ]
    for (const [dx, dz] of dirs) {
      const tx = round2(whPos[0] + dx * distM)
      const tz = round2(whPos[2] + dz * distM)
      const inBounds =
        tx >= bounds.minX + 0.15 &&
        tx <= bounds.maxX - 0.15 &&
        tz >= bounds.minZ + 0.15 &&
        tz <= bounds.maxZ - 0.15
      if (!inBounds) continue
      if (!mechRoom || pointInPolygon2D(tx, tz, mechRoom.polygon)) {
        return [dx, dz]
      }
    }
    for (const [dx, dz] of dirs) {
      const tx = round2(whPos[0] + dx * distM)
      const tz = round2(whPos[2] + dz * distM)
      if (
        tx >= bounds.minX + 0.15 &&
        tx <= bounds.maxX - 0.15 &&
        tz >= bounds.minZ + 0.15 &&
        tz <= bounds.maxZ - 0.15
      ) {
        return [dx, dz]
      }
    }
    return [0, 0]
  }
  const [mechDirX, mechDirZ] = pickInwardDir(0.68)

  if (emitWaterHeater) {
    const [expX, expZ] = clampToBoundsXZ(whPos[0] + mechDirX * 0.35, whPos[2] + mechDirZ * 0.35, 0.15)
    const expTankY = round2(Math.min(1.65, Math.max(1.1, levelH - 0.7)))
    const expTankId = nextEqId()
    equipment.push({
      id: expTankId,
      name: `Thermal Expansion Tank (${whSizing.expansionTankGal} gal, IPC 607.3)`,
      equipmentKind: 'expansion-tank',
      position: [expX, expTankY, expZ],
      rotation: 0,
      roomName: mechRoom?.name ?? 'Utility',
      capacityGal: whSizing.expansionTankGal,
      electricalDemand: null,
    })
  }

  let manifoldId: string | undefined
  let manifoldRotation = placedManifoldSku?.rot ?? 0
  let [rawManifoldX, rawManifoldZ] = placedManifoldSku
    ? [placedManifoldSku.pos[0], placedManifoldSku.pos[2]]
    : emitWaterHeater
      ? clampToBoundsXZ(whPos[0] + mechDirX * 0.65, whPos[2] + mechDirZ * 0.65, 0.15)
      : [whPos[0], whPos[2]]

  // Recess an auto-placed PEX Home-Run Manifold flush inside its backing mechanical-room wall stud bay
  // (instead of floating 0.75 m out in the garage) so all home-run risers enter directly into the wall cavity.
  if (!placedManifoldSku && walls.length > 0) {
    const manWall = nearestWallToPoint(rawManifoldX, rawManifoldZ, walls)
    if (manWall && manWall.distanceM <= 1.25 && manWall.wall.lengthM >= 0.8) {
      const w = manWall.wall
      let along = Math.max(0.35, Math.min(w.lengthM - 0.35, w.lengthM * manWall.t))
      let sx = round2(w.start[0] + w.ux * along)
      let sz = round2(w.start[1] + w.uz * along)
      // Ensure manifold doesn't sit directly on top of the water heater or inside a door/window opening
      if (Math.hypot(sx - whPos[0], sz - whPos[2]) < 0.45 || hitsWallOpening(w.id, along, 0.3, false)) {
        for (const shift of [-0.65, 0.65, -1.1, 1.1]) {
          const candAlong = along + shift
          if (candAlong < 0.35 || candAlong > w.lengthM - 0.35) continue
          const cx = round2(w.start[0] + w.ux * candAlong)
          const cz = round2(w.start[1] + w.uz * candAlong)
          if (Math.hypot(cx - whPos[0], cz - whPos[2]) >= 0.45 && !hitsWallOpening(w.id, candAlong, 0.3, false)) {
            along = candAlong
            sx = cx
            sz = cz
            break
          }
        }
      }
      if (!hitsWallOpening(w.id, along, 0.25, false) && !hitsAnyObstacleXZ(sx, sz, 0.2)) {
        rawManifoldX = sx
        rawManifoldZ = sz
        manifoldRotation = round2(Math.atan2(-w.uz, w.ux))
      }
    }
  }

  const [nudgedManX, nudgedManZ] = nudgeOffFloorGirder(
    rawManifoldX,
    rawManifoldZ,
    0.25,
    mechNudgeShifts,
    placedManifoldSku?.roomPolygon ?? mechRoom?.polygon,
  )
  // Keep recessed manifold flush inside the wall thickness while staying >= 0.10 m inside outer bounds
  // so side inlet/outlet nipples (+0.085 m) never protrude past building exterior bounds.
  const [manX, manZ] = clampToBoundsXZ(nudgedManX, nudgedManZ, 0.12)
  const manifoldPos: Vec3 = [manX, 1.35, manZ]
  if (supplyTopology === 'manifold') {
    manifoldId = nextManId()
    const demandPorts = Math.ceil(((fixtures.length + discoveredIceMakers.length) * 1.6) / 6) * 6
    const portCount = placedManifoldSku
      ? Math.min(36, Math.max(4, placedManifoldSku.portCount))
      : Math.min(36, Math.max(12, demandPorts))
    const manSkuTag = placedManifoldSku?.sku ? ` [${placedManifoldSku.sku}]` : ''
    manifolds.push({
      id: manifoldId,
      name: `PEX Home-Run Manifold (${portCount}-Port)${manSkuTag}`,
      manifoldKind: 'pex-homerun',
      position: manifoldPos,
      rotation: manifoldRotation,
      portCount,
      supplyMaterial,
      coverRemoved: false,
      ...(placedManifoldSku
        ? {
            furnishingSourceId: placedManifoldSku.sourceId,
            ...(placedManifoldSku.sku ? { catalogSku: placedManifoldSku.sku } : {}),
            roughInOnly: true,
          }
        : {}),
    })
  }

  // 5. Route Main Cold Supply Service (ground story) or Interior Supply Risers (upper stories)
  const supplyPlaneY = foundationType === 'slab' ? levelH - 0.25 : -0.16
  const mainColdSized = sizeSupplyPipe({
    wsfu: Math.max(1, totalWsfu),
    material: supplyMaterial,
    isHot: false,
    minSize: '3/4"',
    flushType,
  })
  const hotMainSized = sizeSupplyPipe({
    wsfu: Math.max(1, totalHotWsfu),
    material: supplyMaterial,
    isHot: true,
    minSize: '3/4"',
    flushType: 'flush-tank',
  })

  const whRot = placedWaterHeaterSku?.rot ?? 0
  const clampSupplyOffset = (px: number, pz: number, margin = 0.08): readonly [number, number] =>
    walls.length > 0 ? clampToBoundsXZ(px, pz, margin) : [px, pz]

  const [whColdTrunkX, whColdTrunkZ] = clampSupplyOffset(...rotateLocal2D(whPos[0], whPos[2], 0.08, 0, whRot))
  const [whHotTrunkX, whHotTrunkZ] = clampSupplyOffset(...rotateLocal2D(whPos[0], whPos[2], -0.08, 0, whRot))
  const [whColdInX, whColdInZ] = clampSupplyOffset(...rotateLocal2D(whPos[0], whPos[2], 0.1, 0, whRot))
  const [whHotOutX, whHotOutZ] = clampSupplyOffset(...rotateLocal2D(whPos[0], whPos[2], -0.1, 0, whRot))
  const [manColdInX, manColdInZ] = clampSupplyOffset(
    ...rotateLocal2D(manifoldPos[0], manifoldPos[2], 0.085, 0, manifoldRotation),
  )
  const [manHotInX, manHotInZ] = clampSupplyOffset(
    ...rotateLocal2D(manifoldPos[0], manifoldPos[2], -0.085, 0, manifoldRotation),
  )

  let coldRiserId: string | undefined
  let hotRiserId: string | undefined
  let coldTrunkOrigin: Vec3 = [whColdTrunkX, 1.45, whColdTrunkZ]
  let hotTrunkOrigin: Vec3 = [whHotTrunkX, 1.45, whHotTrunkZ]

  if (emitWaterHeater && whId) {
    const coldSourcePos: Vec3 = emitMainShutoff ? waterEntryPos : [whColdInX, supplyPlaneY, whColdInZ]
    const mainColdRoute = routePressurizedPipeRun({
      from: coldSourcePos,
      to: [whColdInX, 1.55, whColdInZ],
      routingPlaneY: supplyPlaneY,
      nominalSize: mainColdSized.size,
      material: supplyMaterial,
      euclideanInCavity: false,
      obstacles,
      buildingBounds: bounds,
      maxRoofYAt,
      cavityContext,
    })
    pipeRuns.push({
      id: nextPipeId(),
      name: emitMainShutoff
        ? `${mainColdSized.size} Main Cold Water Service`
        : `${mainColdSized.size} Upper-Story Cold Supply Riser`,
      system: 'cold-water',
      material: supplyMaterial,
      nominalSize: mainColdSized.size,
      path: mainColdRoute.path,
      slopeInPerFt: 0,
      dfuLoad: 0,
      wsfuLoad: round2(totalWsfu),
      gasBtuh: 0,
      sourceNodeId: waterEntryId,
      targetNodeId: whId,
      hasCleanout: false,
      hasSedimentTrap: false,
      hasShutoffWithin6Ft: true,
      isHorizontalSanTee: false,
      isMainVentStack: false,
    })

    if (manifoldId) {
      // Cold Supply Header: Main Service Tee (WH cold side +0.1) -> PEX Manifold Cold Inlet (+0.085)
      const mainToManifoldCold = routePressurizedPipeRun({
        from: [whColdInX, 1.55, whColdInZ],
        to: [manColdInX, manifoldPos[1], manColdInZ],
        routingPlaneY: 1.69,
        nominalSize: mainColdSized.size,
        material: supplyMaterial,
        euclideanInCavity: false,
        obstacles,
        buildingBounds: bounds,
        maxRoofYAt,
        cavityContext,
      })
      pipeRuns.push({
        id: nextPipeId(),
        name: `${mainColdSized.size} Cold Header (Main -> PEX Manifold)`,
        system: 'cold-water',
        material: supplyMaterial,
        nominalSize: mainColdSized.size,
        path: mainToManifoldCold.path,
        slopeInPerFt: 0,
        dfuLoad: 0,
        wsfuLoad: round2(totalWsfu),
        gasBtuh: 0,
        sourceNodeId: waterEntryId ?? whId,
        targetNodeId: manifoldId,
        hasCleanout: false,
        hasSedimentTrap: false,
        hasShutoffWithin6Ft: true,
        isHorizontalSanTee: false,
        isMainVentStack: false,
      })

      // Hot Supply Header: WH Hot Outlet Nipple (-0.1) -> PEX Manifold Hot Inlet (-0.085)
      const whToManifoldHot = routePressurizedPipeRun({
        from: [whHotOutX, 1.55, whHotOutZ],
        to: [manHotInX, manifoldPos[1], manHotInZ],
        routingPlaneY: 1.65,
        nominalSize: hotMainSized.size,
        material: supplyMaterial,
        euclideanInCavity: false,
        obstacles,
        buildingBounds: bounds,
        maxRoofYAt,
        cavityContext,
      })
      pipeRuns.push({
        id: nextPipeId(),
        name: `${hotMainSized.size} Hot Header (WH -> PEX Manifold)`,
        system: 'hot-water',
        material: supplyMaterial,
        nominalSize: hotMainSized.size,
        path: whToManifoldHot.path,
        slopeInPerFt: 0,
        dfuLoad: 0,
        wsfuLoad: totalHotWsfu,
        gasBtuh: 0,
        sourceNodeId: whId,
        targetNodeId: manifoldId,
        hasCleanout: false,
        hasSedimentTrap: false,
        hasShutoffWithin6Ft: true,
        isHorizontalSanTee: false,
        isMainVentStack: false,
      })
    }
  } else {
    // Upper story served by lower-level water heater: tie into vertical interior Cold & Hot supply risers
    // strictly inside the building footprint at the upper-story manifold / wet core.
    const riserAnchorX = manifoldId ? manifoldPos[0] : whPos[0]
    const riserAnchorZ = manifoldId ? manifoldPos[2] : whPos[2]
    const riserRot = manifoldId ? manifoldRotation : whRot
    const riserTopY = manifoldId ? manifoldPos[1] : 1.45
    const [rawColdRiserX, rawColdRiserZ] = rotateLocal2D(riserAnchorX, riserAnchorZ, 0.08, 0, riserRot)
    const [coldRiserX, coldRiserZ] = clampSupplyOffset(rawColdRiserX, rawColdRiserZ, 0.12)
    coldTrunkOrigin = [coldRiserX, riserTopY, coldRiserZ]
    const coldRiserRoute = routePressurizedPipeRun({
      from: [coldRiserX, supplyPlaneY, coldRiserZ],
      to: [coldRiserX, riserTopY, coldRiserZ],
      routingPlaneY: supplyPlaneY,
      nominalSize: mainColdSized.size,
      material: supplyMaterial,
      euclideanInCavity: false,
      obstacles,
      buildingBounds: bounds,
      maxRoofYAt,
      cavityContext,
    })
    coldRiserId = nextPipeId()
    pipeRuns.push({
      id: coldRiserId,
      name: `${mainColdSized.size} Upper-Story Cold Supply Riser`,
      system: 'cold-water',
      material: supplyMaterial,
      nominalSize: mainColdSized.size,
      path: coldRiserRoute.path,
      slopeInPerFt: 0,
      dfuLoad: 0,
      wsfuLoad: round2(totalWsfu),
      gasBtuh: 0,
      targetNodeId: manifoldId,
      hasCleanout: false,
      hasSedimentTrap: false,
      hasShutoffWithin6Ft: true,
      isHorizontalSanTee: false,
      isMainVentStack: false,
    })

    if (totalHotWsfu > 0) {
      const [rawHotRiserX, rawHotRiserZ] = rotateLocal2D(riserAnchorX, riserAnchorZ, -0.08, 0, riserRot)
      const [hotRiserX, hotRiserZ] = clampSupplyOffset(rawHotRiserX, rawHotRiserZ, 0.12)
      hotTrunkOrigin = [hotRiserX, riserTopY, hotRiserZ]
      const hotRiserRoute = routePressurizedPipeRun({
        from: [hotRiserX, supplyPlaneY + 0.04, hotRiserZ],
        to: [hotRiserX, riserTopY, hotRiserZ],
        routingPlaneY: supplyPlaneY + 0.04,
        nominalSize: hotMainSized.size,
        material: supplyMaterial,
        euclideanInCavity: false,
        obstacles,
        buildingBounds: bounds,
        maxRoofYAt,
        cavityContext,
      })
      hotRiserId = nextPipeId()
      pipeRuns.push({
        id: hotRiserId,
        name: `${hotMainSized.size} Upper-Story Hot Supply Riser`,
        system: 'hot-water',
        material: supplyMaterial,
        nominalSize: hotMainSized.size,
        path: hotRiserRoute.path,
        slopeInPerFt: 0,
        dfuLoad: 0,
        wsfuLoad: totalHotWsfu,
        gasBtuh: 0,
        targetNodeId: manifoldId,
        hasCleanout: false,
        hasSedimentTrap: false,
        hasShutoffWithin6Ft: true,
        isHorizontalSanTee: false,
        isMainVentStack: false,
      })
    }
  }

  // Trunk-and-branch spine routing: build a sized 3/4"/1" main Cold Trunk and Hot Trunk along the wet-room corridor,
  // then tap short 1/2" branches from the nearest trunk point to each fixture!
  let coldTrunkId: string | undefined
  let hotTrunkId: string | undefined
  let coldTrunkSpine: Vec3[] = []
  let hotTrunkSpine: Vec3[] = []

  const nearestPointOnSpine = (spine: ReadonlyArray<Vec3>, x: number, z: number, fallbackY: number): Vec3 => {
    let bestPt: Vec3 = spine[0] ?? [x, fallbackY, z]
    let bestDist = Infinity
    for (let i = 1; i < spine.length; i++) {
      const a = spine[i - 1]!
      const b = spine[i]!
      const dx = b[0] - a[0]
      const dz = b[2] - a[2]
      const lenSq = dx * dx + dz * dz
      if (lenSq < 1e-4) continue
      const t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (z - a[2]) * dz) / lenSq))
      const px = a[0] + dx * t
      const py = a[1] + (b[1] - a[1]) * t
      const pz = a[2] + dz * t
      const d = Math.hypot(x - px, z - pz)
      if (d < bestDist) {
        bestDist = d
        bestPt = [round2(px), round2(py), round2(pz)]
      }
    }
    return bestPt
  }

  if (supplyTopology === 'trunk-and-branch' && fixtures.length > 0) {
    const supplyFixtures = fixtures.filter((f) => f.supplySize !== null)
    if (supplyFixtures.length > 0) {
      const furthestFix = supplyFixtures.reduce((far, f) => {
        const dFar = Math.hypot(far.position[0] - whPos[0], far.position[2] - whPos[2])
        const dCur = Math.hypot(f.position[0] - whPos[0], f.position[2] - whPos[2])
        return dCur > dFar ? f : far
      }, supplyFixtures[0]!)
      const spineEndX = round2(furthestFix.position[0])
      const spineEndZ = round2(furthestFix.position[2])

      const coldTrunkRoute = routePressurizedPipeRun({
        from: coldTrunkOrigin,
        to: [spineEndX, supplyPlaneY, spineEndZ],
        routingPlaneY: supplyPlaneY,
        nominalSize: mainColdSized.size,
        material: supplyMaterial,
        euclideanInCavity: false,
        obstacles,
        buildingBounds: bounds,
        maxRoofYAt,
        cavityContext,
      })
      coldTrunkId = nextPipeId()
      coldTrunkSpine = coldTrunkRoute.path
      pipeRuns.push({
        id: coldTrunkId,
        name: `${mainColdSized.size} Main Cold Distribution Trunk`,
        system: 'cold-water',
        material: supplyMaterial,
        nominalSize: mainColdSized.size,
        path: coldTrunkRoute.path,
        slopeInPerFt: 0,
        dfuLoad: 0,
        wsfuLoad: round2(totalWsfu),
        gasBtuh: 0,
        sourceNodeId: waterEntryId ?? coldRiserId ?? whId,
        hasCleanout: false,
        hasSedimentTrap: false,
        hasShutoffWithin6Ft: true,
        isHorizontalSanTee: false,
        isMainVentStack: false,
      })

      if (totalHotWsfu > 0) {
        const hotTrunkRoute = routePressurizedPipeRun({
          from: hotTrunkOrigin,
          to: [spineEndX, supplyPlaneY + 0.04, spineEndZ],
          routingPlaneY: supplyPlaneY + 0.04,
          nominalSize: hotMainSized.size,
          material: supplyMaterial,
          euclideanInCavity: false,
          obstacles,
          buildingBounds: bounds,
          maxRoofYAt,
          cavityContext,
        })
        hotTrunkId = nextPipeId()
        hotTrunkSpine = hotTrunkRoute.path
        pipeRuns.push({
          id: hotTrunkId,
          name: `${hotMainSized.size} Main Hot Distribution Trunk`,
          system: 'hot-water',
          material: supplyMaterial,
          nominalSize: hotMainSized.size,
          path: hotTrunkRoute.path,
          slopeInPerFt: 0,
          dfuLoad: 0,
          wsfuLoad: totalHotWsfu,
          gasBtuh: 0,
          sourceNodeId: whId ?? hotRiserId,
          hasCleanout: false,
          hasSedimentTrap: false,
          hasShutoffWithin6Ft: true,
          isHorizontalSanTee: false,
          isMainVentStack: false,
        })
      }
    }
  }

  // 6. Place Main 3"/4" Vent Stack near Wet-Fixture Centroid & Route Gravity DWV + Re-Vents + Supply
  const drainFixtures = fixtures.filter((f) => f.drainSize !== null)
  const stackX =
    drainFixtures.length > 0
      ? round2(drainFixtures.reduce((s, f) => s + f.position[0], 0) / drainFixtures.length)
      : round2(bounds.cx)
  const stackZ =
    drainFixtures.length > 0
      ? round2(drainFixtures.reduce((s, f) => s + f.position[2], 0) / drainFixtures.length)
      : round2(bounds.cz)

  const buildingDrainSizing = sizeBuildingDrain({
    totalDfu,
    slopeInPerFt: 0.25,
    hasWaterCloset: wcCount > 0,
    waterClosetCount: wcCount,
    codeEdition,
  })
  const mainVentSizing = sizeVentStack({ totalDfu, isMainStack: true })
  const stackPipeRadiusM = getPipeOuterDiameterM(mainVentSizing.recommendedSize, dwvMaterial) / 2

  const canWallFitPipe = (wall: WallSegment2D, pipeSize: PipeNominalSize, pos: Vec3): boolean => {
    const nominalIn = PIPE_NOMINAL_INCHES[pipeSize] ?? 2
    const wallRule = bones?.wallRules.get(wall.id)
    const effectiveThicknessM = resolveEffectiveWallThicknessM(wall.thicknessM, bones, wallRule)
    const decl = evaluatePlacementCandidate(
      [wetWallFitRule],
      {
        kind: 'plumbing:pipe-run',
        system: 'dwv-drain',
        pos,
        nominalSizeIn: nominalIn,
        wallThicknessM: effectiveThicknessM,
      },
      'placement',
    )
    if (!decl.legal) return false
    return checkWetWallPipeFit({
      wallThicknessM: effectiveThicknessM,
      pipeSize,
      material: dwvMaterial,
      isLoadBearing: wallRule?.isLoadBearing ?? false,
    }).fits
  }

  const electricalDedicatedSpaces = obstacles.filter((o) => o.category === 'electrical-dedicated-space')
  const hitsElectricalDedicatedSpace = (cx: number, cz: number): boolean => {
    if (electricalDedicatedSpaces.length === 0) return false
    const necPad = stackPipeRadiusM + 0.06
    for (const panelSpace of electricalDedicatedSpaces) {
      if (
        cx >= panelSpace.box.minX - necPad &&
        cx <= panelSpace.box.maxX + necPad &&
        cz >= panelSpace.box.minZ - necPad &&
        cz <= panelSpace.box.maxZ + necPad
      ) {
        return true
      }
    }
    return false
  }

  const isStackPointClear = (cx: number, cz: number, wall: WallSegment2D | null, alongM: number, pad: number): boolean => {
    if (hitsElectricalDedicatedSpace(cx, cz)) return false
    if (hitsAnyObstacleXZ(cx, cz, pad)) return false
    if (wall && hitsWallOpening(wall.id, alongM, pad, false)) return false
    if (hitsAnyWallOpeningXZ(cx, cz, Math.min(0.24, pad), false)) return false
    return true
  }

  const hitsUpperFloorFurnitureOrKeepout = (cx: number, cz: number, concealedInWall: boolean): boolean => {
    if (crossTradeFloorEquip.some((eq) => Math.hypot(cx - eq.x, cz - eq.z) < 0.55)) return true
    if (concealedInWall) return false
    if (fixtures.some((f) => Math.hypot(cx - f.position[0], cz - f.position[2]) < 0.35)) return true
    const pad = stackPipeRadiusM + 0.1
    for (const n of Object.values(nodes)) {
      if (n.visible === false || !FURNISHING_DISCOVERY_NODE_TYPES.has(n.type)) continue
      if (!belongsToLevel(nodes, n, levelId) || !isFiniteVec3(n.position)) continue
      if (typeof n.parentId === 'string' && wallById.has(n.parentId)) continue
      const nx = Number(n.position[0])
      const nz = Number(n.position[2])
      const dimsMm = Array.isArray(n.dimensionsMm) ? (n.dimensionsMm as ReadonlyArray<number>) : undefined
      const w =
        typeof n.widthM === 'number' && Number.isFinite(n.widthM) && n.widthM > 0.1
          ? n.widthM
          : typeof n.width === 'number' && Number.isFinite(n.width) && n.width > 0.1
            ? n.width
            : dimsMm && typeof dimsMm[0] === 'number' && dimsMm[0] > 100
              ? dimsMm[0] / 1000
              : 0.8
      const d =
        typeof n.depthM === 'number' && Number.isFinite(n.depthM) && n.depthM > 0.1
          ? n.depthM
          : typeof n.depth === 'number' && Number.isFinite(n.depth) && n.depth > 0.1
            ? n.depth
            : dimsMm && typeof dimsMm[2] === 'number' && dimsMm[2] > 100
              ? dimsMm[2] / 1000
              : 0.8
      const rot =
        typeof n.rotation === 'number' && Number.isFinite(n.rotation)
          ? n.rotation
          : Array.isArray(n.rotation) && n.rotation.length >= 2 && Number.isFinite(Number(n.rotation[1]))
            ? Number(n.rotation[1])
            : 0
      const dx = cx - nx
      const dz = cz - nz
      const cos = Math.cos(rot)
      const sin = Math.sin(rot)
      const lx = Math.abs(dx * cos - dz * sin)
      const lz = Math.abs(dx * sin + dz * cos)
      if (lx <= w / 2 + pad && lz <= d / 2 + pad) return true
    }
    return false
  }

  // Prefer a 2x6 wet wall satisfying `irc-r602-6-wet-wall-fit` for the 3"/4" Main DWV Soil & Vent Stack,
  // reusing a lower-story Main Vent Stack `(sx, sz)` on upper stories whenever it lies inside the upper
  // story's bounds and is clear of furniture/keep-outs on the upper floor.
  const wetCapableWalls = walls.filter((w) =>
    canWallFitPipe(w, mainVentSizing.recommendedSize, [stackX, 1.0, stackZ]),
  )
  const stackWallPool = wetCapableWalls.length > 0 ? wetCapableWalls : walls
  const stackNearWall = nearestWallToPoint(stackX, stackZ, stackWallPool)
  let stackPt: readonly [number, number] = stackNearWall
    ? [round2(stackNearWall.point[0]), round2(stackNearWall.point[1])]
    : [stackX, stackZ]
  let stackWallId: string | undefined = stackNearWall?.wall.id
  let reusedLowerStack = false

  if (!isGroundStory && lowerWalledLevelIds.length > 0) {
    const orderedLowerIds = [...lowerWalledLevelIds].reverse()
    for (const lowLvlId of orderedLowerIds) {
      const lowerStack = Object.values(nodes).find(
        (n) =>
          n.type === 'plumbing:pipe-run' &&
          n.isMainVentStack === true &&
          Array.isArray(n.path) &&
          n.path.length >= 2 &&
          isFiniteVec3(n.path[0]) &&
          belongsToLevel(nodes, n, lowLvlId),
      )
      if (!lowerStack || !Array.isArray(lowerStack.path) || !isFiniteVec3(lowerStack.path[0])) continue
      const sx = round2(Number(lowerStack.path[0][0]))
      const sz = round2(Number(lowerStack.path[0][2]))
      const nearUpper = nearestWallToPoint(sx, sz, walls)
      const coincidentWall =
        nearUpper && nearUpper.distanceM <= nearUpper.wall.thicknessM / 2 + 0.05 ? nearUpper.wall : null
      const coincidentAlong = nearUpper && coincidentWall ? coincidentWall.lengthM * nearUpper.t : 0
      const inUpperInterior =
        sx >= bounds.minX + 0.08 &&
        sx <= bounds.maxX - 0.08 &&
        sz >= bounds.minZ + 0.08 &&
        sz <= bounds.maxZ - 0.08
      const onUpperWall =
        coincidentWall !== null &&
        sx >= bounds.minX - 0.02 &&
        sx <= bounds.maxX + 0.02 &&
        sz >= bounds.minZ - 0.02 &&
        sz <= bounds.maxZ + 0.02
      const inConcaveIndoor =
        indoorRooms.length === 0 ||
        coincidentWall !== null ||
        indoorRooms.some((r) => pointInPolygon2D(sx, sz, r.polygon))
      if (
        (inUpperInterior || onUpperWall) &&
        inConcaveIndoor &&
        isStackPointClear(sx, sz, coincidentWall, coincidentAlong, 0.22) &&
        !hitsUpperFloorFurnitureOrKeepout(sx, sz, coincidentWall !== null)
      ) {
        stackPt = [sx, sz]
        stackWallId =
          coincidentWall && canWallFitPipe(coincidentWall, mainVentSizing.recommendedSize, [sx, 1.0, sz])
            ? coincidentWall.id
            : undefined
        reusedLowerStack = true
        break
      }
    }
  }

  const initialAlong = stackNearWall ? stackNearWall.wall.lengthM * stackNearWall.t : 0
  if (
    !reusedLowerStack &&
    (!isStackPointClear(stackPt[0], stackPt[1], stackNearWall?.wall ?? null, initialAlong, 0.28) ||
      hitsUpperFloorFurnitureOrKeepout(stackPt[0], stackPt[1], stackNearWall !== null))
  ) {
    let cleared = false
    const fallbackWalls =
      wetCapableWalls.length > 0 && wetCapableWalls.length < walls.length
        ? [...wetCapableWalls, ...walls.filter((w) => !wetCapableWalls.includes(w))]
        : stackWallPool
    const orderedWalls = fallbackWalls
      .map((w) => {
        const proj = nearestWallToPoint(stackX, stackZ, [w])!
        const isWetCapable = wetCapableWalls.includes(w) ? 0 : 1
        return { wall: w, t: proj.t, dist: proj.distanceM, isWetCapable }
      })
      .sort((a, b) => a.isWetCapable - b.isWetCapable || a.dist - b.dist)

    // Pass 0 (Layer 2 Legal Cavity Piers): prefer a solid king-stud riser pier on a wet wall clear of
    // openings, structural beams, and NEC 110.26(E) electrical panel dedicated spaces.
    if (legalCavityGraph) {
      const pierCandidates: Array<{
        wall: WallSegment2D
        x: number
        z: number
        t: number
        dist: number
        isWetCapable: number
      }> = []
      for (const entry of orderedWalls) {
        const piers = legalCavityGraph.wallRiserPiers.get(entry.wall.id)
        if (!piers || piers.length === 0) continue
        for (const pier of piers) {
          pierCandidates.push({
            wall: entry.wall,
            x: round2(pier.x),
            z: round2(pier.z),
            t: pier.t,
            dist: Math.hypot(pier.x - stackX, pier.z - stackZ),
            isWetCapable: entry.isWetCapable,
          })
        }
      }
      pierCandidates.sort((a, b) => a.isWetCapable - b.isWetCapable || a.dist - b.dist)
      for (const pier of pierCandidates) {
        if (isStackPointClear(pier.x, pier.z, pier.wall, pier.t, 0.24) && !hitsUpperFloorFurnitureOrKeepout(pier.x, pier.z, true)) {
          stackPt = [pier.x, pier.z]
          stackWallId = pier.wall.id
          cleared = true
          break
        }
      }
    }

    // Pass 1: >= 0.28 m stud-bay clearance from headers/beams/openings/panels; Pass 2: tighter >= 0.15 m clearance
    for (const pad of [0.28, 0.15]) {
      if (cleared) break
      for (const cand of orderedWalls) {
        const w = cand.wall
        if (w.lengthM < 0.45) continue
        const edgeMargin = Math.min(0.24, w.lengthM * 0.2)
        const baseAlong = Math.max(edgeMargin, Math.min(w.lengthM - edgeMargin, w.lengthM * cand.t))
        const maxSteps = Math.ceil(w.lengthM / 0.2)
        for (let step = 0; step <= maxSteps; step++) {
          const dirs = step === 0 ? ([0] as const) : ([1, -1] as const)
          for (const dir of dirs) {
            const along = baseAlong + dir * step * 0.2
            if (along < edgeMargin || along > w.lengthM - edgeMargin) continue
            const cx = round2(w.start[0] + w.ux * along)
            const cz = round2(w.start[1] + w.uz * along)
            if (isStackPointClear(cx, cz, w, along, pad) && !hitsUpperFloorFurnitureOrKeepout(cx, cz, true)) {
              stackPt = [cx, cz]
              stackWallId = w.id
              cleared = true
              break
            }
          }
          if (cleared) break
        }
        if (cleared) break
      }
    }

    // Fallback: if every wall on the level is blocked by openings/beams/panels, place an interior pipe chase
    // clear of ALL structural beams, headers, columns, openings, furniture, and NEC 110.26(E) dedicated spaces.
    if (!cleared) {
      const [bx, bz] = stackPt
      for (const pad of [0.28, 0.14]) {
        for (const r of [0.35, 0.65, 0.95, 1.35, 1.8, 2.4, 3.2]) {
          const offsets: ReadonlyArray<readonly [number, number]> = [
            [r, 0],
            [-r, 0],
            [0, r],
            [0, -r],
            [r, r],
            [r, -r],
            [-r, r],
            [-r, -r],
          ]
          for (const [dx, dz] of offsets) {
            const cx = round2(bx + dx)
            const cz = round2(bz + dz)
            if (cx < bounds.minX + 0.15 || cx > bounds.maxX - 0.15 || cz < bounds.minZ + 0.15 || cz > bounds.maxZ - 0.15) {
              continue
            }
            if (isStackPointClear(cx, cz, null, 0, pad) && !hitsUpperFloorFurnitureOrKeepout(cx, cz, false)) {
              stackPt = [cx, cz]
              stackWallId = undefined
              cleared = true
              break
            }
          }
          if (cleared) break
        }
        if (cleared) break
      }
      if (!cleared) {
        const nudged = nudgeOffFloorGirder(stackPt[0], stackPt[1], 0.35, mechNudgeShifts)
        stackPt = clampToBoundsXZ(nudged[0], nudged[1], 0.15)
        stackWallId = undefined
      }
    }
  }

  // Enforce `irc-r602-6-wet-wall-fit` on stack wall tag: never falsely tag a 3"/4" stack inside a 2x4 wall cavity
  if (stackWallId) {
    const chosenStackWall = wallById.get(stackWallId)
    if (
      chosenStackWall &&
      !canWallFitPipe(chosenStackWall, mainVentSizing.recommendedSize, [stackPt[0], 1.0, stackPt[1]])
    ) {
      stackWallId = undefined
    }
  }

  // Allocate stack ID first, route fixture branches to find lowest arrival invert
  // so the Main Building Drain ALWAYS starts at or below every arriving branch drain invert!
  const defaultStackBaseY = foundationType === 'slab' ? -0.45 : -0.34
  const stackId = nextPipeId()
  const mainDrainId = isGroundStory ? nextPipeId() : undefined

  // Route every fixture's DWV branch, Re-Vent, Cold Supply, and Hot Supply
  const supplySourcePos: Vec3 = manifoldId ? manifoldPos : [whPos[0], 1.45, whPos[2]]
  const supplySourceRot = manifoldId ? manifoldRotation : whRot
  const [supplyColdOutX, supplyColdOutZ] = clampSupplyOffset(
    ...rotateLocal2D(supplySourcePos[0], supplySourcePos[2], 0.08, 0, supplySourceRot),
  )
  const [supplyHotOutX, supplyHotOutZ] = clampSupplyOffset(
    ...rotateLocal2D(supplySourcePos[0], supplySourcePos[2], -0.08, 0, supplySourceRot),
  )
  const coldSupplySourceId = manifoldId ?? whId ?? coldRiserId
  const hotSupplySourceId = manifoldId ?? whId ?? hotRiserId
  let furthestHotFixture: PlannedFixtureSpec | null = null
  let maxHotDist = 0
  let minBranchArrivalY = defaultStackBaseY
  const branchPipeRuns: PlannedPipeRunSpec[] = []

  for (const fix of fixtures) {
    const spec = FIXTURE_SPECS[fix.fixtureKind]

    // DWV Drain & Re-Vent
    if (fix.drainSize) {
      const branchSizing = sizeDrainBranch({
        dfu: fix.dfu,
        hasWaterCloset: fix.fixtureKind === 'water-closet',
        minUpstreamSize: fix.drainSize,
        codeEdition,
      })
      const branchStartY = foundationType === 'slab' ? -0.35 : -0.24
      const dwvRoute = routeDwvDrainRun({
        from: fix.position,
        to: [stackPt[0], branchStartY, stackPt[1]],
        nominalSize: branchSizing.recommendedSize,
        material: dwvMaterial,
        foundationType,
        slopeInPerFt: 0.25,
        obstacles,
        buildingBounds: bounds,
        cavityContext,
      })
      const arrivalY = dwvRoute.path[dwvRoute.path.length - 1]?.[1]
      if (typeof arrivalY === 'number' && arrivalY < minBranchArrivalY) {
        minBranchArrivalY = arrivalY
      }
      const trapArmFt = fix.ventSize ? 1.5 : dwvRoute.lengthFt
      // Single-source `irc-r602-6-wet-wall-fit` check: if host wall is <= 0.125 m 2x4 (or too thin for 3" WC branch),
      // omit `wallId` so the 3" drain routes cleanly as an under-slab/chased vertical drop rather than falsely
      // tagging inside a 2x4 stud cavity (preventing IRC R602.6 wet-wall audit errors by construction).
      const hostWallForBranch = fix.wallId ? wallById.get(fix.wallId) : undefined
      const safeDrainWallId =
        hostWallForBranch && canWallFitPipe(hostWallForBranch, branchSizing.recommendedSize, fix.position)
          ? fix.wallId
          : undefined
      branchPipeRuns.push({
        id: nextPipeId(),
        name: `${branchSizing.recommendedSize} DWV Drain (${fix.name})`,
        system: 'dwv-drain',
        material: dwvMaterial,
        nominalSize: branchSizing.recommendedSize,
        path: dwvRoute.path,
        slopeInPerFt: dwvRoute.slopeInPerFt,
        dfuLoad: fix.dfu,
        wsfuLoad: 0,
        gasBtuh: 0,
        sourceNodeId: fix.id,
        targetNodeId: stackId,
        hasCleanout: false,
        hasSedimentTrap: false,
        hasShutoffWithin6Ft: false,
        isHorizontalSanTee: false,
        isMainVentStack: false,
        trapArmLengthFt: trapArmFt,
        ...(safeDrainWallId !== undefined ? { wallId: safeDrainWallId } : {}),
      })

      if (fix.ventSize) {
        // Dry re-vent starts at the sanitary tee inside the backing wet-wall cavity (IPC 905.5)
        // so the vertical vent rises cleanly inside the stud bay instead of out in front of the fixture.
        const ventOrigin = resolveVentOriginForFixture(fix.position, fix.wallId, wallById, walls, (x, z) =>
          hitsAnyWallOpeningXZ(x, z, 0.12, false),
        )
        const ventRoute = routeVentRun({
          from: ventOrigin,
          stackPoint: stackPt,
          floodRimHeightM: spec.floodRimHeightM,
          ceilingHeightM: levelH,
          nominalSize: fix.ventSize,
          material: dwvMaterial,
          obstacles,
          buildingBounds: bounds,
          maxRoofYAt,
          cavityContext,
        })
        const safeVentWallId =
          hostWallForBranch && canWallFitPipe(hostWallForBranch, fix.ventSize, fix.position)
            ? fix.wallId
            : undefined
        branchPipeRuns.push({
          id: nextPipeId(),
          name: `${fix.ventSize} Re-Vent (${fix.name})`,
          system: 'dwv-vent',
          material: dwvMaterial,
          nominalSize: fix.ventSize,
          path: ventRoute.path,
          slopeInPerFt: 0,
          dfuLoad: fix.dfu,
          wsfuLoad: 0,
          gasBtuh: 0,
          sourceNodeId: fix.id,
          targetNodeId: stackId,
          hasCleanout: false,
          hasSedimentTrap: false,
          hasShutoffWithin6Ft: false,
          isHorizontalSanTee: false,
          isMainVentStack: false,
          ...(safeVentWallId !== undefined ? { wallId: safeVentWallId } : {}),
        })
      }
    }

    // Cold Water Supply (velocity-checked, rotation-aware stub-out; taps nearest trunk spine point in trunk-and-branch mode)
    if (fix.supplySize && fix.wsfuCold > 0) {
      const coldSized = sizeSupplyPipe({
        wsfu: fix.wsfuCold,
        material: supplyMaterial,
        isHot: false,
        minSize: fix.supplySize,
        flushType,
      })
      const rawColdTarget = getFixtureSupplyPoint(fix, 'cold')
      const [coldTx, coldTz] =
        fix.fixtureKind === 'hose-bibb' || walls.length === 0
          ? [rawColdTarget[0], rawColdTarget[2]]
          : clampToBoundsXZ(rawColdTarget[0], rawColdTarget[2], 0.08)
      const coldTarget: Vec3 = [coldTx, rawColdTarget[1], coldTz]
      const coldOrigin: Vec3 =
        supplyTopology === 'trunk-and-branch' && coldTrunkSpine.length >= 2
          ? nearestPointOnSpine(coldTrunkSpine, coldTarget[0], coldTarget[2], supplyPlaneY)
          : [supplyColdOutX, supplySourcePos[1], supplyColdOutZ]
      const coldRoute = routePressurizedPipeRun({
        from: coldOrigin,
        to: coldTarget,
        routingPlaneY: supplyPlaneY,
        nominalSize: coldSized.size,
        material: supplyMaterial,
        euclideanInCavity: false,
        obstacles,
        buildingBounds: bounds,
        maxRoofYAt,
        cavityContext,
      })
      branchPipeRuns.push({
        id: nextPipeId(),
        name: `${coldSized.size} Cold ${supplyTopology === 'trunk-and-branch' ? 'Branch' : 'Supply'} (${fix.name})`,
        system: 'cold-water',
        material: supplyMaterial,
        nominalSize: coldSized.size,
        path: coldRoute.path,
        slopeInPerFt: 0,
        dfuLoad: 0,
        wsfuLoad: fix.wsfuCold,
        gasBtuh: 0,
        sourceNodeId: coldTrunkId ?? coldSupplySourceId,
        targetNodeId: fix.id,
        hasCleanout: false,
        hasSedimentTrap: false,
        hasShutoffWithin6Ft: true,
        isHorizontalSanTee: false,
        isMainVentStack: false,
      })
    }

    // Hot Water Supply (velocity-checked, rotation-aware stub-out; taps nearest trunk spine point in trunk-and-branch mode)
    if (fix.supplySize && fix.wsfuHot > 0) {
      const hotSized = sizeSupplyPipe({
        wsfu: fix.wsfuHot,
        material: supplyMaterial,
        isHot: true,
        minSize: fix.supplySize,
        flushType: 'flush-tank',
      })
      const rawHotTarget = getFixtureSupplyPoint(fix, 'hot')
      const [hotTx, hotTz] =
        fix.fixtureKind === 'hose-bibb' || walls.length === 0
          ? [rawHotTarget[0], rawHotTarget[2]]
          : clampToBoundsXZ(rawHotTarget[0], rawHotTarget[2], 0.08)
      const hotTarget: Vec3 = [hotTx, rawHotTarget[1], hotTz]
      const hotOrigin: Vec3 =
        supplyTopology === 'trunk-and-branch' && hotTrunkSpine.length >= 2
          ? nearestPointOnSpine(hotTrunkSpine, hotTarget[0], hotTarget[2], supplyPlaneY + 0.04)
          : [supplyHotOutX, supplySourcePos[1], supplyHotOutZ]
      const hotRoute = routePressurizedPipeRun({
        from: hotOrigin,
        to: hotTarget,
        routingPlaneY: supplyPlaneY + 0.04,
        nominalSize: hotSized.size,
        material: supplyMaterial,
        euclideanInCavity: false,
        obstacles,
        buildingBounds: bounds,
        maxRoofYAt,
        cavityContext,
      })
      const distFromWh = Math.hypot(fix.position[0] - whPos[0], fix.position[2] - whPos[2])
      if (distFromWh > maxHotDist) {
        maxHotDist = distFromWh
        furthestHotFixture = fix
      }
      branchPipeRuns.push({
        id: nextPipeId(),
        name: `${hotSized.size} Hot ${supplyTopology === 'trunk-and-branch' ? 'Branch' : 'Supply'} (${fix.name})`,
        system: 'hot-water',
        material: supplyMaterial,
        nominalSize: hotSized.size,
        path: hotRoute.path,
        slopeInPerFt: 0,
        dfuLoad: 0,
        wsfuLoad: fix.wsfuHot,
        gasBtuh: 0,
        sourceNodeId: hotTrunkId ?? hotSupplySourceId,
        targetNodeId: fix.id,
        hasCleanout: false,
        hasSedimentTrap: false,
        hasShutoffWithin6Ft: true,
        isHorizontalSanTee: false,
        isMainVentStack: false,
      })
    }
  }

  // Dedicated 1/2" Cold-Water Ice-Maker Supply Lines for placed French-Door Refrigerators (cold only, no drain)
  for (const fridge of discoveredIceMakers) {
    const coldOrigin: Vec3 =
      supplyTopology === 'trunk-and-branch' && coldTrunkSpine.length >= 2
        ? nearestPointOnSpine(coldTrunkSpine, fridge.pos[0], fridge.pos[2], supplyPlaneY)
        : [supplyColdOutX, supplySourcePos[1], supplyColdOutZ]
    const iceRoute = routePressurizedPipeRun({
      from: coldOrigin,
      to: fridge.pos,
      routingPlaneY: supplyPlaneY,
      nominalSize: '1/2"',
      material: supplyMaterial,
      euclideanInCavity: false,
      obstacles,
      buildingBounds: bounds,
      maxRoofYAt,
      cavityContext,
    })
    branchPipeRuns.push({
      id: nextPipeId(),
      name: `1/2" Cold Ice-Maker Line (${fridge.name})`,
      system: 'cold-water',
      material: supplyMaterial,
      nominalSize: '1/2"',
      path: iceRoute.path,
      slopeInPerFt: 0,
      dfuLoad: 0,
      wsfuLoad: fridge.wsfuCold,
      gasBtuh: 0,
      sourceNodeId: coldTrunkId ?? coldSupplySourceId,
      targetNodeId: fridge.sourceId,
      hasCleanout: false,
      hasSedimentTrap: false,
      hasShutoffWithin6Ft: true,
      isHorizontalSanTee: false,
      isMainVentStack: false,
    })
  }

  // Main 3"/4" Soil/Vent Stack (anchored at or below the lowest branch arrival invert -> through roof)
  const stackBaseY = Math.floor(Math.min(defaultStackBaseY, minBranchArrivalY) * 10000) / 10000
  pipeRuns.push({
    id: stackId,
    name: isGroundStory
      ? `${mainVentSizing.recommendedSize} Main DWV Soil & Vent Stack (Through Roof)`
      : `${mainVentSizing.recommendedSize} DWV Soil & Vent Stack Riser`,
    system: 'dwv-vent',
    material: dwvMaterial,
    nominalSize: mainVentSizing.recommendedSize,
    path: [
      [stackPt[0], stackBaseY, stackPt[1]],
      [stackPt[0], round2(levelH + 0.45), stackPt[1]],
    ],
    slopeInPerFt: 0,
    dfuLoad: round2(totalDfu),
    wsfuLoad: 0,
    gasBtuh: 0,
    hasCleanout: true, // Stack-base cleanout per IPC 708.1
    hasSedimentTrap: false,
    hasShutoffWithin6Ft: false,
    isHorizontalSanTee: false,
    isMainVentStack: true,
    wallId: stackWallId,
  })

  // Main Building Drain (Stack Base -> Sewer Exit, 1/4"/ft slope, with cleanout)
  // Ground / lowest walled story only: upper stories discharge strictly into the interior vertical soil stack
  // so no exterior sewer lateral ever juts into mid-air outside upper floors.
  if (isGroundStory && mainDrainId) {
    const mainDrainRoute = routeDwvDrainRun({
      from: [stackPt[0], stackBaseY, stackPt[1]],
      to: sewerExitPos,
      nominalSize: buildingDrainSizing.recommendedSize,
      material: dwvMaterial,
      foundationType,
      slopeInPerFt: 0.25,
      obstacles,
    })
    pipeRuns.push({
      id: mainDrainId,
      name: `${buildingDrainSizing.recommendedSize} Main Building Drain (${totalDfu} DFU -> Sewer Exit)`,
      system: 'dwv-drain',
      material: dwvMaterial,
      nominalSize: buildingDrainSizing.recommendedSize,
      path: mainDrainRoute.path,
      slopeInPerFt: mainDrainRoute.slopeInPerFt,
      dfuLoad: round2(totalDfu),
      wsfuLoad: 0,
      gasBtuh: 0,
      sourceNodeId: stackId,
      hasCleanout: true,
      hasSedimentTrap: false,
      hasShutoffWithin6Ft: false,
      isHorizontalSanTee: false,
      isMainVentStack: false,
    })
  }
  pipeRuns.push(...branchPipeRuns)

  // 7. Optional Hot Water Recirculation Return Loop (for long hot runs > 40 ft or when requested)
  if (includeHotRecirc && emitWaterHeater && furthestHotFixture) {
    const recircId = nextEqId()
    const canPlaceLeft = whPos[0] - 0.35 >= bounds.minX + 0.15
    // Offset orthogonally from expansion tank (mechDir * 0.35) when left side is blocked
    const orthoX = mechDirZ !== 0 ? -mechDirZ : 0
    const orthoZ = mechDirX !== 0 ? mechDirX : 1
    const rawRecircX = canPlaceLeft ? whPos[0] - 0.35 : whPos[0] + orthoX * 0.35
    const rawRecircZ = canPlaceLeft ? whPos[2] : whPos[2] + orthoZ * 0.35
    const [recX, recZ] = clampToBoundsXZ(rawRecircX, rawRecircZ, 0.15)
    const recircPos: Vec3 = [recX, 1.25, recZ]
    equipment.push({
      id: recircId,
      name: 'Hot Water Recirculation Pump',
      equipmentKind: 'recirc-pump',
      position: recircPos,
      rotation: 0,
      roomName: mechRoom?.name ?? 'Utility',
      electricalDemand: getEquipmentElectricalDemand('recirc-pump'),
    })
    const recircRoute = routePressurizedPipeRun({
      from: furthestHotFixture.position,
      to: recircPos,
      routingPlaneY: supplyPlaneY + 0.08,
      nominalSize: '1/2"',
      material: supplyMaterial,
      euclideanInCavity: false,
      obstacles,
      buildingBounds: bounds,
      maxRoofYAt,
      cavityContext,
    })
    pipeRuns.push({
      id: nextPipeId(),
      name: `1/2" Hot Recirculation Return (${furthestHotFixture.name})`,
      system: 'hot-recirc',
      material: supplyMaterial,
      nominalSize: '1/2"',
      path: recircRoute.path,
      slopeInPerFt: 0,
      dfuLoad: 0,
      wsfuLoad: 0,
      gasBtuh: 0,
      sourceNodeId: furthestHotFixture.id,
      targetNodeId: recircId,
      hasCleanout: false,
      hasSedimentTrap: false,
      hasShutoffWithin6Ft: true,
      isHorizontalSanTee: false,
      isMainVentStack: false,
    })
  }

  // 8. Optional IFGC Fuel Gas Distribution (only route to actual gas appliances/furnaces; never into electric/HPWH WH!)
  const gasTargets: Array<{ id: string; name: string; pos: Vec3; btuh: number }> = [
    ...(emitWaterHeater && whId && hasGasWaterHeater && whSizing.gasBtuh > 0
      ? [{ id: whId, name: 'Gas Water Heater', pos: [whPos[0], 0.65, whPos[2]] as Vec3, btuh: whSizing.gasBtuh }]
      : []),
    ...sceneGasAppliances,
  ]
  if (includeFuelGas && gasTargets.length > 0) {
    let gasSourcePos: Vec3 = [whPos[0], supplyPlaneY - 0.06, whPos[2]]
    let gasSourceId: string | undefined
    if (isGroundStory) {
      const rawGasMeterZ = whPos[2] + 0.8 <= westMaxZ ? whPos[2] + 0.8 : whPos[2] - 0.8
      const gasMeterZ = clampWestZ(rawGasMeterZ)
      gasSourcePos = [round2((westOuterWall ? westOuterWall.x : bounds.minX) - 0.15), 0.9, gasMeterZ]
      gasSourceId = nextEqId()
      const totalGasBtuh = gasTargets.reduce((sum, t) => sum + t.btuh, 0)
      equipment.push({
        id: gasSourceId,
        name: `Natural Gas Meter (${Math.round(totalGasBtuh / 1000)} kBTU/hr)`,
        equipmentKind: 'gas-meter',
        position: gasSourcePos,
        rotation: 0,
        roomName: 'Exterior',
        gasBtuh: 0, // Supply meter, not an appliance load (prevents double-counting appliance BTU/hr)
        electricalDemand: null,
      })
    }
    const measurePolylineFt = (pts: ReadonlyArray<Vec3>): number => {
      let mLen = 0
      for (let i = 1; i < pts.length; i++) {
        const a = pts[i - 1]!
        const b = pts[i]!
        mLen += Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2])
      }
      return mLen * METERS_TO_FEET
    }
    const prelimGasEntries = gasTargets.map((target) => {
      const prelimGasSizing = sizeFuelGasPipe({
        totalBtuh: target.btuh,
        longestRunFt: IPC_RULE_THRESHOLDS.fuelGasMinSizingLengthPlacementFt,
        material: 'black-iron',
      })
      const gasRoute = routePressurizedPipeRun({
        from: gasSourcePos,
        to: target.pos,
        routingPlaneY: supplyPlaneY - 0.06,
        nominalSize: prelimGasSizing.recommendedSize,
        material: 'black-iron',
        euclideanInCavity: false,
        obstacles,
        buildingBounds: bounds,
        maxRoofYAt,
        cavityContext,
      })
      return {
        target,
        currentSize: prelimGasSizing.recommendedSize,
        gasRoute,
        lengthFt: Math.max(gasRoute.lengthFt, measurePolylineFt(gasRoute.path)),
      }
    })
    for (let pass = 0; pass < 4; pass++) {
      const networkLongestGasFt = Math.max(
        IPC_RULE_THRESHOLDS.fuelGasMinSizingLengthPlacementFt,
        ...prelimGasEntries.map((e) => e.lengthFt),
      )
      let anyUpsized = false
      for (const entry of prelimGasEntries) {
        const gasSizing = sizeFuelGasPipe({
          totalBtuh: entry.target.btuh,
          longestRunFt: networkLongestGasFt,
          material: 'black-iron',
        })
        if (gasSizing.recommendedSize !== entry.currentSize) {
          entry.currentSize = gasSizing.recommendedSize
          entry.gasRoute = routePressurizedPipeRun({
            from: gasSourcePos,
            to: entry.target.pos,
            routingPlaneY: supplyPlaneY - 0.06,
            nominalSize: gasSizing.recommendedSize,
            material: 'black-iron',
            euclideanInCavity: false,
            obstacles,
            buildingBounds: bounds,
            maxRoofYAt,
            cavityContext,
          })
          entry.lengthFt = Math.max(entry.gasRoute.lengthFt, measurePolylineFt(entry.gasRoute.path))
          anyUpsized = true
        }
      }
      if (!anyUpsized) break
    }
    for (const entry of prelimGasEntries) {
      const { target, currentSize, gasRoute } = entry
      pipeRuns.push({
        id: nextPipeId(),
        name: `${currentSize} Fuel Gas Line (${target.name}, ${Math.round(target.btuh / 1000)} kBTU/hr, IFGC 402.4)`,
        system: 'fuel-gas',
        material: 'black-iron',
        nominalSize: currentSize,
        path: gasRoute.path,
        slopeInPerFt: 0,
        dfuLoad: 0,
        wsfuLoad: 0,
        gasBtuh: target.btuh,
        sourceNodeId: gasSourceId,
        targetNodeId: target.id,
        hasCleanout: false,
        hasSedimentTrap: true,
        hasShutoffWithin6Ft: true,
        isHorizontalSanTee: false,
        isMainVentStack: false,
      })
    }
  }

  // 9. Optional IRC M1502.4 Rigid 4" Dryer Vent for placed Clothes Dryer (preferred) or Clothes Washer / Laundry
  // Evaluates candidate exterior wall exits against `irc-m1502-4-dryer-vent` (<= 35 ft effective length,
  // smooth rigid-aluminum), preferring a clash-free exterior wall exit that satisfies the declarative rule.
  if (includeDryerVent) {
    const dryerAnchor = discoveredDryers[0]
    const washer = fixtures.find((f) => f.fixtureKind === 'clothes-washer')
    const dryerSourceId = dryerAnchor?.sourceId ?? washer?.id
    const dryerPos = dryerAnchor?.pos ?? (washer ? ([washer.position[0], 0.35, washer.position[2]] as Vec3) : null)
    if (dryerSourceId && dryerPos) {
      const dryerOrigin: Vec3 = [dryerPos[0], 0.35, dryerPos[2]]
      const dryerMaterial: PipeMaterial =
        (IPC_RULE_THRESHOLDS.dryerVentRequiredMaterials[0] as PipeMaterial | undefined) ?? 'rigid-aluminum'
      const exitCandidates: Array<{ distM: number; exitPt: Vec3 }> = (
        [
          { distM: Math.abs(dryerOrigin[0] - bounds.minX), exitPt: [round2(bounds.minX - 0.08), 0.35, dryerOrigin[2]] as Vec3 },
          { distM: Math.abs(bounds.maxX - dryerOrigin[0]), exitPt: [round2(bounds.maxX + 0.08), 0.35, dryerOrigin[2]] as Vec3 },
          { distM: Math.abs(bounds.maxZ - dryerOrigin[2]), exitPt: [dryerOrigin[0], 0.35, round2(bounds.maxZ + 0.08)] as Vec3 },
          { distM: Math.abs(dryerOrigin[2] - bounds.minZ), exitPt: [dryerOrigin[0], 0.35, round2(bounds.minZ - 0.08)] as Vec3 },
        ] satisfies Array<{ distM: number; exitPt: Vec3 }>
      ).sort((a, b) => a.distM - b.distM)

      let bestDryerRoute: {
        path: Vec3[]
        clashes: number
        legal: boolean
        effectiveLengthFt: number
      } | null = null

      for (const cand of exitCandidates) {
        const route = routePressurizedPipeRun({
          from: dryerOrigin,
          to: cand.exitPt,
          routingPlaneY: 0.35,
          nominalSize: '4"',
          material: dryerMaterial,
          euclideanInCavity: false,
          obstacles,
          buildingBounds: bounds,
          maxRoofYAt,
          cavityContext,
          allowedBands: ['under-sill', 'mid-wall', 'overhead-plenum'],
        })
        const { elbows90, elbows45 } = countPathElbows(route.path)
        const check = checkDryerVentRun({ lengthFt: route.lengthFt, elbows90, elbows45 })
        const declEval = evaluatePlacementCandidate(
          [dryerVentRule, dryerVentMaterialRule],
          {
            id: dryerSourceId,
            kind: 'plumbing:pipe-run',
            system: 'dryer-vent',
            material: dryerMaterial,
            pos: cand.exitPt,
            effectiveLengthFt: check.effectiveLengthFt,
          },
          'placement',
        )
        const scored = {
          path: route.path,
          clashes: route.clashes.length,
          legal: declEval.legal,
          effectiveLengthFt: check.effectiveLengthFt,
        }
        if (
          !bestDryerRoute ||
          (scored.legal && !bestDryerRoute.legal) ||
          (scored.legal === bestDryerRoute.legal && scored.clashes < bestDryerRoute.clashes) ||
          (scored.legal === bestDryerRoute.legal &&
            scored.clashes === bestDryerRoute.clashes &&
            scored.effectiveLengthFt < bestDryerRoute.effectiveLengthFt)
        ) {
          bestDryerRoute = scored
        }
        if (scored.legal && scored.clashes === 0 && cand.distM === exitCandidates[0]!.distM) {
          break
        }
      }

      if (bestDryerRoute) {
        const dryerLabel = dryerAnchor
          ? dryerAnchor.sku
            ? `${dryerAnchor.name} [${dryerAnchor.sku}]`
            : dryerAnchor.name
          : ''
        pipeRuns.push({
          id: nextPipeId(),
          name: dryerLabel
            ? `4" Rigid Aluminum Dryer Vent (${dryerLabel}, IRC M1502.4)`
            : '4" Rigid Aluminum Dryer Vent (IRC M1502.4)',
          system: 'dryer-vent',
          material: dryerMaterial,
          nominalSize: '4"',
          path: bestDryerRoute.path,
          slopeInPerFt: 0,
          dfuLoad: 0,
          wsfuLoad: 0,
          gasBtuh: 0,
          sourceNodeId: dryerSourceId,
          hasCleanout: false,
          hasSedimentTrap: false,
          hasShutoffWithin6Ft: false,
          isHorizontalSanTee: false,
          isMainVentStack: false,
        })
      }
    }
  }

  const poweredCount =
    equipment.filter((e) => e.electricalDemand?.required).length +
    fixtures.filter((f) => f.electricalDemand?.required).length

  return {
    levelId,
    codeEdition,
    supplyTopology,
    foundationType,
    equipment,
    manifolds,
    fixtures,
    pipeRuns,
    bonesAnchorsUsed,
    summary: `Auto-populated ${fixtures.length} plumbing fixtures (${round2(totalDfu)} DFU / ${round2(totalWsfu)} WSFU), ${equipment.length} equipment unit(s), ${manifolds.length} manifold(s), and ${pipeRuns.length} 3D pipe runs (${poweredCount} powered load(s) tagged for Electrical coordination).`,
  }
}

export type SingleFixtureConnectResult = {
  pipeRuns: PlannedPipeRunSpec[]
  connectedSystems: PlumbingSystem[]
  hasSupplySource: boolean
  hasDwvStack: boolean
}

type ResolvedSupplySource = {
  id: string
  pos: Vec3
  rot: number
  isManifold: boolean
  spine?: ReadonlyArray<Vec3>
}

type PrecompiledLevelRoutingContext = {
  levelId: string | null
  occupancy: OccupancyType
  supplyMaterial: 'pex-a' | 'pex-b' | 'copper-l' | 'cpvc'
  dwvMaterial: 'pvc-dwv' | 'abs-dwv' | 'cast-iron'
  foundationType: FoundationType
  supplyPlaneY: number
  subFloorElevationM: number
  levelPipes: SceneNodeLike[]
  walls: WallSegment2D[]
  wallById: Map<string, WallSegment2D>
  rooms: RoomPolygon2D[]
  indoorRooms: RoomPolygon2D[]
  bounds: ReturnType<typeof sceneBounds>
  levelH: number
  obstacles: ReturnType<typeof mapOccupancyObstaclesToPlumbing>
  cavityContext: PlumbingCavityContext
  maxRoofYAt: (x: number, z: number) => number
  bones: ReturnType<typeof extractBonesPlumbingContext>
  wetWallFitRule: ReturnType<typeof getIpcRuleById>
  dryerVentRule: ReturnType<typeof getIpcRuleById>
  dryerVentMaterialRule: ReturnType<typeof getIpcRuleById>
  hitsOpeningXZ: (x: number, z: number) => boolean
  clampXZ: (x: number, z: number, margin?: number) => [number, number]
  coldSupplySource: ResolvedSupplySource | null
  hotSupplySource: ResolvedSupplySource | null
  mainStack: SceneNodeLike | null
  stackPt: readonly [number, number] | null
}

function nearestPointOnPipeSpine(spine: ReadonlyArray<Vec3>, x: number, z: number, fallbackY: number): Vec3 {
  let bestPt: Vec3 = spine[0] ?? [x, fallbackY, z]
  let bestDist = Infinity
  for (let i = 1; i < spine.length; i++) {
    const a = spine[i - 1]!
    const b = spine[i]!
    const dx = b[0] - a[0]
    const dz = b[2] - a[2]
    const lenSq = dx * dx + dz * dz
    if (lenSq < 1e-4) continue
    const t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (z - a[2]) * dz) / lenSq))
    const px = a[0] + dx * t
    const py = a[1] + (b[1] - a[1]) * t
    const pz = a[2] + dz * t
    const d = Math.hypot(x - px, z - pz)
    if (d < bestDist) {
      bestDist = d
      bestPt = [round2(px), round2(py), round2(pz)]
    }
  }
  return bestPt
}

function buildLevelRoutingContext(
  nodes: Readonly<Record<string, SceneNodeLike>>,
  levelId: string | null,
  occupancy: OccupancyType,
  options: {
    supplyMaterial?: 'pex-a' | 'pex-b' | 'copper-l' | 'cpvc'
    dwvMaterial?: 'pvc-dwv' | 'abs-dwv' | 'cast-iron'
    foundationType?: FoundationType
  } = {},
): PrecompiledLevelRoutingContext {
  const levelPipes = Object.values(nodes).filter(
    (n) => n.type === 'plumbing:pipe-run' && belongsToLevel(nodes, n, levelId),
  )
  const sampleSupply = levelPipes.find((p) => p.system === 'cold-water' || p.system === 'hot-water')
  const sampleDwv = levelPipes.find((p) => p.system === 'dwv-drain' || p.system === 'dwv-vent')
  const supplyMaterial: 'pex-a' | 'pex-b' | 'copper-l' | 'cpvc' =
    options.supplyMaterial ??
    (sampleSupply &&
    (sampleSupply.material === 'pex-a' ||
      sampleSupply.material === 'pex-b' ||
      sampleSupply.material === 'copper-l' ||
      sampleSupply.material === 'cpvc')
      ? sampleSupply.material
      : 'pex-a')
  const dwvMaterial: 'pvc-dwv' | 'abs-dwv' | 'cast-iron' =
    options.dwvMaterial ??
    (sampleDwv &&
    (sampleDwv.material === 'pvc-dwv' || sampleDwv.material === 'abs-dwv' || sampleDwv.material === 'cast-iron')
      ? sampleDwv.material
      : 'pvc-dwv')

  const walls = extractWallSegments(nodes, levelId)
  const wallById = new Map<string, WallSegment2D>(walls.map((w) => [w.id, w]))
  const rooms = extractRoomPolygons(nodes, levelId, occupancy)
  const bounds = sceneBounds(walls, rooms)
  const indoorRooms = rooms.filter((r) => {
    if (r.category === 'exterior') return false
    if (walls.length > 0) {
      const [cx, cz] = r.centroid
      if (
        cx < bounds.minX - 0.15 ||
        cx > bounds.maxX + 0.15 ||
        cz < bounds.minZ - 0.15 ||
        cz > bounds.maxZ + 0.15
      ) {
        return false
      }
    }
    return true
  })
  const levelH = resolveLevelHeightM(nodes, levelId)
  const anatomy = compileBuildingAnatomy(nodes)

  const foundationType: FoundationType = options.foundationType ?? inferFoundationFromSupplyPipes(levelPipes)
  const supplyPlaneY = foundationType === 'slab' ? levelH - 0.25 : -0.16
  const subFloorElevationM = foundationType === 'slab' ? -0.35 : -0.24

  const legalCavityGraph =
    walls.length > 0
      ? compileLegalCavityGraph(anatomy, levelId, { roofClearanceM: 0.1, subFloorElevationM })
      : undefined
  const occupancyGrid = anatomy.createOccupancyGrid(levelId, { forTrade: 'plumbing' })
  const obstacles = mapOccupancyObstaclesToPlumbing(occupancyGrid.obstacles)
  const cavityContext: PlumbingCavityContext = {
    nodes,
    levelId,
    anatomy,
    ...(legalCavityGraph ? { graph: legalCavityGraph } : {}),
    occupancy: occupancyGrid,
  }
  const maxRoofYAt = anatomy.getRoofShell(levelId, {
    wallBounds: bounds,
    fallbackPitchRiseOver12: 6,
    clampOverhangToEave: true,
  }).roofEnvelopeY

  const wallOpenings = mapCanonicalWallsToOpenings(anatomy.getWalls(levelId))
  const openingsByWall = new Map<string, WallOpeningSpan[]>()
  for (const op of wallOpenings) {
    let list = openingsByWall.get(op.wallId)
    if (!list) {
      list = []
      openingsByWall.set(op.wallId, list)
    }
    list.push(op)
  }
  const hitsOpeningXZ = (cx: number, cz: number): boolean => {
    for (const w of walls) {
      const ops = openingsByWall.get(w.id)
      if (!ops || ops.length === 0) continue
      const dx = cx - w.start[0]
      const dz = cz - w.start[1]
      const along = dx * w.ux + dz * w.uz
      const perp = Math.abs(dx * w.nx + dz * w.nz)
      if (perp > w.thicknessM / 2 + 0.12) continue
      if (ops.some((op) => along >= op.startU - 0.12 && along <= op.endU + 0.12)) {
        return true
      }
    }
    return false
  }

  const clampXZ = (x: number, z: number, margin = 0.08): [number, number] => {
    if (walls.length === 0) return [round2(x), round2(z)]
    const minX = bounds.minX + margin
    const maxX = bounds.maxX - margin
    const minZ = bounds.minZ + margin
    const maxZ = bounds.maxZ - margin
    return [
      round2(minX <= maxX ? Math.max(minX, Math.min(maxX, x)) : bounds.cx),
      round2(minZ <= maxZ ? Math.max(minZ, Math.min(maxZ, z)) : bounds.cz),
    ]
  }

  // Find active water supply sources: PEX/Copper manifold -> existing cold/hot trunk or riser -> on-level WH -> lower-level WH riser
  const manifold = Object.values(nodes).find(
    (n) =>
      n.type === 'plumbing:manifold' &&
      n.manifoldKind !== 'gas-csst' &&
      belongsToLevel(nodes, n, levelId) &&
      isFiniteVec3(n.position),
  )
  const waterHeater = Object.values(nodes).find(
    (n) =>
      n.type === 'plumbing:equipment' &&
      typeof n.equipmentKind === 'string' &&
      n.equipmentKind.startsWith('water-heater-') &&
      belongsToLevel(nodes, n, levelId) &&
      isFiniteVec3(n.position),
  )
  const isGroundStory = isGroundOrLowestWalledLevel(nodes, levelId)
  const lowerWalledLevelIds = !isGroundStory ? getLowerWalledLevelIds(nodes, levelId) : []
  const lowerWaterHeater = !isGroundStory
    ? (Object.values(nodes).find(
        (n) =>
          n.type === 'plumbing:equipment' &&
          typeof n.equipmentKind === 'string' &&
          n.equipmentKind.startsWith('water-heater-') &&
          isFiniteVec3(n.position) &&
          lowerWalledLevelIds.some((lid) => belongsToLevel(nodes, n, lid)),
      ) ?? null)
    : null

  const findTrunkOrRiser = (sys: 'cold-water' | 'hot-water'): ResolvedSupplySource | null => {
    const trunk = levelPipes.find(
      (p) =>
        p.system === sys &&
        typeof p.name === 'string' &&
        /\btrunk\b/i.test(p.name) &&
        Array.isArray(p.path) &&
        p.path.length >= 2,
    )
    if (trunk) {
      const spine = (trunk.path as Vec3[]).filter(isFiniteVec3)
      if (spine.length >= 2) {
        return { id: trunk.id, pos: spine[0]!, rot: 0, isManifold: false, spine }
      }
    }
    const riser = levelPipes.find(
      (p) =>
        p.system === sys &&
        typeof p.name === 'string' &&
        /\briser\b/i.test(p.name) &&
        Array.isArray(p.path) &&
        p.path.length >= 2,
    )
    if (riser) {
      const pts = (riser.path as Vec3[]).filter(isFiniteVec3)
      if (pts.length >= 2) {
        const topPt = pts[pts.length - 1]!
        return { id: riser.id, pos: [Number(topPt[0]), Number(topPt[1]), Number(topPt[2])], rot: 0, isManifold: false }
      }
    }
    return null
  }

  const readNodeYaw = (n: SceneNodeLike): number =>
    typeof n.rotation === 'number' && Number.isFinite(n.rotation)
      ? n.rotation
      : Array.isArray(n.rotation) && n.rotation.length >= 2 && Number.isFinite(Number(n.rotation[1]))
        ? Number(n.rotation[1])
        : 0

  const resolveSupplyForSystem = (sys: 'cold-water' | 'hot-water'): ResolvedSupplySource | null => {
    if (manifold && isFiniteVec3(manifold.position)) {
      return {
        id: manifold.id,
        pos: [Number(manifold.position[0]), Number(manifold.position[1]), Number(manifold.position[2])],
        rot: readNodeYaw(manifold),
        isManifold: true,
      }
    }
    const trunkOrRiser = findTrunkOrRiser(sys)
    if (trunkOrRiser) return trunkOrRiser
    if (waterHeater && isFiniteVec3(waterHeater.position)) {
      return {
        id: waterHeater.id,
        pos: [Number(waterHeater.position[0]), 1.45, Number(waterHeater.position[2])],
        rot: readNodeYaw(waterHeater),
        isManifold: false,
      }
    }
    if (lowerWaterHeater && isFiniteVec3(lowerWaterHeater.position)) {
      const [rx, rz] = clampXZ(Number(lowerWaterHeater.position[0]), Number(lowerWaterHeater.position[2]), 0.15)
      return {
        id: lowerWaterHeater.id,
        pos: [rx, supplyPlaneY, rz],
        rot: readNodeYaw(lowerWaterHeater),
        isManifold: false,
      }
    }
    return null
  }

  const coldSupplySource = resolveSupplyForSystem('cold-water')
  const hotSupplySource = resolveSupplyForSystem('hot-water')

  // Find active Main DWV Soil/Vent Stack on level: prefer explicit `isMainVentStack`, then vertical >= 3" vent stack, then any `dwv-vent`
  const isVerticalLargeStack = (p: SceneNodeLike): boolean => {
    if (p.system !== 'dwv-vent' || !Array.isArray(p.path) || p.path.length < 2) return false
    const nomIn = PIPE_NOMINAL_INCHES[p.nominalSize as PipeNominalSize] ?? 0
    if (nomIn < 3) return false
    const first = p.path[0]
    const last = p.path[p.path.length - 1]
    if (!isFiniteVec3(first) || !isFiniteVec3(last)) return false
    const horiz = Math.hypot(Number(last[0]) - Number(first[0]), Number(last[2]) - Number(first[2]))
    const vert = Math.abs(Number(last[1]) - Number(first[1]))
    return horiz < 0.25 && vert > 1.0
  }
  const mainStack =
    levelPipes.find((p) => p.isMainVentStack === true && Array.isArray(p.path) && p.path.length >= 2) ??
    levelPipes.find(isVerticalLargeStack) ??
    levelPipes.find((p) => p.system === 'dwv-vent' && Array.isArray(p.path) && p.path.length >= 2) ??
    null
  const stackPt: readonly [number, number] | null =
    mainStack && Array.isArray(mainStack.path) && isFiniteVec3(mainStack.path[0])
      ? [Number((mainStack.path as Vec3[])[0]![0]), Number((mainStack.path as Vec3[])[0]![2])]
      : null

  return {
    levelId,
    occupancy,
    supplyMaterial,
    dwvMaterial,
    foundationType,
    supplyPlaneY,
    subFloorElevationM,
    levelPipes,
    walls,
    wallById,
    rooms,
    indoorRooms,
    bounds,
    levelH,
    obstacles,
    cavityContext,
    maxRoofYAt,
    bones: extractBonesPlumbingContext(nodes, levelId),
    wetWallFitRule: getIpcRuleById('irc-r602-6-wet-wall-fit'),
    dryerVentRule: getIpcRuleById('irc-m1502-4-dryer-vent'),
    dryerVentMaterialRule: getIpcRuleById('irc-m1502-4-1-dryer-vent-material'),
    hitsOpeningXZ,
    clampXZ,
    coldSupplySource,
    hotSupplySource,
    mainStack,
    stackPt,
  }
}

/**
 * Deterministically connect a single newly placed or unconnected `plumbing:fixture` into the
 * active level's existing mechanical core (manifold / trunk / water heater) and main DWV stack:
 * - Water Closet -> 1/2" Cold Supply + 3" sloped DWV drain + 2" re-vent (never hot water)
 * - Lavatory / Kitchen Sink / Tub / Shower / Washer / Bidet -> Cold + Hot + DWV drain + re-vent
 * - Dishwasher -> Hot-only supply + indirect DWV drain + re-vent
 * - Hose Bibb -> Cold-only supply (no drain)
 * - Floor Drain / Garbage Disposal -> DWV drain + re-vent (no water supply)
 */
export function planConnectSingleFixture(
  nodes: Readonly<Record<string, SceneNodeLike>>,
  fixture: Pick<
    PlannedFixtureSpec,
    | 'id'
    | 'name'
    | 'fixtureKind'
    | 'position'
    | 'rotation'
    | 'wallId'
    | 'dfu'
    | 'wsfuCold'
    | 'wsfuHot'
    | 'drainSize'
    | 'ventSize'
    | 'supplySize'
  >,
  options: {
    levelId?: string | null
    codeEdition?: CodeEdition
    occupancy?: OccupancyType
    supplyMaterial?: 'pex-a' | 'pex-b' | 'copper-l' | 'cpvc'
    dwvMaterial?: 'pvc-dwv' | 'abs-dwv' | 'cast-iron'
    foundationType?: FoundationType
    existingPipeIds?: ReadonlySet<string>
    _precompiled?: PrecompiledLevelRoutingContext
  } = {},
): SingleFixtureConnectResult {
  const levelId = options.levelId ?? null
  const codeEdition = options.codeEdition ?? 'IPC-2021'
  const occupancy = options.occupancy ?? 'residential'
  const flushType: 'flush-tank' | 'flushometer' = occupancy === 'commercial' ? 'flushometer' : 'flush-tank'

  const ctx =
    options._precompiled ??
    buildLevelRoutingContext(nodes, levelId, occupancy, {
      ...(options.supplyMaterial ? { supplyMaterial: options.supplyMaterial } : {}),
      ...(options.dwvMaterial ? { dwvMaterial: options.dwvMaterial } : {}),
      ...(options.foundationType ? { foundationType: options.foundationType } : {}),
    })

  const {
    supplyMaterial,
    dwvMaterial,
    foundationType,
    supplyPlaneY,
    subFloorElevationM,
    levelPipes,
    walls,
    wallById,
    bounds,
    levelH,
    obstacles,
    cavityContext,
    maxRoofYAt,
    bones,
    wetWallFitRule,
    hitsOpeningXZ,
    clampXZ,
    coldSupplySource,
    hotSupplySource,
    mainStack,
    stackPt,
  } = ctx

  const alreadyHasSystem = (sys: PlumbingSystem): boolean =>
    levelPipes.some(
      (p) => p.system === sys && (p.targetNodeId === fixture.id || p.sourceNodeId === fixture.id),
    )

  const usedIds = new Set<string>([...Object.keys(nodes), ...(options.existingPipeIds ?? [])])
  let pipeSeq = 1
  const nextPipeId = () => {
    while (usedIds.has(`plumbpipe_conn_${pipeSeq}`)) pipeSeq += 1
    const id = `plumbpipe_conn_${pipeSeq++}`
    usedIds.add(id)
    return id
  }

  const pipeRuns: PlannedPipeRunSpec[] = []
  const connectedSystems: PlumbingSystem[] = []
  const spec = FIXTURE_SPECS[fixture.fixtureKind]
  const hostWall = fixture.wallId ? wallById.get(fixture.wallId) : nearestWallToPoint(fixture.position[0], fixture.position[2], walls)?.wall
  const canFitWall = (pipeSize: PipeNominalSize): boolean => {
    if (!hostWall) return false
    const nominalIn = PIPE_NOMINAL_INCHES[pipeSize] ?? 2
    const wallRule = bones.wallRules.get(hostWall.id)
    const effThick = resolveEffectiveWallThicknessM(hostWall.thicknessM, bones, wallRule)
    const decl = evaluatePlacementCandidate(
      [wetWallFitRule],
      { kind: 'plumbing:pipe-run', system: 'dwv-drain', pos: fixture.position, nominalSizeIn: nominalIn, wallThicknessM: effThick },
      'placement',
    )
    return decl.legal && checkWetWallPipeFit({ wallThicknessM: effThick, pipeSize, material: dwvMaterial, isLoadBearing: wallRule?.isLoadBearing ?? false }).fits
  }

  // 1. Cold Water Supply
  if (coldSupplySource && fixture.supplySize && fixture.wsfuCold > 0 && !alreadyHasSystem('cold-water')) {
    const coldSized = sizeSupplyPipe({
      wsfu: fixture.wsfuCold,
      material: supplyMaterial,
      isHot: false,
      minSize: fixture.supplySize,
      flushType,
    })
    const rawTarget = getFixtureSupplyPoint(fixture, 'cold')
    const [tx, tz] = fixture.fixtureKind === 'hose-bibb' ? [rawTarget[0], rawTarget[2]] : clampXZ(rawTarget[0], rawTarget[2])
    const [rawSrcX, rawSrcZ] = rotateLocal2D(
      coldSupplySource.pos[0],
      coldSupplySource.pos[2],
      0.08,
      0,
      coldSupplySource.rot,
    )
    const [srcX, srcZ] = walls.length > 0 ? clampXZ(rawSrcX, rawSrcZ, 0.08) : [rawSrcX, rawSrcZ]
    const fromPt: Vec3 =
      coldSupplySource.spine && coldSupplySource.spine.length >= 2
        ? nearestPointOnPipeSpine(coldSupplySource.spine, tx, tz, supplyPlaneY)
        : [srcX, coldSupplySource.pos[1], srcZ]
    const route = routePressurizedPipeRun({
      from: fromPt,
      to: [tx, rawTarget[1], tz],
      routingPlaneY: supplyPlaneY,
      nominalSize: coldSized.size,
      material: supplyMaterial,
      euclideanInCavity: false,
      obstacles,
      buildingBounds: bounds,
      maxRoofYAt,
      cavityContext,
    })
    pipeRuns.push({
      id: nextPipeId(),
      name: `${coldSized.size} Cold ${coldSupplySource.spine ? 'Branch' : 'Supply'} (${fixture.name})`,
      system: 'cold-water',
      material: supplyMaterial,
      nominalSize: coldSized.size,
      path: route.path,
      slopeInPerFt: 0,
      dfuLoad: 0,
      wsfuLoad: fixture.wsfuCold,
      gasBtuh: 0,
      sourceNodeId: coldSupplySource.id,
      targetNodeId: fixture.id,
      hasCleanout: false,
      hasSedimentTrap: false,
      hasShutoffWithin6Ft: true,
      isHorizontalSanTee: false,
      isMainVentStack: false,
    })
    connectedSystems.push('cold-water')
  }

  // 2. Hot Water Supply
  if (hotSupplySource && fixture.supplySize && fixture.wsfuHot > 0 && !alreadyHasSystem('hot-water')) {
    const hotSized = sizeSupplyPipe({
      wsfu: fixture.wsfuHot,
      material: supplyMaterial,
      isHot: true,
      minSize: fixture.supplySize,
      flushType: 'flush-tank',
    })
    const rawTarget = getFixtureSupplyPoint(fixture, 'hot')
    const [tx, tz] = fixture.fixtureKind === 'hose-bibb' ? [rawTarget[0], rawTarget[2]] : clampXZ(rawTarget[0], rawTarget[2])
    const [rawSrcX, rawSrcZ] = rotateLocal2D(
      hotSupplySource.pos[0],
      hotSupplySource.pos[2],
      -0.08,
      0,
      hotSupplySource.rot,
    )
    const [srcX, srcZ] = walls.length > 0 ? clampXZ(rawSrcX, rawSrcZ, 0.08) : [rawSrcX, rawSrcZ]
    const fromPt: Vec3 =
      hotSupplySource.spine && hotSupplySource.spine.length >= 2
        ? nearestPointOnPipeSpine(hotSupplySource.spine, tx, tz, supplyPlaneY + 0.04)
        : [srcX, hotSupplySource.pos[1], srcZ]
    const route = routePressurizedPipeRun({
      from: fromPt,
      to: [tx, rawTarget[1], tz],
      routingPlaneY: supplyPlaneY + 0.04,
      nominalSize: hotSized.size,
      material: supplyMaterial,
      euclideanInCavity: false,
      obstacles,
      buildingBounds: bounds,
      maxRoofYAt,
      cavityContext,
    })
    pipeRuns.push({
      id: nextPipeId(),
      name: `${hotSized.size} Hot ${hotSupplySource.spine ? 'Branch' : 'Supply'} (${fixture.name})`,
      system: 'hot-water',
      material: supplyMaterial,
      nominalSize: hotSized.size,
      path: route.path,
      slopeInPerFt: 0,
      dfuLoad: 0,
      wsfuLoad: fixture.wsfuHot,
      gasBtuh: 0,
      sourceNodeId: hotSupplySource.id,
      targetNodeId: fixture.id,
      hasCleanout: false,
      hasSedimentTrap: false,
      hasShutoffWithin6Ft: true,
      isHorizontalSanTee: false,
      isMainVentStack: false,
    })
    connectedSystems.push('hot-water')
  }

  // 3. Gravity DWV Drain & Re-Vent
  if (stackPt && mainStack && fixture.drainSize && !alreadyHasSystem('dwv-drain')) {
    const branchSizing = sizeDrainBranch({
      dfu: fixture.dfu,
      hasWaterCloset: fixture.fixtureKind === 'water-closet',
      minUpstreamSize: fixture.drainSize,
      codeEdition,
    })
    const dwvRoute = routeDwvDrainRun({
      from: fixture.position,
      to: [stackPt[0], subFloorElevationM, stackPt[1]],
      nominalSize: branchSizing.recommendedSize,
      material: dwvMaterial,
      foundationType,
      slopeInPerFt: 0.25,
      obstacles,
      buildingBounds: bounds,
      cavityContext,
    })
    const safeDrainWallId = hostWall && canFitWall(branchSizing.recommendedSize) ? hostWall.id : undefined
    pipeRuns.push({
      id: nextPipeId(),
      name: `${branchSizing.recommendedSize} DWV Drain (${fixture.name})`,
      system: 'dwv-drain',
      material: dwvMaterial,
      nominalSize: branchSizing.recommendedSize,
      path: dwvRoute.path,
      slopeInPerFt: dwvRoute.slopeInPerFt,
      dfuLoad: fixture.dfu,
      wsfuLoad: 0,
      gasBtuh: 0,
      sourceNodeId: fixture.id,
      targetNodeId: mainStack.id,
      hasCleanout: false,
      hasSedimentTrap: false,
      hasShutoffWithin6Ft: false,
      isHorizontalSanTee: false,
      isMainVentStack: false,
      trapArmLengthFt: fixture.ventSize ? 1.5 : dwvRoute.lengthFt,
      ...(safeDrainWallId !== undefined ? { wallId: safeDrainWallId } : {}),
    })
    connectedSystems.push('dwv-drain')
  }

  if (stackPt && mainStack && fixture.ventSize && !alreadyHasSystem('dwv-vent')) {
    const ventOrigin = resolveVentOriginForFixture(
      fixture.position,
      fixture.wallId,
      wallById,
      walls,
      hitsOpeningXZ,
    )
    const ventRoute = routeVentRun({
      from: ventOrigin,
      stackPoint: stackPt,
      floodRimHeightM: spec.floodRimHeightM,
      ceilingHeightM: levelH,
      nominalSize: fixture.ventSize,
      material: dwvMaterial,
      obstacles,
      buildingBounds: bounds,
      maxRoofYAt,
      cavityContext,
    })
    const safeVentWallId = hostWall && canFitWall(fixture.ventSize) ? hostWall.id : undefined
    pipeRuns.push({
      id: nextPipeId(),
      name: `${fixture.ventSize} Re-Vent (${fixture.name})`,
      system: 'dwv-vent',
      material: dwvMaterial,
      nominalSize: fixture.ventSize,
      path: ventRoute.path,
      slopeInPerFt: 0,
      dfuLoad: fixture.dfu,
      wsfuLoad: 0,
      gasBtuh: 0,
      sourceNodeId: fixture.id,
      targetNodeId: mainStack.id,
      hasCleanout: false,
      hasSedimentTrap: false,
      hasShutoffWithin6Ft: false,
      isHorizontalSanTee: false,
      isMainVentStack: false,
      ...(safeVentWallId !== undefined ? { wallId: safeVentWallId } : {}),
    })
    connectedSystems.push('dwv-vent')
  }

  return {
    pipeRuns,
    connectedSystems,
    hasSupplySource: Boolean(coldSupplySource || hotSupplySource),
    hasDwvStack: Boolean(mainStack),
  }
}

function collectConnectedFuelGasRunIds(
  segments: ReadonlyArray<FuelGasGraphSegment>,
  probeId: string,
): Set<string> {
  const segIds = new Set(segments.map((s) => s.id))
  const bySourceNode = new Map<string, string[]>()
  const byTargetNode = new Map<string, string[]>()
  const undirected = new Map<string, Set<string>>()

  const linkUndirected = (a: string, b: string) => {
    if (a === b) return
    undirected.get(a)?.add(b)
    undirected.get(b)?.add(a)
  }

  for (const seg of segments) {
    undirected.set(seg.id, new Set())
    if (seg.sourceNodeId) {
      const list = bySourceNode.get(seg.sourceNodeId)
      if (list) list.push(seg.id)
      else bySourceNode.set(seg.sourceNodeId, [seg.id])
    }
    if (seg.targetNodeId) {
      const list = byTargetNode.get(seg.targetNodeId)
      if (list) list.push(seg.id)
      else byTargetNode.set(seg.targetNodeId, [seg.id])
    }
  }

  for (const ids of bySourceNode.values()) {
    for (let i = 1; i < ids.length; i++) linkUndirected(ids[0]!, ids[i]!)
  }
  for (const ids of byTargetNode.values()) {
    for (let i = 1; i < ids.length; i++) linkUndirected(ids[0]!, ids[i]!)
  }

  for (const a of segments) {
    if (a.targetNodeId) {
      if (segIds.has(a.targetNodeId) && a.targetNodeId !== a.id) {
        linkUndirected(a.id, a.targetNodeId)
      }
      for (const nextId of bySourceNode.get(a.targetNodeId) ?? []) {
        if (nextId !== a.id) linkUndirected(a.id, nextId)
      }
    }
    if (a.sourceNodeId && segIds.has(a.sourceNodeId) && a.sourceNodeId !== a.id) {
      linkUndirected(a.sourceNodeId, a.id)
    }
  }

  const visited = new Set<string>()
  if (!undirected.has(probeId)) return visited
  const queue: string[] = [probeId]
  visited.add(probeId)
  while (queue.length > 0) {
    const curr = queue.pop()!
    for (const nb of undirected.get(curr) ?? []) {
      if (!visited.has(nb)) {
        visited.add(nb)
        queue.push(nb)
      }
    }
  }
  visited.delete(probeId)
  return visited
}

export type PlumbingSyncResult = {
  fellBackToFullAutoPopulate: boolean
  fullPlan?: PlumbingAutoPopulatePlan
  fixtures: PlannedFixtureSpec[]
  pipeRuns: PlannedPipeRunSpec[]
  replacedPipeIds: string[]
  newlyLinkedFurnishings: number
  connectedFixtures: number
  summary: string
}

/**
 * Incrementally sync newly placed real-world catalog/furnishing fixtures (toilets, vanities,
 * kitchen sinks, tubs, showers, washers, refrigerators) and unconnected `plumbing:fixture` nodes
 * into the level's existing plumbing core without disturbing existing equipment or pipe runs.
 * Falls back to full `planPlumbingAutoPopulate` if no plumbing core exists on the level yet.
 */
export function planSyncPlumbingFixtures(
  nodes: Readonly<Record<string, SceneNodeLike>>,
  options: PlumbingAutoPopulateOptions = {},
): PlumbingSyncResult {
  const levelId = options.levelId ?? null
  const codeEdition = options.codeEdition ?? 'IPC-2021'
  const occupancy = options.occupancy ?? 'residential'

  const isGroundStory = isGroundOrLowestWalledLevel(nodes, levelId)
  const lowerWalledLevelIds = !isGroundStory ? getLowerWalledLevelIds(nodes, levelId) : []
  const hasSupplyCore = Object.values(nodes).some(
    (n) =>
      (belongsToLevel(nodes, n, levelId) &&
        ((n.type === 'plumbing:manifold' && n.manifoldKind !== 'gas-csst') ||
          (n.type === 'plumbing:equipment' &&
            typeof n.equipmentKind === 'string' &&
            n.equipmentKind.startsWith('water-heater-')) ||
          (n.type === 'plumbing:pipe-run' &&
            (n.system === 'cold-water' || n.system === 'hot-water') &&
            typeof n.name === 'string' &&
            /\b(?:trunk|riser)\b/i.test(n.name)))) ||
      (!isGroundStory &&
        n.type === 'plumbing:equipment' &&
        typeof n.equipmentKind === 'string' &&
        n.equipmentKind.startsWith('water-heater-') &&
        lowerWalledLevelIds.some((lid) => belongsToLevel(nodes, n, lid))),
  )
  const hasStack = Object.values(nodes).some(
    (n) =>
      belongsToLevel(nodes, n, levelId) &&
      n.type === 'plumbing:pipe-run' &&
      (n.isMainVentStack === true || n.system === 'dwv-vent'),
  )
  if (!hasSupplyCore && !hasStack) {
    const fullPlan = planPlumbingAutoPopulate(nodes, options)
    return {
      fellBackToFullAutoPopulate: true,
      fullPlan,
      fixtures: fullPlan.fixtures,
      pipeRuns: fullPlan.pipeRuns,
      replacedPipeIds: [],
      newlyLinkedFurnishings: fullPlan.fixtures.filter((f) => Boolean(f.furnishingSourceId)).length,
      connectedFixtures: fullPlan.fixtures.length,
      summary: fullPlan.summary,
    }
  }

  // Compile building anatomy, cavity graph, occupancy grid, materials, and supply/stack anchors ONCE for the entire sync pass
  const ctx = buildLevelRoutingContext(nodes, levelId, occupancy, {
    ...(options.supplyMaterial ? { supplyMaterial: options.supplyMaterial } : {}),
    ...(options.dwvMaterial ? { dwvMaterial: options.dwvMaterial } : {}),
    ...(options.foundationType ? { foundationType: options.foundationType } : {}),
  })
  const {
    supplyMaterial,
    dwvMaterial,
    foundationType,
    supplyPlaneY,
    levelPipes,
    walls,
    wallById,
    indoorRooms,
    bounds,
    obstacles,
    cavityContext,
    maxRoofYAt,
    dryerVentRule,
    dryerVentMaterialRule,
    clampXZ,
    coldSupplySource,
  } = ctx

  const existingPlumbingFixtures = Object.values(nodes).filter(
    (n) => n.type === 'plumbing:fixture' && belongsToLevel(nodes, n, levelId),
  )
  const linkedSourceIds = new Set<string>()
  const existingDryerVentSourceIds = new Set<string>()
  for (const n of Object.values(nodes)) {
    if (!belongsToLevel(nodes, n, levelId)) continue
    if (typeof n.furnishingSourceId === 'string' && n.furnishingSourceId) {
      linkedSourceIds.add(n.furnishingSourceId)
    }
    if (n.type === 'plumbing:pipe-run') {
      if (typeof n.targetNodeId === 'string' && n.targetNodeId) {
        linkedSourceIds.add(n.targetNodeId)
      }
      if (typeof n.sourceNodeId === 'string' && n.sourceNodeId) {
        linkedSourceIds.add(n.sourceNodeId)
        if (n.system === 'dryer-vent') {
          existingDryerVentSourceIds.add(n.sourceNodeId)
        }
      }
    }
  }

  const usedIds = new Set<string>(Object.keys(nodes))
  let fixSeq = 1
  const nextFixId = () => {
    while (usedIds.has(`plumbfix_sync_${fixSeq}`)) fixSeq += 1
    const id = `plumbfix_sync_${fixSeq++}`
    usedIds.add(id)
    return id
  }

  const newFixtures: PlannedFixtureSpec[] = []
  const newIceMakers: Array<{ sourceId: string; name: string; pos: Vec3; wsfuCold: number }> = []
  const newGasTargets: Array<{ sourceId: string; name: string; pos: Vec3; btuh: number }> = []
  const newDryers: Array<{ sourceId: string; name: string; pos: Vec3 }> = []
  const linkedInThisSync = new Set<string>()

  for (const n of Object.values(nodes)) {
    if (!belongsToLevel(nodes, n, levelId) || linkedSourceIds.has(n.id)) continue
    const role = inferCatalogOrFurnishingPlumbingRole(n)
    if (!role) continue
    if (!isFiniteVec3(n.position)) continue
    let rawPx = Number(n.position[0])
    let rawPz = Number(n.position[2])
    const hostWall = typeof n.parentId === 'string' ? wallById.get(n.parentId) : undefined
    if (hostWall) {
      const uClamped = Math.max(0.05, Math.min(hostWall.lengthM - 0.05, rawPx))
      const localZ = Math.max(-0.5, Math.min(0.5, rawPz))
      rawPx = hostWall.start[0] + hostWall.ux * uClamped + hostWall.nx * localZ
      rawPz = hostWall.start[1] + hostWall.uz * uClamped + hostWall.nz * localZ
      if (walls.length > 0) {
        const [clampedX, clampedZ] = clampXZ(rawPx, rawPz, 0.15)
        rawPx = clampedX
        rawPz = clampedZ
      }
    } else if (
      walls.length > 0 &&
      (rawPx < bounds.minX - 0.15 ||
        rawPx > bounds.maxX + 0.15 ||
        rawPz < bounds.minZ - 0.15 ||
        rawPz > bounds.maxZ + 0.15)
    ) {
      continue
    }

    const nearWall = hostWall
      ? { wall: hostWall, t: 0.5, point: [rawPx, rawPz] as const, distanceM: 0 }
      : nearestWallToPoint(rawPx, rawPz, walls)
    const room = resolveIndoorRoomForPoint(rawPx, rawPz, indoorRooms, nearWall)
    const rot =
      typeof n.rotation === 'number' && Number.isFinite(n.rotation)
        ? n.rotation
        : Array.isArray(n.rotation) && n.rotation.length >= 2 && Number.isFinite(Number(n.rotation[1]))
          ? Number(n.rotation[1])
          : nearWall && room
            ? yawFacingRoom(nearWall.wall, room.centroid)
            : 0
    const roomName = room?.name ?? (typeof n.roomName === 'string' && n.roomName.trim() ? n.roomName.trim() : 'Main')

    if (role.role === 'ice-maker') {
      const [ix, iz] = rotateLocal2D(rawPx, rawPz, 0, -0.24, rot)
      const [cx, cz] = walls.length > 0 ? clampXZ(ix, iz, 0.08) : [ix, iz]
      newIceMakers.push({
        sourceId: n.id,
        name: role.sku ? `${roomName} Refrigerator Ice Maker [${role.sku}]` : `${roomName} Refrigerator Ice Maker`,
        pos: [cx, 0.45, cz],
        wsfuCold: role.wsfuCold,
      })
      continue
    }

    if (role.role === 'gas-appliance') {
      if (options.includeFuelGas !== false) {
        const [gx, gz] = rotateLocal2D(rawPx, rawPz, 0, -0.22, rot)
        const [cx, cz] = walls.length > 0 ? clampXZ(gx, gz, 0.08) : [gx, gz]
        newGasTargets.push({
          sourceId: n.id,
          name: role.sku ? `${roomName} ${role.label} [${role.sku}]` : `${roomName} ${role.label}`,
          pos: [cx, 0.45, cz],
          btuh: role.btuh,
        })
      }
      continue
    }

    if (role.role === 'dryer') {
      if (options.includeDryerVent !== false && !existingDryerVentSourceIds.has(n.id)) {
        const [dx, dz] = walls.length > 0 ? clampXZ(rawPx, rawPz, 0.08) : [round2(rawPx), round2(rawPz)]
        newDryers.push({
          sourceId: n.id,
          name: role.sku ? `${role.label} [${role.sku}]` : role.label,
          pos: [dx, 0.35, dz],
        })
      }
      if (role.isGas && options.includeFuelGas !== false) {
        const [gx, gz] = rotateLocal2D(rawPx, rawPz, 0, -0.22, rot)
        const [cx, cz] = walls.length > 0 ? clampXZ(gx, gz, 0.08) : [gx, gz]
        newGasTargets.push({
          sourceId: n.id,
          name: role.sku ? `${roomName} Gas Dryer [${role.sku}]` : `${roomName} Gas Dryer`,
          pos: [cx, 0.45, cz],
          btuh: 22000,
        })
      }
      continue
    }

    if (role.role !== 'fixture') continue

    const spec = FIXTURE_SPECS[role.fixtureKind]
    const wsfu = getFixtureWsfu(role.fixtureKind, occupancy)
    const skuTag = role.sku ? ` [${role.sku}]` : ''
    const offsets: ReadonlyArray<{ lx: number; suffix: string }> =
      role.basins === 2
        ? [
            { lx: -Math.min(0.42, Math.max(0.24, role.widthM * 0.25)), suffix: ' (Left Basin)' },
            { lx: Math.min(0.42, Math.max(0.24, role.widthM * 0.25)), suffix: ' (Right Basin)' },
          ]
        : [{ lx: 0, suffix: '' }]

    // Deduplicate double-basin vanities per basin (< 0.22 m) so a single existing basin doesn't mask the second basin.
    const dedupRadiusM = role.basins === 2 ? 0.22 : 0.6
    let addedForNode = false
    for (const off of offsets) {
      const [fx, fz] = off.lx === 0 ? [round2(rawPx), round2(rawPz)] : rotateLocal2D(rawPx, rawPz, off.lx, 0, rot)
      const checkX = role.basins === 2 ? fx : rawPx
      const checkZ = role.basins === 2 ? fz : rawPz
      const basinCovered = [...existingPlumbingFixtures, ...newFixtures].some((ef) => {
        const ePos = ef.position as Vec3 | undefined
        return (
          ef.fixtureKind === role.fixtureKind &&
          isFiniteVec3(ePos) &&
          Math.hypot(Number(ePos[0]) - checkX, Number(ePos[2]) - checkZ) < dedupRadiusM
        )
      })
      if (basinCovered) continue
      newFixtures.push({
        id: nextFixId(),
        name: `${roomName} ${spec.label}${off.suffix}${skuTag}`,
        fixtureKind: role.fixtureKind,
        position: [fx, spec.roughInHeightM, fz],
        rotation: rot,
        roomName,
        wallId: nearWall?.wall.id,
        dfu: getFixtureDfu(role.fixtureKind, codeEdition),
        wsfuCold: wsfu.cold,
        wsfuHot: wsfu.hot,
        wsfuTotal: wsfu.total,
        trapSize: spec.minTrapIn,
        drainSize: spec.minDrainIn,
        ventSize: spec.minVentIn,
        supplySize: spec.supplySizeIn,
        hasVacuumBreaker: role.fixtureKind === 'hose-bibb',
        hasPTrap: spec.needsPTrap,
        electricalDemand: getFixtureElectricalDemand(role.fixtureKind),
        furnishingSourceId: n.id,
        ...(role.sku ? { catalogSku: role.sku } : {}),
        roughInOnly: true,
      })
      addedForNode = true
    }
    if (addedForNode) {
      linkedInThisSync.add(n.id)
    }
  }

  // Connect all newly linked fixtures AND any existing unconnected manual plumbing:fixture nodes
  const allPipeRuns: PlannedPipeRunSpec[] = []
  let connectedFixtures = 0
  const targetsToConnect: Array<
    Pick<
      PlannedFixtureSpec,
      | 'id'
      | 'name'
      | 'fixtureKind'
      | 'position'
      | 'rotation'
      | 'wallId'
      | 'dfu'
      | 'wsfuCold'
      | 'wsfuHot'
      | 'drainSize'
      | 'ventSize'
      | 'supplySize'
    >
  > = [
    ...newFixtures,
    ...existingPlumbingFixtures.map((ef) => {
      const rawKind = typeof ef.fixtureKind === 'string' ? ef.fixtureKind : ''
      const kind: FixtureKind = rawKind in FIXTURE_SPECS ? (rawKind as FixtureKind) : 'lavatory'
      const spec = FIXTURE_SPECS[kind]
      const wsfu = getFixtureWsfu(kind, occupancy)
      const pos = isFiniteVec3(ef.position)
        ? ([Number(ef.position[0]), Number(ef.position[1]), Number(ef.position[2])] as Vec3)
        : ([bounds.cx, spec.roughInHeightM, bounds.cz] as Vec3)
      return {
        id: ef.id,
        name: typeof ef.name === 'string' && ef.name ? ef.name : spec.label,
        fixtureKind: kind,
        position: pos,
        rotation: typeof ef.rotation === 'number' && Number.isFinite(ef.rotation) ? ef.rotation : 0,
        wallId: typeof ef.wallId === 'string' ? ef.wallId : undefined,
        dfu: typeof ef.dfu === 'number' ? ef.dfu : getFixtureDfu(kind, codeEdition),
        wsfuCold: typeof ef.wsfuCold === 'number' ? ef.wsfuCold : wsfu.cold,
        wsfuHot: typeof ef.wsfuHot === 'number' ? ef.wsfuHot : wsfu.hot,
        drainSize: (ef.drainSize as PipeNominalSize | null | undefined) ?? spec.minDrainIn,
        ventSize: (ef.ventSize as PipeNominalSize | null | undefined) ?? spec.minVentIn,
        supplySize: (ef.supplySize as PipeNominalSize | null | undefined) ?? spec.supplySizeIn,
      }
    }),
  ]

  for (const fix of targetsToConnect) {
    const conn = planConnectSingleFixture(nodes, fix, {
      levelId,
      codeEdition,
      occupancy,
      supplyMaterial,
      dwvMaterial,
      foundationType,
      existingPipeIds: usedIds,
      _precompiled: ctx,
    })
    if (conn.pipeRuns.length > 0) {
      connectedFixtures += 1
      for (const r of conn.pipeRuns) {
        usedIds.add(r.id)
        allPipeRuns.push(r)
      }
    }
  }

  // Also route cold-water ice-maker lines, fuel-gas lines, and 4" rigid aluminum dryer vents using the precompiled context
  const replacedPipeIds: string[] = []
  const hasExistingLevelGasPipes = levelPipes.some((p) => p.system === 'fuel-gas')
  if (
    newIceMakers.length > 0 ||
    newDryers.length > 0 ||
    (options.includeFuelGas !== false && (newGasTargets.length > 0 || hasExistingLevelGasPipes))
  ) {
    let auxSeq = 1
    const nextAuxPipeId = () => {
      while (usedIds.has(`plumbpipe_sync_${auxSeq}`)) auxSeq += 1
      const id = `plumbpipe_sync_${auxSeq++}`
      usedIds.add(id)
      return id
    }

    if (coldSupplySource) {
      const [rawColdSrcX, rawColdSrcZ] = rotateLocal2D(
        coldSupplySource.pos[0],
        coldSupplySource.pos[2],
        0.08,
        0,
        coldSupplySource.rot,
      )
      const [coldSrcX, coldSrcZ] = walls.length > 0 ? clampXZ(rawColdSrcX, rawColdSrcZ, 0.08) : [rawColdSrcX, rawColdSrcZ]
      for (const fridge of newIceMakers) {
        const origin: Vec3 =
          coldSupplySource.spine && coldSupplySource.spine.length >= 2
            ? nearestPointOnPipeSpine(coldSupplySource.spine, fridge.pos[0], fridge.pos[2], supplyPlaneY)
            : [coldSrcX, coldSupplySource.pos[1], coldSrcZ]
        const route = routePressurizedPipeRun({
          from: origin,
          to: fridge.pos,
          routingPlaneY: supplyPlaneY,
          nominalSize: '1/2"',
          material: supplyMaterial,
          euclideanInCavity: false,
          obstacles,
          buildingBounds: bounds,
          maxRoofYAt,
          cavityContext,
        })
        allPipeRuns.push({
          id: nextAuxPipeId(),
          name: `1/2" Cold Ice-Maker Line (${fridge.name})`,
          system: 'cold-water',
          material: supplyMaterial,
          nominalSize: '1/2"',
          path: route.path,
          slopeInPerFt: 0,
          dfuLoad: 0,
          wsfuLoad: fridge.wsfuCold,
          gasBtuh: 0,
          sourceNodeId: coldSupplySource.id,
          targetNodeId: fridge.sourceId,
          hasCleanout: false,
          hasSedimentTrap: false,
          hasShutoffWithin6Ft: true,
          isHorizontalSanTee: false,
          isMainVentStack: false,
        })
        linkedInThisSync.add(fridge.sourceId)
        connectedFixtures += 1
      }
    }

    const gasMeter =
      options.includeFuelGas !== false
        ? Object.values(nodes).find(
            (n) =>
              n.type === 'plumbing:equipment' &&
              n.equipmentKind === 'gas-meter' &&
              belongsToLevel(nodes, n, levelId) &&
              isFiniteVec3(n.position),
          )
        : undefined
    if (gasMeter && isFiniteVec3(gasMeter.position)) {
      const gPos: Vec3 = [Number(gasMeter.position[0]), Number(gasMeter.position[1]), Number(gasMeter.position[2])]
      const measurePathLengthFt = (path: ReadonlyArray<unknown>): number => {
        let mLen = 0
        for (let i = 1; i < path.length; i++) {
          const a = path[i - 1]
          const b = path[i]
          if (isFiniteVec3(a) && isFiniteVec3(b)) {
            mLen += Math.hypot(Number(b[0]) - Number(a[0]), Number(b[1]) - Number(a[1]), Number(b[2]) - Number(a[2]))
          }
        }
        return mLen * METERS_TO_FEET
      }

      const existingGasEntries = levelPipes
        .filter((p) => p.system === 'fuel-gas' && Array.isArray(p.path))
        .flatMap((p) => {
          const pts = (p.path as unknown[])
            .filter(isFiniteVec3)
            .map((pt) => [Number(pt[0]), Number(pt[1]), Number(pt[2])] as Vec3)
          if (pts.length < 2) return []
          const rawMat: PipeMaterial =
            p.material === 'csst' || p.material === 'copper-l' || p.material === 'black-iron'
              ? p.material
              : 'black-iron'
          const sizingMaterial: 'black-iron' | 'csst' = rawMat === 'csst' ? 'csst' : 'black-iron'
          const origSize: PipeNominalSize =
            typeof p.nominalSize === 'string' && p.nominalSize in PIPE_NOMINAL_INCHES
              ? (p.nominalSize as PipeNominalSize)
              : '1/2"'
          const btuh = typeof p.gasBtuh === 'number' && Number.isFinite(p.gasBtuh) ? p.gasBtuh : 0
          return [
            {
              pipe: p,
              id: p.id,
              currentSize: origSize,
              material: rawMat,
              sizingMaterial,
              btuh,
              currentPath: pts,
              lengthFt: measurePathLengthFt(pts),
              sourceNodeId: typeof p.sourceNodeId === 'string' && p.sourceNodeId ? p.sourceNodeId : undefined,
              targetNodeId: typeof p.targetNodeId === 'string' && p.targetNodeId ? p.targetNodeId : undefined,
              upsized: false,
            },
          ]
        })

      // Include any cross-level fuel-gas pipes in the graph so multi-hop developed length matches `auditScenePlumbing` 1:1
      const levelGasIdSet = new Set(existingGasEntries.map((e) => e.id))
      const crossLevelGasSegments: FuelGasGraphSegment[] = Object.values(nodes)
        .filter(
          (n) =>
            n.type === 'plumbing:pipe-run' &&
            n.system === 'fuel-gas' &&
            !levelGasIdSet.has(n.id) &&
            Array.isArray(n.path),
        )
        .map((n) => ({
          id: n.id,
          lengthFt: measurePathLengthFt(n.path as unknown[]),
          ...(typeof n.sourceNodeId === 'string' && n.sourceNodeId ? { sourceNodeId: n.sourceNodeId } : {}),
          ...(typeof n.targetNodeId === 'string' && n.targetNodeId ? { targetNodeId: n.targetNodeId } : {}),
        }))

      const prelimSyncGas = newGasTargets.map((target, idx) => {
        const prelim = sizeFuelGasPipe({
          totalBtuh: target.btuh,
          longestRunFt: IPC_RULE_THRESHOLDS.fuelGasMinSizingLengthPlacementFt,
          material: 'black-iron',
        })
        const gasRoute = routePressurizedPipeRun({
          from: gPos,
          to: target.pos,
          routingPlaneY: supplyPlaneY - 0.06,
          nominalSize: prelim.recommendedSize,
          material: 'black-iron',
          euclideanInCavity: false,
          obstacles,
          buildingBounds: bounds,
          maxRoofYAt,
          cavityContext,
        })
        return {
          segId: `__sync_gas_new_${idx}`,
          target,
          currentSize: prelim.recommendedSize,
          gasRoute,
          lengthFt: Math.max(gasRoute.lengthFt, measurePathLengthFt(gasRoute.path)),
        }
      })

      const METER_PROBE_ID = '__sync_gas_meter_probe__'
      for (let pass = 0; pass < 4; pass++) {
        const graphSegments: FuelGasGraphSegment[] = [
          ...crossLevelGasSegments,
          ...existingGasEntries.map((e) => ({
            id: e.id,
            lengthFt: e.lengthFt,
            ...(e.sourceNodeId ? { sourceNodeId: e.sourceNodeId } : {}),
            ...(e.targetNodeId ? { targetNodeId: e.targetNodeId } : {}),
          })),
          ...prelimSyncGas.map((s) => ({
            id: s.segId,
            lengthFt: s.lengthFt,
            sourceNodeId: gasMeter.id,
            targetNodeId: s.target.sourceId,
          })),
          { id: METER_PROBE_ID, lengthFt: 0, sourceNodeId: gasMeter.id },
        ]
        const dev = computeFuelGasDevelopedLengths(graphSegments)
        const meterComponentIds = collectConnectedFuelGasRunIds(graphSegments, METER_PROBE_ID)
        const meterDevelopedFt = dev.byRunId.get(METER_PROBE_ID) ?? 0
        const syncLongestGasFt = Math.max(
          IPC_RULE_THRESHOLDS.fuelGasMinSizingLengthPlacementFt,
          IPC_RULE_THRESHOLDS.fuelGasMinSizingLengthAuditFt,
          meterDevelopedFt,
        )

        let changedInPass = false
        for (const entry of prelimSyncGas) {
          const sized = sizeFuelGasPipe({
            totalBtuh: entry.target.btuh,
            longestRunFt: syncLongestGasFt,
            material: 'black-iron',
          })
          if (sized.recommendedSize !== entry.currentSize) {
            entry.currentSize = sized.recommendedSize
            entry.gasRoute = routePressurizedPipeRun({
              from: gPos,
              to: entry.target.pos,
              routingPlaneY: supplyPlaneY - 0.06,
              nominalSize: sized.recommendedSize,
              material: 'black-iron',
              euclideanInCavity: false,
              obstacles,
              buildingBounds: bounds,
              maxRoofYAt,
              cavityContext,
            })
            entry.lengthFt = Math.max(entry.gasRoute.lengthFt, measurePathLengthFt(entry.gasRoute.path))
            changedInPass = true
          }
        }

        for (const existing of existingGasEntries) {
          if (!meterComponentIds.has(existing.id) || existing.btuh <= 0) continue
          const sized = sizeFuelGasPipe({
            totalBtuh: existing.btuh,
            longestRunFt: syncLongestGasFt,
            material: existing.sizingMaterial,
          })
          if (comparePipeSizes(existing.currentSize, sized.recommendedSize) < 0) {
            existing.currentSize = sized.recommendedSize
            existing.upsized = true
            const newRadiusM = getPipeOuterDiameterM(sized.recommendedSize, existing.material) / 2
            if (detectPlumbingClashes(existing.currentPath, obstacles, newRadiusM).length > 0) {
              const rerouted = routePressurizedPipeRun({
                from: existing.currentPath[0]!,
                to: existing.currentPath[existing.currentPath.length - 1]!,
                routingPlaneY: existing.currentPath[0]![1] ?? supplyPlaneY - 0.06,
                nominalSize: sized.recommendedSize,
                material: existing.material,
                euclideanInCavity: false,
                obstacles,
                buildingBounds: bounds,
                maxRoofYAt,
                cavityContext,
              })
              existing.currentPath = rerouted.path
              existing.lengthFt = Math.max(rerouted.lengthFt, measurePathLengthFt(rerouted.path))
            }
            changedInPass = true
          }
        }

        if (!changedInPass) break
      }

      const remappedPipeIds = new Map<string, string>()
      for (const existing of existingGasEntries) {
        if (existing.upsized) {
          remappedPipeIds.set(existing.id, nextAuxPipeId())
        }
      }
      let expandedRemap = true
      while (expandedRemap) {
        expandedRemap = false
        for (const existing of existingGasEntries) {
          if (remappedPipeIds.has(existing.id)) continue
          if (
            (existing.sourceNodeId && remappedPipeIds.has(existing.sourceNodeId)) ||
            (existing.targetNodeId && remappedPipeIds.has(existing.targetNodeId))
          ) {
            remappedPipeIds.set(existing.id, nextAuxPipeId())
            expandedRemap = true
          }
        }
      }

      for (const existing of existingGasEntries) {
        const replacementId = remappedPipeIds.get(existing.id)
        if (!replacementId) continue
        replacedPipeIds.push(existing.id)
        const nextSourceId = existing.sourceNodeId
          ? (remappedPipeIds.get(existing.sourceNodeId) ?? existing.sourceNodeId)
          : undefined
        const nextTargetId = existing.targetNodeId
          ? (remappedPipeIds.get(existing.targetNodeId) ?? existing.targetNodeId)
          : undefined
        const rawWallId = typeof existing.pipe.wallId === 'string' ? existing.pipe.wallId : undefined
        const hostWall = rawWallId ? wallById.get(rawWallId) : undefined
        let safeWallId: string | undefined
        if (hostWall) {
          const wallRule = ctx.bones.wallRules.get(hostWall.id)
          const effThickM = resolveEffectiveWallThicknessM(hostWall.thicknessM, ctx.bones, wallRule)
          const fit = checkWetWallPipeFit({
            wallThicknessM: effThickM,
            pipeSize: existing.currentSize,
            material: existing.material,
            isLoadBearing: wallRule?.isLoadBearing ?? false,
          })
          const declFit = evaluatePlacementCandidate(
            [ctx.wetWallFitRule],
            {
              id: replacementId,
              kind: 'plumbing:pipe-run',
              system: 'fuel-gas',
              pos: existing.currentPath[0] ?? [0, 0, 0],
              nominalSizeIn: PIPE_NOMINAL_INCHES[existing.currentSize] ?? 0.5,
              wallThicknessM: effThickM,
            },
            'placement',
          )
          if (fit.fits && declFit.legal) {
            safeWallId = hostWall.id
          }
        }
        const rawName =
          typeof existing.pipe.name === 'string' && existing.pipe.name.trim()
            ? existing.pipe.name.trim()
            : `Fuel Gas Line (${Math.round(existing.btuh / 1000)} kBTU/hr, IFGC 402.4)`
        const updatedName = existing.upsized
          ? /^\d+(?:-\d+\/\d+|\/\d+)?"\s+/.test(rawName)
            ? rawName.replace(/^\d+(?:-\d+\/\d+|\/\d+)?"/, existing.currentSize)
            : `${existing.currentSize} ${rawName}`
          : rawName
        allPipeRuns.push({
          id: replacementId,
          name: updatedName,
          system: 'fuel-gas',
          material: existing.material,
          nominalSize: existing.currentSize,
          path: existing.currentPath,
          slopeInPerFt: typeof existing.pipe.slopeInPerFt === 'number' ? existing.pipe.slopeInPerFt : 0,
          dfuLoad: 0,
          wsfuLoad: 0,
          gasBtuh: existing.btuh,
          ...(nextSourceId !== undefined ? { sourceNodeId: nextSourceId } : {}),
          ...(nextTargetId !== undefined ? { targetNodeId: nextTargetId } : {}),
          hasCleanout: Boolean(existing.pipe.hasCleanout),
          hasSedimentTrap: typeof existing.pipe.hasSedimentTrap === 'boolean' ? existing.pipe.hasSedimentTrap : true,
          hasShutoffWithin6Ft:
            typeof existing.pipe.hasShutoffWithin6Ft === 'boolean' ? existing.pipe.hasShutoffWithin6Ft : true,
          isHorizontalSanTee: Boolean(existing.pipe.isHorizontalSanTee),
          isMainVentStack: false,
          ...(safeWallId !== undefined ? { wallId: safeWallId } : {}),
        })
      }

      for (const entry of prelimSyncGas) {
        const { target, currentSize, gasRoute } = entry
        allPipeRuns.push({
          id: nextAuxPipeId(),
          name: `${currentSize} Fuel Gas Line (${target.name}, ${Math.round(target.btuh / 1000)} kBTU/hr, IFGC 402.4)`,
          system: 'fuel-gas',
          material: 'black-iron',
          nominalSize: currentSize,
          path: gasRoute.path,
          slopeInPerFt: 0,
          dfuLoad: 0,
          wsfuLoad: 0,
          gasBtuh: target.btuh,
          sourceNodeId: gasMeter.id,
          targetNodeId: target.sourceId,
          hasCleanout: false,
          hasSedimentTrap: true,
          hasShutoffWithin6Ft: true,
          isHorizontalSanTee: false,
          isMainVentStack: false,
        })
        linkedInThisSync.add(target.sourceId)
        connectedFixtures += 1
      }
    }

    if (newDryers.length > 0) {
      const dryerMaterial: PipeMaterial =
        (IPC_RULE_THRESHOLDS.dryerVentRequiredMaterials[0] as PipeMaterial | undefined) ?? 'rigid-aluminum'
      for (const dryer of newDryers) {
        const dryerOrigin: Vec3 = [dryer.pos[0], 0.35, dryer.pos[2]]
        const exitCandidates: Array<{ distM: number; exitPt: Vec3 }> = (
          [
            { distM: Math.abs(dryerOrigin[0] - bounds.minX), exitPt: [round2(bounds.minX - 0.08), 0.35, dryerOrigin[2]] as Vec3 },
            { distM: Math.abs(bounds.maxX - dryerOrigin[0]), exitPt: [round2(bounds.maxX + 0.08), 0.35, dryerOrigin[2]] as Vec3 },
            { distM: Math.abs(bounds.maxZ - dryerOrigin[2]), exitPt: [dryerOrigin[0], 0.35, round2(bounds.maxZ + 0.08)] as Vec3 },
            { distM: Math.abs(dryerOrigin[2] - bounds.minZ), exitPt: [dryerOrigin[0], 0.35, round2(bounds.minZ - 0.08)] as Vec3 },
          ] satisfies Array<{ distM: number; exitPt: Vec3 }>
        ).sort((a, b) => a.distM - b.distM)

        let bestDryerRoute: {
          path: Vec3[]
          clashes: number
          legal: boolean
          effectiveLengthFt: number
        } | null = null

        for (const cand of exitCandidates) {
          const route = routePressurizedPipeRun({
            from: dryerOrigin,
            to: cand.exitPt,
            routingPlaneY: 0.35,
            nominalSize: '4"',
            material: dryerMaterial,
            euclideanInCavity: false,
            obstacles,
            buildingBounds: bounds,
            maxRoofYAt,
            cavityContext,
            allowedBands: ['under-sill', 'mid-wall', 'overhead-plenum'],
          })
          const { elbows90, elbows45 } = countPathElbows(route.path)
          const check = checkDryerVentRun({ lengthFt: route.lengthFt, elbows90, elbows45 })
          const declEval = evaluatePlacementCandidate(
            [dryerVentRule, dryerVentMaterialRule],
            {
              id: dryer.sourceId,
              kind: 'plumbing:pipe-run',
              system: 'dryer-vent',
              material: dryerMaterial,
              pos: cand.exitPt,
              effectiveLengthFt: check.effectiveLengthFt,
            },
            'placement',
          )
          const scored = {
            path: route.path,
            clashes: route.clashes.length,
            legal: declEval.legal,
            effectiveLengthFt: check.effectiveLengthFt,
          }
          if (
            !bestDryerRoute ||
            (scored.legal && !bestDryerRoute.legal) ||
            (scored.legal === bestDryerRoute.legal && scored.clashes < bestDryerRoute.clashes) ||
            (scored.legal === bestDryerRoute.legal &&
              scored.clashes === bestDryerRoute.clashes &&
              scored.effectiveLengthFt < bestDryerRoute.effectiveLengthFt)
          ) {
            bestDryerRoute = scored
          }
          if (scored.legal && scored.clashes === 0 && cand.distM === exitCandidates[0]!.distM) {
            break
          }
        }

        if (bestDryerRoute) {
          allPipeRuns.push({
            id: nextAuxPipeId(),
            name: `4" Rigid Aluminum Dryer Vent (${dryer.name}, IRC M1502.4)`,
            system: 'dryer-vent',
            material: dryerMaterial,
            nominalSize: '4"',
            path: bestDryerRoute.path,
            slopeInPerFt: 0,
            dfuLoad: 0,
            wsfuLoad: 0,
            gasBtuh: 0,
            sourceNodeId: dryer.sourceId,
            hasCleanout: false,
            hasSedimentTrap: false,
            hasShutoffWithin6Ft: false,
            isHorizontalSanTee: false,
            isMainVentStack: false,
          })
          linkedInThisSync.add(dryer.sourceId)
          connectedFixtures += 1
        }
      }
    }
  }

  // Silence unused variable lint if levelPipes isn't directly read after ctx destructuring
  void levelPipes

  const newlyLinkedFurnishings = linkedInThisSync.size
  return {
    fellBackToFullAutoPopulate: false,
    fixtures: newFixtures,
    pipeRuns: allPipeRuns,
    replacedPipeIds,
    newlyLinkedFurnishings,
    connectedFixtures,
    summary:
      newFixtures.length === 0 && allPipeRuns.length === 0
        ? 'All placed furnishings and plumbing fixtures on this level are already connected.'
        : `Synced ${newlyLinkedFurnishings} real-world fixture(s) (${newFixtures.length} rough-in(s)) and routed ${allPipeRuns.length} supply/DWV/vent/gas pipe run(s) across ${connectedFixtures} fixture(s)${replacedPipeIds.length > 0 ? ` (upsized ${replacedPipeIds.length} existing gas run(s) for IFGC 402.4 longest length)` : ''}.`,
  }
}
