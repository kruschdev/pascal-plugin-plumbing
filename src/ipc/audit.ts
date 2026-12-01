/**
 * Live IPC / UPC / IFGC / IRC + NEC 110.26(E) & Cross-Trade Electrical Coordination Auditor (`src/ipc/audit.ts`).
 * WeakMap-memoized per scene nodes object reference for zero-jank live React re-renders.
 *
 * Framework-free: zero React, Three.js, or `@pascal-app/*` imports.
 */

import { evaluatePlacementCandidate, resolveLevelBuildingId } from '@kruschdev/pascal-mep-kernel'
import {
  type BonesPlumbingContext,
  type SceneNodeLike,
  checkWetWallPipeFit,
  computePipeFramingPenetrations,
  extractBonesPlumbingContext,
  getLowerWalledLevelIds,
  resolveEffectiveWallThicknessM,
  resolveNodeLevelId,
} from './framing-interop'
import {
  type PlumbingObstacle,
  type WallSegment2D,
  countPathElbows,
  detectPlumbingClashes,
  extractPlumbingObstacles,
  extractWallSegments,
  measureDrainPathSlope,
  polylineHorizontalLengthM,
  polylineLengthM,
} from './routing'
import { IPC_RULE_THRESHOLDS, getIpcRuleById } from './rules'
import { buildElectricalCoordination } from './schedule'
import {
  calculateSupplyHydraulics,
  checkDryerVentRun,
  checkTrapArmDistance,
  computeFuelGasDevelopedLengths,
  getMinRequiredDrainSlopeInPerFt,
  sizeBuildingDrain,
  sizeDrainBranch,
  sizeFuelGasPipe,
  wsfuToGpm,
} from './sizing'
import {
  type CodeEdition,
  FIXTURE_SPECS,
  type FixtureKind,
  METERS_TO_FEET,
  METERS_TO_INCHES,
  type OccupancyType,
  PIPE_NOMINAL_INCHES,
  type PipeMaterial,
  type PipeNominalSize,
  type PlumbingSystem,
  comparePipeSizes,
  getPipeOuterDiameterM,
  round2,
} from './tables'

export type PlumbingAuditSeverity = 'error' | 'warning' | 'info'

export type PlumbingAuditFinding = {
  id: string
  severity: PlumbingAuditSeverity
  codeRef: string
  title: string
  detail: string
  suggestedFix: string
  nodeIds: string[]
}

export type PlumbingAuditResult = {
  codeEdition: CodeEdition
  errorCount: number
  warningCount: number
  infoCount: number
  findings: PlumbingAuditFinding[]
}

const auditCache = new WeakMap<Readonly<Record<string, SceneNodeLike>>, Map<string, PlumbingAuditResult>>()

function resolveNodeBuildingKey(
  nodes: Readonly<Record<string, SceneNodeLike>>,
  node: SceneNodeLike,
): string {
  const lvlId = resolveNodeLevelId(nodes, node)
  if (lvlId && nodes[lvlId]) {
    return resolveLevelBuildingId(nodes, nodes[lvlId]) ?? '__default_building__'
  }
  if (typeof node.parentId === 'string' && nodes[node.parentId]?.type === 'building') {
    return node.parentId
  }
  return '__default_building__'
}

export function auditScenePlumbing(
  nodes: Readonly<Record<string, SceneNodeLike>>,
  options: { codeEdition?: CodeEdition; occupancy?: OccupancyType } = {},
): PlumbingAuditResult {
  const codeEdition = options.codeEdition ?? 'IPC-2021'
  const cacheKey = `${codeEdition}|${options.occupancy ?? '__auto__'}`

  let byEdition = auditCache.get(nodes)
  if (!byEdition) {
    byEdition = new Map()
    auditCache.set(nodes, byEdition)
  }
  const cached = byEdition.get(cacheKey)
  if (cached) return cached

  const all = Object.values(nodes)
  const fixtures = all.filter((n) => n.type === 'plumbing:fixture')
  const commercialBuildingKeys = new Set<string>()
  for (const f of fixtures) {
    const k = f.fixtureKind as FixtureKind | undefined
    if (k && FIXTURE_SPECS[k]?.commercialOnly) {
      commercialBuildingKeys.add(resolveNodeBuildingKey(nodes, f))
    }
  }
  const getFlushTypeForBuilding = (bldgKey: string): 'flushometer' | 'flush-tank' => {
    const occ: OccupancyType =
      options.occupancy ?? (commercialBuildingKeys.has(bldgKey) ? 'commercial' : 'residential')
    return occ === 'commercial' ? 'flushometer' : 'flush-tank'
  }

  const findings: PlumbingAuditFinding[] = []
  let seq = 1
  const push = (f: Omit<PlumbingAuditFinding, 'id'>) => {
    findings.push({ id: `ipc_finding_${seq++}`, ...f })
  }

  const equipment = all.filter((n) => n.type === 'plumbing:equipment')
  const pipeRuns = all.filter((n) => n.type === 'plumbing:pipe-run')
  const buildingsWithElectricalPanel = new Set<string>()
  for (const n of all) {
    if (n.type === 'electrical:panel') {
      buildingsWithElectricalPanel.add(resolveNodeBuildingKey(nodes, n))
    }
  }

  // Per-level spatial context caches so multi-story scenes never mix level-local coordinates across floors
  const wallsByLevel = new Map<string, WallSegment2D[]>()
  const wallMapByLevel = new Map<string, Map<string, WallSegment2D>>()
  const bonesByLevel = new Map<string, BonesPlumbingContext>()
  const obstaclesByLevel = new Map<string, PlumbingObstacle[]>()

  const getWallsForLevel = (lvlId: string | null): WallSegment2D[] => {
    const key = lvlId ?? '__all__'
    let list = wallsByLevel.get(key)
    if (!list) {
      list = extractWallSegments(nodes, lvlId)
      wallsByLevel.set(key, list)
    }
    return list
  }
  const getWallMapForLevel = (lvlId: string | null): Map<string, WallSegment2D> => {
    const key = lvlId ?? '__all__'
    let m = wallMapByLevel.get(key)
    if (!m) {
      m = new Map(getWallsForLevel(lvlId).map((w) => [w.id, w]))
      wallMapByLevel.set(key, m)
    }
    return m
  }
  const getBonesForLevel = (lvlId: string | null): BonesPlumbingContext => {
    const key = lvlId ?? '__all__'
    let ctx = bonesByLevel.get(key)
    if (!ctx) {
      ctx = extractBonesPlumbingContext(nodes, lvlId)
      bonesByLevel.set(key, ctx)
    }
    return ctx
  }
  const getObstaclesForLevel = (lvlId: string | null): PlumbingObstacle[] => {
    const key = lvlId ?? '__all__'
    let obs = obstaclesByLevel.get(key)
    if (!obs) {
      obs = extractPlumbingObstacles(nodes, lvlId)
      obstaclesByLevel.set(key, obs)
    }
    return obs
  }

  // 1. Fixture-level checks & per-building closed-system equipment flags
  const buildingsWithExpansionTank = new Set<string>()
  const buildingsWithMainShutoff = new Set<string>()
  for (const e of equipment) {
    const bldgKey = resolveNodeBuildingKey(nodes, e)
    if (e.equipmentKind === 'expansion-tank') buildingsWithExpansionTank.add(bldgKey)
    if (e.equipmentKind === 'main-shutoff-prv') buildingsWithMainShutoff.add(bldgKey)
  }

  for (const fix of fixtures) {
    const kind = (fix.fixtureKind as FixtureKind) || 'lavatory'
    if (kind === 'hose-bibb' && fix.hasVacuumBreaker === false) {
      push({
        severity: 'error',
        codeRef: 'IPC 608.15.4.2',
        title: 'Hose bibb missing anti-siphon vacuum breaker',
        detail: `${fix.name ?? fix.id} has no backflow/vacuum breaker protection.`,
        suggestedFix: 'Enable frost-proof anti-siphon vacuum breaker on exterior hose bibb.',
        nodeIds: [fix.id],
      })
    }
    const spec = FIXTURE_SPECS[kind]
    if (spec?.needsPTrap && fix.hasPTrap === false) {
      push({
        severity: 'error',
        codeRef: 'IPC 1002.1',
        title: 'Drain fixture missing P-trap',
        detail: `${fix.name ?? fix.id} requires a dedicated trap to block sewer gas.`,
        suggestedFix: `Install ${spec.minTrapIn ?? '1-1/2"'} P-trap at fixture outlet.`,
        nodeIds: [fix.id],
      })
    }
  }

  // 2. Equipment-level checks (Water Heaters, HPWH clearance, Expansion Tank, T&P, Drain Pan)
  for (const eq of equipment) {
    const kind = String(eq.equipmentKind ?? '')
    const isWaterHeater = kind.startsWith('water-heater-')
    if (isWaterHeater) {
      const eqBldgKey = resolveNodeBuildingKey(nodes, eq)
      if (
        eq.hasExpansionTank === false &&
        !buildingsWithExpansionTank.has(eqBldgKey) &&
        buildingsWithMainShutoff.has(eqBldgKey)
      ) {
        push({
          severity: 'warning',
          codeRef: 'IPC 607.3',
          title: 'Closed domestic system missing thermal expansion tank',
          detail: `${eq.name ?? eq.id} is downstream of a PRV/check valve without an expansion tank.`,
          suggestedFix: 'Add a 2 gal (<= 50 gal WH) or 4.5 gal (> 50 gal WH) expansion tank on cold inlet.',
          nodeIds: [eq.id],
        })
      }
      if (eq.hasTpDischarge === false) {
        push({
          severity: 'error',
          codeRef: 'IPC 504.6',
          title: 'Water heater missing T&P relief discharge pipe',
          detail: `${eq.name ?? eq.id} requires a full-size 3/4" copper/CPVC T&P discharge line to exterior or approved drain.`,
          suggestedFix: 'Route 3/4" T&P discharge line downward to within 6" of floor/exterior.',
          nodeIds: [eq.id],
        })
      }
      if (eq.hasDrainPan === false) {
        push({
          severity: 'warning',
          codeRef: 'IPC 504.7',
          title: 'Water heater missing drain pan',
          detail: `${eq.name ?? eq.id} has no safety drain pan configured.`,
          suggestedFix: 'Install a >= 1.5" deep drain pan with 3/4" drain line where leakage could cause damage.',
          nodeIds: [eq.id],
        })
      }
      if (kind === 'water-heater-hpwh' && typeof eq.roomVolumeCuFt === 'number' && eq.roomVolumeCuFt < 700) {
        push({
          severity: 'warning',
          codeRef: 'Manufacturer / IMC 304',
          title: 'Heat pump water heater room < 700 cu ft',
          detail: `${eq.name ?? eq.id} room volume (${eq.roomVolumeCuFt} cu ft) is below the 700 cu ft unconditioned air minimum.`,
          suggestedFix: 'Relocate HPWH to garage/larger room or add louvered door / ducted intake.',
          nodeIds: [eq.id],
        })
      }
    }
  }

  // 3. Pipe-run checks (DWV slope, sanitary tee, trap arm, vent flood rim, wet-wall 2x6, velocity, gas, dryer vent, clashes)
  const ventedFixtureIds = new Set<string>()
  for (const r of pipeRuns) {
    if (r.system === 'dwv-vent' && typeof r.sourceNodeId === 'string') {
      ventedFixtureIds.add(r.sourceNodeId)
    }
  }

  const wcCountByLevel = new Map<string, number>()
  for (const fix of fixtures) {
    if (fix.fixtureKind === 'water-closet') {
      const lvlKey = resolveNodeLevelId(nodes, fix) ?? '__root__'
      wcCountByLevel.set(lvlKey, (wcCountByLevel.get(lvlKey) ?? 0) + 1)
    }
  }

  const dwvStateByLevel = new Map<
    string,
    { hasAnyDwvDrain: boolean; hasAnyCleanout: boolean; hasMainVentStack: boolean; sampleDrainIds: string[] }
  >()
  const getLevelDwvState = (lvlKey: string) => {
    let st = dwvStateByLevel.get(lvlKey)
    if (!st) {
      st = { hasAnyDwvDrain: false, hasAnyCleanout: false, hasMainVentStack: false, sampleDrainIds: [] }
      dwvStateByLevel.set(lvlKey, st)
    }
    return st
  }

  const drainSlopeSmallRule = getIpcRuleById('ipc-704-1-drain-slope-small')
  const drainSlopeLargeRule = getIpcRuleById('ipc-704-1-drain-slope-large')
  const dryVentHeightRule = getIpcRuleById('ipc-905-5-dry-vent-height')
  const mainVentStackRule = getIpcRuleById('ipc-903-1-main-vent-stack')
  const cleanoutIntervalRule = getIpcRuleById('ipc-708-1-cleanout-interval')
  const wetWallFitRule = getIpcRuleById('irc-r602-6-wet-wall-fit')
  const dryerVentRule = getIpcRuleById('irc-m1502-4-dryer-vent')
  const dryerVentMaterialRule = getIpcRuleById('irc-m1502-4-1-dryer-vent-material')
  const fuelGasMaxLenRule = getIpcRuleById('ifgc-402-4-fuel-gas-max-len')

  const gasDevelopedByRunId = computeFuelGasDevelopedLengths(
    pipeRuns
      .filter((r) => r.system === 'fuel-gas')
      .map((r) => {
        const p = Array.isArray(r.path)
          ? (r.path as ReadonlyArray<readonly [number, number, number]>)
          : []
        return {
          id: r.id,
          lengthFt: polylineLengthM(p) * METERS_TO_FEET,
          ...(typeof r.sourceNodeId === 'string' && r.sourceNodeId ? { sourceNodeId: r.sourceNodeId } : {}),
          ...(typeof r.targetNodeId === 'string' && r.targetNodeId ? { targetNodeId: r.targetNodeId } : {}),
        }
      }),
  ).byRunId

  for (const run of pipeRuns) {
    const system = (run.system as PlumbingSystem) || 'cold-water'
    const material = (run.material as PipeMaterial) || 'pex-a'
    const size = (run.nominalSize as PipeNominalSize) || '1/2"'
    const nominalIn = PIPE_NOMINAL_INCHES[size] ?? 0.5
    const path = Array.isArray(run.path)
      ? (run.path as ReadonlyArray<readonly [number, number, number]>)
      : []
    const runAnchorPos: readonly [number, number, number] = path[0] ?? [0, 0, 0]
    const lengthFt = polylineLengthM(path) * METERS_TO_FEET
    const pipeRadiusM = getPipeOuterDiameterM(size, material) / 2
    const runLevelId = resolveNodeLevelId(nodes, run)
    const runLevelKey = runLevelId ?? '__root__'
    const lvlState = getLevelDwvState(runLevelKey)

    if (run.hasCleanout === true) lvlState.hasAnyCleanout = true
    if (run.isMainVentStack === true) {
      lvlState.hasMainVentStack = true
      const stackEval = evaluatePlacementCandidate(
        [mainVentStackRule],
        {
          id: run.id,
          kind: 'plumbing:pipe-run',
          system: 'dwv-main-vent-stack',
          pos: runAnchorPos,
          nominalSizeIn: nominalIn,
        },
        'audit',
      )
      if (!stackEval.legal) {
        push({
          severity: mainVentStackRule.severity,
          codeRef: mainVentStackRule.codeRef,
          title: `Main vent stack (${size}) below ${IPC_RULE_THRESHOLDS.mainVentStackMinNominalIn}" minimum diameter`,
          detail: `${run.name ?? run.id} is marked as a main vent stack but is sized ${size} instead of at least ${IPC_RULE_THRESHOLDS.mainVentStackMinNominalIn}".`,
          suggestedFix: mainVentStackRule.suggestedFix,
          nodeIds: [run.id],
        })
      }
    }

    // Structural & NEC 110.26(E) obstacle clashes (strictly same-level, deduplicated by base obstacle nodeId)
    if (path.length >= 2) {
      const clashes = detectPlumbingClashes(path, getObstaclesForLevel(runLevelId), pipeRadiusM)
      const reportedObsIds = new Set<string>()
      for (const obs of clashes) {
        const obsNodeId = obs.nodeId ?? obs.id.replace(/:seg\d+$/, '')
        if (reportedObsIds.has(obsNodeId)) continue
        reportedObsIds.add(obsNodeId)
        if (obs.category === 'electrical-dedicated-space') {
          push({
            severity: 'error',
            codeRef: 'NEC 110.26(E)',
            title: 'Plumbing pipe invades electrical panel dedicated overhead space',
            detail: `${run.name ?? run.id} passes directly above ${obs.label}.`,
            suggestedFix: 'Reroute pipe horizontally clear of the electrical panel footprint or install drip-shield protection above structural ceiling.',
            nodeIds: [run.id, obsNodeId],
          })
        } else {
          push({
            severity: 'error',
            codeRef: 'IRC R602 / Structural',
            title: 'Pipe run collides with structural member',
            detail: `${run.name ?? run.id} intersects ${obs.label}.`,
            suggestedFix: 'Offset pipe around structural beam or column; never cut primary structural members.',
            nodeIds: [run.id, obsNodeId],
          })
        }
      }
    }

    // Wet-wall cavity check (2x4 vs 2x6 for >= 3" DWV, honoring Bones/Structural load-bearing overrides)
    const levelWallMap = getWallMapForLevel(runLevelId)
    const levelWalls = getWallsForLevel(runLevelId)
    const bonesCtx = getBonesForLevel(runLevelId)
    if (typeof run.wallId === 'string' && levelWallMap.has(run.wallId)) {
      const wall = levelWallMap.get(run.wallId)!
      const wallRule = bonesCtx.wallRules.get(wall.id)
      const effectiveWallThicknessM = resolveEffectiveWallThicknessM(wall.thicknessM, bonesCtx, wallRule)
      const declarativeWallFit = evaluatePlacementCandidate(
        [wetWallFitRule],
        {
          id: run.id,
          kind: 'plumbing:pipe-run',
          system,
          pos: runAnchorPos,
          nominalSizeIn: nominalIn,
          wallThicknessM: effectiveWallThicknessM,
        },
        'audit',
      )
      const fit = checkWetWallPipeFit({
        wallThicknessM: effectiveWallThicknessM,
        pipeSize: size,
        material,
        isLoadBearing: wallRule?.isLoadBearing ?? false,
      })
      if (!declarativeWallFit.legal || !fit.fits) {
        const reason = fit.reason ?? declarativeWallFit.violations[0]?.message ?? wetWallFitRule.title
        push({
          severity: wetWallFitRule.severity,
          codeRef: !fit.fits ? fit.codeRef : wetWallFitRule.codeRef,
          title: `Wet wall too thin for ${size} ${material.toUpperCase()} pipe`,
          detail: `${run.name ?? run.id} inside wall ${wall.id}: ${reason}`,
          suggestedFix: wetWallFitRule.suggestedFix,
          nodeIds: [run.id, wall.id],
        })
      }
    }

    // Horizontal stud-bore compliance check (IRC R602.6: <= 40% load-bearing / <= 60% non-load-bearing stud depth)
    if (path.length >= 2 && levelWalls.length > 0) {
      const penetrations = computePipeFramingPenetrations({
        pipeRunId: run.id,
        path,
        pipeSize: size,
        material,
        walls: levelWalls,
        bonesContext: bonesCtx,
      })
      const reportedStudWalls = new Set<string>()
      for (const pen of penetrations) {
        if (pen.memberKind !== 'stud' || pen.codeCompliant) continue
        const wallKey = pen.wallId ?? '__unknown_wall__'
        if (reportedStudWalls.has(wallKey)) continue
        reportedStudWalls.add(wallKey)
        push({
          severity: 'error',
          codeRef: 'IRC R602.6',
          title: `Horizontal stud bore (${pen.holeSawIn}" hole, ${pen.borePctOfStud}% of stud) violates IRC R602.6`,
          detail: `${run.name ?? run.id} bores horizontally through ${pen.memberLabel}${pen.wallId ? ` in wall ${pen.wallId}` : ''}${pen.note ? `: ${pen.note}` : '.'}`,
          suggestedFix:
            'Reroute pipe below floor joists, through the top-plate chase, or upgrade to a 2x6 non-load-bearing wet wall / soffit chase.',
          nodeIds: pen.wallId ? [run.id, pen.wallId] : [run.id],
        })
      }
    }

    // DWV Drain checks
    if (system === 'dwv-drain') {
      lvlState.hasAnyDwvDrain = true
      if (lvlState.sampleDrainIds.length < 1) lvlState.sampleDrainIds.push(run.id)

      // IPC Table 710.1(1) / 710.1(2) DFU & water-closet drain sizing check
      const slopeInfo = path.length >= 2 ? measureDrainPathSlope(path) : null
      const dfuLoad = typeof run.dfuLoad === 'number' && run.dfuLoad > 0 ? run.dfuLoad : 0
      const srcNode = typeof run.sourceNodeId === 'string' ? nodes[run.sourceNodeId] : undefined
      const isMainBuildingDrain =
        Boolean(srcNode?.type === 'plumbing:pipe-run' && srcNode.isMainVentStack === true) ||
        /building drain|main drain/i.test(String(run.name ?? ''))
      const servesWaterCloset = Boolean(
        srcNode?.type === 'plumbing:fixture' && srcNode.fixtureKind === 'water-closet',
      )
      const levelWcCount = (() => {
        if (typeof run.waterClosetCount === 'number' && Number.isFinite(run.waterClosetCount)) {
          return Math.max(0, Math.round(run.waterClosetCount))
        }
        let count = wcCountByLevel.get(runLevelKey) ?? 0
        if (runLevelKey !== '__root__') {
          for (const [otherLvl, otherWcs] of wcCountByLevel.entries()) {
            if (otherLvl !== runLevelKey && otherLvl !== '__root__' && getLowerWalledLevelIds(nodes, otherLvl).includes(runLevelKey)) {
              count += otherWcs
            }
          }
        }
        return count
      })()
      if (isMainBuildingDrain && (dfuLoad > 0 || levelWcCount > 0)) {
        const rawSlopeInPerFt =
          typeof run.slopeInPerFt === 'number' && run.slopeInPerFt > 0
            ? run.slopeInPerFt
            : (slopeInfo?.overallSlopeInPerFt ?? 0.25)
        const effectiveSlope: 0.125 | 0.25 | 0.5 =
          rawSlopeInPerFt < 0.25 ? 0.125 : rawSlopeInPerFt >= 0.5 ? 0.5 : 0.25
        const drainSizing = sizeBuildingDrain({
          totalDfu: dfuLoad,
          slopeInPerFt: effectiveSlope,
          hasWaterCloset: levelWcCount > 0,
          waterClosetCount: levelWcCount,
          codeEdition,
        })
        if (comparePipeSizes(size, drainSizing.recommendedSize) < 0 || dfuLoad > drainSizing.maxAllowedDfuAtSize) {
          push({
            severity: 'error',
            codeRef: drainSizing.codeRef,
            title: `Building drain (${size}) undersized for ${dfuLoad} DFU`,
            detail: `${run.name ?? run.id} (${size} carrying ${dfuLoad} DFU${levelWcCount > 0 ? `, ${levelWcCount} WC(s)` : ''}) requires at least ${drainSizing.recommendedSize} (max ${drainSizing.maxAllowedDfuAtSize} DFU).`,
            suggestedFix: `Upsize building drain to at least ${drainSizing.recommendedSize} per ${drainSizing.codeRef}.`,
            nodeIds: [run.id],
          })
        }
      } else if (!isMainBuildingDrain && (dfuLoad > 0 || servesWaterCloset)) {
        const drainSizing = sizeDrainBranch({
          dfu: dfuLoad,
          hasWaterCloset: servesWaterCloset,
          waterClosetCount: servesWaterCloset ? 1 : 0,
          codeEdition,
        })
        if (comparePipeSizes(size, drainSizing.recommendedSize) < 0 || dfuLoad > drainSizing.maxAllowedDfuAtSize) {
          push({
            severity: 'error',
            codeRef: drainSizing.codeRef,
            title: servesWaterCloset && comparePipeSizes(size, '3"') < 0
              ? `Water closet drain (${size}) below 3" minimum`
              : `DWV drain branch (${size}) undersized for ${dfuLoad} DFU`,
            detail: `${run.name ?? run.id} (${size}, ${dfuLoad} DFU${servesWaterCloset ? ', serves water closet' : ''}) requires at least ${drainSizing.recommendedSize}.`,
            suggestedFix: `Upsize horizontal drain branch to at least ${drainSizing.recommendedSize} per ${drainSizing.codeRef}.`,
            nodeIds: [run.id],
          })
        }
      }

      const requiredSlope = getMinRequiredDrainSlopeInPerFt(size)
      const isLargeDrain = requiredSlope <= IPC_RULE_THRESHOLDS.drainSlopeLargeInPerFt
      const slopeRule = isLargeDrain ? drainSlopeLargeRule : drainSlopeSmallRule
      const minSlope = slopeRule.params.minSlopeInPerFt!
      if (slopeInfo) {
        if (slopeInfo.hasUphillSegment) {
          push({
            severity: slopeRule.severity,
            codeRef: slopeRule.codeRef,
            title: 'DWV drain routes uphill (gravity flow violated)',
            detail: `${run.name ?? run.id} contains an upward-sloping drainage segment.`,
            suggestedFix: `Re-slope drain continuously downward at >= ${minSlope}"/ft toward the building drain.`,
            nodeIds: [run.id],
          })
        } else if (slopeInfo.horizontalSegments > 0) {
          const slopeEval = evaluatePlacementCandidate(
            [slopeRule],
            {
              id: run.id,
              kind: 'plumbing:pipe-run',
              system: isLargeDrain ? 'dwv-drain-large' : 'dwv-drain-small',
              pos: runAnchorPos,
              slopeInPerFt: slopeInfo.minSegmentSlopeInPerFt + 0.01,
            },
            'audit',
          )
          if (!slopeEval.legal) {
            push({
              severity: slopeRule.severity,
              codeRef: 'IPC Table 704.1',
              title: `DWV drain slope below ${minSlope}"/ft minimum`,
              detail: `${run.name ?? run.id} (${size}) measures ${slopeInfo.minSegmentSlopeInPerFt}"/ft (requires >= ${minSlope}"/ft).`,
              suggestedFix: `Increase downward pitch to at least ${minSlope}"/ft (${minSlope === 0.25 ? '2.08%' : '1.04%'}).`,
              nodeIds: [run.id],
            })
          }
        }
      }

      if (run.isHorizontalSanTee === true) {
        push({
          severity: 'error',
          codeRef: 'IPC Table 706.3',
          title: 'Sanitary tee prohibited on horizontal drainage turn',
          detail: `${run.name ?? run.id} uses a sanitary tee for horizontal-to-horizontal or vertical-to-horizontal drainage.`,
          suggestedFix: 'Replace sanitary tee with a 45° wye + eighth bend (combo) or long-sweep 90° elbow.',
          nodeIds: [run.id],
        })
      }

      let effectiveTrapArmFt: number | null =
        typeof run.trapArmLengthFt === 'number' && run.trapArmLengthFt > 0 ? run.trapArmLengthFt : null
      if (effectiveTrapArmFt === null && typeof run.sourceNodeId === 'string' && path.length >= 2) {
        const src = nodes[run.sourceNodeId]
        if (src && src.type === 'plumbing:fixture' && !ventedFixtureIds.has(src.id)) {
          const srcKind = (src.fixtureKind as FixtureKind) || 'lavatory'
          if (FIXTURE_SPECS[srcKind]?.needsPTrap) {
            const horizFt = round2(polylineHorizontalLengthM(path) * METERS_TO_FEET)
            if (horizFt > 0.25) effectiveTrapArmFt = horizFt
          }
        }
      }
      if (effectiveTrapArmFt !== null) {
        const trapCheck = checkTrapArmDistance(size, effectiveTrapArmFt)
        if (!trapCheck.ok) {
          push({
            severity: 'error',
            codeRef: trapCheck.codeRef,
            title: `Trap-arm length (${trapCheck.distanceFt} ft) exceeds ${trapCheck.maxAllowedFt} ft max`,
            detail: `${run.name ?? run.id} (${size}) exceeds maximum developed distance from trap weir to vent.`,
            suggestedFix: 'Move vent closer to trap, add an AAV (IPC 918), or upsize trap arm.',
            nodeIds: [run.id],
          })
        }
      }

      const cleanoutEval = evaluatePlacementCandidate(
        [cleanoutIntervalRule],
        {
          id: run.id,
          kind: 'plumbing:pipe-run',
          system: 'dwv-drain',
          pos: runAnchorPos,
          runLengthFt: lengthFt,
          hasCleanout: Boolean(run.hasCleanout),
        },
        'audit',
      )
      if (!cleanoutEval.legal) {
        push({
          severity: cleanoutIntervalRule.severity,
          codeRef: cleanoutIntervalRule.codeRef,
          title: `Building drain > ${IPC_RULE_THRESHOLDS.cleanoutMaxIntervalFt} ft without intermediate cleanout`,
          detail: `${run.name ?? run.id} spans ${round2(lengthFt)} ft without a cleanout.`,
          suggestedFix: cleanoutIntervalRule.suggestedFix,
          nodeIds: [run.id],
        })
      }
    }

    // Vent flood-level rim check (IPC 905.5 — single-source declarative rule)
    if (system === 'dwv-vent' && !run.isMainVentStack && typeof run.sourceNodeId === 'string') {
      const src = nodes[run.sourceNodeId]
      if (src && src.type === 'plumbing:fixture' && path.length >= 2) {
        const kind = (src.fixtureKind as FixtureKind) || 'lavatory'
        const floodRimM = FIXTURE_SPECS[kind]?.floodRimHeightM ?? 0.85
        const minHorizontalVentY = floodRimM + IPC_RULE_THRESHOLDS.ventMinAboveFloodRimM
        for (let i = 1; i < path.length; i++) {
          const a = path[i - 1]!
          const b = path[i]!
          const horiz = Math.hypot(b[0] - a[0], b[2] - a[2])
          if (horiz > 0.25) {
            const segMinY = Math.min(a[1], b[1])
            const ventEval = evaluatePlacementCandidate(
              [dryVentHeightRule],
              {
                id: run.id,
                kind: 'dwv-vent',
                pos: [a[0], segMinY + 0.005, a[2]],
                floodRimM,
              },
              'audit',
            )
            if (!ventEval.legal) {
              push({
                severity: dryVentHeightRule.severity,
                codeRef: dryVentHeightRule.codeRef,
                title: dryVentHeightRule.title,
                detail: `${run.name ?? run.id} runs horizontally at ${(segMinY * METERS_TO_INCHES).toFixed(1)}" AFF (minimum ${(minHorizontalVentY * METERS_TO_INCHES).toFixed(1)}" AFF).`,
                suggestedFix: dryVentHeightRule.suggestedFix,
                nodeIds: [run.id, src.id],
              })
              break
            }
          }
        }
      }
    }

    // Domestic water supply material & velocity checks
    if (system === 'cold-water' || system === 'hot-water' || system === 'hot-recirc') {
      if (material === 'pvc-dwv' || material === 'abs-dwv' || material === 'cast-iron') {
        push({
          severity: 'error',
          codeRef: 'IPC 605.4',
          title: `Non-potable DWV pipe material (${material.toUpperCase()}) used for domestic water`,
          detail: `${run.name ?? run.id} uses ${material} for pressurized ${system} distribution.`,
          suggestedFix: 'Switch domestic water piping to PEX-A, PEX-B, Type L/M copper, or CPVC per IPC 605.4.',
          nodeIds: [run.id],
        })
      } else if (
        material === 'pex-a' ||
        material === 'pex-b' ||
        material === 'copper-l' ||
        material === 'copper-m' ||
        material === 'cpvc'
      ) {
        const wsfu = typeof run.wsfuLoad === 'number' ? run.wsfuLoad : 0
        if (wsfu > 0) {
          // Hot-water and hot-recirc lines never serve flushometer water closets/urinals
          const bldgFlushType = getFlushTypeForBuilding(resolveNodeBuildingKey(nodes, run))
          const runFlushType = system === 'cold-water' ? bldgFlushType : 'flush-tank'
          const gpm = wsfuToGpm(wsfu, runFlushType)
          const hyd = calculateSupplyHydraulics({
            gpm,
            size,
            material,
            isHot: system === 'hot-water' || system === 'hot-recirc',
            lengthFt: Math.max(10, lengthFt),
          })
          if (!hyd.velocityOk) {
            push({
              severity: 'warning',
              codeRef: hyd.codeRef,
              title: `Water supply velocity (${hyd.velocityFps} ft/s) exceeds ${hyd.maxVelocityFps} ft/s limit`,
              detail: `${run.name ?? run.id} (${size} ${material.toUpperCase()} carrying ${wsfu} WSFU / ${hyd.gpm} GPM) risks erosion-corrosion and water hammer.`,
              suggestedFix: 'Upsize supply pipe one nominal trade size to keep velocity within code limits.',
              nodeIds: [run.id],
            })
          }
        }
      }
    }

    // Fuel Gas (IFGC 402.4 / 403 / 408.4 / 409.5 — single-source declarative max length & unified sizing floor)
    if (system === 'fuel-gas') {
      if (material !== 'black-iron' && material !== 'csst' && material !== 'copper-l') {
        push({
          severity: 'error',
          codeRef: 'IFGC 403',
          title: `Unapproved material (${material.toUpperCase()}) for indoor fuel gas piping`,
          detail: `${run.name ?? run.id} uses ${material} instead of Schedule 40 black iron or listed CSST.`,
          suggestedFix: 'Switch indoor fuel-gas piping to Schedule 40 black-iron or listed CSST per IFGC 403.',
          nodeIds: [run.id],
        })
      }
      const btuh = typeof run.gasBtuh === 'number' ? run.gasBtuh : 0
      const gasMat = material === 'csst' ? 'csst' : 'black-iron'
      const developedLenFt = gasDevelopedByRunId.get(run.id) ?? lengthFt
      const runLenFt = Math.max(IPC_RULE_THRESHOLDS.fuelGasMinSizingLengthAuditFt, developedLenFt)
      const gasLenEval = evaluatePlacementCandidate(
        [fuelGasMaxLenRule],
        {
          id: run.id,
          kind: 'plumbing:pipe-run',
          system: 'fuel-gas',
          pos: runAnchorPos,
          effectiveLengthFt: runLenFt,
        },
        'audit',
      )
      if (btuh > 0) {
        const sizing = sizeFuelGasPipe({
          totalBtuh: btuh,
          longestRunFt: runLenFt,
          material: gasMat,
        })
        if (!sizing.ok || !gasLenEval.legal) {
          const exceedsLen = !gasLenEval.legal || runLenFt > IPC_RULE_THRESHOLDS.fuelGasMaxEffectiveLengthFt
          push({
            severity: fuelGasMaxLenRule.severity,
            codeRef: sizing.codeRef,
            title: exceedsLen
              ? `Fuel gas run (${round2(developedLenFt)} ft) exceeds ${IPC_RULE_THRESHOLDS.fuelGasMaxEffectiveLengthFt} ft IFGC table limit`
              : `Fuel gas load (${Math.round(btuh / 1000)} kBTU/hr) exceeds max ${gasMat} table capacity`,
            detail: `${run.name ?? run.id} (${round2(developedLenFt)} ft developed ${gasMat}) exceeds ${sizing.codeRef} limits (max ${Math.round(sizing.capacityBtuh / 1000)} kBTU/hr ${exceedsLen ? `at <= ${IPC_RULE_THRESHOLDS.fuelGasMaxEffectiveLengthFt} ft` : `at ${round2(runLenFt)} ft`}).`,
            suggestedFix: fuelGasMaxLenRule.suggestedFix,
            nodeIds: [run.id],
          })
        } else if (comparePipeSizes(size, sizing.recommendedSize) < 0) {
          push({
            severity: 'error',
            codeRef: sizing.codeRef,
            title: `Fuel gas pipe (${size}) undersized for ${Math.round(btuh / 1000)} kBTU/hr`,
            detail: `${run.name ?? run.id} (${round2(developedLenFt)} ft developed ${gasMat}) requires at least ${sizing.recommendedSize}.`,
            suggestedFix: `Upsize gas line to ${sizing.recommendedSize} per ${sizing.codeRef}.`,
            nodeIds: [run.id],
          })
        }
      } else if (!gasLenEval.legal) {
        push({
          severity: fuelGasMaxLenRule.severity,
          codeRef: fuelGasMaxLenRule.codeRef,
          title: `Fuel gas run (${round2(developedLenFt)} ft) exceeds ${IPC_RULE_THRESHOLDS.fuelGasMaxEffectiveLengthFt} ft IFGC table limit`,
          detail: `${run.name ?? run.id} (${round2(developedLenFt)} ft developed ${gasMat}) exceeds ${IPC_RULE_THRESHOLDS.fuelGasMaxEffectiveLengthFt} ft table limit.`,
          suggestedFix: fuelGasMaxLenRule.suggestedFix,
          nodeIds: [run.id],
        })
      }
      if (run.hasSedimentTrap === false) {
        push({
          severity: 'error',
          codeRef: 'IFGC 408.4',
          title: 'Fuel gas appliance connection missing sediment trap (drip leg)',
          detail: `${run.name ?? run.id} lacks a sediment trap downstream of the appliance shutoff valve.`,
          suggestedFix: 'Install a vertical tee and >= 3" capped nipple sediment trap ahead of the appliance inlet.',
          nodeIds: [run.id],
        })
      }
      if (run.hasShutoffWithin6Ft === false) {
        push({
          severity: 'error',
          codeRef: 'IFGC 409.5',
          title: 'Fuel gas appliance missing shutoff valve within 6 ft',
          detail: `${run.name ?? run.id} does not indicate an accessible shutoff valve within 6 ft of the appliance.`,
          suggestedFix: 'Install an approved quarter-turn gas shutoff valve in the same room within 6 ft.',
          nodeIds: [run.id],
        })
      }
    }

    // Dryer Vent (IRC M1502.4 / M1502.4.1 / M1502.4.2 — single-source declarative rules)
    if (system === 'dryer-vent') {
      if (nominalIn < 4) {
        push({
          severity: 'error',
          codeRef: 'IRC M1502.4.2',
          title: `Dryer exhaust duct (${size}) below 4" minimum diameter`,
          detail: `${run.name ?? run.id} is sized ${size} instead of the required 4" nominal diameter.`,
          suggestedFix: 'Upsize dryer exhaust duct to 4" nominal smooth rigid metal per IRC M1502.4.2.',
          nodeIds: [run.id],
        })
      }
      const { elbows90, elbows45 } = countPathElbows(path)
      const check = checkDryerVentRun({ lengthFt, elbows90, elbows45 })
      const dryerEval = evaluatePlacementCandidate(
        [dryerVentRule, dryerVentMaterialRule],
        {
          id: run.id,
          kind: 'plumbing:pipe-run',
          system: 'dryer-vent',
          pos: runAnchorPos,
          effectiveLengthFt: check.effectiveLengthFt,
          material,
        },
        'audit',
      )
      const lenViol = dryerEval.violations.find((v) => v.ruleId === dryerVentRule.id)
      const matViol = dryerEval.violations.find((v) => v.ruleId === dryerVentMaterialRule.id)
      if (lenViol) {
        push({
          severity: dryerVentRule.severity,
          codeRef: dryerVentRule.codeRef,
          title: `Dryer vent effective length (${check.effectiveLengthFt} ft) exceeds ${IPC_RULE_THRESHOLDS.dryerVentMaxEffectiveLengthFt} ft max`,
          detail: `${run.name ?? run.id} measures ${check.lengthFt} ft + ${elbows90}×90° + ${elbows45}×45° elbows.`,
          suggestedFix: dryerVentRule.suggestedFix,
          nodeIds: [run.id],
        })
      }
      if (matViol) {
        push({
          severity: dryerVentMaterialRule.severity,
          codeRef: dryerVentMaterialRule.codeRef,
          title: dryerVentMaterialRule.title,
          detail: `${run.name ?? run.id} uses ${material} instead of 4" smooth rigid aluminum/galvanized metal.`,
          suggestedFix: dryerVentMaterialRule.suggestedFix,
          nodeIds: [run.id],
        })
      }
    }
  }

  // Per-level DWV invariants (each level with drainage requires accessible cleanout & vent stack coverage;
  // upper stories in a multi-story building inherit stack-base cleanout & main vent stack coverage from
  // lower walled levels in the same building when present)
  for (const [lvlKey, st] of dwvStateByLevel.entries()) {
    const lvlSuffix = lvlKey !== '__root__' && dwvStateByLevel.size > 1 ? ` (level ${lvlKey})` : ''
    const lowerIds = lvlKey !== '__root__' ? getLowerWalledLevelIds(nodes, lvlKey) : []
    const lowerHasCleanout = lowerIds.some((lid) => dwvStateByLevel.get(lid)?.hasAnyCleanout === true)
    const lowerHasMainVent = lowerIds.some((lid) => dwvStateByLevel.get(lid)?.hasMainVentStack === true)
    const upperHasMainVent =
      lvlKey !== '__root__' &&
      Array.from(dwvStateByLevel.entries()).some(
        ([otherKey, otherSt]) =>
          otherKey !== lvlKey &&
          otherKey !== '__root__' &&
          otherSt.hasMainVentStack &&
          getLowerWalledLevelIds(nodes, otherKey).includes(lvlKey),
      )
    if (st.hasAnyDwvDrain && !st.hasAnyCleanout && !lowerHasCleanout) {
      push({
        severity: 'error',
        codeRef: 'IPC 708.1',
        title: `DWV system missing accessible cleanout${lvlSuffix}`,
        detail: `Drainage network${lvlSuffix} has no stack-base or building-drain cleanout marked.`,
        suggestedFix: 'Add a cleanout at the base of the main soil stack and at the building drain exit.',
        nodeIds: st.sampleDrainIds,
      })
    }
    if (st.hasAnyDwvDrain && !st.hasMainVentStack && !lowerHasMainVent && !upperHasMainVent) {
      push({
        severity: 'warning',
        codeRef: 'IPC 903.1',
        title: `DWV system missing ${IPC_RULE_THRESHOLDS.mainVentStackMinNominalIn}" main vent stack through roof${lvlSuffix}`,
        detail: `Every building level with plumbing drainage${lvlSuffix} requires vent stack connection extending outdoors.`,
        suggestedFix: `Add a ${IPC_RULE_THRESHOLDS.mainVentStackMinNominalIn}" main soil/vent stack terminating outdoors through the roof.`,
        nodeIds: st.sampleDrainIds,
      })
    }
  }

  // 4. Cross-Trade Electrical Coordination Checks (scoped per building when an electrical panel exists in that building)
  if (buildingsWithElectricalPanel.size > 0) {
    const coord = buildElectricalCoordination(nodes)
    for (const row of coord) {
      if (!row.wired) {
        const srcNode = nodes[row.sourceNodeId]
        const srcBldgKey = srcNode ? resolveNodeBuildingKey(nodes, srcNode) : '__default_building__'
        if (!buildingsWithElectricalPanel.has(srcBldgKey)) continue
        push({
          severity: 'warning',
          codeRef: 'NEC 210 / Cross-Trade Power',
          title: `Powered plumbing unit unwired: ${row.label}`,
          detail: `${row.label} requires ${row.voltage}V ${row.poles}P ${row.breakerAmps}A (${row.loadVa} VA${row.gfciRequired ? ', GFCI' : ''}${row.dedicatedCircuit ? ', dedicated' : ''}) from the electrical panel.`,
          suggestedFix: 'Run Electrical Auto-Populate or Sync MEP Loads to add the dedicated breaker and 3D power run automatically.',
          nodeIds: [row.sourceNodeId],
        })
      }
    }
  }

  const result: PlumbingAuditResult = {
    codeEdition,
    errorCount: findings.filter((f) => f.severity === 'error').length,
    warningCount: findings.filter((f) => f.severity === 'warning').length,
    infoCount: findings.filter((f) => f.severity === 'info').length,
    findings,
  }
  byEdition.set(cacheKey, result)
  return result
}
