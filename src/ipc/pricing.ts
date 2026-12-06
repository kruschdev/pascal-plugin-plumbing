/**
 * Pure Priced Plumbing BOM Takeoff & CSV Export (`src/ipc/pricing.ts`).
 * Framework-free: zero React, Three.js, or `@pascal-app/*` imports.
 */

import {
  type BomCostScope,
  type PascalBomFragment,
  createBomLine,
  slugifyBomSku,
  applyCallerInjectedPartsToFragment,
  type CallerInjectedPart,
} from '@kruschdev/pascal-mep-kernel/bom'
import type { SceneNodeLike } from './framing-interop'
import { type PlumbingSchedule, buildPlumbingSchedule } from './schedule'
import {
  type CodeEdition,
  type EquipmentKind,
  FIXTURE_SPECS,
  type FixtureKind,
  type ManifoldKind,
  type OccupancyType,
  type PipeMaterial,
  type PipeNominalSize,
  csvEscape,
  round2,
} from './tables'

export type PlumbingPricingOptions = {
  laborRateUsd?: number
  materialMarkupPct?: number
  salesTaxPct?: number
  codeEdition?: CodeEdition
  occupancy?: OccupancyType
  supplyMaterial?: 'pex-a' | 'pex-b' | 'copper-l' | 'copper-m' | 'cpvc'
  /** Optional precomputed schedule to avoid redundant scene scans. */
  schedule?: PlumbingSchedule
}

export type PlumbingBomLine = {
  category: 'Equipment' | 'Manifolds' | 'Fixtures' | 'Pipe & Tubing' | 'Fittings & Accessories'
  item: string
  unit: string
  quantity: number
  unitMaterialUsd: number
  materialUsd: number
  laborHours: number
  laborUsd: number
  totalUsd: number
  nodeIds?: string[]
}

export type PlumbingBomResult = {
  lines: PlumbingBomLine[]
  subtotalMaterialUsd: number
  markupUsd: number
  taxUsd: number
  subtotalLaborUsd: number
  totalLaborHours: number
  grandTotalUsd: number
}

const EQUIPMENT_PRICES: Readonly<Record<EquipmentKind, { mat: number; hrs: number; label: string }>> = {
  'water-heater-tank-gas': { mat: 980, hrs: 5.0, label: 'Gas Tank Water Heater (50/75 gal)' },
  'water-heater-tank-electric': { mat: 780, hrs: 4.0, label: 'Electric Tank Water Heater (50/75 gal)' },
  'water-heater-tankless-gas': { mat: 1650, hrs: 7.5, label: 'Tankless Condensing Gas Water Heater' },
  'water-heater-hpwh': { mat: 1890, hrs: 5.5, label: 'Hybrid Heat Pump Water Heater' },
  'expansion-tank': { mat: 68, hrs: 0.75, label: 'Thermal Expansion Tank (IPC 607.3)' },
  'main-shutoff-prv': { mat: 215, hrs: 2.0, label: 'Main Shutoff + PRV + Check Valve Assembly' },
  'water-softener': { mat: 890, hrs: 3.5, label: 'Whole-House Water Softener + Brine Tank' },
  'sump-pump': { mat: 460, hrs: 4.0, label: 'Cast-Iron Sump Pump + Basin + Check Valve' },
  'sewage-ejector': { mat: 840, hrs: 5.5, label: 'Sewage Ejector Pump + Sealed Basin' },
  'recirc-pump': { mat: 295, hrs: 2.0, label: 'Hot Water Recirculation Pump + Aquastat' },
  'gas-meter': { mat: 320, hrs: 2.5, label: 'Gas Service Meter Bar & Regulator Assembly' },
  'backwater-valve': { mat: 195, hrs: 2.0, label: 'Mainline Backwater Valve (IPC 714)' },
  'catch-basin': { mat: 685, hrs: 5.5, label: 'Precast Concrete Catch Basin (24"x24") w/ Ductile Iron Grate' },
  'drop-inlet': { mat: 365, hrs: 3.5, label: 'Yard / Curb Drop Inlet (18"x18") w/ Cast-Iron Grate' },
  drywell: { mat: 1450, hrs: 9.0, label: 'Perforated Concrete Drywell (48" Dia x 6 ft) + Gravel Envelope' },
  'infiltration-chamber': { mat: 1280, hrs: 7.5, label: 'Subsurface Arch Infiltration Chamber Module (SC-740) + Crushed Stone' },
}

const MANIFOLD_PRICES: Readonly<Record<ManifoldKind, { mat: number; hrs: number; label: string }>> = {
  'pex-homerun': { mat: 345, hrs: 3.5, label: 'PEX Home-Run Manifold w/ Ball Valves' },
  'copper-header': { mat: 265, hrs: 3.0, label: 'Type L Copper Distribution Header' },
  'gas-csst': { mat: 185, hrs: 2.0, label: 'CSST Fuel Gas Distribution Manifold' },
}

const FIXTURE_ROUGH_PRICES: Readonly<Record<FixtureKind, { mat: number; hrs: number }>> = {
  'water-closet': { mat: 290, hrs: 2.5 },
  lavatory: { mat: 240, hrs: 2.0 },
  'kitchen-sink': { mat: 380, hrs: 2.5 },
  bathtub: { mat: 520, hrs: 4.0 },
  shower: { mat: 640, hrs: 4.5 },
  'tub-shower-combo': { mat: 680, hrs: 5.0 },
  dishwasher: { mat: 65, hrs: 1.0 },
  'clothes-washer': { mat: 95, hrs: 1.5 },
  'laundry-sink': { mat: 210, hrs: 2.0 },
  'bar-sink': { mat: 190, hrs: 1.8 },
  'floor-drain': { mat: 85, hrs: 1.5 },
  'hose-bibb': { mat: 58, hrs: 1.0 },
  bidet: { mat: 310, hrs: 2.0 },
  'garbage-disposal': { mat: 185, hrs: 1.2 },
  urinal: { mat: 420, hrs: 3.0 },
  'mop-sink': { mat: 360, hrs: 2.8 },
  'drinking-fountain': { mat: 680, hrs: 3.0 },
  'grease-interceptor': { mat: 1150, hrs: 6.0 },
}

const PEX_ROLL_PRICE_BY_SIZE: Readonly<Partial<Record<PipeNominalSize, number>>> = {
  '3/8"': 52,
  '1/2"': 62,
  '3/4"': 95,
  '1"': 145,
  '1-1/4"': 215,
  '1-1/2"': 295,
  '2"': 440,
  '2-1/2"': 620,
  '3"': 840,
  '4"': 1250,
  '6"': 2100,
}

const COPPER_STICK_PRICE_BY_SIZE: Readonly<Partial<Record<PipeNominalSize, number>>> = {
  '3/8"': 42,
  '1/2"': 54,
  '3/4"': 86,
  '1"': 128,
  '1-1/4"': 176,
  '1-1/2"': 235,
  '2"': 345,
  '2-1/2"': 490,
  '3"': 660,
  '4"': 1020,
  '6"': 1850,
}

const DWV_PLASTIC_STICK_PRICE_BY_SIZE: Readonly<Partial<Record<PipeNominalSize, number>>> = {
  '3/8"': 8,
  '1/2"': 9,
  '3/4"': 10,
  '1"': 11,
  '1-1/4"': 11.5,
  '1-1/2"': 12,
  '2"': 16,
  '2-1/2"': 22,
  '3"': 28,
  '4"': 42,
  '6"': 86,
  '8"': 145,
  '10"': 225,
  '12"': 320,
  '15"': 460,
  '18"': 640,
  '24"': 980,
}

const CAST_IRON_STICK_PRICE_BY_SIZE: Readonly<Partial<Record<PipeNominalSize, number>>> = {
  '3/8"': 48,
  '1/2"': 52,
  '3/4"': 56,
  '1"': 60,
  '1-1/4"': 64,
  '1-1/2"': 68,
  '2"': 74,
  '2-1/2"': 84,
  '3"': 92,
  '4"': 125,
  '6"': 215,
  '8"': 340,
  '10"': 495,
  '12"': 680,
  '15"': 920,
  '18"': 1280,
  '24"': 1950,
}

const BLACK_IRON_STICK_PRICE_BY_SIZE: Readonly<Partial<Record<PipeNominalSize, number>>> = {
  '3/8"': 28,
  '1/2"': 36,
  '3/4"': 48,
  '1"': 68,
  '1-1/4"': 94,
  '1-1/2"': 118,
  '2"': 162,
  '2-1/2"': 225,
  '3"': 295,
  '4"': 420,
  '6"': 720,
}

const CSST_ROLL_PRICE_BY_SIZE: Readonly<Partial<Record<PipeNominalSize, number>>> = {
  '3/8"': 135,
  '1/2"': 165,
  '3/4"': 225,
  '1"': 310,
  '1-1/4"': 420,
  '1-1/2"': 540,
  '2"': 720,
  '2-1/2"': 920,
  '3"': 1150,
  '4"': 1550,
  '6"': 2400,
}

const CPVC_STICK_PRICE_BY_SIZE: Readonly<Partial<Record<PipeNominalSize, number>>> = {
  '3/8"': 12,
  '1/2"': 14,
  '3/4"': 20,
  '1"': 30,
  '1-1/4"': 42,
  '1-1/2"': 56,
  '2"': 78,
  '2-1/2"': 115,
  '3"': 155,
  '4"': 225,
  '6"': 390,
}

const HDPE_STORM_STICK_PRICE_BY_SIZE: Readonly<Partial<Record<PipeNominalSize, number>>> = {
  '4"': 34,
  '6"': 56,
  '8"': 88,
  '10"': 132,
  '12"': 185,
  '15"': 260,
  '18"': 365,
  '24"': 560,
}

const PVC_SDR35_STICK_PRICE_BY_SIZE: Readonly<Partial<Record<PipeNominalSize, number>>> = {
  '4"': 28,
  '6"': 48,
  '8"': 82,
  '10"': 128,
  '12"': 188,
  '15"': 295,
  '18"': 425,
  '24"': 680,
}

const RCP_CONCRETE_STICK_PRICE_BY_SIZE: Readonly<Partial<Record<PipeNominalSize, number>>> = {
  '4"': 65,
  '6"': 88,
  '8"': 115,
  '10"': 145,
  '12"': 185,
  '15"': 245,
  '18"': 320,
  '24"': 485,
}

function pipeUnitPricing(material: PipeMaterial, size: PipeNominalSize): {
  unit: string
  unitFt: number
  matPerUnit: number
  hrsPer100Ft: number
} {
  if (material === 'hdpe-storm') {
    const mat = HDPE_STORM_STICK_PRICE_BY_SIZE[size] ?? 185
    return { unit: '20 ft stick', unitFt: 20, matPerUnit: mat, hrsPer100Ft: 6.5 }
  }
  if (material === 'pvc-sdr35') {
    const mat = PVC_SDR35_STICK_PRICE_BY_SIZE[size] ?? 82
    return { unit: '14 ft stick', unitFt: 14, matPerUnit: mat, hrsPer100Ft: 6.0 }
  }
  if (material === 'rcp-concrete') {
    const mat = RCP_CONCRETE_STICK_PRICE_BY_SIZE[size] ?? 185
    return { unit: '8 ft joint', unitFt: 8, matPerUnit: mat, hrsPer100Ft: 12.0 }
  }
  if (material === 'pex-a' || material === 'pex-b') {
    const mat = PEX_ROLL_PRICE_BY_SIZE[size] ?? 95
    return { unit: '100 ft roll', unitFt: 100, matPerUnit: mat, hrsPer100Ft: 3.2 }
  }
  if (material === 'copper-l' || material === 'copper-m') {
    const mat = COPPER_STICK_PRICE_BY_SIZE[size] ?? 86
    return { unit: '20 ft stick', unitFt: 20, matPerUnit: mat, hrsPer100Ft: 7.5 }
  }
  if (material === 'pvc-dwv' || material === 'abs-dwv') {
    const mat = DWV_PLASTIC_STICK_PRICE_BY_SIZE[size] ?? 28
    return { unit: '10 ft stick', unitFt: 10, matPerUnit: mat, hrsPer100Ft: 5.5 }
  }
  if (material === 'cast-iron') {
    const mat = CAST_IRON_STICK_PRICE_BY_SIZE[size] ?? 92
    return { unit: '10 ft stick', unitFt: 10, matPerUnit: mat, hrsPer100Ft: 9.0 }
  }
  if (material === 'black-iron' || material === 'csst') {
    const mat =
      material === 'csst'
        ? (CSST_ROLL_PRICE_BY_SIZE[size] ?? 225)
        : (BLACK_IRON_STICK_PRICE_BY_SIZE[size] ?? 48)
    const unitFt = material === 'csst' ? 50 : 10
    return { unit: `${unitFt} ft`, unitFt, matPerUnit: mat, hrsPer100Ft: material === 'csst' ? 4.0 : 8.5 }
  }
  if (material === 'cpvc') {
    const mat = CPVC_STICK_PRICE_BY_SIZE[size] ?? 24
    return { unit: '10 ft stick', unitFt: 10, matPerUnit: mat, hrsPer100Ft: 4.5 }
  }
  const rigidMat = size === '6"' ? 42 : size === '4"' ? 28 : 22
  return { unit: '10 ft stick', unitFt: 10, matPerUnit: rigidMat, hrsPer100Ft: 4.5 }
}

/**
 * Generate a complete priced plumbing BOM takeoff for the scene.
 */
export function buildPlumbingBom(
  nodes: Readonly<Record<string, SceneNodeLike>>,
  options: PlumbingPricingOptions = {},
): PlumbingBomResult {
  const {
    laborRateUsd: rawLaborRateUsd = 115,
    materialMarkupPct: rawMaterialMarkupPct = 0,
    salesTaxPct: rawSalesTaxPct = 0,
    codeEdition = 'IPC-2021',
    occupancy = 'residential',
    supplyMaterial,
  } = options
  const laborRateUsd = Number.isFinite(rawLaborRateUsd) ? Math.max(0, rawLaborRateUsd) : 115
  const materialMarkupPct = Number.isFinite(rawMaterialMarkupPct) ? Math.max(0, rawMaterialMarkupPct) : 0
  const salesTaxPct = Number.isFinite(rawSalesTaxPct) ? Math.max(0, rawSalesTaxPct) : 0
  const schedule =
    options.schedule ??
    buildPlumbingSchedule(nodes, {
      codeEdition,
      occupancy,
      ...(supplyMaterial ? { supplyMaterial } : {}),
    })
  const allEntries = Object.entries(nodes)
  const lines: PlumbingBomLine[] = []

  const normalizeNodeIds = (ids: Iterable<string | undefined>): string[] => {
    const seen = new Set<string>()
    const out: string[] = []
    for (const raw of ids) {
      if (typeof raw !== 'string' || raw.length === 0 || seen.has(raw)) continue
      seen.add(raw)
      out.push(raw)
    }
    return out
  }

  const resolveEntryNodeId = (key: string, node: SceneNodeLike): string =>
    typeof node.id === 'string' && node.id.length > 0 ? node.id : key

  const addLine = (
    category: PlumbingBomLine['category'],
    item: string,
    unit: string,
    quantity: number,
    unitMaterialUsd: number,
    laborHours: number,
    rawNodeIds?: Iterable<string | undefined>,
  ) => {
    if (quantity <= 0) return
    const mat = round2(quantity * unitMaterialUsd)
    const hrs = round2(laborHours)
    const lab = round2(hrs * laborRateUsd)
    const dedupedIds = rawNodeIds ? normalizeNodeIds(rawNodeIds) : []
    lines.push({
      category,
      item,
      unit,
      quantity,
      unitMaterialUsd: round2(unitMaterialUsd),
      materialUsd: mat,
      laborHours: hrs,
      laborUsd: lab,
      totalUsd: round2(mat + lab),
      ...(dedupedIds.length > 0 ? { nodeIds: dedupedIds } : {}),
    })
  }

  // 1. Equipment (separate roughInOnly SKU-linked units so real-world water heater SKUs aren't double-billed)
  const eqFullCounts = new Map<EquipmentKind, number>()
  const eqRoughOnlyCounts = new Map<EquipmentKind, number>()
  const eqFullNodeIds = new Map<EquipmentKind, string[]>()
  const eqRoughOnlyNodeIds = new Map<EquipmentKind, string[]>()
  for (const [key, n] of allEntries) {
    if (n.type !== 'plumbing:equipment') continue
    const nid = resolveEntryNodeId(key, n)
    const k = (n.equipmentKind as EquipmentKind) || 'water-heater-tank-electric'
    if (n.roughInOnly === true) {
      eqRoughOnlyCounts.set(k, (eqRoughOnlyCounts.get(k) ?? 0) + 1)
      const list = eqRoughOnlyNodeIds.get(k) ?? []
      list.push(nid)
      eqRoughOnlyNodeIds.set(k, list)
    } else {
      eqFullCounts.set(k, (eqFullCounts.get(k) ?? 0) + 1)
      const list = eqFullNodeIds.get(k) ?? []
      list.push(nid)
      eqFullNodeIds.set(k, list)
    }
  }
  for (const [k, qty] of eqFullCounts) {
    const p = EQUIPMENT_PRICES[k] ?? { mat: 350, hrs: 2.5, label: k }
    addLine('Equipment', p.label, 'ea', qty, p.mat, qty * p.hrs, eqFullNodeIds.get(k))
  }
  for (const [k, qty] of eqRoughOnlyCounts) {
    const p = EQUIPMENT_PRICES[k] ?? { mat: 350, hrs: 2.5, label: k }
    addLine('Equipment', `${p.label} (rough-in connection, SKU linked)`, 'ea', qty, round2(p.mat * 0.25), round2(qty * p.hrs * 0.55), eqRoughOnlyNodeIds.get(k))
  }

  // 2. Manifolds (separate roughInOnly SKU-linked manifolds so catalog SKUs aren't double-billed)
  const manFullCounts = new Map<ManifoldKind, number>()
  const manRoughOnlyCounts = new Map<ManifoldKind, number>()
  const manFullNodeIds = new Map<ManifoldKind, string[]>()
  const manRoughOnlyNodeIds = new Map<ManifoldKind, string[]>()
  for (const [key, n] of allEntries) {
    if (n.type !== 'plumbing:manifold') continue
    const nid = resolveEntryNodeId(key, n)
    const k = (n.manifoldKind as ManifoldKind) || 'pex-homerun'
    if (n.roughInOnly === true) {
      manRoughOnlyCounts.set(k, (manRoughOnlyCounts.get(k) ?? 0) + 1)
      const list = manRoughOnlyNodeIds.get(k) ?? []
      list.push(nid)
      manRoughOnlyNodeIds.set(k, list)
    } else {
      manFullCounts.set(k, (manFullCounts.get(k) ?? 0) + 1)
      const list = manFullNodeIds.get(k) ?? []
      list.push(nid)
      manFullNodeIds.set(k, list)
    }
  }
  for (const [k, qty] of manFullCounts) {
    const p = MANIFOLD_PRICES[k] ?? { mat: 295, hrs: 3.0, label: k }
    addLine('Manifolds', p.label, 'ea', qty, p.mat, qty * p.hrs, manFullNodeIds.get(k))
  }
  for (const [k, qty] of manRoughOnlyCounts) {
    const p = MANIFOLD_PRICES[k] ?? { mat: 295, hrs: 3.0, label: k }
    addLine('Manifolds', `${p.label} (rough-in connection, SKU linked)`, 'ea', qty, round2(p.mat * 0.35), round2(qty * p.hrs * 0.55), manRoughOnlyNodeIds.get(k))
  }

  // 3. Fixtures (separate linked real-world SKU/furnishing rough-in-only assemblies so porcelain/trim isn't double-billed)
  const fixFullCounts = new Map<FixtureKind, number>()
  const fixRoughOnlyCounts = new Map<FixtureKind, number>()
  const fixFullNodeIds = new Map<FixtureKind, string[]>()
  const fixRoughOnlyNodeIds = new Map<FixtureKind, string[]>()
  for (const f of schedule.fixtures) {
    if (f.roughInOnly) {
      fixRoughOnlyCounts.set(f.fixtureKind, (fixRoughOnlyCounts.get(f.fixtureKind) ?? 0) + 1)
      const list = fixRoughOnlyNodeIds.get(f.fixtureKind) ?? []
      list.push(f.nodeId)
      fixRoughOnlyNodeIds.set(f.fixtureKind, list)
    } else {
      fixFullCounts.set(f.fixtureKind, (fixFullCounts.get(f.fixtureKind) ?? 0) + 1)
      const list = fixFullNodeIds.get(f.fixtureKind) ?? []
      list.push(f.nodeId)
      fixFullNodeIds.set(f.fixtureKind, list)
    }
  }
  for (const [k, qty] of fixFullCounts) {
    const p = FIXTURE_ROUGH_PRICES[k] ?? { mat: 200, hrs: 2.0 }
    addLine('Fixtures', `${k} (rough-in + trim)`, 'ea', qty, p.mat, qty * p.hrs, fixFullNodeIds.get(k))
  }
  for (const [k, qty] of fixRoughOnlyCounts) {
    const p = FIXTURE_ROUGH_PRICES[k] ?? { mat: 200, hrs: 2.0 }
    addLine('Fixtures', `${k} (rough-in stub-out, SKU linked)`, 'ea', qty, round2(p.mat * 0.35), round2(qty * p.hrs * 0.55), fixRoughOnlyNodeIds.get(k))
  }

  // 4. Pipe & Tubing (with 10% waste factor)
  const pipeRunEntries: {
    readonly nodeId: string
    readonly system: string
    readonly material: string
    readonly nominalSize: string
  }[] = []
  const pipeRunIdsByKey = new Map<string, string[]>()
  for (const [key, n] of allEntries) {
    if (n.type !== 'plumbing:pipe-run' || n.visible === false) continue
    const nid = resolveEntryNodeId(key, n)
    const system = String(n.system || 'cold-water')
    const material = String(n.material || 'pex-a')
    const nominalSize = String(n.nominalSize || '1/2"')
    pipeRunEntries.push({ nodeId: nid, system, material, nominalSize })
    const mapKey = `${system}|${material}|${nominalSize}`
    const list = pipeRunIdsByKey.get(mapKey) ?? []
    list.push(nid)
    pipeRunIdsByKey.set(mapKey, list)
  }
  let totalPipeFt = 0
  let totalInteriorPipeFt = 0
  let totalDwvFt = 0
  let totalSupplyFt = 0
  let totalStormFt = 0
  for (const row of schedule.pipeSummary) {
    const billedFt = row.totalLengthFt * 1.1
    if (billedFt <= 0) continue
    totalPipeFt += billedFt
    if (row.system === 'storm-drain') {
      totalStormFt += billedFt
    } else {
      totalInteriorPipeFt += billedFt
    }
    if (row.system === 'dwv-drain' || row.system === 'dwv-vent') totalDwvFt += billedFt
    if (row.system === 'cold-water' || row.system === 'hot-water' || row.system === 'hot-recirc') {
      totalSupplyFt += billedFt
    }
    const p = pipeUnitPricing(row.material, row.nominalSize)
    const qty = Math.max(1, Math.ceil(billedFt / p.unitFt))
    addLine(
      'Pipe & Tubing',
      `${row.nominalSize} ${row.material.toUpperCase()} (${row.system})`,
      p.unit,
      qty,
      p.matPerUnit,
      (billedFt / 100) * p.hrsPer100Ft,
      pipeRunIdsByKey.get(`${row.system}|${row.material}|${row.nominalSize}`),
    )
  }

  // 5. Fittings, Hangers, P-Traps, Cleanouts, Angle Stops & Consumables
  const externalSupplyKeys = new Set<string>()
  const externalSupplyNodeIds: string[] = []
  for (const [key, n] of allEntries) {
    if (
      n.type === 'plumbing:pipe-run' &&
      (n.system === 'cold-water' || n.system === 'hot-water') &&
      typeof n.targetNodeId === 'string' &&
      n.targetNodeId
    ) {
      const target = nodes[n.targetNodeId]
      if (target && !target.type.startsWith('plumbing:')) {
        externalSupplyKeys.add(`${n.system}:${n.targetNodeId}`)
        externalSupplyNodeIds.push(resolveEntryNodeId(key, n), resolveEntryNodeId(n.targetNodeId, target))
      }
    }
  }
  const externalSupplyStops = externalSupplyKeys.size
  const fixTotal = schedule.fixtures.length
  const dwvFixtures = schedule.fixtures.filter((f) => f.drainSize !== null || f.dfu > 0)
  const dwvFixtureCount = dwvFixtures.length
  const supplyFixtures = schedule.fixtures.filter((f) => f.supplySize !== null || f.wsfuTotal > 0)
  const supplyFixtureCount =
    supplyFixtures.length + externalSupplyStops
  const hasDwvScope = totalDwvFt > 0 || dwvFixtureCount > 0
  const hasSupplyScope = totalSupplyFt > 0 || supplyFixtureCount > 0
  if (fixTotal > 0 || totalPipeFt > 0) {
    const pTrapFixtures = schedule.fixtures.filter(
      (f) => FIXTURE_SPECS[f.fixtureKind]?.needsPTrap && nodes[f.nodeId]?.hasPTrap !== false,
    )
    const pTraps = pTrapFixtures.length
    const cleanoutEntries = allEntries.filter(([, n]) => n.type === 'plumbing:pipe-run' && n.hasCleanout)
    const dwvRunNodeIds = pipeRunEntries
      .filter((r) => r.system === 'dwv-drain' || r.system === 'dwv-vent')
      .map((r) => r.nodeId)
    const supplyRunNodeIds = pipeRunEntries
      .filter((r) => r.system === 'cold-water' || r.system === 'hot-water' || r.system === 'hot-recirc')
      .map((r) => r.nodeId)
    const cleanouts = hasDwvScope
      ? Math.max(2, cleanoutEntries.length)
      : 0
    const dwvFittings = hasDwvScope ? Math.ceil(dwvFixtureCount * 3 + totalDwvFt / 10) : 0
    const supplyFittings = hasSupplyScope ? Math.ceil(supplyFixtureCount * 4 + totalSupplyFt / 15) : 0
    const hangers = Math.ceil(totalInteriorPipeFt / 4)
    const stormRunNodeIds = pipeRunEntries
      .filter((r) => r.system === 'storm-drain')
      .map((r) => r.nodeId)
    const interiorRunNodeIds = pipeRunEntries
      .filter((r) => r.system !== 'storm-drain')
      .map((r) => r.nodeId)
    const stormBeddingCuYd = totalStormFt > 0 ? round2((totalStormFt * 2.0 * 1.0) / 27) : 0
    const NO_ANGLE_STOP_FIXTURES = new Set<FixtureKind>([
      'bathtub',
      'shower',
      'tub-shower-combo',
      'floor-drain',
      'hose-bibb',
      'garbage-disposal',
      'grease-interceptor',
      'urinal',
      'mop-sink',
      'drinking-fountain',
    ])
    const angleStopNodeIds: string[] = []
    const angleStops =
      schedule.fixtures.reduce((sum, f) => {
        if (NO_ANGLE_STOP_FIXTURES.has(f.fixtureKind)) return sum
        const stops = (f.wsfuCold > 0 ? 1 : 0) + (f.wsfuHot > 0 ? 1 : 0)
        if (stops > 0) angleStopNodeIds.push(f.nodeId)
        return sum + stops
      }, 0) + externalSupplyStops
    angleStopNodeIds.push(...externalSupplyNodeIds)
    const cleanoutNodeIds =
      cleanoutEntries.length > 0
        ? cleanoutEntries.map(([key, n]) => resolveEntryNodeId(key, n))
        : [...dwvRunNodeIds, ...dwvFixtures.map((f) => f.nodeId)]

    addLine('Fittings & Accessories', 'DWV Fittings (Wyes, Combos, Sweeps, San-Tees)', 'ea', dwvFittings, 7.5, dwvFittings * 0.08, [
      ...dwvFixtures.map((f) => f.nodeId),
      ...dwvRunNodeIds,
    ])
    addLine('Fittings & Accessories', 'Supply Fittings & Crimp/Expansion Rings', 'ea', supplyFittings, 4.2, supplyFittings * 0.05, [
      ...supplyFixtures.map((f) => f.nodeId),
      ...externalSupplyNodeIds,
      ...supplyRunNodeIds,
    ])
    addLine('Fittings & Accessories', 'P-Trap Assemblies (1-1/2" / 2")', 'ea', pTraps, 16, pTraps * 0.25, pTrapFixtures.map((f) => f.nodeId))
    addLine('Fittings & Accessories', 'Cleanout Tees & Brass/PVC Plugs', 'ea', cleanouts, 24, cleanouts * 0.4, cleanoutNodeIds)
    addLine('Fittings & Accessories', 'Quarter-Turn Angle Stops & Braided Supply Lines', 'ea', angleStops, 18, angleStops * 0.15, angleStopNodeIds)
    addLine('Fittings & Accessories', 'Pipe Hangers, J-Hooks, Nail Plates & Solvent Cement', 'ea', hangers, 2.5, hangers * 0.04, interiorRunNodeIds)
    if (stormBeddingCuYd > 0) {
      addLine('Fittings & Accessories', 'Storm Drain Trench Crushed-Stone Bedding & Geotextile Fabric', 'cy', stormBeddingCuYd, 58, stormBeddingCuYd * 0.65, stormRunNodeIds)
    }
  }

  const subtotalMaterialUsd = round2(lines.reduce((s, l) => s + l.materialUsd, 0))
  const subtotalLaborUsd = round2(lines.reduce((s, l) => s + l.laborUsd, 0))
  const totalLaborHours = round2(lines.reduce((s, l) => s + l.laborHours, 0))
  const markupUsd = round2(subtotalMaterialUsd * (materialMarkupPct / 100))
  const taxUsd = round2((subtotalMaterialUsd + markupUsd) * (salesTaxPct / 100))
  const grandTotalUsd = round2(subtotalMaterialUsd + markupUsd + taxUsd + subtotalLaborUsd)

  return {
    lines,
    subtotalMaterialUsd,
    markupUsd,
    taxUsd,
    subtotalLaborUsd,
    totalLaborHours,
    grandTotalUsd,
  }
}

export function formatPlumbingBomCsv(bom: PlumbingBomResult): string {
  const header = ['Category', 'Item', 'Unit', 'Qty', 'Unit Material ($)', 'Material ($)', 'Labor (hrs)', 'Labor ($)', 'Total ($)']
  const rows = bom.lines.map((l) =>
    [
      l.category,
      l.item,
      l.unit,
      l.quantity,
      l.unitMaterialUsd.toFixed(2),
      l.materialUsd.toFixed(2),
      l.laborHours.toFixed(2),
      l.laborUsd.toFixed(2),
      l.totalUsd.toFixed(2),
    ]
      .map(csvEscape)
      .join(','),
  )
  rows.push(['Summary', 'Material Subtotal', '', '', '', bom.subtotalMaterialUsd.toFixed(2), '', '', bom.subtotalMaterialUsd.toFixed(2)].join(','))
  if (bom.markupUsd > 0) {
    rows.push(['Summary', 'Material Markup', '', '', '', bom.markupUsd.toFixed(2), '', '', bom.markupUsd.toFixed(2)].join(','))
  }
  if (bom.taxUsd > 0) {
    rows.push(['Summary', 'Sales Tax', '', '', '', bom.taxUsd.toFixed(2), '', '', bom.taxUsd.toFixed(2)].join(','))
  }
  rows.push(['Summary', 'Labor Subtotal', '', '', '', '', bom.totalLaborHours.toFixed(2), bom.subtotalLaborUsd.toFixed(2), bom.subtotalLaborUsd.toFixed(2)].join(','))
  rows.push(['Summary', 'Grand Total', '', '', '', round2(bom.subtotalMaterialUsd + bom.markupUsd + bom.taxUsd).toFixed(2), bom.totalLaborHours.toFixed(2), bom.subtotalLaborUsd.toFixed(2), bom.grandTotalUsd.toFixed(2)].join(','))
  return [header.join(','), ...rows].join('\n')
}

function classifyPlumbingBomLine(line: PlumbingBomLine): {
  readonly costScope: BomCostScope
  readonly csiMasterFormat?: string
  readonly dedupeKey?: string
} {
  const lower = line.item.toLowerCase()
  if (line.category === 'Fixtures') {
    if (/\b(?:rough-?in|carrier|flange|stub-?out)\b/.test(lower)) {
      return { costScope: 'rough-in', csiMasterFormat: '22 41 00' }
    }
    if (lower.includes('water closet') || lower.includes('toilet')) {
      return { costScope: 'allowance', csiMasterFormat: '22 41 13', dedupeKey: 'fixture:water-closet' }
    }
    if (lower.includes('lavatory')) {
      return { costScope: 'allowance', csiMasterFormat: '22 41 16', dedupeKey: 'fixture:lavatory' }
    }
    if (lower.includes('kitchen sink')) {
      return { costScope: 'allowance', csiMasterFormat: '22 41 16', dedupeKey: 'fixture:kitchen-sink' }
    }
    if (lower.includes('bathtub') || lower.includes('tub-shower') || lower.includes('tub / shower')) {
      return { costScope: 'allowance', csiMasterFormat: '22 41 19', dedupeKey: 'fixture:bathtub' }
    }
    if (lower.includes('shower')) {
      return { costScope: 'allowance', csiMasterFormat: '22 41 19', dedupeKey: 'fixture:shower' }
    }
    return { costScope: 'allowance', csiMasterFormat: '22 41 00' }
  }
  if (line.category === 'Equipment' || line.category === 'Manifolds') {
    if (/\b(?:catch\s*basin|drop\s*inlet)\b/.test(lower)) {
      return { costScope: 'assembly', csiMasterFormat: '33 49 13' }
    }
    if (/\b(?:drywell|infiltration\s*chamber)\b/.test(lower)) {
      return { costScope: 'assembly', csiMasterFormat: '33 46 16' }
    }
    return { costScope: 'assembly' }
  }
  if (line.category === 'Fittings & Accessories') {
    if (/\bstorm\s*drain\b/.test(lower)) {
      return { costScope: 'consumable', csiMasterFormat: '33 42 13' }
    }
    return { costScope: 'consumable' }
  }
  if (/\b(?:storm[\s-]*drain|hdpe-storm|pvc-sdr35|rcp-concrete)\b/.test(lower)) {
    return { costScope: 'rough-in', csiMasterFormat: '33 42 13' }
  }
  if (/\b(?:dwv|abs|pvc|drain|vent|waste|sanitary|cast\s*iron|no-hub)\b/.test(lower)) {
    return { costScope: 'rough-in', csiMasterFormat: '22 13 16' }
  }
  return { costScope: 'rough-in', csiMasterFormat: '22 11 16' }
}

/**
 * Convert a `PlumbingBomResult` into a canonical `@kruschdev/pascal-mep-kernel/bom` fragment (`pascal-bom/1.x`).
 */
export function toPlumbingPascalBom(
  bom: PlumbingBomResult,
  options: { readonly laborRateUsd?: number } = {},
): PascalBomFragment {
  const effectiveLaborRate =
    typeof options.laborRateUsd === 'number' && Number.isFinite(options.laborRateUsd)
      ? Math.max(0, options.laborRateUsd)
      : 125
  const lines = bom.lines.map((line) => {
    const meta = classifyPlumbingBomLine(line)
    return createBomLine({
      sourcePlugin: 'pascal-plugin-plumbing',
      trade: 'plumbing',
      category: line.category,
      costScope: meta.costScope,
      ...(meta.csiMasterFormat ? { csiMasterFormat: meta.csiMasterFormat } : {}),
      ...(meta.dedupeKey ? { dedupeKey: meta.dedupeKey } : {}),
      sku: slugifyBomSku('PLB', line.item),
      name: line.item,
      quantity: line.quantity,
      unit: line.unit,
      unitMaterialUsd: line.unitMaterialUsd,
      extendedMaterialUsd: line.materialUsd,
      extendedLaborHours: line.laborHours,
      laborRateUsd: effectiveLaborRate,
      extendedLaborUsd: line.laborUsd,
      ...(line.nodeIds && line.nodeIds.length > 0 ? { nodeIds: line.nodeIds } : {}),
    })
  })

  return {
    plugin: 'pascal-plugin-plumbing',
    pluginVersion: '0.2.1',
    laborIncluded: true,
    lines,
  }
}

export interface PascalBomBuildOptions {
  readonly injectedParts?: readonly CallerInjectedPart[]
}

export function buildPlumbingPascalBom(
  nodes: Readonly<Record<string, SceneNodeLike>>,
  options: PlumbingPricingOptions = {},
  bomOptions: PascalBomBuildOptions = {},
): PascalBomFragment {
  const effectiveLaborRate =
    typeof options.laborRateUsd === 'number' && Number.isFinite(options.laborRateUsd)
      ? Math.max(0, options.laborRateUsd)
      : 125
  const fragment = toPlumbingPascalBom(buildPlumbingBom(nodes, { ...options, laborRateUsd: effectiveLaborRate }), {
    laborRateUsd: effectiveLaborRate,
  })
  return Array.isArray(bomOptions.injectedParts) && bomOptions.injectedParts.length > 0
    ? applyCallerInjectedPartsToFragment(fragment, bomOptions.injectedParts)
    : fragment
}
