/**
 * Civil Storm-Drain (`SD`) Scene Extraction, Gravity Network Planning & Cross-Plugin Bridge (`src/ipc/storm-drain.ts`).
 *
 * Bridges `@kruschdev/pascal-mep-kernel`'s Layer 2 civil storm-drain gravity solver with Pascal scenes:
 *   - Extracts `plumbing:equipment` civil structures (`catch-basin`, `drop-inlet`, `drywell`, `infiltration-chamber`)
 *   - Extracts building footprints via `compileBuildingAnatomy` so storm mains detour cleanly outside foundations
 *   - Reads `surfaces:site-grade` nodes (if present) for surface elevation & burial cover sampling
 *   - Routes convergent gravity `storm-drain` pipe networks with Manning sizing, Rational runoff, invert cascading,
 *     and drywell/infiltration storage balance
 *   - Emits `PlumbingPipeRunNode`-compatible specs + `UndergroundUtilitySegment[]` (`trade: 'SD'`)
 *
 * Framework-free: zero React, Three.js, `@pascal-app/*`, Next, or `node:*` imports.
 */

import {
  type StormDrainNetworkResult,
  type StormDrainRunResult,
  type StormDrainStructure,
  type StormDrainStructureKind,
  type StormPipeMaterial,
  type StormPipeNominalSize,
  type UndergroundUtilitySegment,
  STORM_STRUCTURE_DEFAULT_SPECS,
  TradeOccupancyGrid,
  calculateManningGravityFlow,
  calculateRationalRunoff,
  compileBuildingAnatomy,
  compareStormPipeSizes,
  evaluateStormStorageBalance,
  extractUndergroundUtilitySegments,
  getStormPipeMinSlopeInPerFt,
  getStormPipeMinSlopePct,
  getStormPipeOuterDiameterM,
  largerStormPipeSize,
  routeStormDrainNetwork,
  routeStormDrainRun,
  sizeStormDrainPipe,
} from '@kruschdev/pascal-mep-kernel'
import type { Vec2 } from '@kruschdev/pascal-mep-kernel'
import { type SceneNodeLike, type Vec3, belongsToLevel } from './framing-interop'
import { type PipeMaterial, type PipeNominalSize, isStormEquipmentKind } from './tables'

export {
  type StormDrainNetworkResult,
  type StormDrainRunResult,
  type StormDrainStructure,
  type StormDrainStructureKind,
  type StormPipeMaterial,
  type StormPipeNominalSize,
  type UndergroundUtilitySegment,
  STORM_STRUCTURE_DEFAULT_SPECS,
  calculateManningGravityFlow,
  calculateRationalRunoff,
  compareStormPipeSizes,
  evaluateStormStorageBalance,
  extractUndergroundUtilitySegments,
  getStormPipeMinSlopeInPerFt,
  getStormPipeMinSlopePct,
  getStormPipeOuterDiameterM,
  largerStormPipeSize,
  routeStormDrainNetwork,
  routeStormDrainRun,
  sizeStormDrainPipe,
}

export type PlannedStormPipeRunSpec = {
  readonly id: string
  readonly name: string
  readonly parentId: string | null
  readonly path: readonly Vec3[]
  readonly system: 'storm-drain'
  readonly material: PipeMaterial
  readonly nominalSize: PipeNominalSize
  readonly slopeInPerFt: number
  readonly sourceNodeId: string
  readonly targetNodeId?: string
  readonly hasCleanout: boolean
  readonly xraySubSlab: boolean
  readonly contributingAreaSqft: number
  readonly stormFlowCfs: number
  readonly hasConcreteBlanket: boolean
}

export type PlanStormDrainNetworkOptions = {
  readonly levelId?: string | null
  readonly structureIds?: readonly string[]
  /** Optional explicit municipal outfall/daylight point `[x, y, z]` if no drywell/infiltration chamber is placed. */
  readonly outfallPoint?: Vec3
  readonly material?: StormPipeMaterial
  readonly minPipeSize?: StormPipeNominalSize
  readonly rainfallInPerHr?: number
  readonly designRainfallIn?: number
  readonly drawdownHours?: number
  readonly defaultRunoffCoeff?: number
  readonly junctionDropM?: number
  readonly requiredMinCoverM?: number
  readonly footprintMarginM?: number
  /** Deterministic ID prefix for generated storm pipe runs. Default `'plumbpipe_sd'`. */
  readonly idPrefix?: string
}

export type PlanStormDrainNetworkResult = {
  readonly network: StormDrainNetworkResult
  readonly pipeRuns: readonly PlannedStormPipeRunSpec[]
  readonly structureCount: number
}

function finiteOr(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback
}

/**
 * Extract civil storm-drain structures (`catch-basin`, `drop-inlet`, `drywell`, `infiltration-chamber`)
 * from `plumbing:equipment` nodes in a Pascal scene.
 */
export function extractSceneStormStructures(
  nodes: Readonly<Record<string, SceneNodeLike>>,
  levelId: string | null = null,
  structureIds?: readonly string[],
): StormDrainStructure[] {
  const allowSet =
    Array.isArray(structureIds) && structureIds.length > 0 ? new Set(structureIds) : null
  const out: StormDrainStructure[] = []

  for (const n of Object.values(nodes)) {
    if (n.type !== 'plumbing:equipment' || n.visible === false) continue
    if (!isStormEquipmentKind(n.equipmentKind)) continue
    if (allowSet && !allowSet.has(n.id)) continue
    if (!allowSet && levelId !== null && !belongsToLevel(nodes, n, levelId)) continue
    if (!Array.isArray(n.position) || n.position.length < 3) continue
    const pos: Vec3 = [
      finiteOr(n.position[0], 0),
      finiteOr(n.position[1], 0),
      finiteOr(n.position[2], 0),
    ]
    const meta = (n.metadata && typeof n.metadata === 'object'
      ? n.metadata
      : undefined) as Record<string, unknown> | undefined

    const minDepthByKind: Record<string, number> = {
      'catch-basin': 0.4,
      'drop-inlet': 0.35,
      drywell: 0.6,
      'infiltration-chamber': 0.72,
    }
    const clampedDepth =
      typeof n.structureDepthM === 'number' && Number.isFinite(n.structureDepthM)
        ? Math.max(minDepthByKind[n.equipmentKind] ?? 0.4, n.structureDepthM)
        : undefined

    out.push({
      id: n.id,
      kind: n.equipmentKind,
      name: typeof n.name === 'string' && n.name.length > 0 ? n.name : undefined,
      position: pos,
      rimElevationY:
        typeof n.rimElevationY === 'number' && Number.isFinite(n.rimElevationY)
          ? n.rimElevationY
          : pos[1],
      invertElevationY:
        typeof n.invertElevationY === 'number' && Number.isFinite(n.invertElevationY)
          ? n.invertElevationY
          : undefined,
      sumpDepthM:
        typeof n.sumpDepthM === 'number' && Number.isFinite(n.sumpDepthM)
          ? n.sumpDepthM
          : undefined,
      structureDepthM: clampedDepth,
      contributingAreaSqft:
        typeof n.contributingAreaSqft === 'number' && Number.isFinite(n.contributingAreaSqft)
          ? n.contributingAreaSqft
          : undefined,
      runoffCoeff:
        typeof n.runoffCoeff === 'number' && Number.isFinite(n.runoffCoeff)
          ? n.runoffCoeff
          : undefined,
      storageVolumeCuFt:
        typeof n.storageVolumeCuFt === 'number' && Number.isFinite(n.storageVolumeCuFt)
          ? n.storageVolumeCuFt
          : undefined,
      infiltrationRateInPerHr:
        typeof n.infiltrationRateInPerHr === 'number' && Number.isFinite(n.infiltrationRateInPerHr)
          ? n.infiltrationRateInPerHr
          : undefined,
      outletTargetId:
        typeof n.outletTargetId === 'string' && n.outletTargetId.length > 0
          ? n.outletTargetId
          : typeof meta?.outletTargetId === 'string' && meta.outletTargetId.length > 0
            ? meta.outletTargetId
            : undefined,
    })
  }

  return out
}

/**
 * Extract building footprint polygons (2D XZ) from the scene anatomy so exterior storm-drain runs
 * detour cleanly around house foundations instead of cutting underneath slabs.
 */
export function extractSceneBuildingFootprints(
  nodes: Readonly<Record<string, SceneNodeLike>>,
  levelId: string | null = null,
): Vec2[][] {
  const anatomy = compileBuildingAnatomy(nodes)
  const targetLevelId = levelId ?? anatomy.levelIds[0] ?? null
  const fp = anatomy.getFootprint(targetLevelId)
  const polys: Vec2[][] = []

  if (fp.boundedFaces.length > 0) {
    for (const face of fp.boundedFaces) {
      if (face.length >= 3) polys.push([...face])
    }
  } else if (fp.roomPolygons.length > 0) {
    for (const room of fp.roomPolygons) {
      if (room.polygon.length >= 3) polys.push([...room.polygon])
    }
  } else if (fp.bounds) {
    const b = fp.bounds
    if (b.maxX > b.minX + 0.1 && b.maxZ > b.minZ + 0.1) {
      polys.push([
        [b.minX, b.minZ],
        [b.maxX, b.minZ],
        [b.maxX, b.maxZ],
        [b.minX, b.maxZ],
      ])
    }
  }
  return polys
}

/**
 * Derive a lightweight grade elevation sampler `(x, z) => gradeY` from any `surfaces:site-grade` node
 * present in the scene, defaulting cleanly to `defaultGradeY` (`0`).
 */
export function extractSceneSiteGradeSampler(
  nodes: Readonly<Record<string, SceneNodeLike>>,
  defaultGradeY = 0,
): {
  readonly hasSiteGradeNode: boolean
  readonly baseGradeY: number
  readonly sampleGradeY: (x: number, z: number) => number
} {
  for (const n of Object.values(nodes)) {
    if (n.type !== 'surfaces:site-grade' || n.visible === false) continue
    const datumY = finiteOr(n.datumElevationM ?? n.baseElevationM ?? n.elevationY, defaultGradeY)
    const slopePct = finiteOr(n.slopePct ?? n.gradeSlopePct, 0)
    const dirX = finiteOr((n.slopeDirection as readonly number[] | undefined)?.[0], 0)
    const dirZ = finiteOr((n.slopeDirection as readonly number[] | undefined)?.[1], 0)
    const dirLen = Math.hypot(dirX, dirZ)
    const ux = dirLen > 1e-6 ? dirX / dirLen : 0
    const uz = dirLen > 1e-6 ? dirZ / dirLen : 0
    const originX = finiteOr((n.position as readonly number[] | undefined)?.[0], 0)
    const originZ = finiteOr((n.position as readonly number[] | undefined)?.[2], 0)
    const slopeRatio = slopePct / 100
    return {
      hasSiteGradeNode: true,
      baseGradeY: datumY,
      sampleGradeY: (x: number, z: number) =>
        datumY - ((x - originX) * ux + (z - originZ) * uz) * slopeRatio,
    }
  }

  return {
    hasSiteGradeNode: false,
    baseGradeY: defaultGradeY,
    sampleGradeY: () => defaultGradeY,
  }
}

/**
 * Plan and route a complete civil Storm-Drain (`SD`) gravity pipe network across all civil storm
 * structures (`catch-basin`, `drop-inlet`, `drywell`, `infiltration-chamber`) in a Pascal scene.
 */
export function planStormDrainNetwork(
  nodes: Readonly<Record<string, SceneNodeLike>>,
  options: PlanStormDrainNetworkOptions = {},
): PlanStormDrainNetworkResult {
  const levelId = options.levelId ?? null
  const structures = extractSceneStormStructures(nodes, levelId, options.structureIds)
  const structureCount = structures.length

  if (options.outfallPoint && Array.isArray(options.outfallPoint) && options.outfallPoint.length >= 3) {
    structures.push({
      id: 'sd_outfall_virtual',
      kind: 'outfall',
      name: 'Municipal Storm Outfall',
      position: options.outfallPoint,
      rimElevationY: options.outfallPoint[1],
      invertElevationY: options.outfallPoint[1],
    })
  }

  const buildingFootprints = extractSceneBuildingFootprints(nodes, levelId)
  const gradeInfo = extractSceneSiteGradeSampler(nodes, 0)

  // Build shared TradeOccupancyGrid containing structural members & existing underground utility runs
  const anatomy = compileBuildingAnatomy(nodes)
  const occupancy = new TradeOccupancyGrid(
    anatomy.createOccupancyGrid(levelId, { forTrade: 'plumbing' }).obstacles,
  )

  const network = routeStormDrainNetwork({
    structures,
    material: options.material ?? 'hdpe-storm',
    minPipeSize: options.minPipeSize ?? '6"',
    rainfallInPerHr: options.rainfallInPerHr ?? 4.0,
    designRainfallIn: options.designRainfallIn ?? 1.5,
    drawdownHours: options.drawdownHours ?? 2.0,
    defaultRunoffCoeff: options.defaultRunoffCoeff ?? 0.85,
    junctionDropM: options.junctionDropM ?? 0.03,
    buildingFootprints,
    footprintMarginM: options.footprintMarginM ?? 0.45,
    occupancy,
    reserveOnCommit: true,
    gradeElevationAt: gradeInfo.hasSiteGradeNode ? gradeInfo.sampleGradeY : undefined,
    defaultGradeY: gradeInfo.baseGradeY,
    requiredMinCoverM: options.requiredMinCoverM ?? 0.6096,
  })

  const idPrefix = options.idPrefix ?? 'plumbpipe_sd'
  let seq = 1
  const nextId = (): string => {
    while (nodes[`${idPrefix}_${seq}`]) seq += 1
    return `${idPrefix}_${seq++}`
  }

  const structNameById = new Map(
    structures.map((s) => [s.id, s.name ?? STORM_STRUCTURE_DEFAULT_SPECS[s.kind].label]),
  )
  const schedById = new Map(network.structureSchedule.map((s) => [s.id, s]))

  const pipeRuns: PlannedStormPipeRunSpec[] = network.runs.map((run) => {
    const srcName = structNameById.get(run.fromId) ?? run.fromId
    const dstName = structNameById.get(run.toId) ?? run.toId
    const srcSched = schedById.get(run.fromId)
    return {
      id: nextId(),
      name: `Storm Drain ${run.nominalSize} (${srcName} -> ${dstName})`,
      parentId: levelId,
      path: run.path,
      system: 'storm-drain',
      material: run.material,
      nominalSize: run.nominalSize,
      slopeInPerFt: run.slopeInPerFt,
      sourceNodeId: run.fromId,
      ...(run.toId !== 'sd_outfall_virtual' ? { targetNodeId: run.toId } : {}),
      hasCleanout: true,
      xraySubSlab: true,
      contributingAreaSqft: srcSched?.cumulativeAreaSqft ?? 0,
      stormFlowCfs: run.hydraulics.designFlowCfs,
      hasConcreteBlanket: run.needsConcreteBlanket,
    }
  })

  return {
    network,
    pipeRuns,
    structureCount,
  }
}

/**
 * Compute the set of storm structure IDs whose routed visible `storm-drain` pipe graph reaches an
 * exterior municipal/daylight outfall (`targetNodeId` absent or pointing outside the scene).
 *
 * Handles both multi-outlet branches (e.g., drywell equalizer + daylight overflow) and storm
 * lateral-to-trunk pipe tie-ins (`sd_lateral.targetNodeId === sd_trunk.id`).
 */
export function getStormOutfallReachableIds(
  nodes: Readonly<Record<string, SceneNodeLike>>,
  stormStructures: readonly StormDrainStructure[],
): ReadonlySet<string> {
  const structIdSet = new Set(stormStructures.map((s) => s.id))
  const outgoing = new Map<string, Array<string | null>>()
  const addEdge = (fromId: string, toId: string | null) => {
    let list = outgoing.get(fromId)
    if (!list) {
      list = []
      outgoing.set(fromId, list)
    }
    list.push(toId)
  }

  for (const n of Object.values(nodes)) {
    if (n.type !== 'plumbing:pipe-run' || n.visible === false || n.system !== 'storm-drain') continue
    const target = typeof n.targetNodeId === 'string' && n.targetNodeId.length > 0 ? n.targetNodeId : null
    if (typeof n.sourceNodeId === 'string' && n.sourceNodeId.length > 0) {
      addEdge(n.sourceNodeId, target)
    }
    addEdge(n.id, target)
  }

  const reachesOutfall = (startId: string): boolean => {
    const queue: string[] = [startId]
    const visited = new Set<string>([startId])
    while (queue.length > 0) {
      const cur = queue.shift()!
      const nexts = outgoing.get(cur)
      if (!nexts) continue
      for (const next of nexts) {
        if (!next || !nodes[next]) return true
        const nextNode = nodes[next]
        const isStormPipe =
          nextNode.type === 'plumbing:pipe-run' &&
          nextNode.visible !== false &&
          nextNode.system === 'storm-drain'
        if ((structIdSet.has(next) || isStormPipe) && !visited.has(next)) {
          visited.add(next)
          queue.push(next)
        }
      }
    }
    return false
  }

  const out = new Set<string>()
  for (const s of stormStructures) {
    if (reachesOutfall(s.id)) out.add(s.id)
  }
  return out
}
