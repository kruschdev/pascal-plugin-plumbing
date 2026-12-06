/**
 * Pure Agent Operations (`@kruschdev/pascal-plugin-plumbing/agent-operations`).
 * Runs identically in Pascal's MCP server, detached scene runtime, or live editor tab
 * in a single undo step (`DECISIONS.md` E-016 & E-018).
 */

import type { AnyNode } from '@pascal-app/core'
import type { AgentContext, AgentOperations, SceneNodes } from '@pascal-app/core/agent-operations'
import { refuse } from '@pascal-app/core/agent-tools'
import { auditScenePlumbing } from './ipc/audit'
import {
  type BonesIngestionMode,
  planConnectSingleFixture,
  planPlumbingAutoPopulate,
  planSyncPlumbingFixtures,
} from './ipc/autopopulate'
import {
  type ElectricalPowerDemand,
  type FramingPenetration,
  type SceneNodeLike,
  type Vec3,
  belongsToLevel,
  computePipeFramingPenetrations,
  extractBonesPlumbingContext,
  getEquipmentElectricalDemand,
  getFixtureElectricalDemand,
  resolveNodeLevelId,
} from './ipc/framing-interop'
import { buildPlumbingBom, formatPlumbingBomCsv } from './ipc/pricing'
import {
  extractPlumbingObstacles,
  extractWallSegments,
  resolveLevelHeightM,
  routeDwvDrainRun,
  routePressurizedPipeRun,
  routeVentRun,
} from './ipc/routing'
import { buildPlumbingSchedule, formatPlumbingScheduleCsv } from './ipc/schedule'
import {
  type StormPipeMaterial,
  type StormPipeNominalSize,
  STORM_STRUCTURE_DEFAULT_SPECS,
  extractSceneBuildingFootprints,
  extractSceneSiteGradeSampler,
  planStormDrainNetwork,
  routeStormDrainRun,
} from './ipc/storm-drain'
import {
  type CodeEdition,
  type EquipmentKind,
  FIXTURE_SPECS,
  type FixtureKind,
  type FoundationType,
  type ManifoldKind,
  type OccupancyType,
  type PipeMaterial,
  type PipeNominalSize,
  type PlumbingSystem,
  type SupplyTopology,
  getFixtureDfu,
  getFixtureWsfu,
  isStormEquipmentKind,
  isStormPipeMaterial,
} from './ipc/tables'

function asRecord(nodes: SceneNodes): Readonly<Record<string, SceneNodeLike>> {
  return nodes as unknown as Readonly<Record<string, SceneNodeLike>>
}

function resolveLevelId(nodes: SceneNodes, requested: string | undefined, ctx: AgentContext): string | null {
  const record = asRecord(nodes)
  if (requested && nodes[requested]) {
    if ((nodes[requested] as { type?: string }).type === 'level') return requested
    const resolved = resolveNodeLevelId(record, record[requested]!)
    if (resolved && nodes[resolved] && (nodes[resolved] as { type?: string }).type === 'level') return resolved
  }
  if (ctx.activeLevelId && nodes[ctx.activeLevelId]) {
    if ((nodes[ctx.activeLevelId] as { type?: string }).type === 'level') return ctx.activeLevelId
    const resolved = resolveNodeLevelId(record, record[ctx.activeLevelId]!)
    if (resolved && nodes[resolved] && (nodes[resolved] as { type?: string }).type === 'level') return resolved
  }
  for (const n of Object.values(nodes)) {
    if ((n as { type?: string }).type === 'level') return (n as { id: string }).id
  }
  return null
}

function defaultRoomNameForFixture(kind: FixtureKind): string {
  switch (kind) {
    case 'kitchen-sink':
    case 'dishwasher':
    case 'garbage-disposal':
    case 'grease-interceptor':
      return 'Kitchen'
    case 'clothes-washer':
    case 'laundry-sink':
      return 'Laundry'
    case 'hose-bibb':
      return 'Exterior'
    case 'floor-drain':
    case 'mop-sink':
      return 'Utility'
    case 'bar-sink':
      return 'Bar'
    case 'drinking-fountain':
      return 'Corridor'
    default:
      return 'Bathroom'
  }
}

function deterministicId(prefix: string, nodes: SceneNodes): string {
  let idx = 1
  while (nodes[`${prefix}_${idx}`]) idx += 1
  return `${prefix}_${idx}`
}

function collectAllScenePenetrations(nodes: Readonly<Record<string, SceneNodeLike>>): FramingPenetration[] {
  const out: FramingPenetration[] = []
  const wallsByLevel = new Map<string, ReturnType<typeof extractWallSegments>>()
  const bonesByLevel = new Map<string, ReturnType<typeof extractBonesPlumbingContext>>()
  for (const n of Object.values(nodes)) {
    if (n.type !== 'plumbing:pipe-run' || !Array.isArray(n.path) || n.system === 'storm-drain') continue
    const lvlId = resolveNodeLevelId(nodes, n)
    const cacheKey = lvlId ?? '__root__'
    let walls = wallsByLevel.get(cacheKey)
    if (!walls) {
      walls = extractWallSegments(nodes, lvlId)
      wallsByLevel.set(cacheKey, walls)
    }
    let bones = bonesByLevel.get(cacheKey)
    if (!bones) {
      bones = extractBonesPlumbingContext(nodes, lvlId)
      bonesByLevel.set(cacheKey, bones)
    }
    out.push(
      ...computePipeFramingPenetrations({
        pipeRunId: n.id,
        path: n.path as ReadonlyArray<Vec3>,
        pipeSize: (n.nominalSize as PipeNominalSize) || '1/2"',
        material: (n.material as PipeMaterial) || 'pex-a',
        walls,
        bonesContext: bones,
      }),
    )
  }
  return out
}

export type PlumbingOpChanges = {
  create?: Array<{ node: AnyNode; parentId?: string }>
  delete?: string[]
}

export const plumbingAgentOperations = {
  plumbing_place_equipment: (
    nodes: SceneNodes,
    input: {
      levelId?: string
      name?: string
      equipmentKind?: EquipmentKind
      position: [number, number, number]
      rotation?: number
      roomName?: string
      capacityGal?: number
      gasBtuh?: number
      watts?: number
      roomVolumeCuFt?: number
      rimElevationY?: number
      invertElevationY?: number
      sumpDepthM?: number
      structureDepthM?: number
      contributingAreaSqft?: number
      runoffCoeff?: number
      storageVolumeCuFt?: number
      infiltrationRateInPerHr?: number
      outletTargetId?: string
    },
    ctx: AgentContext,
  ): {
    result: {
      nodeId: string
      name: string | undefined
      equipmentKind: EquipmentKind
      levelId: string
      electricalDemand: ElectricalPowerDemand | null
    }
    changes: PlumbingOpChanges
  } => {
    const levelId = resolveLevelId(nodes, input.levelId, ctx)
    if (!levelId) refuse('level_not_found', 'No level found in scene to host plumbing equipment.')
    const kind = input.equipmentKind ?? 'water-heater-tank-electric'
    const id = deterministicId('plumbeq', nodes)
    const electricalDemand = getEquipmentElectricalDemand(kind, input.watts)
    const isStorm = isStormEquipmentKind(kind)
    const stormSpec = isStorm ? STORM_STRUCTURE_DEFAULT_SPECS[kind] : null
    const defaultCapGal =
      kind === 'water-heater-tank-electric' || kind === 'water-heater-tank-gas' || kind === 'water-heater-hpwh'
        ? 50
        : kind === 'expansion-tank'
          ? 2
          : 0
    const defaultGasBtuh =
      kind === 'water-heater-tank-gas'
        ? 40000
        : kind === 'water-heater-tankless-gas'
          ? 199000
          : 0
    const isWaterHeater = kind.startsWith('water-heater-')
    const rimY =
      typeof input.rimElevationY === 'number' && Number.isFinite(input.rimElevationY)
        ? input.rimElevationY
        : input.position[1]
    const node = {
      object: 'node',
      id,
      type: 'plumbing:equipment',
      name: input.name ?? (stormSpec ? stormSpec.label : kind),
      parentId: levelId,
      visible: true,
      metadata: {},
      position: isStorm ? [input.position[0], rimY, input.position[2]] : input.position,
      rotation: input.rotation ?? 0,
      equipmentKind: kind,
      roomName: input.roomName ?? (isStorm ? 'Site / Civil' : 'Utility'),
      capacityGal: input.capacityGal ?? defaultCapGal,
      gasBtuh: input.gasBtuh ?? defaultGasBtuh,
      watts: input.watts ?? (electricalDemand?.loadVa ?? 0),
      ...(typeof input.roomVolumeCuFt === 'number' ? { roomVolumeCuFt: input.roomVolumeCuFt } : {}),
      hasDrainPan: isWaterHeater,
      hasTpDischarge: isWaterHeater,
      hasExpansionTank: isWaterHeater,
      electricalDemand,
      ...(isStorm && stormSpec
        ? {
            rimElevationY: rimY,
            ...(typeof input.invertElevationY === 'number' && Number.isFinite(input.invertElevationY)
              ? { invertElevationY: input.invertElevationY }
              : {}),
            sumpDepthM: input.sumpDepthM ?? stormSpec.defaultSumpDepthM,
            structureDepthM: input.structureDepthM ?? stormSpec.defaultStructureDepthM,
            ...(typeof input.contributingAreaSqft === 'number'
              ? { contributingAreaSqft: input.contributingAreaSqft }
              : stormSpec.isInlet
                ? { contributingAreaSqft: 1200 }
                : {}),
            ...(typeof input.runoffCoeff === 'number' ? { runoffCoeff: input.runoffCoeff } : {}),
            ...(typeof input.storageVolumeCuFt === 'number'
              ? { storageVolumeCuFt: input.storageVolumeCuFt }
              : stormSpec.defaultStorageVolumeCuFt > 0
                ? { storageVolumeCuFt: stormSpec.defaultStorageVolumeCuFt }
                : {}),
            ...(typeof input.infiltrationRateInPerHr === 'number'
              ? { infiltrationRateInPerHr: input.infiltrationRateInPerHr }
              : stormSpec.isTerminalSink
                ? { infiltrationRateInPerHr: 1.0 }
                : {}),
            ...(typeof input.outletTargetId === 'string' && input.outletTargetId.length > 0
              ? { outletTargetId: input.outletTargetId }
              : {}),
          }
        : {}),
    } as unknown as AnyNode

    return {
      result: {
        nodeId: id,
        name: node.name,
        equipmentKind: kind,
        levelId,
        electricalDemand,
      },
      changes: { create: [{ node, parentId: levelId }] },
    }
  },

  plumbing_place_manifold: (
    nodes: SceneNodes,
    input: {
      levelId?: string
      name?: string
      manifoldKind?: ManifoldKind
      position: [number, number, number]
      rotation?: number
      portCount?: number
      coverRemoved?: boolean
    },
    ctx: AgentContext,
  ): {
    result: {
      nodeId: string
      name: string | undefined
      manifoldKind: ManifoldKind
      portCount: number
      levelId: string
    }
    changes: PlumbingOpChanges
  } => {
    const levelId = resolveLevelId(nodes, input.levelId, ctx)
    if (!levelId) refuse('level_not_found', 'No level found in scene to host plumbing manifold.')
    const id = deterministicId('plumbman', nodes)
    const kind = input.manifoldKind ?? 'pex-homerun'
    const portCount = input.portCount ?? 12
    const defaultManifoldName =
      kind === 'gas-csst'
        ? `CSST Fuel-Gas Manifold (${portCount}-Port)`
        : kind === 'copper-header'
          ? `Type L Copper Header (${portCount}-Port)`
          : `PEX Home-Run Manifold (${portCount}-Port)`
    const node = {
      object: 'node',
      id,
      type: 'plumbing:manifold',
      name: input.name ?? defaultManifoldName,
      parentId: levelId,
      visible: true,
      metadata: {},
      position: input.position,
      rotation: input.rotation ?? 0,
      manifoldKind: kind,
      portCount,
      supplyMaterial: kind === 'gas-csst' ? 'csst' : kind === 'copper-header' ? 'copper-l' : 'pex-a',
      coverRemoved: input.coverRemoved ?? false,
    } as unknown as AnyNode

    return {
      result: { nodeId: id, name: node.name, manifoldKind: kind, portCount, levelId },
      changes: { create: [{ node, parentId: levelId }] },
    }
  },

  plumbing_place_fixture: (
    nodes: SceneNodes,
    input: {
      levelId?: string
      name?: string
      fixtureKind?: FixtureKind
      position: [number, number, number]
      rotation?: number
      roomName?: string
      codeEdition?: CodeEdition
      autoConnect?: boolean
      occupancy?: OccupancyType
      supplyMaterial?: 'pex-a' | 'pex-b' | 'copper-l' | 'cpvc'
      dwvMaterial?: 'pvc-dwv' | 'abs-dwv' | 'cast-iron'
      foundationType?: FoundationType
    },
    ctx: AgentContext,
  ): {
    result: {
      nodeId: string
      name: string | undefined
      fixtureKind: FixtureKind
      dfu: number
      wsfu: number
      electricalDemand: ElectricalPowerDemand | null
      connectedSystems?: PlumbingSystem[]
      connectedPipeRunCount?: number
      hasSupplySource?: boolean
      hasDwvStack?: boolean
    }
    changes: PlumbingOpChanges
  } => {
    const levelId = resolveLevelId(nodes, input.levelId, ctx)
    if (!levelId) refuse('level_not_found', 'No level found in scene to host plumbing fixture.')
    const kind = input.fixtureKind ?? 'lavatory'
    const spec = FIXTURE_SPECS[kind]
    const id = deterministicId('plumbfix', nodes)
    const electricalDemand = getFixtureElectricalDemand(kind)
    const codeEdition = input.codeEdition ?? 'IPC-2021'
    const occupancy = input.occupancy ?? 'residential'
    const dfu = getFixtureDfu(kind, codeEdition)
    const wsfu = getFixtureWsfu(kind, occupancy)
    const resolvedPos: [number, number, number] = [
      input.position[0],
      input.position[1] === 0 && spec.roughInHeightM > 0 ? spec.roughInHeightM : input.position[1],
      input.position[2],
    ]
    const node = {
      object: 'node',
      id,
      type: 'plumbing:fixture',
      name: input.name ?? spec.label,
      parentId: levelId,
      visible: true,
      metadata: {},
      position: resolvedPos,
      rotation: input.rotation ?? 0,
      fixtureKind: kind,
      roomName: input.roomName ?? defaultRoomNameForFixture(kind),
      dfu,
      wsfuCold: wsfu.cold,
      wsfuHot: wsfu.hot,
      wsfuTotal: wsfu.total,
      trapSize: spec.minTrapIn,
      drainSize: spec.minDrainIn,
      ventSize: spec.minVentIn,
      supplySize: spec.supplySizeIn,
      hasVacuumBreaker: kind === 'hose-bibb',
      hasPTrap: spec.needsPTrap,
      electricalDemand,
    } as unknown as AnyNode

    const created: Array<{ node: AnyNode; parentId?: string }> = [{ node, parentId: levelId }]
    let connectedSystems: PlumbingSystem[] | undefined
    let connectedPipeRunCount: number | undefined
    let hasSupplySource: boolean | undefined
    let hasDwvStack: boolean | undefined

    if (input.autoConnect === true) {
      const conn = planConnectSingleFixture(
        asRecord(nodes),
        {
          id,
          name: input.name ?? spec.label,
          fixtureKind: kind,
          position: resolvedPos,
          rotation: input.rotation ?? 0,
          dfu,
          wsfuCold: wsfu.cold,
          wsfuHot: wsfu.hot,
          drainSize: spec.minDrainIn,
          ventSize: spec.minVentIn,
          supplySize: spec.supplySizeIn,
        },
        {
          levelId,
          codeEdition,
          occupancy,
          supplyMaterial: input.supplyMaterial,
          dwvMaterial: input.dwvMaterial,
          foundationType: input.foundationType,
        },
      )
      connectedSystems = conn.connectedSystems
      connectedPipeRunCount = conn.pipeRuns.length
      hasSupplySource = conn.hasSupplySource
      hasDwvStack = conn.hasDwvStack
      for (const r of conn.pipeRuns) {
        const pipeNode = {
          object: 'node',
          ...r,
          type: 'plumbing:pipe-run',
          parentId: levelId,
          visible: true,
          metadata: {},
          showFramingPenetrations: true,
        } as unknown as AnyNode
        created.push({ node: pipeNode, parentId: levelId })
      }
    }

    return {
      result: {
        nodeId: id,
        name: node.name,
        fixtureKind: kind,
        dfu,
        wsfu: wsfu.total,
        electricalDemand,
        ...(connectedSystems !== undefined
          ? { connectedSystems, connectedPipeRunCount, hasSupplySource, hasDwvStack }
          : {}),
      },
      changes: { create: created },
    }
  },

  plumbing_route_pipe: (
    nodes: SceneNodes,
    input: {
      levelId?: string
      name?: string
      from: [number, number, number]
      to: [number, number, number]
      system?: PlumbingSystem
      material?: PipeMaterial
      nominalSize?: PipeNominalSize
      foundationType?: FoundationType
      dfuLoad?: number
      wsfuLoad?: number
      gasBtuh?: number
      hasCleanout?: boolean
    },
    ctx: AgentContext,
  ): {
    result: {
      nodeId: string
      system: PlumbingSystem
      lengthFt: number
      slopeInPerFt: number
      detoured: boolean
      clashes: ReturnType<typeof extractPlumbingObstacles>
      penetrations: FramingPenetration[]
    }
    changes: PlumbingOpChanges
  } => {
    const levelId = resolveLevelId(nodes, input.levelId, ctx)
    if (!levelId) refuse('level_not_found', 'No level found in scene to route pipe.')
    const record = asRecord(nodes)
    const system = input.system ?? 'cold-water'
    let material: PipeMaterial =
      input.material ??
      (system === 'storm-drain'
        ? 'hdpe-storm'
        : system.startsWith('dwv')
          ? 'pvc-dwv'
          : system === 'fuel-gas'
            ? 'black-iron'
            : system === 'dryer-vent'
              ? 'rigid-aluminum'
              : system === 'condensate'
                ? 'pvc-dwv'
                : 'pex-a')
    let nominalSize: PipeNominalSize =
      input.nominalSize ??
      (system === 'storm-drain'
        ? '6"'
        : system === 'dwv-drain'
          ? '3"'
          : system === 'dwv-vent'
            ? '2"'
            : system === 'dryer-vent'
              ? '4"'
              : system === 'fuel-gas'
                ? '3/4"'
                : system === 'condensate'
                  ? '3/4"'
                  : '1/2"')
    const obstacles = extractPlumbingObstacles(record, levelId)
    const levelH = resolveLevelHeightM(record, levelId)

    let path: Vec3[]
    let slopeInPerFt = 0
    let lengthFt = 0
    let detoured = false
    let clashes: ReturnType<typeof extractPlumbingObstacles> = []
    let hasConcreteBlanket: boolean | undefined

    if (system === 'storm-drain') {
      const footprints = extractSceneBuildingFootprints(record, levelId)
      const gradeInfo = extractSceneSiteGradeSampler(record, 0)
      const sdSize = (
        ['4"', '6"', '8"', '10"', '12"', '15"', '18"', '24"'].includes(nominalSize) ? nominalSize : '6"'
      ) as StormPipeNominalSize
      const sdMat = (isStormPipeMaterial(material) ? material : 'hdpe-storm') as StormPipeMaterial
      nominalSize = sdSize
      material = sdMat
      const r = routeStormDrainRun({
        from: input.from,
        to: input.to,
        nominalSize: sdSize,
        material: sdMat,
        buildingFootprints: footprints,
        gradeElevationAt: gradeInfo.hasSiteGradeNode ? gradeInfo.sampleGradeY : undefined,
        defaultGradeY: gradeInfo.baseGradeY,
      })
      path = [...r.path]
      slopeInPerFt = r.slopeInPerFt
      lengthFt = r.lengthFt
      detoured = r.detoured
      hasConcreteBlanket = r.needsConcreteBlanket
    } else if (system === 'dwv-drain') {
      const r = routeDwvDrainRun({
        from: input.from,
        to: input.to,
        nominalSize,
        material,
        foundationType: input.foundationType ?? 'crawlspace',
        obstacles,
      })
      path = r.path
      slopeInPerFt = r.slopeInPerFt
      lengthFt = r.lengthFt
      detoured = r.detoured
      clashes = r.clashes
    } else if (system === 'dwv-vent') {
      const r = routeVentRun({
        from: input.from,
        stackPoint: [input.to[0], input.to[2]],
        floodRimHeightM: 0.9,
        ceilingHeightM: levelH,
        nominalSize,
        material,
        obstacles,
      })
      path = r.path
      lengthFt = r.lengthFt
      detoured = r.detoured
      clashes = r.clashes
    } else {
      const planeY = (input.foundationType ?? 'crawlspace') === 'slab' ? levelH - 0.25 : -0.16
      const r = routePressurizedPipeRun({
        from: input.from,
        to: input.to,
        routingPlaneY: planeY,
        nominalSize,
        material,
        euclideanInCavity: material === 'pex-a' || material === 'pex-b',
        obstacles,
      })
      path = r.path
      lengthFt = r.lengthFt
      detoured = r.detoured
      clashes = r.clashes
    }

    const id = deterministicId('plumbpipe', nodes)
    const walls = extractWallSegments(record, levelId)
    const bones = extractBonesPlumbingContext(record, levelId)
    const penetrations =
      system === 'storm-drain'
        ? []
        : computePipeFramingPenetrations({
            pipeRunId: id,
            path,
            pipeSize: nominalSize,
            material,
            walls,
            bonesContext: bones,
          })

    const node = {
      object: 'node',
      id,
      type: 'plumbing:pipe-run',
      name: input.name ?? `${nominalSize} ${system} (${material})`,
      parentId: levelId,
      visible: true,
      metadata: {},
      path,
      system,
      material,
      nominalSize,
      slopeInPerFt,
      dfuLoad: input.dfuLoad ?? 0,
      wsfuLoad: input.wsfuLoad ?? 0,
      gasBtuh: input.gasBtuh ?? 0,
      hasCleanout: input.hasCleanout ?? false,
      hasSedimentTrap: system === 'fuel-gas',
      hasShutoffWithin6Ft: true,
      isHorizontalSanTee: false,
      isMainVentStack: false,
      showFramingPenetrations: system !== 'storm-drain',
      ...(system === 'storm-drain' ? { xraySubSlab: true } : {}),
      ...(typeof hasConcreteBlanket === 'boolean' ? { hasConcreteBlanket } : {}),
    } as unknown as AnyNode

    return {
      result: { nodeId: id, system, lengthFt, slopeInPerFt, detoured, clashes, penetrations },
      changes: { create: [{ node, parentId: levelId }] },
    }
  },

  plumbing_autopopulate: (
    nodes: SceneNodes,
    input: {
      levelId?: string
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
      clearExisting?: boolean
      syncOnly?: boolean
    },
    ctx: AgentContext,
  ): {
    result: {
      levelId: string
      summary: string
      equipmentCount: number
      manifoldCount: number
      fixtureCount: number
      pipeRunCount: number
      bonesAnchorsUsed: string[]
      audit: ReturnType<typeof auditScenePlumbing>
    }
    changes: PlumbingOpChanges
  } => {
    const levelId = resolveLevelId(nodes, input.levelId, ctx)
    if (!levelId) refuse('level_not_found', 'No level found in scene to auto-populate plumbing.')

    const origRecord = asRecord(nodes)

    // Incremental sync mode: keep existing plumbing core/pipes intact and connect newly placed
    // real-world catalog/furnishing fixtures & unconnected manual fixtures in one undo step.
    if (input.syncOnly === true) {
      const sync = planSyncPlumbingFixtures(origRecord, {
        levelId,
        occupancy: input.occupancy,
        codeEdition: input.codeEdition,
        supplyTopology: input.supplyTopology,
        supplyMaterial: input.supplyMaterial,
        dwvMaterial: input.dwvMaterial,
        foundationType: input.foundationType,
        waterHeaterKind: input.waterHeaterKind,
        includeFuelGas: input.includeFuelGas,
        includeDryerVent: input.includeDryerVent,
        includeHotRecirc: input.includeHotRecirc,
        bonesMode: input.bonesMode,
      })
      const created: Array<{ node: AnyNode; parentId: string }> = []
      const simulated: Record<string, SceneNodeLike> = { ...origRecord }
      const replacedPipeIds = sync.replacedPipeIds ?? []
      for (const delId of replacedPipeIds) {
        delete simulated[delId]
      }
      const eqList = sync.fullPlan ? sync.fullPlan.equipment : []
      const manList = sync.fullPlan ? sync.fullPlan.manifolds : []
      for (const eq of eqList) {
        const node = { object: 'node', ...eq, type: 'plumbing:equipment', parentId: levelId, visible: true, metadata: {} }
        created.push({ node: node as unknown as AnyNode, parentId: levelId })
        simulated[eq.id] = node as unknown as SceneNodeLike
      }
      for (const m of manList) {
        const node = { object: 'node', ...m, type: 'plumbing:manifold', parentId: levelId, visible: true, metadata: {} }
        created.push({ node: node as unknown as AnyNode, parentId: levelId })
        simulated[m.id] = node as unknown as SceneNodeLike
      }
      for (const f of sync.fixtures) {
        const node = { object: 'node', ...f, type: 'plumbing:fixture', parentId: levelId, visible: true, metadata: {} }
        created.push({ node: node as unknown as AnyNode, parentId: levelId })
        simulated[f.id] = node as unknown as SceneNodeLike
      }
      for (const r of sync.pipeRuns) {
        const node = {
          object: 'node',
          ...r,
          type: 'plumbing:pipe-run',
          parentId: levelId,
          visible: true,
          metadata: {},
          showFramingPenetrations: true,
        }
        created.push({ node: node as unknown as AnyNode, parentId: levelId })
        simulated[r.id] = node as unknown as SceneNodeLike
      }
      const audit = auditScenePlumbing(simulated, {
        codeEdition: input.codeEdition ?? 'IPC-2021',
        occupancy: input.occupancy,
      })
      return {
        result: {
          levelId,
          summary: sync.summary,
          equipmentCount: eqList.length,
          manifoldCount: manList.length,
          fixtureCount: sync.fixtures.length,
          pipeRunCount: sync.pipeRuns.length,
          bonesAnchorsUsed: sync.fullPlan?.bonesAnchorsUsed ?? [],
          audit,
        },
        changes: {
          ...(replacedPipeIds.length > 0 ? { delete: replacedPipeIds } : {}),
          create: created,
        },
      }
    }

    const deleteIds: string[] = []
    const baseNodes: Record<string, SceneNodeLike> = { ...origRecord }
    if (input.clearExisting !== false) {
      const levelCount = Object.values(origRecord).filter((n) => n.type === 'level').length
      const allowRootOrphans = levelCount <= 1
      for (const [id, n] of Object.entries(origRecord)) {
        if (
          n.type.startsWith('plumbing:') &&
          ((allowRootOrphans && !n.parentId) || belongsToLevel(origRecord, n, levelId))
        ) {
          deleteIds.push(id)
          delete baseNodes[id]
        }
      }
    }

    const plan = planPlumbingAutoPopulate(baseNodes, {
      levelId,
      occupancy: input.occupancy,
      codeEdition: input.codeEdition,
      supplyTopology: input.supplyTopology,
      supplyMaterial: input.supplyMaterial,
      dwvMaterial: input.dwvMaterial,
      foundationType: input.foundationType,
      waterHeaterKind: input.waterHeaterKind,
      includeFuelGas: input.includeFuelGas,
      includeDryerVent: input.includeDryerVent,
      includeHotRecirc: input.includeHotRecirc,
      bonesMode: input.bonesMode,
    })

    const created: Array<{ node: AnyNode; parentId: string }> = []
    const simulated: Record<string, SceneNodeLike> = { ...baseNodes }

    for (const eq of plan.equipment) {
      const node = {
        object: 'node',
        ...eq,
        type: 'plumbing:equipment',
        parentId: levelId,
        visible: true,
        metadata: {},
      }
      created.push({ node: node as unknown as AnyNode, parentId: levelId })
      simulated[eq.id] = node as unknown as SceneNodeLike
    }
    for (const m of plan.manifolds) {
      const node = {
        object: 'node',
        ...m,
        type: 'plumbing:manifold',
        parentId: levelId,
        visible: true,
        metadata: {},
      }
      created.push({ node: node as unknown as AnyNode, parentId: levelId })
      simulated[m.id] = node as unknown as SceneNodeLike
    }
    for (const f of plan.fixtures) {
      const node = {
        object: 'node',
        ...f,
        type: 'plumbing:fixture',
        parentId: levelId,
        visible: true,
        metadata: {},
      }
      created.push({ node: node as unknown as AnyNode, parentId: levelId })
      simulated[f.id] = node as unknown as SceneNodeLike
    }
    for (const r of plan.pipeRuns) {
      const node = {
        object: 'node',
        ...r,
        type: 'plumbing:pipe-run',
        parentId: levelId,
        visible: true,
        metadata: {},
        showFramingPenetrations: true,
      }
      created.push({ node: node as unknown as AnyNode, parentId: levelId })
      simulated[r.id] = node as unknown as SceneNodeLike
    }

    const audit = auditScenePlumbing(simulated, {
      codeEdition: plan.codeEdition,
      occupancy: input.occupancy,
    })
    return {
      result: {
        levelId,
        summary: plan.summary,
        equipmentCount: plan.equipment.length,
        manifoldCount: plan.manifolds.length,
        fixtureCount: plan.fixtures.length,
        pipeRunCount: plan.pipeRuns.length,
        bonesAnchorsUsed: plan.bonesAnchorsUsed,
        audit,
      },
      changes: {
        ...(deleteIds.length > 0 ? { delete: deleteIds } : {}),
        create: created,
      },
    }
  },

  plumbing_calculate_loads: (
    nodes: SceneNodes,
    input: {
      codeEdition?: CodeEdition
      occupancy?: OccupancyType
      supplyMaterial?: 'pex-a' | 'pex-b' | 'copper-l' | 'copper-m' | 'cpvc'
    },
  ) => {
    const schedule = buildPlumbingSchedule(asRecord(nodes), {
      codeEdition: input.codeEdition ?? 'IPC-2021',
      occupancy: input.occupancy ?? 'residential',
      ...(input.supplyMaterial ? { supplyMaterial: input.supplyMaterial } : {}),
    })
    return {
      result: {
        loads: schedule.loads,
        electricalCoordination: schedule.electricalCoordination,
      },
    }
  },

  plumbing_generate_schedule: (
    nodes: SceneNodes,
    input: {
      codeEdition?: CodeEdition
      occupancy?: OccupancyType
      laborRateUsd?: number
      materialMarkupPct?: number
      salesTaxPct?: number
    },
  ) => {
    const record = asRecord(nodes)
    const schedule = buildPlumbingSchedule(record, {
      codeEdition: input.codeEdition ?? 'IPC-2021',
      occupancy: input.occupancy,
    })
    const bom = buildPlumbingBom(record, {
      codeEdition: input.codeEdition ?? 'IPC-2021',
      occupancy: input.occupancy,
      laborRateUsd: input.laborRateUsd ?? 115,
      materialMarkupPct: input.materialMarkupPct ?? 0,
      salesTaxPct: input.salesTaxPct ?? 0,
      schedule,
    })
    const penetrations = collectAllScenePenetrations(record)
    return {
      result: {
        schedule,
        bom,
        penetrations,
        scheduleCsv: formatPlumbingScheduleCsv(schedule),
        bomCsv: formatPlumbingBomCsv(bom),
      },
    }
  },

  plumbing_audit_ipc: (nodes: SceneNodes, input: { codeEdition?: CodeEdition; occupancy?: OccupancyType }) => {
    const audit = auditScenePlumbing(asRecord(nodes), {
      codeEdition: input.codeEdition ?? 'IPC-2021',
      occupancy: input.occupancy,
    })
    return {
      result: audit,
    }
  },

  plumbing_route_storm_drain: (
    nodes: SceneNodes,
    input: {
      levelId?: string
      structureIds?: string[]
      outfallPoint?: [number, number, number]
      material?: StormPipeMaterial
      minPipeSize?: StormPipeNominalSize
      rainfallInPerHr?: number
      designRainfallIn?: number
      drawdownHours?: number
      requiredMinCoverM?: number
      clearExistingStormPipes?: boolean
    },
    ctx: AgentContext,
  ) => {
    const levelId = resolveLevelId(nodes, input.levelId, ctx)
    if (!levelId) refuse('level_not_found', 'No level found in scene to route civil storm-drain network.')
    const record = asRecord(nodes)

    const deleteIds: string[] = []
    if (input.clearExistingStormPipes) {
      for (const n of Object.values(record)) {
        if (n.type === 'plumbing:pipe-run' && n.system === 'storm-drain' && belongsToLevel(record, n, levelId)) {
          deleteIds.push(n.id)
        }
      }
    }

    const planningNodes: Record<string, SceneNodeLike> = { ...record }
    for (const delId of deleteIds) delete planningNodes[delId]

    const plan = planStormDrainNetwork(planningNodes, {
      levelId,
      structureIds: input.structureIds,
      outfallPoint: input.outfallPoint,
      material: input.material ?? 'hdpe-storm',
      minPipeSize: input.minPipeSize ?? '6"',
      rainfallInPerHr: input.rainfallInPerHr ?? 4.0,
      designRainfallIn: input.designRainfallIn ?? 1.5,
      drawdownHours: input.drawdownHours ?? 2.0,
      requiredMinCoverM: input.requiredMinCoverM ?? 0.6096,
    })

    const create: Array<{ node: AnyNode; parentId?: string }> = plan.pipeRuns.map((run) => ({
      parentId: levelId,
      node: {
        object: 'node',
        id: run.id,
        type: 'plumbing:pipe-run',
        name: run.name,
        parentId: levelId,
        visible: true,
        metadata: {},
        path: [...run.path],
        system: 'storm-drain',
        material: run.material,
        nominalSize: run.nominalSize,
        slopeInPerFt: run.slopeInPerFt,
        dfuLoad: 0,
        wsfuLoad: 0,
        gasBtuh: 0,
        ...(run.sourceNodeId && planningNodes[run.sourceNodeId] ? { sourceNodeId: run.sourceNodeId } : {}),
        ...(run.targetNodeId && planningNodes[run.targetNodeId] ? { targetNodeId: run.targetNodeId } : {}),
        hasCleanout: run.hasCleanout,
        hasSedimentTrap: false,
        hasShutoffWithin6Ft: true,
        isHorizontalSanTee: false,
        isMainVentStack: false,
        showFramingPenetrations: false,
        xraySubSlab: run.xraySubSlab,
        contributingAreaSqft: run.contributingAreaSqft,
        stormFlowCfs: run.stormFlowCfs,
        hasConcreteBlanket: run.hasConcreteBlanket,
      } as unknown as AnyNode,
    }))

    const simulatedNodes: Record<string, SceneNodeLike> = { ...planningNodes }
    for (const item of create) {
      simulatedNodes[item.node.id] = item.node as unknown as SceneNodeLike
    }
    const audit = auditScenePlumbing(simulatedNodes)

    return {
      result: {
        ok: plan.network.ok,
        summary: `Routed ${plan.pipeRuns.length} civil storm-drain (SD) run(s) across ${plan.structureCount} structure(s) (${plan.network.totalPipeLengthFt} ft total, peak ${plan.network.peakOutfallFlowGpm} GPM / ${plan.network.peakOutfallFlowCfs} CFS).`,
        createdPipeRunIds: plan.pipeRuns.map((r) => r.id),
        structureCount: plan.structureCount,
        totalPipeLengthFt: plan.network.totalPipeLengthFt,
        peakOutfallFlowCfs: plan.network.peakOutfallFlowCfs,
        peakOutfallFlowGpm: plan.network.peakOutfallFlowGpm,
        storageBalance: plan.network.storageBalance,
        structureSchedule: plan.network.structureSchedule,
        undergroundUtilitySegments: plan.network.undergroundUtilitySegments,
        disconnectedStructureIds: plan.network.disconnectedStructureIds,
        warnings: plan.network.warnings,
        audit,
      },
      changes: {
        ...(deleteIds.length > 0 ? { delete: deleteIds } : {}),
        ...(create.length > 0 ? { create } : {}),
      },
    }
  },
} satisfies AgentOperations
