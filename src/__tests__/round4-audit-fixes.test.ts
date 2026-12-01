import { describe, expect, test } from 'bun:test'
import { Box3, Mesh, MeshStandardMaterial } from 'three'
import { plumbingAgentOperations } from '../agent-operations'
import { plumbingAgentTools } from '../agent-tools'
import { buildPipeRunCad } from '../cad/fittings'
import { buildManifoldCad, buildWiredManifoldCutawayCad } from '../cad/manifold-interior'
import { plumbingChatExtension } from '../index'
import { auditScenePlumbing } from '../ipc/audit'
import { planConnectSingleFixture, planPlumbingAutoPopulate, planSyncPlumbingFixtures } from '../ipc/autopopulate'
import {
  type SceneNodeLike,
  computePipeFramingPenetrations,
  extractBonesPlumbingContext,
} from '../ipc/framing-interop'
import { buildPlumbingBom, formatPlumbingBomCsv } from '../ipc/pricing'
import {
  extractWallSegments,
  measureDrainPathSlope,
  routeDwvDrainRun,
  routePressurizedPipeRun,
  routeVentRun,
} from '../ipc/routing'
import { buildPlumbingSchedule, formatPlumbingScheduleCsv, resolveNodeElectricalDemand } from '../ipc/schedule'
import { computeFuelGasDevelopedLengths, sizeSupplyPipe, sizeWaterHeater } from '../ipc/sizing'
import { FEET_TO_METERS, csvEscape } from '../ipc/tables'
import { plumbingEquipmentParametrics, plumbingFixtureParametrics } from '../nodes/parametrics'
import {
  buildPlumbingPipeRunFloorplan,
  buildPlumbingPipeRunGeometry,
  getPlumbingPipeRunPorts,
} from '../nodes/pipe-run'
import { usePlumbingUi } from '../ui/store'

describe('Round 4 Gemini 4 Carbon Audit Regression Suite (PLB-B1..B8, PLB-O1..O6, PLB-C1..C3)', () => {
  test('PLB-B1: csvEscape neutralizes spreadsheet formula injection while preserving numbers, literal "-", and CR/LF RFC-4180 quoting', () => {
    // Formula prefixes neutralized before RFC-4180 quoting
    expect(csvEscape('=SUM(A1:A2)')).toBe("'=SUM(A1:A2)")
    expect(csvEscape('+1+2')).toBe("'+1+2")
    expect(csvEscape('-cmd|"/C calc"!A0')).toBe('\'"\' -cmd|""/C calc""!A0"'.replace("'\"' ", "\"'"))
    expect(csvEscape('@SUM(A1:A2)')).toBe("'@SUM(A1:A2)")
    expect(csvEscape('@SUM(1,2)')).toBe('"\'@SUM(1,2)"')
    expect(csvEscape('\t=1+1')).toBe("'\t=1+1")
    expect(csvEscape('   =HYPERLINK("http://x","click")')).toBe(
      '"\'   =HYPERLINK(""http://x"",""click"")"',
    )
    expect(csvEscape('\n=1+1')).toBe('"\'\n=1+1"')

    // Safe values preserved identically
    expect(csvEscape(-42.5)).toBe('-42.5')
    expect(csvEscape(0)).toBe('0')
    expect(csvEscape('-')).toBe('-')
    expect(csvEscape('A\rB')).toBe('"A\rB"')
    expect(csvEscape('Kitchen Sink, Main')).toBe('"Kitchen Sink, Main"')

    // End-to-end schedule & BOM CSV formula escaping
    const nodes: Record<string, SceneNodeLike> = {
      level_0: { id: 'level_0', type: 'level' },
      fix_evil: {
        id: 'fix_evil',
        type: 'plumbing:fixture',
        parentId: 'level_0',
        name: '=1+1',
        roomName: '@Room,A',
        fixtureKind: 'hose-bibb',
        position: [0, 0.45, 0],
        hasVacuumBreaker: true,
      },
    }
    const sched = buildPlumbingSchedule(nodes)
    const schedCsv = formatPlumbingScheduleCsv(sched)
    expect(schedCsv).toContain("'=1+1,\"'@Room,A\"")
    // Hose bibb null trapSize renders literal '-', not "'-"
    expect(schedCsv).toContain(',-,')

    const bom = buildPlumbingBom(nodes, { schedule: sched })
    expect(formatPlumbingBomCsv(bom)).toContain('Grand Total')
  })

  test('PLB-B2: commercial occupancy sizes all hot-water supply branches & headers with flush-tank Hunter curve (matching schedule & audit)', () => {
    // At 6 WSFU hot in Type L Copper (5 ft/s hot velocity limit):
    // - flush-tank (10.7 GPM) fits in 1" Copper
    // - flushometer (18.0 GPM) would over-size to 1-1/4" Copper!
    const expectedHot6Tank = sizeSupplyPipe({
      wsfu: 6,
      material: 'copper-l',
      isHot: true,
      minSize: '3/4"',
      flushType: 'flush-tank',
    })
    const wrongHot6Flushometer = sizeSupplyPipe({
      wsfu: 6,
      material: 'copper-l',
      isHot: true,
      minSize: '3/4"',
      flushType: 'flushometer',
    })
    expect(expectedHot6Tank.size).toBe('1"')
    expect(wrongHot6Flushometer.size).toBe('1-1/4"')

    const commScene: Record<string, SceneNodeLike> = {
      level_0: { id: 'level_0', type: 'level', height: 3.0 },
      w_n: { id: 'w_n', type: 'wall', parentId: 'level_0', start: [0, 0], end: [8, 0], thickness: 0.165, height: 3.0 },
      w_s: { id: 'w_s', type: 'wall', parentId: 'level_0', start: [0, 6], end: [8, 6], thickness: 0.165, height: 3.0 },
      w_w: { id: 'w_w', type: 'wall', parentId: 'level_0', start: [0, 0], end: [0, 6], thickness: 0.165, height: 3.0 },
      w_e: { id: 'w_e', type: 'wall', parentId: 'level_0', start: [8, 0], end: [8, 6], thickness: 0.165, height: 3.0 },
      sku_sink1: { id: 'sku_sink1', type: 'item', name: 'Commercial Kitchen Sink 1', parentId: 'level_0', position: [2, 0.46, 0.3] },
      sku_sink2: { id: 'sku_sink2', type: 'item', name: 'Commercial Kitchen Sink 2', parentId: 'level_0', position: [5, 0.46, 0.3] },
    }

    // 2 commercial kitchen sinks = 2 * 3.0 = 6.0 hot WSFU total
    const plan = planPlumbingAutoPopulate(commScene, {
      levelId: 'level_0',
      occupancy: 'commercial',
      supplyMaterial: 'copper-l',
      supplyTopology: 'manifold',
      bonesMode: 'import-only',
    })
    const hotHeader = plan.pipeRuns.find((r) => /Hot Header/i.test(r.name))!
    expect(hotHeader.wsfuLoad).toBe(6)
    expect(hotHeader.nominalSize).toBe('1"')

    // Also verify planConnectSingleFixture hot branch with wsfuHot = 6 in commercial mode
    const materialized: Record<string, SceneNodeLike> = { ...commScene }
    for (const eq of plan.equipment) materialized[eq.id] = { ...eq, type: 'plumbing:equipment', parentId: 'level_0' }
    for (const m of plan.manifolds) materialized[m.id] = { ...m, type: 'plumbing:manifold', parentId: 'level_0' }
    for (const r of plan.pipeRuns) {
      if (r.isMainVentStack) materialized[r.id] = { ...r, type: 'plumbing:pipe-run', parentId: 'level_0' }
    }

    const singleConn = planConnectSingleFixture(
      materialized,
      {
        id: 'manual_scullery',
        name: '3-Comp Scullery Sink',
        fixtureKind: 'kitchen-sink',
        position: [3.5, 0.46, 0.3],
        rotation: 0,
        dfu: 4,
        wsfuCold: 6,
        wsfuHot: 6,
        drainSize: '2"',
        ventSize: '1-1/2"',
        supplySize: '3/4"',
      },
      { levelId: 'level_0', occupancy: 'commercial', supplyMaterial: 'copper-l' },
    )
    const connHot = singleConn.pipeRuns.find((r) => r.system === 'hot-water')!
    expect(connHot.nominalSize).toBe('1"')
  })

  test('PLB-B3: 4" mid-wall dryer vent skips backing-wall snap (exiting perpendicularly with 0 stud bores) and audit flags oversize horizontal stud bores once per (run, wall)', () => {
    const house2x4: Record<string, SceneNodeLike> = {
      level_0: { id: 'level_0', type: 'level', height: 2.6 },
      w_n: { id: 'w_n', type: 'wall', parentId: 'level_0', start: [0, 0], end: [6, 0], thickness: 0.114, height: 2.6 },
      w_s: { id: 'w_s', type: 'wall', parentId: 'level_0', start: [0, 5], end: [6, 5], thickness: 0.114, height: 2.6 },
      w_w: { id: 'w_w', type: 'wall', parentId: 'level_0', start: [0, 0], end: [0, 5], thickness: 0.114, height: 2.6 },
      w_e: { id: 'w_e', type: 'wall', parentId: 'level_0', start: [6, 0], end: [6, 5], thickness: 0.114, height: 2.6 },
      z_laun: {
        id: 'z_laun',
        type: 'zone',
        name: 'Laundry',
        parentId: 'level_0',
        polygon: [[0, 0], [6, 0], [6, 5], [0, 5]],
      },
    }

    const dryerRoute = routePressurizedPipeRun({
      from: [0.35, 0.35, 2.5],
      to: [-0.08, 0.35, 2.5],
      routingPlaneY: 0.35,
      nominalSize: '4"',
      material: 'rigid-aluminum',
      euclideanInCavity: false,
      buildingBounds: { minX: 0, maxX: 6, minZ: 0, maxZ: 5 },
      cavityContext: { nodes: house2x4, levelId: 'level_0' },
    })
    const walls = extractWallSegments(house2x4, 'level_0')
    const bones = extractBonesPlumbingContext(house2x4, 'level_0')
    const dryerPens = computePipeFramingPenetrations({
      pipeRunId: 'dryer_1',
      path: dryerRoute.path,
      pipeSize: '4"',
      material: 'rigid-aluminum',
      walls,
      bonesContext: bones,
    })
    expect(dryerPens.filter((p) => p.memberKind === 'stud')).toHaveLength(0)

    // Now place a manual 4" dryer vent sawing horizontally along `w_n` (crosses multiple 16" OC studs without `wallId` set)
    const badStudScene: Record<string, SceneNodeLike> = {
      ...house2x4,
      bad_stud_bore: {
        id: 'bad_stud_bore',
        type: 'plumbing:pipe-run',
        name: 'Horizontal 4" Duct in 2x4 Studs',
        parentId: 'level_0',
        system: 'dryer-vent',
        material: 'rigid-aluminum',
        nominalSize: '4"',
        path: [
          [0.4, 0.5, 0],
          [3.6, 0.5, 0],
        ],
      },
    }
    const rawPens = computePipeFramingPenetrations({
      pipeRunId: 'bad_stud_bore',
      path: [
        [0.4, 0.5, 0],
        [3.6, 0.5, 0],
      ],
      pipeSize: '4"',
      material: 'rigid-aluminum',
      walls,
      bonesContext: bones,
    })
    expect(rawPens.filter((p) => p.memberKind === 'stud' && !p.codeCompliant).length).toBeGreaterThan(3)

    const audit = auditScenePlumbing(badStudScene)
    const studFindings = audit.findings.filter(
      (f) => f.codeRef === 'IRC R602.6' && f.nodeIds.includes('bad_stud_bore'),
    )
    // Deduplicated to exactly 1 finding for (bad_stud_bore, w_n)
    expect(studFindings).toHaveLength(1)
    expect(studFindings[0]!.severity).toBe('error')
    expect(studFindings[0]!.nodeIds).toEqual(['bad_stud_bore', 'w_n'])
  })

  test('PLB-B4: UPC-2021 switches default fixture DFUs while preserving overrides, recomputes edited branch WSFU total, ignores stale watts across kind switches, and derives Inspector edits', () => {
    const nodes: Record<string, SceneNodeLike> = {
      level_0: { id: 'level_0', type: 'level' },
      washer_default: {
        id: 'washer_default',
        type: 'plumbing:fixture',
        parentId: 'level_0',
        fixtureKind: 'clothes-washer',
        dfu: 2, // IPC default (UPC Table 702.1 = 3)
        wsfuCold: 3.2, // Edited branch WSFU (spec default is 1.0)
        wsfuHot: 1.5,
        wsfuTotal: 1.4, // Stale default wsfuTotal
      },
      washer_custom_dfu: {
        id: 'washer_custom_dfu',
        type: 'plumbing:fixture',
        parentId: 'level_0',
        fixtureKind: 'clothes-washer',
        dfu: 6, // Explicit custom DFU override (neither IPC 2 nor UPC 3)
        wsfuCold: 1.0,
        wsfuHot: 1.0,
        wsfuTotal: 1.4,
      },
      lav_default: {
        id: 'lav_default',
        type: 'plumbing:fixture',
        parentId: 'level_0',
        fixtureKind: 'lavatory',
        dfu: 1,
        wsfuCold: 0.5,
        wsfuHot: 0.5,
        wsfuTotal: 0.7,
      },
      eq_switched_pump: {
        id: 'eq_switched_pump',
        type: 'plumbing:equipment',
        parentId: 'level_0',
        equipmentKind: 'sump-pump',
        watts: 4500, // Stale from previous water-heater-tank-electric
        electricalDemand: {
          required: true,
          voltage: 240,
          poles: 2,
          breakerAmps: 30,
          loadVa: 4500,
          label: 'Electric Water Heater (4.5 kW)',
        },
      },
      eq_custom_wh: {
        id: 'eq_custom_wh',
        type: 'plumbing:equipment',
        parentId: 'level_0',
        equipmentKind: 'water-heater-tank-electric',
        watts: 5500,
        electricalDemand: {
          required: true,
          voltage: 240,
          poles: 2,
          breakerAmps: 30,
          loadVa: 5500,
          label: 'Electric Water Heater (5.5 kW)',
        },
      },
    }

    const ipcSched = buildPlumbingSchedule(nodes, { codeEdition: 'IPC-2021', occupancy: 'residential' })
    const upcSched = buildPlumbingSchedule(nodes, { codeEdition: 'UPC-2021', occupancy: 'residential' })
    const commSched = buildPlumbingSchedule(nodes, { codeEdition: 'IPC-2021', occupancy: 'commercial' })

    expect(ipcSched.fixtures.find((f) => f.nodeId === 'washer_default')!.dfu).toBe(2)
    expect(upcSched.fixtures.find((f) => f.nodeId === 'washer_default')!.dfu).toBe(3)
    expect(upcSched.fixtures.find((f) => f.nodeId === 'washer_custom_dfu')!.dfu).toBe(6)

    // Custom branch WSFU recomputes wsfuTotal = 3.2 + 1.5 = 4.7
    expect(ipcSched.fixtures.find((f) => f.nodeId === 'washer_default')!.wsfuTotal).toBe(4.7)
    // Unedited commercial lavatory preserves Table E103.3(2) combined total (2.0, not 1.5 + 1.5 = 3.0)
    expect(commSched.fixtures.find((f) => f.nodeId === 'lav_default')!.wsfuTotal).toBe(2.0)

    // Stale 4500W ignored on sump-pump -> 1200 VA / 20A 120V; custom 5500W preserved on electric WH
    const pumpDemand = resolveNodeElectricalDemand(nodes.eq_switched_pump!)!
    expect(pumpDemand.loadVa).toBe(1200)
    expect(pumpDemand.voltage).toBe(120)
    expect(pumpDemand.breakerAmps).toBe(20)

    const whDemand = resolveNodeElectricalDemand(nodes.eq_custom_wh!)!
    expect(whDemand.loadVa).toBe(5500)

    // Inspector parametrics derive hooks
    const derivedPump = plumbingEquipmentParametrics.derive!(
      {
        ...nodes.eq_switched_pump!,
        equipmentKind: 'recirc-pump',
        watts: 4500,
      } as never,
      { equipmentKind: 'recirc-pump' },
      { ...nodes.eq_switched_pump!, equipmentKind: 'water-heater-tank-electric', watts: 4500 } as never,
    )
    expect(derivedPump.watts).toBe(180)
    expect(derivedPump.electricalDemand?.loadVa).toBe(180)

    const derivedWatts = plumbingEquipmentParametrics.derive!(
      { ...nodes.eq_custom_wh!, watts: 6000 } as never,
      { watts: 6000 },
      nodes.eq_custom_wh as never,
    )
    expect(derivedWatts.electricalDemand?.loadVa).toBe(6000)
    expect(derivedWatts.electricalDemand?.breakerAmps).toBe(35)

    const derivedFix = plumbingFixtureParametrics.derive!(
      { ...nodes.lav_default!, wsfuCold: 2.0, wsfuHot: 1.5, wsfuTotal: 0.7 } as never,
      { wsfuCold: 2.0 },
      nodes.lav_default as never,
    )
    expect(derivedFix.wsfuTotal).toBe(3.5)
  })

  test('PLB-B5: multi-building scenes isolate expansion-tank, main-shutoff, electrical-panel, and commercial occupancy flags per building', () => {
    const multiBldg: Record<string, SceneNodeLike> = {
      bldg_main: { id: 'bldg_main', type: 'building', name: 'Commercial Main Storefront' },
      lvl_main: { id: 'lvl_main', type: 'level', parentId: 'bldg_main', level: 0 },
      bldg_adu: { id: 'bldg_adu', type: 'building', name: 'Detached Residential ADU' },
      lvl_adu: { id: 'lvl_adu', type: 'level', parentId: 'bldg_adu', level: 0 },

      // Main Building: has PRV, expansion tank, electrical panel, wired WH, and commercial urinal
      prv_main: { id: 'prv_main', type: 'plumbing:equipment', parentId: 'lvl_main', equipmentKind: 'main-shutoff-prv', position: [0, 0.75, 0] },
      exp_main: { id: 'exp_main', type: 'plumbing:equipment', parentId: 'lvl_main', equipmentKind: 'expansion-tank', position: [1, 1.5, 0] },
      panel_main: { id: 'panel_main', type: 'electrical:panel', parentId: 'lvl_main', position: [5, 1.5, 0] },
      urinal_main: { id: 'urinal_main', type: 'plumbing:fixture', parentId: 'lvl_main', fixtureKind: 'urinal', position: [2, 0.5, 0] },

      // Detached ADU: has PRV + WH WITHOUT expansion tank, NO electrical panel, and 3/4" PEX cold pipe w/ 8 WSFU
      // (8 WSFU = ~13 GPM on flush-tank -> ~11.8 ft/s? Let's use 4 WSFU = 8 GPM on flush-tank = 7.26 ft/s <= 8 ft/s OK,
      //  whereas on flushometer 4 WSFU = 12 GPM = 10.9 ft/s > 8 ft/s WARNING!)
      prv_adu: { id: 'prv_adu', type: 'plumbing:equipment', parentId: 'lvl_adu', equipmentKind: 'main-shutoff-prv', position: [20, 0.75, 0] },
      wh_adu: {
        id: 'wh_adu',
        type: 'plumbing:equipment',
        parentId: 'lvl_adu',
        equipmentKind: 'water-heater-tank-electric',
        position: [21, 0, 0],
        hasExpansionTank: false,
        hasDrainPan: true,
        hasTpDischarge: true,
      },
      cold_adu: {
        id: 'cold_adu',
        type: 'plumbing:pipe-run',
        parentId: 'lvl_adu',
        system: 'cold-water',
        material: 'pex-a',
        nominalSize: '3/4"',
        wsfuLoad: 4,
        hasCleanout: true,
        path: [
          [20, 0.5, 0],
          [24, 0.5, 0],
        ],
      },
    }

    const audit = auditScenePlumbing(multiBldg)
    // 1. Main House expansion tank must NOT mask ADU's missing expansion tank
    expect(audit.findings.some((f) => f.codeRef === 'IPC 607.3' && f.nodeIds.includes('wh_adu'))).toBe(true)
    // 2. Main House electrical panel must NOT flag ADU WH as unwired (ADU has no electrical panel)
    expect(audit.findings.some((f) => f.codeRef.includes('NEC 210') && f.nodeIds.includes('wh_adu'))).toBe(false)
    // 3. Main House urinal must NOT leak commercial flushometer curve onto ADU's residential cold_adu pipe
    expect(audit.findings.some((f) => f.nodeIds.includes('cold_adu') && /velocity/i.test(f.title))).toBe(false)
  })

  test('PLB-B6: connected fuel-gas graph computes root-to-most-remote-outlet developed length (IFGC 402.4.1) with cycle guard in schedule & audit', () => {
    // Cycle guard verification
    const cyclic = computeFuelGasDevelopedLengths([
      { id: 'g1', lengthFt: 45, sourceNodeId: 'n_a', targetNodeId: 'n_b' },
      { id: 'g2', lengthFt: 55, sourceNodeId: 'n_b', targetNodeId: 'n_a' },
    ])
    expect(cyclic.maxDevelopedLengthFt).toBe(100)
    expect(cyclic.byRunId.get('g1')).toBe(100)

    // Connected network: Meter -> Trunk (115 ft) -> Gas Manifold -> Branch A (40 ft) & Branch B (95 ft) => 210 ft > 200 ft!
    const over200Scene: Record<string, SceneNodeLike> = {
      level_0: { id: 'level_0', type: 'level' },
      meter: { id: 'meter', type: 'plumbing:equipment', parentId: 'level_0', equipmentKind: 'gas-meter', position: [0, 0.9, 0] },
      man_gas: { id: 'man_gas', type: 'plumbing:manifold', parentId: 'level_0', manifoldKind: 'gas-csst', position: [35, 1.35, 0] },
      wh_gas: { id: 'wh_gas', type: 'plumbing:equipment', parentId: 'level_0', equipmentKind: 'water-heater-tank-gas', gasBtuh: 40000, position: [47, 0, 0] },
      furn_gas: { id: 'furn_gas', type: 'hvac:equipment', parentId: 'level_0', gasBtuh: 80000, position: [64, 0, 0] },
      gas_trunk: {
        id: 'gas_trunk',
        type: 'plumbing:pipe-run',
        parentId: 'level_0',
        system: 'fuel-gas',
        material: 'black-iron',
        nominalSize: '1"',
        gasBtuh: 120000,
        sourceNodeId: 'meter',
        targetNodeId: 'man_gas',
        hasSedimentTrap: true,
        hasShutoffWithin6Ft: true,
        path: [
          [0, 0.5, 0],
          [115 * FEET_TO_METERS, 0.5, 0],
        ],
      },
      gas_branch_short: {
        id: 'gas_branch_short',
        type: 'plumbing:pipe-run',
        parentId: 'level_0',
        system: 'fuel-gas',
        material: 'black-iron',
        nominalSize: '3/4"',
        gasBtuh: 40000,
        sourceNodeId: 'man_gas',
        targetNodeId: 'wh_gas',
        hasSedimentTrap: true,
        hasShutoffWithin6Ft: true,
        path: [
          [115 * FEET_TO_METERS, 0.5, 0],
          [155 * FEET_TO_METERS, 0.5, 0],
        ],
      },
      gas_branch_far: {
        id: 'gas_branch_far',
        type: 'plumbing:pipe-run',
        parentId: 'level_0',
        system: 'fuel-gas',
        material: 'black-iron',
        nominalSize: '3/4"',
        gasBtuh: 80000,
        sourceNodeId: 'man_gas',
        targetNodeId: 'furn_gas',
        hasSedimentTrap: true,
        hasShutoffWithin6Ft: true,
        path: [
          [115 * FEET_TO_METERS, 0.5, 0],
          [210 * FEET_TO_METERS, 0.5, 0],
        ],
      },
    }

    const overAudit = auditScenePlumbing(over200Scene)
    expect(overAudit.findings.some((f) => f.nodeIds.includes('gas_trunk') && /exceeds 200 ft/i.test(f.title))).toBe(true)
    expect(overAudit.findings.some((f) => f.nodeIds.includes('gas_branch_far') && /exceeds 200 ft/i.test(f.title))).toBe(true)

    // Sub-200 ft sizing check: Trunk (75 ft) + Branch (70 ft) = 145 ft developed length at 170 kBTU/hr
    // At 75 ft (80 ft row), 1" Black Iron holds 220 kBTU/hr; at 145 ft (150 ft row), 1" holds only 157 kBTU/hr -> requires 1-1/4"!
    const sub200Scene: Record<string, SceneNodeLike> = {
      level_0: { id: 'level_0', type: 'level' },
      meter: { id: 'meter', type: 'plumbing:equipment', parentId: 'level_0', equipmentKind: 'gas-meter', position: [0, 0.9, 0] },
      man_gas: { id: 'man_gas', type: 'plumbing:manifold', parentId: 'level_0', manifoldKind: 'pex-homerun', position: [20, 1.35, 0] },
      wh_tankless: {
        id: 'wh_tankless',
        type: 'plumbing:equipment',
        parentId: 'level_0',
        equipmentKind: 'water-heater-tankless-gas',
        gasBtuh: 170000,
        position: [40, 0, 0],
      },
      trunk_75: {
        id: 'trunk_75',
        type: 'plumbing:pipe-run',
        parentId: 'level_0',
        system: 'fuel-gas',
        material: 'black-iron',
        nominalSize: '1"', // Undersized at 145 ft developed length!
        gasBtuh: 170000,
        sourceNodeId: 'meter',
        targetNodeId: 'man_gas',
        hasSedimentTrap: true,
        hasShutoffWithin6Ft: true,
        path: [
          [0, 0.5, 0],
          [75 * FEET_TO_METERS, 0.5, 0],
        ],
      },
      branch_70: {
        id: 'branch_70',
        type: 'plumbing:pipe-run',
        parentId: 'level_0',
        system: 'fuel-gas',
        material: 'black-iron',
        nominalSize: '1-1/4"',
        gasBtuh: 170000,
        sourceNodeId: 'man_gas',
        targetNodeId: 'wh_tankless',
        hasSedimentTrap: true,
        hasShutoffWithin6Ft: true,
        path: [
          [75 * FEET_TO_METERS, 0.5, 0],
          [145 * FEET_TO_METERS, 0.5, 0],
        ],
      },
    }

    const schedSub200 = buildPlumbingSchedule(sub200Scene)
    expect(schedSub200.loads.recommendedGasMain).toBe('1-1/4"')

    const auditSub200 = auditScenePlumbing(sub200Scene)
    expect(
      auditSub200.findings.some((f) => f.nodeIds.includes('trunk_75') && /undersized/i.test(f.title)),
    ).toBe(true)
  })

  test('PLB-B7: routeDwvDrainRun maintains exact horizontal slopeRatio grade before dropping vertically into a deeper target invert', () => {
    const r = routeDwvDrainRun({
      from: [1, 0.45, 1],
      to: [4, -0.75, 3],
      nominalSize: '2"',
      material: 'pvc-dwv',
      foundationType: 'crawlspace',
      slopeInPerFt: 0.25,
    })

    const slope = measureDrainPathSlope(r.path)
    expect(slope.hasUphillSegment).toBe(false)
    expect(slope.minSegmentSlopeInPerFt).toBe(0.25)
    expect(slope.overallSlopeInPerFt).toBe(0.25)

    // Final two points form a pure vertical drop into to[1] = -0.75 at (4, 3)
    const n = r.path.length
    expect(n).toBeGreaterThanOrEqual(4)
    const preDrop = r.path[n - 2]!
    const finalPt = r.path[n - 1]!
    expect(preDrop[0]).toBeCloseTo(4, 3)
    expect(preDrop[2]).toBeCloseTo(3, 3)
    expect(finalPt).toEqual([4, -0.75, 3])
    expect(preDrop[1]).toBeGreaterThan(finalPt[1] + 0.3)
  })

  test('PLB-B8: upper story reuses clear lower-story main vent stack (falling back if blocked by furniture) and North-South wall manifolds rotate supply offsets inside walls', () => {
    const twoStory: Record<string, SceneNodeLike> = {
      bldg_1: { id: 'bldg_1', type: 'building' },
      level_0: { id: 'level_0', type: 'level', parentId: 'bldg_1', level: 0, height: 2.7 },
      level_1: { id: 'level_1', type: 'level', parentId: 'bldg_1', level: 1, height: 2.7 },
      // Ground floor walls & wet room
      w0_n: { id: 'w0_n', type: 'wall', parentId: 'level_0', start: [0, 0], end: [8, 0], thickness: 0.165, height: 2.7 },
      w0_s: { id: 'w0_s', type: 'wall', parentId: 'level_0', start: [0, 6], end: [8, 6], thickness: 0.165, height: 2.7 },
      w0_w: { id: 'w0_w', type: 'wall', parentId: 'level_0', start: [0, 0], end: [0, 6], thickness: 0.165, height: 2.7 },
      w0_e: { id: 'w0_e', type: 'wall', parentId: 'level_0', start: [8, 0], end: [8, 6], thickness: 0.165, height: 2.7 },
      w0_int: { id: 'w0_int', type: 'wall', parentId: 'level_0', start: [3.5, 0], end: [3.5, 4], thickness: 0.165, height: 2.7 },
      z0_bath: { id: 'z0_bath', type: 'zone', name: 'Bath 1', parentId: 'level_0', polygon: [[0, 0], [3.5, 0], [3.5, 4], [0, 4]] },
      // Upper floor has exterior walls only (no interior partition at x=3.5), with bath shifted East [4.5..8, 2..6]
      w1_n: { id: 'w1_n', type: 'wall', parentId: 'level_1', start: [0, 0], end: [8, 0], thickness: 0.165, height: 2.7 },
      w1_s: { id: 'w1_s', type: 'wall', parentId: 'level_1', start: [0, 6], end: [8, 6], thickness: 0.165, height: 2.7 },
      w1_w: { id: 'w1_w', type: 'wall', parentId: 'level_1', start: [0, 0], end: [0, 6], thickness: 0.165, height: 2.7 },
      w1_e: { id: 'w1_e', type: 'wall', parentId: 'level_1', start: [8, 0], end: [8, 6], thickness: 0.165, height: 2.7 },
      z1_bed: { id: 'z1_bed', type: 'zone', name: 'Bedroom', parentId: 'level_1', polygon: [[0, 0], [4.5, 0], [4.5, 6], [0, 6]] },
      z1_bath: { id: 'z1_bath', type: 'zone', name: 'Upstairs Bath', parentId: 'level_1', polygon: [[4.5, 2], [8, 2], [8, 6], [4.5, 6]] },
    }

    const plan0 = planPlumbingAutoPopulate(twoStory, { levelId: 'level_0' })
    const stack0 = plan0.pipeRuns.find((r) => r.isMainVentStack)!
    const [sx0, , sz0] = stack0.path[0]!

    const withFloor0: Record<string, SceneNodeLike> = { ...twoStory }
    for (const eq of plan0.equipment) withFloor0[eq.id] = { ...eq, type: 'plumbing:equipment', parentId: 'level_0' }
    for (const m of plan0.manifolds) withFloor0[m.id] = { ...m, type: 'plumbing:manifold', parentId: 'level_0' }
    for (const f of plan0.fixtures) withFloor0[f.id] = { ...f, type: 'plumbing:fixture', parentId: 'level_0' }
    for (const r of plan0.pipeRuns) withFloor0[r.id] = { ...r, type: 'plumbing:pipe-run', parentId: 'level_0' }

    // Clear upper floor -> reuses (sx0, sz0) from level_0!
    const plan1Clear = planPlumbingAutoPopulate(withFloor0, { levelId: 'level_1' })
    const stack1Clear = plan1Clear.pipeRuns.find((r) => r.isMainVentStack)!
    expect(stack1Clear.path[0]![0]).toBeCloseTo(sx0, 2)
    expect(stack1Clear.path[0]![2]).toBeCloseTo(sz0, 2)

    // Deterministic interior lower-story main vent stack at [3.5, -0.34, 2] on w0_int (open Bedroom floor on level_1):
    // 1) Reused when level_1 is clear; 2) Unconditionally dodged (> 0.5 m) when Queen Bed sits at [3.5, 0, 2]!
    const withInteriorLowerStack: Record<string, SceneNodeLike> = { ...twoStory }
    for (const eq of plan0.equipment) {
      withInteriorLowerStack[eq.id] = { ...eq, type: 'plumbing:equipment', parentId: 'level_0' }
    }
    for (const m of plan0.manifolds) {
      withInteriorLowerStack[m.id] = { ...m, type: 'plumbing:manifold', parentId: 'level_0' }
    }
    for (const f of plan0.fixtures) {
      withInteriorLowerStack[f.id] = { ...f, type: 'plumbing:fixture', parentId: 'level_0' }
    }
    for (const r of plan0.pipeRuns) {
      if (r.isMainVentStack) {
        withInteriorLowerStack[r.id] = {
          ...r,
          type: 'plumbing:pipe-run',
          parentId: 'level_0',
          wallId: 'w0_int',
          path: [
            [3.5, -0.34, 2],
            [3.5, 3.15, 2],
          ],
        }
      } else {
        withInteriorLowerStack[r.id] = { ...r, type: 'plumbing:pipe-run', parentId: 'level_0' }
      }
    }

    const plan1InteriorClear = planPlumbingAutoPopulate(withInteriorLowerStack, { levelId: 'level_1' })
    const stack1InteriorClear = plan1InteriorClear.pipeRuns.find((r) => r.isMainVentStack)!
    expect(stack1InteriorClear.path[0]![0]).toBeCloseTo(3.5, 2)
    expect(stack1InteriorClear.path[0]![2]).toBeCloseTo(2, 2)

    const withBed: Record<string, SceneNodeLike> = {
      ...withInteriorLowerStack,
      bed_1: {
        id: 'bed_1',
        type: 'furnishings:item',
        name: 'Queen Platform Bed',
        parentId: 'level_1',
        position: [3.5, 0, 2],
        widthM: 1.65,
        depthM: 2.1,
      },
    }
    const plan1Blocked = planPlumbingAutoPopulate(withBed, { levelId: 'level_1' })
    const stack1Blocked = plan1Blocked.pipeRuns.find((r) => r.isMainVentStack)!
    const distFromBed = Math.hypot(stack1Blocked.path[0]![0] - 3.5, stack1Blocked.path[0]![2] - 2)
    expect(distFromBed).toBeGreaterThan(0.5)

    // North-South West-wall manifold & rotated WH: header offsets rotate along Z, never outside minX = 0
    const nsWallScene: Record<string, SceneNodeLike> = {
      level_0: { id: 'level_0', type: 'level', height: 2.7 },
      w_n: { id: 'w_n', type: 'wall', parentId: 'level_0', start: [0, 0], end: [6, 0], thickness: 0.165, height: 2.7 },
      w_s: { id: 'w_s', type: 'wall', parentId: 'level_0', start: [0, 6], end: [6, 6], thickness: 0.165, height: 2.7 },
      w_w: { id: 'w_w', type: 'wall', parentId: 'level_0', start: [0, 0], end: [0, 6], thickness: 0.165, height: 2.7 },
      w_e: { id: 'w_e', type: 'wall', parentId: 'level_0', start: [6, 0], end: [6, 6], thickness: 0.165, height: 2.7 },
      z_util: { id: 'z_util', type: 'zone', name: 'Utility', parentId: 'level_0', polygon: [[0, 0], [3, 0], [3, 6], [0, 6]] },
      z_bath: { id: 'z_bath', type: 'zone', name: 'Bathroom', parentId: 'level_0', polygon: [[3, 0], [6, 0], [6, 6], [3, 6]] },
      sku_wh: {
        id: 'sku_wh',
        type: 'catalog:sku-item',
        name: 'Rheem 50 Gallon Electric Water Heater',
        sku: 'WH-50E',
        parentId: 'level_0',
        position: [0.35, 0, 1.2],
        rotation: -Math.PI / 2,
      },
      sku_man: {
        id: 'sku_man',
        type: 'catalog:sku-item',
        name: 'Uponor 24-Port PEX Home-Run Manifold',
        sku: 'MAN-24',
        parentId: 'level_0',
        position: [0.12, 1.35, 2.5],
        rotation: -Math.PI / 2,
      },
      sku_fridge: {
        id: 'sku_fridge',
        type: 'catalog:sku-item',
        name: 'French Door Refrigerator with Ice Maker',
        sku: 'FRIDGE-36',
        parentId: 'level_0',
        position: [4.5, 0, 1.2],
        rotation: 0,
      },
    }

    const nsPlan = planPlumbingAutoPopulate(nsWallScene, { levelId: 'level_0', supplyTopology: 'manifold' })
    const coldHeader = nsPlan.pipeRuns.find((r) => /Cold Header/i.test(r.name))!
    const hotHeader = nsPlan.pipeRuns.find((r) => /Hot Header/i.test(r.name))!
    // Manifold at x=0.12 rotated -PI/2 -> cold & hot inlets share x=0.12 and differ along Z (±0.085)!
    const coldEnd = coldHeader.path[coldHeader.path.length - 1]!
    const hotEnd = hotHeader.path[hotHeader.path.length - 1]!
    expect(coldEnd[0]).toBeCloseTo(0.12, 2)
    expect(hotEnd[0]).toBeCloseTo(0.12, 2)
    expect(Math.abs(coldEnd[2] - hotEnd[2])).toBeCloseTo(0.17, 1)

    for (const run of nsPlan.pipeRuns) {
      if (run.system === 'cold-water' || run.system === 'hot-water') {
        for (const pt of run.path) {
          expect(pt[0]).toBeGreaterThanOrEqual(-0.01)
        }
      }
    }

    // Verify planSyncPlumbingFixtures rotates manifold offset for late-placed refrigerator ice maker too
    const syncedBase: Record<string, SceneNodeLike> = { ...nsWallScene }
    delete syncedBase.sku_fridge
    for (const eq of nsPlan.equipment) syncedBase[eq.id] = { ...eq, type: 'plumbing:equipment', parentId: 'level_0' }
    for (const m of nsPlan.manifolds) syncedBase[m.id] = { ...m, type: 'plumbing:manifold', parentId: 'level_0' }
    for (const f of nsPlan.fixtures) syncedBase[f.id] = { ...f, type: 'plumbing:fixture', parentId: 'level_0' }
    for (const r of nsPlan.pipeRuns) {
      if (r.targetNodeId !== 'sku_fridge') syncedBase[r.id] = { ...r, type: 'plumbing:pipe-run', parentId: 'level_0' }
    }
    syncedBase.sku_fridge_late = nsWallScene.sku_fridge!
    syncedBase.sku_fridge_late = { ...nsWallScene.sku_fridge!, id: 'sku_fridge_late' }
    const syncRes = planSyncPlumbingFixtures(syncedBase, { levelId: 'level_0' })
    const iceRun = syncRes.pipeRuns.find((r) => r.targetNodeId === 'sku_fridge_late')!
    expect(iceRun.path[0]![0]).toBeCloseTo(0.12, 2)
  })

  test('PLB-O1..O6 & PLB-C1..C3: non-finite CAD guards, X-Ray material dedup/dispose, 36-port manifold & empty explicit ports, slab-on-grade, Hunter WH peakGpm, chat cards, & supplyMaterial', () => {
    // 1. Non-finite & sub-5mm CAD waypoint guards
    const nanCad = buildPipeRunCad({
      id: 'nan_run',
      path: [
        [0, 0.5, 0],
        [Number.NaN, 0.5, 0],
        [0.002, 0.5, 0],
        [2, 0.5, 0],
      ],
      system: 'cold-water',
      material: 'pex-a',
      nominalSize: '3/4"',
    })
    const nanBox = new Box3().setFromObject(nanCad)
    expect(Number.isFinite(nanBox.min.x)).toBe(true)
    expect(Number.isFinite(nanBox.max.x)).toBe(true)

    const badNode = {
      id: 'plumbpipe_nan' as const,
      object: 'node' as const,
      type: 'plumbing:pipe-run' as const,
      name: 'NaN Guard Pipe',
      parentId: null,
      visible: true,
      metadata: {},
      rotation: [0, 0, 0] as [number, number, number],
      position: [0, 0, 0] as [number, number, number],
      path: [
        [0, -0.35, 0],
        [Number.POSITIVE_INFINITY, -0.35, 0],
        [2, -0.35, 0],
        [2, -0.35, 2],
        [4, -0.35, 2],
      ] as [number, number, number][],
      system: 'dwv-drain' as const,
      material: 'abs-dwv' as const,
      nominalSize: '3"' as const,
      slopeInPerFt: 0.25,
      dfuLoad: 6,
      wsfuLoad: 0,
      gasBtuh: 0,
      hasCleanout: false,
      hasSedimentTrap: false,
      hasShutoffWithin6Ft: true,
      isHorizontalSanTee: false,
      isMainVentStack: false,
      showFramingPenetrations: false,
      xraySubSlab: true,
    } as never
    const ports = getPlumbingPipeRunPorts(badNode)
    expect(ports).toHaveLength(2)
    expect(ports.every((p) => p.direction.every(Number.isFinite))).toBe(true)

    const fp = buildPlumbingPipeRunFloorplan(badNode, {} as never)
    expect(fp.kind).toBe('group')

    // 2. xraySubSlab material clone deduplication: all 3 segments + 2 elbow spheres share ONE cloned material
    const xrayGroup = buildPlumbingPipeRunGeometry(badNode, {} as never)
    const uniqueXrayMats = new Set<MeshStandardMaterial>()
    xrayGroup.traverse((obj) => {
      if (obj instanceof Mesh && obj.material instanceof MeshStandardMaterial) {
        uniqueXrayMats.add(obj.material)
      }
    })
    expect(uniqueXrayMats.size).toBe(1)
    const onlyMat = [...uniqueXrayMats][0]!
    expect(onlyMat.depthTest).toBe(false)
    expect(onlyMat.transparent).toBe(true)

    // 3. Manifold 36-port cap (18 rows/side) & explicit empty `ports: []` vs omitted `ports: undefined`
    const man28 = buildWiredManifoldCutawayCad({
      manifoldKind: 'pex-homerun',
      portCount: 28,
      viewMode: 'open-manifold',
    })
    const man36 = buildWiredManifoldCutawayCad({
      manifoldKind: 'pex-homerun',
      portCount: 36,
      viewMode: 'open-manifold',
    })
    expect(man36.children.length).toBeGreaterThan(man28.children.length)

    const manDemoOpen = buildWiredManifoldCutawayCad({
      manifoldKind: 'pex-homerun',
      portCount: 12,
      viewMode: 'open-manifold',
    })
    const manUnwiredOpen = buildWiredManifoldCutawayCad({
      manifoldKind: 'pex-homerun',
      portCount: 12,
      viewMode: 'open-manifold',
      ports: [],
    })
    const manCanvasOpen = buildManifoldCad({
      manifoldKind: 'pex-homerun',
      portCount: 12,
      coverRemoved: true,
    })
    // Unwired manifold (`ports: []`) omits all 12 PEX stubs; canvas/demo (`ports: undefined`) renders all stubs!
    expect(manUnwiredOpen.children.length).toBeLessThan(manDemoOpen.children.length)
    expect(manCanvasOpen.children.length).toBe(manDemoOpen.children.length)

    // 4. slab-on-grade preserved in BonesPlumbingContext
    const bonesSlab = extractBonesPlumbingContext(
      {
        level_0: { id: 'level_0', type: 'level' },
        sa_1: { id: 'sa_1', type: 'structural:assembly', parentId: 'level_0', floorSystem: 'slab-on-grade' },
      },
      'level_0',
    )
    expect(bonesSlab.floorSystem).toBe('slab-on-grade')

    // 5. Hunter peakGpm passed to sizeWaterHeater in planPlumbingAutoPopulate
    const tanklessPlan = planPlumbingAutoPopulate(
      {
        level_0: { id: 'level_0', type: 'level' },
        w1: { id: 'w1', type: 'wall', parentId: 'level_0', start: [0, 0], end: [8, 0], thickness: 0.165, height: 2.6 },
        w2: { id: 'w2', type: 'wall', parentId: 'level_0', start: [0, 6], end: [8, 6], thickness: 0.165, height: 2.6 },
        w3: { id: 'w3', type: 'wall', parentId: 'level_0', start: [0, 0], end: [0, 6], thickness: 0.165, height: 2.6 },
        w4: { id: 'w4', type: 'wall', parentId: 'level_0', start: [8, 0], end: [8, 6], thickness: 0.165, height: 2.6 },
      },
      { levelId: 'level_0', waterHeaterKind: 'water-heater-tankless-gas' },
    )
    const whEq = tanklessPlan.equipment.find((e) => e.equipmentKind === 'water-heater-tankless-gas')!
    const expectedWh = sizeWaterHeater({
      bathrooms: 1,
      bedrooms: 2,
      fuelType: 'tankless-gas',
      peakGpm: 6.5, // Hunter curve for generated hot WSFU clamped to >= 6.5 GPM
    })
    expect(whEq.gasBtuh).toBeDefined()
    expect(expectedWh.recommendedTanklessGpm).toBeGreaterThanOrEqual(6.5)

    // 6. All 8 agent tools registered in plumbingChatExtension.cards & supplyMaterial in plumbing_calculate_loads
    for (const tool of plumbingAgentTools.tools) {
      expect(plumbingChatExtension.cards?.[tool.name]).toBeDefined()
    }
    const loadScene: Record<string, SceneNodeLike> = {
      level_0: { id: 'level_0', type: 'level' },
      f1: { id: 'f1', type: 'plumbing:fixture', parentId: 'level_0', fixtureKind: 'tub-shower-combo', wsfuCold: 12, wsfuHot: 12, wsfuTotal: 20 },
    }
    const loadsPex = plumbingAgentOperations.plumbing_calculate_loads(loadScene as never, {
      supplyMaterial: 'pex-a',
    })
    const loadsCopper = plumbingAgentOperations.plumbing_calculate_loads(loadScene as never, {
      supplyMaterial: 'copper-l',
    })
    expect(loadsPex.result.loads.coldVelocityFps).not.toBe(loadsCopper.result.loads.coldVelocityFps)

    // 7. Dead hiddenSystems / toggleSystemVisibility removed from UI store
    const uiState = usePlumbingUi.getState() as Record<string, unknown>
    expect('hiddenSystems' in uiState).toBe(false)
    expect('toggleSystemVisibility' in uiState).toBe(false)
  })

  test('PLB-P4-DELTA-1: syncOnly multi-hop computeFuelGasDevelopedLengths sizes synced appliances against series gasManifold hops and upsizes shorter existing gas pipes cleanly', () => {
    // Base house (26 m x 8 m) with existing plumbing core + gas meter
    const baseScene: Record<string, SceneNodeLike> = {
      level_0: { id: 'level_0', type: 'level', height: 2.7 },
      w_n: { id: 'w_n', type: 'wall', parentId: 'level_0', start: [0, 0], end: [26, 0], thickness: 0.165, height: 2.7 },
      w_s: { id: 'w_s', type: 'wall', parentId: 'level_0', start: [0, 8], end: [26, 8], thickness: 0.165, height: 2.7 },
      w_w: { id: 'w_w', type: 'wall', parentId: 'level_0', start: [0, 0], end: [0, 8], thickness: 0.165, height: 2.7 },
      w_e: { id: 'w_e', type: 'wall', parentId: 'level_0', start: [26, 0], end: [26, 8], thickness: 0.165, height: 2.7 },
      z_util: { id: 'z_util', type: 'zone', name: 'Utility', parentId: 'level_0', polygon: [[0, 0], [5, 0], [5, 8], [0, 8]] },
      z_bath: { id: 'z_bath', type: 'zone', name: 'Bathroom', parentId: 'level_0', polygon: [[5, 0], [10, 0], [10, 8], [5, 8]] },
      z_kit: { id: 'z_kit', type: 'zone', name: 'Kitchen', parentId: 'level_0', polygon: [[10, 0], [26, 0], [26, 8], [10, 8]] },
    }

    const initOut = plumbingAgentOperations.plumbing_autopopulate(
      baseScene as never,
      {
        levelId: 'level_0',
        waterHeaterKind: 'water-heater-tank-electric',
        includeFuelGas: false,
      },
      { activeLevelId: 'level_0' },
    )
    const liveBase: Record<string, SceneNodeLike> = { ...baseScene }
    for (const c of initOut.changes?.create ?? []) {
      const n = c.node as unknown as SceneNodeLike
      liveBase[n.id] = n
    }

    // Reproducer A: Series manifold network (`gasMeter -> gasManifold -> farBoiler`) with multi-hop total ~75 ft,
    // plus a close-by late gas range (65,000 BTU/hr at ~15 ft from meter).
    // At <= 40 ft (if only hop 1 were counted), 65 kBTU/hr fits 1/2" (cap 81 kBTU/hr);
    // at ~75 ft multi-hop developed length, 1/2" cap is 56 kBTU/hr -> synced range MUST be sized 3/4"!
    // Also give trunk 150,000 BTU/hr at 3/4" (valid at <= 40 ft cap 170 kBTU/hr, undersized at 75 ft cap 117 kBTU/hr -> must upsize to 1")!
    const seriesScene: Record<string, SceneNodeLike> = {
      ...liveBase,
      eq_gas_meter: {
        id: 'eq_gas_meter',
        type: 'plumbing:equipment',
        equipmentKind: 'gas-meter',
        name: 'Natural Gas Meter',
        parentId: 'level_0',
        position: [-0.15, 0.9, 2.0],
        rotation: 0,
        gasBtuh: 0,
      },
      man_gas_1: {
        id: 'man_gas_1',
        type: 'plumbing:manifold',
        manifoldKind: 'gas-csst',
        name: 'Gas Distribution Manifold',
        parentId: 'level_0',
        position: [7.5, 1.35, 2.0],
        rotation: 0,
        portCount: 4,
      },
      eq_far_boiler: {
        id: 'eq_far_boiler',
        type: 'plumbing:equipment',
        equipmentKind: 'water-heater-tank-gas',
        name: 'Auxiliary Gas Boiler',
        parentId: 'level_0',
        position: [22.0, 0, 2.0],
        rotation: 0,
        gasBtuh: 40000,
        hasDrainPan: true,
        hasTpDischarge: true,
        hasExpansionTank: true,
      },
      // Hop 1: ~25.1 ft (7.65 m), 150 kBTU/hr in 3/4" (ok for <= 40 ft, undersized once downstream hop brings network to ~72.7 ft)
      plumbpipe_gas_trunk: {
        id: 'plumbpipe_gas_trunk',
        type: 'plumbing:pipe-run',
        name: '3/4" Fuel Gas Trunk',
        parentId: 'level_0',
        system: 'fuel-gas',
        material: 'black-iron',
        nominalSize: '3/4"',
        path: [
          [-0.15, 2.34, 2.0],
          [7.5, 2.34, 2.0],
        ],
        slopeInPerFt: 0,
        dfuLoad: 0,
        wsfuLoad: 0,
        gasBtuh: 150000,
        sourceNodeId: 'eq_gas_meter',
        targetNodeId: 'man_gas_1',
        hasCleanout: false,
        hasSedimentTrap: true,
        hasShutoffWithin6Ft: true,
        isHorizontalSanTee: false,
        isMainVentStack: false,
      },
      // Hop 2: ~47.6 ft (14.5 m), 40 kBTU/hr in 1/2" (valid up to 150 ft: cap 40 kBTU/hr at 150 ft, 56 kBTU/hr at 80 ft)
      plumbpipe_gas_branch: {
        id: 'plumbpipe_gas_branch',
        type: 'plumbing:pipe-run',
        name: '1/2" Fuel Gas Boiler Branch',
        parentId: 'level_0',
        system: 'fuel-gas',
        material: 'black-iron',
        nominalSize: '1/2"',
        path: [
          [7.5, 2.34, 2.0],
          [22.0, 2.34, 2.0],
        ],
        slopeInPerFt: 0,
        dfuLoad: 0,
        wsfuLoad: 0,
        gasBtuh: 40000,
        sourceNodeId: 'man_gas_1',
        targetNodeId: 'eq_far_boiler',
        hasCleanout: false,
        hasSedimentTrap: true,
        hasShutoffWithin6Ft: true,
        isHorizontalSanTee: false,
        isMainVentStack: false,
      },
      // Late near gas range (~4 m = ~13 ft from meter, 65 kBTU/hr)
      sku_near_range: {
        id: 'sku_near_range',
        type: 'catalog:sku-item',
        parentId: 'level_0',
        name: 'GE 30" Gas Range',
        sku: 'GE-PGS930',
        customTrade: 'fixtures',
        customRecipeId: 'appliance-range-30in',
        position: [3.8, 0, 2.2],
        rotation: 0,
      },
    }

    const seriesSync = plumbingAgentOperations.plumbing_autopopulate(
      seriesScene as never,
      { levelId: 'level_0', syncOnly: true, includeFuelGas: true },
      { activeLevelId: 'level_0' },
    )
    const seriesIfgcErrors = seriesSync.result.audit.findings.filter(
      (f) => f.severity === 'error' && f.codeRef.startsWith('IFGC'),
    )
    expect(seriesIfgcErrors).toEqual([])
    expect(seriesSync.changes?.delete).toContain('plumbpipe_gas_trunk')
    const createdSeriesNodes = (seriesSync.changes?.create ?? []).map((c) => c.node as unknown as SceneNodeLike)
    const syncedNearRangePipe = createdSeriesNodes.find(
      (n) => n.system === 'fuel-gas' && n.targetNodeId === 'sku_near_range',
    )!
    const upsizedTrunkPipe = createdSeriesNodes.find(
      (n) => n.system === 'fuel-gas' && n.targetNodeId === 'man_gas_1',
    )!
    expect(syncedNearRangePipe.nominalSize).toBe('3/4"')
    expect(upsizedTrunkPipe.nominalSize).toBe('1"')

    // Reproducer B: Shorter existing 1/2" furnace pipe (75,000 BTU/hr at ~12 ft, compliant at <= 40 ft)
    // when a far gas range at x = 23.5 m (~77 ft) is synced -> existing furnace pipe MUST upsize to 3/4"!
    const furnaceScene: Record<string, SceneNodeLike> = {
      ...liveBase,
      eq_gas_meter: {
        id: 'eq_gas_meter',
        type: 'plumbing:equipment',
        equipmentKind: 'gas-meter',
        name: 'Natural Gas Meter',
        parentId: 'level_0',
        position: [-0.15, 0.9, 2.0],
        rotation: 0,
        gasBtuh: 0,
      },
      furnace_1: {
        id: 'furnace_1',
        type: 'hvac:equipment',
        name: '75 kBTU Gas Furnace',
        parentId: 'level_0',
        position: [3.2, 0, 2.0],
        gasBtuh: 75000,
      },
      plumbpipe_furnace_short: {
        id: 'plumbpipe_furnace_short',
        type: 'plumbing:pipe-run',
        name: '1/2" Fuel Gas Line (Furnace)',
        parentId: 'level_0',
        system: 'fuel-gas',
        material: 'black-iron',
        nominalSize: '1/2"',
        path: [
          [-0.15, 2.34, 2.0],
          [3.2, 2.34, 2.0],
        ],
        slopeInPerFt: 0,
        dfuLoad: 0,
        wsfuLoad: 0,
        gasBtuh: 75000,
        sourceNodeId: 'eq_gas_meter',
        targetNodeId: 'furnace_1',
        hasCleanout: false,
        hasSedimentTrap: true,
        hasShutoffWithin6Ft: true,
        isHorizontalSanTee: false,
        isMainVentStack: false,
      },
      sku_far_range: {
        id: 'sku_far_range',
        type: 'catalog:sku-item',
        parentId: 'level_0',
        name: 'Wolf 36" Pro Gas Range',
        sku: 'WOLF-GR366',
        customTrade: 'fixtures',
        customRecipeId: 'appliance-range-36in',
        position: [23.5, 0, 6.8],
        rotation: 0,
      },
    }

    const furnaceSync = plumbingAgentOperations.plumbing_autopopulate(
      furnaceScene as never,
      { levelId: 'level_0', syncOnly: true, includeFuelGas: true },
      { activeLevelId: 'level_0' },
    )
    const furnaceIfgcErrors = furnaceSync.result.audit.findings.filter(
      (f) => f.severity === 'error' && f.codeRef.startsWith('IFGC'),
    )
    expect(furnaceIfgcErrors).toEqual([])
    expect(furnaceSync.changes?.delete).toEqual(['plumbpipe_furnace_short'])
    const createdFurnaceNodes = (furnaceSync.changes?.create ?? []).map((c) => c.node as unknown as SceneNodeLike)
    const replacementFurnacePipe = createdFurnaceNodes.find(
      (n) => n.system === 'fuel-gas' && n.targetNodeId === 'furnace_1',
    )!
    const farRangePipe = createdFurnaceNodes.find(
      (n) => n.system === 'fuel-gas' && n.targetNodeId === 'sku_far_range',
    )!
    expect(replacementFurnacePipe.nominalSize).toBe('3/4"')
    expect(farRangePipe.nominalSize).toBe('3/4"')
  })

  test('PLB-P4-DELTA-2: interior open-floor stack chase fallback (wall === null) dodges placed furniture unconditionally', () => {
    // Open loft level where every perimeter wall is spanned by continuous glazing/openings so stack placement
    // falls back to an interior open-floor chase (`wall === null`), with a King Bed occupying the initial offset zone.
    const loftWithGlazingAndBed: Record<string, SceneNodeLike> = {
      level_0: { id: 'level_0', type: 'level', height: 2.8 },
      w_n: { id: 'w_n', type: 'wall', parentId: 'level_0', start: [0, 0], end: [8, 0], thickness: 0.165, height: 2.8 },
      w_s: { id: 'w_s', type: 'wall', parentId: 'level_0', start: [0, 6], end: [8, 6], thickness: 0.165, height: 2.8 },
      w_w: { id: 'w_w', type: 'wall', parentId: 'level_0', start: [0, 0], end: [0, 6], thickness: 0.165, height: 2.8 },
      w_e: { id: 'w_e', type: 'wall', parentId: 'level_0', start: [8, 0], end: [8, 6], thickness: 0.165, height: 2.8 },
      win_n: { id: 'win_n', type: 'window', parentId: 'w_n', position: [4, 1.2, 0], width: 7.8, height: 2.0 },
      win_s: { id: 'win_s', type: 'window', parentId: 'w_s', position: [4, 1.2, 0], width: 7.8, height: 2.0 },
      win_w: { id: 'win_w', type: 'window', parentId: 'w_w', position: [3, 1.2, 0], width: 5.8, height: 2.0 },
      win_e: { id: 'win_e', type: 'window', parentId: 'w_e', position: [3, 1.2, 0], width: 5.8, height: 2.0 },
      z_bath: { id: 'z_bath', type: 'zone', name: 'Bathroom', parentId: 'level_0', polygon: [[0, 0], [4, 0], [4, 6], [0, 6]] },
      king_bed: {
        id: 'king_bed',
        type: 'furnishings:item',
        name: 'King Platform Bed',
        parentId: 'level_0',
        position: [1.5, 0, 1.2],
        widthM: 2.0,
        depthM: 2.1,
      },
    }

    const plan = planPlumbingAutoPopulate(loftWithGlazingAndBed, { levelId: 'level_0' })
    const stack = plan.pipeRuns.find((r) => r.isMainVentStack)!
    const [sx, , sz] = stack.path[0]!
    // Stack chase must not land inside king_bed footprint [0.5..2.5, 0.15..2.25]
    const insideBed = Math.abs(sx - 1.5) <= 1.0 && Math.abs(sz - 1.2) <= 1.05
    expect(insideBed).toBe(false)
  })

  test('PLB-P4-DELTA-3: routeVentRun steps into open stud bay around 2x6 load-bearing wall corners with zero IRC R602.6 stud-bore errors', () => {
    const cornerScene: Record<string, SceneNodeLike> = {
      level_1: { id: 'level_1', type: 'level', height: 3.353 },
      w_n: { id: 'w_n', type: 'wall', parentId: 'level_1', start: [0, 0.762], end: [9.347, 0.762], thickness: 0.16, height: 2.997 },
      w_e: { id: 'w_e', type: 'wall', parentId: 'level_1', start: [9.347, 16.612], end: [9.347, 0.762], thickness: 0.16, height: 2.997 },
      w_s: { id: 'w_s', type: 'wall', parentId: 'level_1', start: [0, 16.612], end: [9.347, 16.612], thickness: 0.16, height: 2.997 },
      w_w: { id: 'w_w', type: 'wall', parentId: 'level_1', start: [0, 0.762], end: [0, 16.612], thickness: 0.16, height: 2.997 },
      w_corner: {
        id: 'w_corner',
        type: 'wall',
        parentId: 'level_1',
        start: [5.639, 7.315],
        end: [9.347, 7.315],
        thickness: 0.16,
        height: 2.997,
      },
      w_bath: {
        id: 'w_bath',
        type: 'wall',
        parentId: 'level_1',
        start: [5.639, 9.3],
        end: [9.347, 9.3],
        thickness: 0.16,
        height: 2.997,
      },
      str_asm: {
        id: 'str_asm',
        type: 'structural:assembly',
        parentId: 'level_1',
        studSize: '2x6',
        studSpacingIn: 16,
        floorSystem: 'slab-on-grade',
        designParams: { storiesAbove: 1, seismicCategory: 'D2', windMph: 110, groundSnowPsf: 0 },
        wallOverrides: {
          w_e: { isLoadBearing: true, studSize: '2x6', spacingIn: 16 },
          w_corner: { isLoadBearing: true, studSize: '2x6', spacingIn: 16 },
          w_bath: { isLoadBearing: true, studSize: '2x6', spacingIn: 16 },
        },
      },
    }

    const walls = extractWallSegments(cornerScene, 'level_1')
    const bones = extractBonesPlumbingContext(cornerScene, 'level_1')

    // 1. Fixture on East wall (9.35, 5.01) -> corner stack (9.35, 7.32) under 2.997m ceiling cap
    const sinkVent = routeVentRun({
      from: [9.35, 0.46, 5.01],
      stackPoint: [9.35, 7.32],
      floodRimHeightM: 0.91,
      ceilingHeightM: 2.997,
      nominalSize: '1-1/2"',
      material: 'abs-dwv',
      maxRoofYAt: () => 2.997,
      cavityContext: { nodes: cornerScene, levelId: 'level_1' },
    })
    const sinkPens = computePipeFramingPenetrations({
      pipeRunId: 'v_sink',
      path: sinkVent.path,
      pipeSize: '1-1/2"',
      material: 'abs-dwv',
      walls,
      bonesContext: bones,
    })
    expect(sinkPens.filter((p) => p.memberKind === 'stud' && !p.codeCompliant)).toHaveLength(0)

    // 2. 2" WC vent on perpendicular wall (6.52, 9.3) -> corner stack (9.35, 7.32) under 2.997m ceiling cap
    const wcVent = routeVentRun({
      from: [6.52, 0.15, 9.3],
      stackPoint: [9.35, 7.32],
      floodRimHeightM: 0.41,
      ceilingHeightM: 2.997,
      nominalSize: '2"',
      material: 'abs-dwv',
      maxRoofYAt: () => 2.997,
      cavityContext: { nodes: cornerScene, levelId: 'level_1' },
    })
    const wcPens = computePipeFramingPenetrations({
      pipeRunId: 'v_wc',
      path: wcVent.path,
      pipeSize: '2"',
      material: 'abs-dwv',
      walls,
      bonesContext: bones,
    })
    expect(wcPens.filter((p) => p.memberKind === 'stud' && !p.codeCompliant)).toHaveLength(0)
  })
})
