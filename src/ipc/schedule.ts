/**
 * Pure Plumbing Schedule, Load Summary, and Electrical Power Coordination Table (`src/ipc/schedule.ts`).
 * Framework-free: zero React, Three.js, or `@pascal-app/*` imports.
 */

import {
  type ElectricalPowerDemand,
  type SceneNodeLike,
  getEquipmentElectricalDemand,
  getFixtureElectricalDemand,
  resolveNodeLevelId,
} from './framing-interop'
import { polylineLengthM } from './routing'
import {
  type FuelGasGraphSegment,
  computeFuelGasDevelopedLengths,
  sizeBuildingDrain,
  sizeFuelGasPipe,
  sizeSupplyPipe,
  sizeVentStack,
  sizeWaterHeater,
  wsfuToGpm,
} from './sizing'
import {
  calculateRationalRunoff,
  evaluateStormStorageBalance,
  extractSceneStormStructures,
  getStormOutfallReachableIds,
} from './storm-drain'
import {
  type CodeEdition,
  type EquipmentKind,
  FIXTURE_SPECS,
  type FixtureKind,
  METERS_TO_FEET,
  METERS_TO_INCHES,
  type OccupancyType,
  type PipeMaterial,
  type PipeNominalSize,
  type PlumbingSystem,
  csvEscape,
  getFixtureDfu,
  getFixtureWsfu,
  round2,
} from './tables'

export type FixtureScheduleRow = {
  nodeId: string
  name: string
  roomName: string
  fixtureKind: FixtureKind
  dfu: number
  wsfuCold: number
  wsfuHot: number
  wsfuTotal: number
  trapSize: PipeNominalSize | null
  drainSize: PipeNominalSize | null
  ventSize: PipeNominalSize | null
  supplySize: PipeNominalSize | null
  roughInHeightIn: number
  catalogSku?: string
  furnishingSourceId?: string
  roughInOnly?: boolean
}

export type PipeSystemSummaryRow = {
  system: PlumbingSystem
  material: PipeMaterial
  nominalSize: PipeNominalSize
  runCount: number
  totalLengthFt: number
}

export type ElectricalCoordinationRow = {
  sourceNodeId: string
  sourceType: 'plumbing:equipment' | 'plumbing:fixture'
  label: string
  voltage: number
  poles: 1 | 2 | 3
  breakerAmps: number
  loadVa: number
  dedicatedCircuit: boolean
  gfciRequired: boolean
  wired: boolean
  matchedElectricalDeviceId?: string
  matchedCircuitNumber?: number
}

export type PlumbingLoadSummary = {
  codeEdition: CodeEdition
  occupancy: OccupancyType
  fixtureCount: number
  waterClosetCount: number
  totalDfu: number
  totalWsfuCold: number
  totalWsfuHot: number
  totalWsfu: number
  peakDemandGpm: number
  recommendedBuildingDrain: PipeNominalSize
  recommendedVentStack: PipeNominalSize
  recommendedColdMain: PipeNominalSize
  recommendedHotMain: PipeNominalSize
  coldVelocityFps: number
  hotVelocityFps: number
  totalGasBtuh: number
  recommendedGasMain: PipeNominalSize | null
  waterHeaterRecommendation: ReturnType<typeof sizeWaterHeater>
}

export type StormDrainScheduleSummary = {
  catchBasinCount: number
  dropInletCount: number
  drywellCount: number
  infiltrationChamberCount: number
  stormPipeRunCount: number
  totalStormPipeFt: number
  totalContributingAreaSqft: number
  peakStormFlowCfs: number
  peakStormFlowGpm: number
  totalStorageVolumeCuFt: number
  storageSufficient: boolean
}

export type PlumbingSchedule = {
  fixtures: FixtureScheduleRow[]
  pipeSummary: PipeSystemSummaryRow[]
  electricalCoordination: ElectricalCoordinationRow[]
  loads: PlumbingLoadSummary
  stormDrain?: StormDrainScheduleSummary
}

/**
 * Resolve the authoritative electrical power demand for a plumbing equipment or fixture node.
 * Recomputes from the current `equipmentKind` / `fixtureKind` whenever the unit is passive
 * or persisted `electricalDemand` metadata is stale from a previous kind switch.
 */
export function resolveNodeElectricalDemand(n: SceneNodeLike): ElectricalPowerDemand | null {
  const raw = n.electricalDemand as Partial<ElectricalPowerDemand> | undefined

  if (n.type === 'plumbing:equipment' && typeof n.equipmentKind === 'string') {
    const kind = n.equipmentKind as EquipmentKind
    const base = getEquipmentElectricalDemand(kind)
    if (!base) return null
    const rawWatts = typeof n.watts === 'number' && n.watts > 0 ? n.watts : undefined
    const withRawWatts = rawWatts ? getEquipmentElectricalDemand(kind, rawWatts) : base
    const labelMatchesKind =
      typeof raw?.label === 'string' &&
      (raw.label === base.label || raw.label === withRawWatts?.label)
    const isStaleWatts =
      rawWatts !== undefined &&
      !labelMatchesKind &&
      (rawWatts === raw?.loadVa || rawWatts === 4500)
    const expected = isStaleWatts ? base : (withRawWatts ?? base)
    if (
      raw &&
      typeof raw === 'object' &&
      raw.required === true &&
      raw.voltage === expected.voltage &&
      raw.poles === expected.poles &&
      raw.loadVa === expected.loadVa &&
      raw.breakerAmps === expected.breakerAmps &&
      raw.label === expected.label
    ) {
      return {
        ...expected,
        gfciRequired: typeof raw.gfciRequired === 'boolean' ? raw.gfciRequired : expected.gfciRequired,
        afciRequired: typeof raw.afciRequired === 'boolean' ? raw.afciRequired : expected.afciRequired,
      }
    }
    return expected
  }

  if (n.type === 'plumbing:fixture' && typeof n.fixtureKind === 'string') {
    const expected = getFixtureElectricalDemand(n.fixtureKind as FixtureKind)
    if (!expected) return null
    if (
      raw &&
      typeof raw === 'object' &&
      raw.required === true &&
      raw.voltage === expected.voltage &&
      raw.poles === expected.poles &&
      raw.loadVa === expected.loadVa &&
      raw.breakerAmps === expected.breakerAmps &&
      raw.label === expected.label
    ) {
      return {
        ...expected,
        gfciRequired: typeof raw.gfciRequired === 'boolean' ? raw.gfciRequired : expected.gfciRequired,
        afciRequired: typeof raw.afciRequired === 'boolean' ? raw.afciRequired : expected.afciRequired,
      }
    }
    return expected
  }

  return null
}

/**
 * Match powered plumbing equipment/fixtures against same-level `electrical:device` nodes in the scene
 * so users see live `WIRED` vs `UNWIRED` coordination with `@kruschdev/pascal-plugin-electrical`.
 */
export function buildElectricalCoordination(
  nodes: Readonly<Record<string, SceneNodeLike>>,
): ElectricalCoordinationRow[] {
  const all = Object.values(nodes)
  const elecDevices = all.filter((n) => n.type === 'electrical:device')

  // Count how many devices share each (panelId, circuitNumber) so dedicated plumbing loads do not match shared countertop circuits
  const circuitDeviceCounts = new Map<string, number>()
  for (const d of elecDevices) {
    if (typeof d.circuitNumber === 'number' && d.circuitNumber > 0) {
      const key = `${String(d.panelId ?? '')}:${d.circuitNumber}`
      circuitDeviceCounts.set(key, (circuitDeviceCounts.get(key) ?? 0) + 1)
    }
  }

  const poweredUnits: Array<{
    node: SceneNodeLike
    demand: ElectricalPowerDemand
    nodeLevelId: string | null
    pos: readonly [number, number, number] | null
  }> = []

  for (const n of all) {
    if (n.type !== 'plumbing:equipment' && n.type !== 'plumbing:fixture') continue
    const demand = resolveNodeElectricalDemand(n)
    if (!demand || !demand.required) continue
    const pos =
      Array.isArray(n.position) && n.position.length >= 3
        ? ([Number(n.position[0]), Number(n.position[1]), Number(n.position[2])] as const)
        : null
    poweredUnits.push({
      node: n,
      demand,
      nodeLevelId: resolveNodeLevelId(nodes, n),
      pos,
    })
  }

  // 2-pass matching with exclusive device claiming:
  // Pass 1: Explicit `mepSourceNodeId` link (direct or inside metadata) wins first when electrically & level compatible
  // Pass 2: Priority-ordered (highest poles/amps/dedicated first) closest unclaimed same-level proximity match
  const claimedDeviceIds = new Set<string>()
  const matchedBySourceId = new Map<string, SceneNodeLike>()

  const isCompatibleDevice = (
    unit: (typeof poweredUnits)[number],
    d: SceneNodeLike,
  ): boolean => {
    // Never match devices across different building levels!
    if (resolveNodeLevelId(nodes, d) !== unit.nodeLevelId) return false
    const dPoles = typeof d.poles === 'number' ? d.poles : 1
    const dAmps = typeof d.breakerAmps === 'number' ? d.breakerAmps : 15
    if (dPoles < unit.demand.poles || dAmps < unit.demand.breakerAmps) return false
    if (typeof d.voltage === 'number' && d.voltage > 0 && d.voltage !== unit.demand.voltage) {
      return false
    }
    // When the plumbing load requires a dedicated circuit, require a dedicated/single-load circuit match
    if (unit.demand.dedicatedCircuit) {
      const isDedicatedKind = d.deviceKind === 'dedicated-240v' || dPoles >= 2
      const cktKey =
        typeof d.circuitNumber === 'number' && d.circuitNumber > 0
          ? `${String(d.panelId ?? '')}:${d.circuitNumber}`
          : null
      const isSingleLoadCircuit = cktKey !== null && (circuitDeviceCounts.get(cktKey) ?? 0) === 1
      if (!isDedicatedKind && !isSingleLoadCircuit) return false
    }
    return true
  }

  for (const unit of poweredUnits) {
    for (const d of elecDevices) {
      if (claimedDeviceIds.has(d.id)) continue
      const meta = d.metadata as { mepSourceNodeId?: string } | undefined
      if (
        (d.mepSourceNodeId === unit.node.id || meta?.mepSourceNodeId === unit.node.id) &&
        isCompatibleDevice(unit, d)
      ) {
        matchedBySourceId.set(unit.node.id, d)
        claimedDeviceIds.add(d.id)
        break
      }
    }
  }

  const prioritizedUnits = [...poweredUnits].sort(
    (a, b) =>
      b.demand.poles - a.demand.poles ||
      b.demand.breakerAmps - a.demand.breakerAmps ||
      Number(b.demand.dedicatedCircuit) - Number(a.demand.dedicatedCircuit),
  )

  for (const unit of prioritizedUnits) {
    if (matchedBySourceId.has(unit.node.id) || !unit.pos) continue
    let bestDevice: SceneNodeLike | undefined
    let bestDist = Infinity
    for (const d of elecDevices) {
      if (claimedDeviceIds.has(d.id)) continue
      if (!isCompatibleDevice(unit, d)) continue

      const dPos = Array.isArray(d.position) && d.position.length >= 3 ? d.position : null
      if (!dPos) continue
      const dist = Math.hypot(unit.pos[0] - dPos[0], unit.pos[2] - dPos[2])
      if (dist > 1.5) continue
      if (dist < bestDist) {
        bestDist = dist
        bestDevice = d
      }
    }
    if (bestDevice) {
      matchedBySourceId.set(unit.node.id, bestDevice)
      claimedDeviceIds.add(bestDevice.id)
    }
  }

  const rows: ElectricalCoordinationRow[] = poweredUnits.map(({ node: n, demand }) => {
    const matchedDevice = matchedBySourceId.get(n.id)
    return {
      sourceNodeId: n.id,
      sourceType: n.type as 'plumbing:equipment' | 'plumbing:fixture',
      label: demand.label,
      voltage: demand.voltage,
      poles: demand.poles,
      breakerAmps: demand.breakerAmps,
      loadVa: demand.loadVa,
      dedicatedCircuit: demand.dedicatedCircuit,
      gfciRequired: demand.gfciRequired,
      wired: Boolean(matchedDevice),
      matchedElectricalDeviceId: matchedDevice?.id,
      matchedCircuitNumber:
        typeof matchedDevice?.circuitNumber === 'number' ? matchedDevice.circuitNumber : undefined,
    }
  })
  return rows
}

const scheduleCache = new WeakMap<
  Readonly<Record<string, SceneNodeLike>>,
  Map<string, PlumbingSchedule>
>()

/**
 * Compile the full Fixture Schedule, Pipe System Summary, Load Summary, and Electrical Coordination Table.
 * WeakMap-memoized per scene nodes object reference.
 */
export function buildPlumbingSchedule(
  nodes: Readonly<Record<string, SceneNodeLike>>,
  options: {
    codeEdition?: CodeEdition
    occupancy?: OccupancyType
    supplyMaterial?: 'pex-a' | 'pex-b' | 'copper-l' | 'copper-m' | 'cpvc'
  } = {},
): PlumbingSchedule {
  const { codeEdition = 'IPC-2021', occupancy = 'residential' } = options
  const cacheKey = `${codeEdition}|${occupancy}|${options.supplyMaterial ?? '__auto__'}`
  let byKey = scheduleCache.get(nodes)
  if (!byKey) {
    byKey = new Map()
    scheduleCache.set(nodes, byKey)
  }
  const cached = byKey.get(cacheKey)
  if (cached) return cached

  const all = Object.values(nodes)

  const fixtures: FixtureScheduleRow[] = []
  let totalDfu = 0
  let totalWsfuCold = 0
  let totalWsfuHot = 0
  let totalWsfu = 0
  let wcCount = 0

  for (const n of all) {
    if (n.type !== 'plumbing:fixture') continue
    const kind = (typeof n.fixtureKind === 'string' && n.fixtureKind in FIXTURE_SPECS
      ? n.fixtureKind
      : 'lavatory') as FixtureKind
    const spec = FIXTURE_SPECS[kind]
    const ratedWsfu = getFixtureWsfu(kind, occupancy)
    const dfu =
      typeof n.dfu === 'number' && n.dfu !== spec.dfuIpc && n.dfu !== spec.dfuUpc
        ? n.dfu
        : getFixtureDfu(kind, codeEdition)
    const wsfuCold =
      occupancy === 'commercial'
        ? Math.max(ratedWsfu.cold, typeof n.wsfuCold === 'number' ? n.wsfuCold : 0)
        : typeof n.wsfuCold === 'number'
          ? n.wsfuCold
          : ratedWsfu.cold
    const wsfuHot =
      occupancy === 'commercial'
        ? Math.max(ratedWsfu.hot, typeof n.wsfuHot === 'number' ? n.wsfuHot : 0)
        : typeof n.wsfuHot === 'number'
          ? n.wsfuHot
          : ratedWsfu.hot
    const hasCustomBranchWsfu = wsfuCold !== ratedWsfu.cold || wsfuHot !== ratedWsfu.hot
    const hasDefaultTotalWsfu = n.wsfuTotal === spec.wsfuTotal || n.wsfuTotal === ratedWsfu.total
    const wsfuTotal =
      hasCustomBranchWsfu && hasDefaultTotalWsfu
        ? round2(wsfuCold + wsfuHot)
        : occupancy === 'commercial'
          ? Math.max(ratedWsfu.total, typeof n.wsfuTotal === 'number' ? n.wsfuTotal : 0)
          : typeof n.wsfuTotal === 'number'
            ? n.wsfuTotal
            : ratedWsfu.total

    totalDfu += dfu
    totalWsfuCold += wsfuCold
    totalWsfuHot += wsfuHot
    totalWsfu += wsfuTotal
    if (kind === 'water-closet') wcCount += 1

    fixtures.push({
      nodeId: n.id,
      name: typeof n.name === 'string' && n.name ? n.name : spec.label,
      roomName: typeof n.roomName === 'string' && n.roomName ? n.roomName : 'General',
      fixtureKind: kind,
      dfu,
      wsfuCold,
      wsfuHot,
      wsfuTotal,
      trapSize: (n.trapSize as PipeNominalSize | null | undefined) ?? spec.minTrapIn,
      drainSize: (n.drainSize as PipeNominalSize | null | undefined) ?? spec.minDrainIn,
      ventSize: (n.ventSize as PipeNominalSize | null | undefined) ?? spec.minVentIn,
      supplySize: (n.supplySize as PipeNominalSize | null | undefined) ?? spec.supplySizeIn,
      roughInHeightIn: Math.round(spec.roughInHeightM * METERS_TO_INCHES),
      ...(typeof n.catalogSku === 'string' && n.catalogSku ? { catalogSku: n.catalogSku } : {}),
      ...(typeof n.furnishingSourceId === 'string' && n.furnishingSourceId
        ? { furnishingSourceId: n.furnishingSourceId }
        : {}),
      ...(n.roughInOnly === true ? { roughInOnly: true } : {}),
    })
  }

  // Group pipe runs by (system, material, nominalSize)
  const pipeMap = new Map<string, PipeSystemSummaryRow>()
  const supplyMatCounts = new Map<'pex-a' | 'pex-b' | 'copper-l' | 'copper-m' | 'cpvc', number>()
  const gasGraphSegments: FuelGasGraphSegment[] = []
  let applianceGasBtuh = 0
  let maxPipeGasBtuh = 0
  const countedGasTargetIds = new Set<string>()
  const countedExternalColdTargetIds = new Set<string>()
  let hasCsstGas = false
  let detectedWhFuel: 'gas' | 'electric' | 'hpwh' | 'tankless-gas' | undefined

  const countedExternalHotTargetIds = new Set<string>()
  // First collect equipment/HVAC gas loads (and seed manifolds / gas-meters so trunk gas runs targeting them never double-count)
  for (const n of all) {
    if (n.type === 'plumbing:manifold' || (n.type === 'plumbing:equipment' && n.equipmentKind === 'gas-meter')) {
      countedGasTargetIds.add(n.id)
    }
    if (
      ((n.type === 'plumbing:equipment' && n.equipmentKind !== 'gas-meter') ||
        n.type === 'hvac:equipment') &&
      typeof n.gasBtuh === 'number' &&
      n.gasBtuh > 0
    ) {
      applianceGasBtuh += n.gasBtuh
      countedGasTargetIds.add(n.id)
    }
  }

  for (const n of all) {
    if (n.type === 'plumbing:manifold' && n.manifoldKind === 'gas-csst') {
      hasCsstGas = true
    }
    if (n.type === 'plumbing:equipment' && typeof n.equipmentKind === 'string' && !detectedWhFuel) {
      if (n.equipmentKind === 'water-heater-tank-electric') detectedWhFuel = 'electric'
      else if (n.equipmentKind === 'water-heater-hpwh') detectedWhFuel = 'hpwh'
      else if (n.equipmentKind === 'water-heater-tankless-gas') detectedWhFuel = 'tankless-gas'
      else if (n.equipmentKind === 'water-heater-tank-gas') detectedWhFuel = 'gas'
    }
    if (n.type !== 'plumbing:pipe-run') continue
    const system = (n.system as PlumbingSystem) || 'cold-water'
    const material = (n.material as PipeMaterial) || 'pex-a'
    const nominalSize = (n.nominalSize as PipeNominalSize) || '1/2"'
    const path = Array.isArray(n.path) ? (n.path as ReadonlyArray<readonly [number, number, number]>) : []
    const lengthFt = polylineLengthM(path) * METERS_TO_FEET

    // Include auxiliary cold/hot branch loads targeting external catalog/furnishing appliances (e.g. fridge ice makers)
    if (
      (system === 'cold-water' || system === 'hot-water') &&
      typeof n.targetNodeId === 'string' &&
      n.targetNodeId &&
      typeof n.wsfuLoad === 'number' &&
      n.wsfuLoad > 0
    ) {
      const targetNode = nodes[n.targetNodeId]
      if (targetNode && !targetNode.type.startsWith('plumbing:')) {
        if (system === 'cold-water' && !countedExternalColdTargetIds.has(n.targetNodeId)) {
          countedExternalColdTargetIds.add(n.targetNodeId)
          totalWsfuCold += n.wsfuLoad
          totalWsfu += n.wsfuLoad
        } else if (system === 'hot-water' && !countedExternalHotTargetIds.has(n.targetNodeId)) {
          countedExternalHotTargetIds.add(n.targetNodeId)
          totalWsfuHot += n.wsfuLoad
          totalWsfu += n.wsfuLoad
        }
      }
    }

    if (
      (system === 'cold-water' || system === 'hot-water') &&
      (material === 'pex-a' ||
        material === 'pex-b' ||
        material === 'copper-l' ||
        material === 'copper-m' ||
        material === 'cpvc')
    ) {
      supplyMatCounts.set(material, (supplyMatCounts.get(material) ?? 0) + 1)
    }

    if (system === 'fuel-gas') {
      gasGraphSegments.push({
        id: n.id,
        lengthFt,
        ...(typeof n.sourceNodeId === 'string' && n.sourceNodeId ? { sourceNodeId: n.sourceNodeId } : {}),
        ...(typeof n.targetNodeId === 'string' && n.targetNodeId ? { targetNodeId: n.targetNodeId } : {}),
      })
      if (material === 'csst') hasCsstGas = true
      if (typeof n.gasBtuh === 'number' && n.gasBtuh > 0) {
        if (n.gasBtuh > maxPipeGasBtuh) maxPipeGasBtuh = n.gasBtuh
        if (typeof n.targetNodeId === 'string' && n.targetNodeId && !countedGasTargetIds.has(n.targetNodeId)) {
          countedGasTargetIds.add(n.targetNodeId)
          applianceGasBtuh += n.gasBtuh
        }
      }
    }

    const key = `${system}|${material}|${nominalSize}`
    const existing = pipeMap.get(key)
    if (existing) {
      existing.runCount += 1
      existing.totalLengthFt += lengthFt
    } else {
      pipeMap.set(key, {
        system,
        material,
        nominalSize,
        runCount: 1,
        totalLengthFt: lengthFt,
      })
    }
  }
  for (const row of pipeMap.values()) {
    row.totalLengthFt = round2(row.totalLengthFt)
  }

  let effectiveSupplyMaterial: 'pex-a' | 'pex-b' | 'copper-l' | 'copper-m' | 'cpvc' =
    options.supplyMaterial ?? 'pex-a'
  if (!options.supplyMaterial && supplyMatCounts.size > 0) {
    let bestMat: 'pex-a' | 'pex-b' | 'copper-l' | 'copper-m' | 'cpvc' = 'pex-a'
    let bestCount = -1
    for (const [mat, cnt] of supplyMatCounts.entries()) {
      if (cnt > bestCount) {
        bestCount = cnt
        bestMat = mat
      }
    }
    effectiveSupplyMaterial = bestMat
  }
  const totalGasBtuh = Math.max(applianceGasBtuh, maxPipeGasBtuh)

  const flushType = occupancy === 'commercial' ? 'flushometer' : 'flush-tank'
  const drainSizing = sizeBuildingDrain({
    totalDfu,
    slopeInPerFt: 0.25,
    hasWaterCloset: wcCount > 0,
    waterClosetCount: wcCount,
    codeEdition,
  })
  const ventSizing = sizeVentStack({ totalDfu, isMainStack: true })
  const coldMain = sizeSupplyPipe({
    wsfu: totalWsfu,
    material: effectiveSupplyMaterial,
    isHot: false,
    minSize: '3/4"',
    flushType,
  })
  const hotMain = sizeSupplyPipe({
    wsfu: totalWsfuHot,
    material: effectiveSupplyMaterial,
    isHot: true,
    minSize: '3/4"',
    flushType: 'flush-tank',
  })

  const peakDemandGpm = wsfuToGpm(totalWsfu, flushType)
  const hotPeakDemandGpm = wsfuToGpm(totalWsfuHot, 'flush-tank')
  const bathroomCount = Math.max(1, wcCount)
  const whRec = sizeWaterHeater({
    bathrooms: bathroomCount,
    bedrooms: Math.max(2, bathroomCount + 1),
    occupancy,
    fuelType: detectedWhFuel ?? 'gas',
    peakGpm: totalWsfuHot > 0 ? hotPeakDemandGpm : totalWsfu > 0 ? 0 : undefined,
  })

  // Conservative IFGC 402.4.1 sizing: traverse connected gas networks for root-to-most-remote-outlet developed length
  const longestGasFt = computeFuelGasDevelopedLengths(gasGraphSegments).maxDevelopedLengthFt
  const detectedGasMaterial: 'black-iron' | 'csst' = hasCsstGas ? 'csst' : 'black-iron'
  const gasSizing =
    totalGasBtuh > 0
      ? sizeFuelGasPipe({
          totalBtuh: totalGasBtuh,
          longestRunFt: Math.max(25, longestGasFt),
          material: detectedGasMaterial,
        })
      : null

  const stormStructures = extractSceneStormStructures(nodes, null)
  const stormPipeRows = [...pipeMap.values()].filter((r) => r.system === 'storm-drain')
  let stormDrain: StormDrainScheduleSummary | undefined
  if (stormStructures.length > 0 || stormPipeRows.length > 0) {
    const storage = evaluateStormStorageBalance({ structures: stormStructures })
    const outfallReachableIds = getStormOutfallReachableIds(nodes, stormStructures)
    const retainedStorage = evaluateStormStorageBalance({
      structures: stormStructures.filter((s) => !outfallReachableIds.has(s.id)),
    })
    let weightedCA = 0
    for (const s of stormStructures) {
      const a = typeof s.contributingAreaSqft === 'number' && Number.isFinite(s.contributingAreaSqft) && s.contributingAreaSqft > 0 ? s.contributingAreaSqft : 0
      const c = typeof s.runoffCoeff === 'number' && Number.isFinite(s.runoffCoeff) ? Math.max(0.05, Math.min(1, s.runoffCoeff)) : 0.85
      weightedCA += a * c
    }
    const effectiveC =
      storage.totalContributingAreaSqft > 1e-6 ? weightedCA / storage.totalContributingAreaSqft : 0.85
    const runoff = calculateRationalRunoff({
      drainageAreaSqft: storage.totalContributingAreaSqft,
      runoffCoeff: effectiveC,
    })
    stormDrain = {
      catchBasinCount: stormStructures.filter((s) => s.kind === 'catch-basin').length,
      dropInletCount: stormStructures.filter((s) => s.kind === 'drop-inlet').length,
      drywellCount: stormStructures.filter((s) => s.kind === 'drywell').length,
      infiltrationChamberCount: stormStructures.filter((s) => s.kind === 'infiltration-chamber').length,
      stormPipeRunCount: stormPipeRows.reduce((s, r) => s + r.runCount, 0),
      totalStormPipeFt: round2(stormPipeRows.reduce((s, r) => s + r.totalLengthFt, 0)),
      totalContributingAreaSqft: storage.totalContributingAreaSqft,
      peakStormFlowCfs: runoff.flowCfs,
      peakStormFlowGpm: runoff.flowGpm,
      totalStorageVolumeCuFt: storage.totalStorageVolumeCuFt,
      storageSufficient: retainedStorage.sufficient,
    }
  }

  const result: PlumbingSchedule = {
    fixtures,
    pipeSummary: [...pipeMap.values()].sort((a, b) => a.system.localeCompare(b.system)),
    electricalCoordination: buildElectricalCoordination(nodes),
    loads: {
      codeEdition,
      occupancy,
      fixtureCount: fixtures.length,
      waterClosetCount: wcCount,
      totalDfu: round2(totalDfu),
      totalWsfuCold: round2(totalWsfuCold),
      totalWsfuHot: round2(totalWsfuHot),
      totalWsfu: round2(totalWsfu),
      peakDemandGpm,
      recommendedBuildingDrain: drainSizing.recommendedSize,
      recommendedVentStack: ventSizing.recommendedSize,
      recommendedColdMain: coldMain.size,
      recommendedHotMain: hotMain.size,
      coldVelocityFps: coldMain.velocityFps,
      hotVelocityFps: hotMain.velocityFps,
      totalGasBtuh,
      recommendedGasMain: gasSizing ? gasSizing.recommendedSize : null,
      waterHeaterRecommendation: whRec,
    },
    ...(stormDrain ? { stormDrain } : {}),
  }
  byKey.set(cacheKey, result)
  return result
}

export function formatPlumbingScheduleCsv(schedule: PlumbingSchedule): string {
  const header = [
    'Fixture',
    'Room',
    'Kind',
    'DFU',
    'Cold WSFU',
    'Hot WSFU',
    'Total WSFU',
    'Trap',
    'Drain',
    'Vent',
    'Supply',
    'Rough-In (in AFF)',
  ]
  const rows = schedule.fixtures.map((f) =>
    [
      f.name,
      f.roomName,
      f.fixtureKind,
      f.dfu,
      f.wsfuCold,
      f.wsfuHot,
      f.wsfuTotal,
      f.trapSize ?? '-',
      f.drainSize ?? '-',
      f.ventSize ?? '-',
      f.supplySize ?? '-',
      f.roughInHeightIn,
    ]
      .map(csvEscape)
      .join(','),
  )
  return [header.join(','), ...rows].join('\n')
}
