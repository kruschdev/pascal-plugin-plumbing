import { describe, expect, test } from 'bun:test'
import { Box3 } from 'three'
import { plumbingAgentOperations } from '../agent-operations'
import { buildEquipmentCad } from '../cad/equipment'
import { buildPipeRunCad } from '../cad/fittings'
import { auditScenePlumbing } from '../ipc/audit'
import { buildPlumbingBom, buildPlumbingPascalBom } from '../ipc/pricing'
import { buildPlumbingSchedule } from '../ipc/schedule'
import { planStormDrainNetwork } from '../ipc/storm-drain'
import {
  PlumbingEquipmentNode,
  PlumbingPipeRunNode,
  buildPlumbingEquipmentFloorplan,
  buildPlumbingEquipmentGeometry,
  getPlumbingEquipmentPorts,
  getPlumbingPipeRunPorts,
} from '../render'
import { plumbingEquipmentParametrics, plumbingPipeRunParametrics } from '../nodes/parametrics'

describe('Civil Storm-Drain (SD) Gravity Routing — Catch Basins, Drop Inlets, Drywells & Infiltration Chambers', () => {
  test('Zod schemas, 3D CAD geometry, 2D floorplan symbols, and storm ports round-trip all 4 civil structures & SD pipe runs', () => {
    const kinds = ['catch-basin', 'drop-inlet', 'drywell', 'infiltration-chamber'] as const
    for (const kind of kinds) {
      const parsed = PlumbingEquipmentNode.parse({
        id: `plumbeq_${kind.replace(/-/g, '_')}`,
        type: 'plumbing:equipment',
        equipmentKind: kind,
        position: [2, 0, -2],
        contributingAreaSqft: kind === 'catch-basin' || kind === 'drop-inlet' ? 1200 : 0,
        storageVolumeCuFt: kind === 'drywell' || kind === 'infiltration-chamber' ? 120 : 0,
      })
      expect(parsed.equipmentKind).toBe(kind)

      const ports = getPlumbingEquipmentPorts(parsed)
      expect(ports.length).toBeGreaterThanOrEqual(1)
      expect(ports.every((p) => p.system === 'storm')).toBe(true)

      const cad = buildEquipmentCad({ equipmentKind: kind })
      const box = new Box3().setFromObject(cad)
      expect(box.isEmpty()).toBe(false)
      expect(box.min.y).toBeLessThan(-0.5)

      const fp = buildPlumbingEquipmentFloorplan(parsed, { nodes: {} } as never)
      expect(fp.kind).toBe('group')
    }

    const sdRun = PlumbingPipeRunNode.parse({
      id: 'plumbpipe_sd_1',
      type: 'plumbing:pipe-run',
      path: [
        [0, -0.76, 0],
        [8, -0.84, 0],
      ],
      system: 'storm-drain',
      material: 'hdpe-storm',
      nominalSize: '12"',
      slopeInPerFt: 0.12,
      contributingAreaSqft: 3200,
      stormFlowCfs: 0.25,
      hasConcreteBlanket: false,
    })
    expect(sdRun.system).toBe('storm-drain')
    expect(sdRun.material).toBe('hdpe-storm')
    expect(sdRun.nominalSize).toBe('12"')
    const runPorts = getPlumbingPipeRunPorts(sdRun)
    expect(runPorts).toHaveLength(2)
    expect(runPorts[0]!.system).toBe('storm')
    expect(runPorts[0]!.diameter).toBe(12)

    const pipeCad = buildPipeRunCad({
      id: sdRun.id,
      path: sdRun.path,
      system: 'storm-drain',
      material: 'pvc-sdr35',
      nominalSize: '12"',
      hasCleanout: true,
    })
    expect(pipeCad.children.length).toBeGreaterThan(0)
  })

  test('End-to-end headless workflow: place CB + DI + Drywell + Infiltration Chamber around house, route gravity SD network, verify 0 errors & G3030 BOM', () => {
    const scene: Record<string, unknown> = {
      level_0: { id: 'level_0', type: 'level' },
      w1: { id: 'w1', type: 'wall', parentId: 'level_0', start: [0, 0], end: [10, 0], thickness: 0.16, height: 2.7 },
      w2: { id: 'w2', type: 'wall', parentId: 'level_0', start: [10, 0], end: [10, 8], thickness: 0.16, height: 2.7 },
      w3: { id: 'w3', type: 'wall', parentId: 'level_0', start: [10, 8], end: [0, 8], thickness: 0.16, height: 2.7 },
      w4: { id: 'w4', type: 'wall', parentId: 'level_0', start: [0, 8], end: [0, 0], thickness: 0.16, height: 2.7 },
    }
    const ctx = { activeLevelId: 'level_0' }

    const applyCreates = (res: { changes?: { create?: Array<{ node: unknown }> } }) => {
      for (const item of res.changes?.create ?? []) {
        const n = item.node as { id: string }
        scene[n.id] = n
      }
    }

    const ic = plumbingAgentOperations.plumbing_place_equipment(
      scene as never,
      {
        equipmentKind: 'infiltration-chamber',
        name: 'Front Infiltration Chamber Bank',
        position: [13, 0, -2.5],
        storageVolumeCuFt: 280,
        infiltrationRateInPerHr: 1.5,
      },
      ctx,
    )
    applyCreates(ic)

    const dw = plumbingAgentOperations.plumbing_place_equipment(
      scene as never,
      {
        equipmentKind: 'drywell',
        name: 'Rear Drywell',
        position: [13, 0, 10.5],
        storageVolumeCuFt: 180,
        infiltrationRateInPerHr: 1.2,
      },
      ctx,
    )
    applyCreates(dw)

    const cb1 = plumbingAgentOperations.plumbing_place_equipment(
      scene as never,
      {
        equipmentKind: 'catch-basin',
        name: 'Driveway Catch Basin',
        position: [2, 0.2, -2.5],
        contributingAreaSqft: 1400,
        outletTargetId: ic.result.nodeId,
      },
      ctx,
    )
    applyCreates(cb1)

    const di1 = plumbingAgentOperations.plumbing_place_equipment(
      scene as never,
      {
        equipmentKind: 'drop-inlet',
        name: 'NW Yard Drop Inlet',
        position: [-3, 0.3, -2.5],
        contributingAreaSqft: 700,
        outletTargetId: cb1.result.nodeId,
      },
      ctx,
    )
    applyCreates(di1)

    const cb2 = plumbingAgentOperations.plumbing_place_equipment(
      scene as never,
      {
        equipmentKind: 'catch-basin',
        name: 'Patio Catch Basin',
        position: [-2, 0.25, 10.5],
        contributingAreaSqft: 1100,
        outletTargetId: dw.result.nodeId,
      },
      ctx,
    )
    applyCreates(cb2)

    const routed = plumbingAgentOperations.plumbing_route_storm_drain(
      scene as never,
      {
        material: 'hdpe-storm',
        minPipeSize: '6"',
        rainfallInPerHr: 4.0,
        designRainfallIn: 1.5,
      },
      ctx,
    )
    applyCreates(routed)

    expect(routed.result.ok).toBe(true)
    expect(routed.result.createdPipeRunIds).toHaveLength(3)
    expect(routed.result.structureCount).toBe(5)
    expect(routed.result.storageBalance.sufficient).toBe(true)
    expect(routed.result.undergroundUtilitySegments.length).toBeGreaterThanOrEqual(3)
    expect(routed.result.audit.errorCount).toBe(0)
    expect(routed.result.audit.warningCount).toBe(0)

    // Schedule summary includes stormDrain KPIs
    const schedule = buildPlumbingSchedule(scene as never)
    expect(schedule.stormDrain).toBeDefined()
    expect(schedule.stormDrain!.catchBasinCount).toBe(2)
    expect(schedule.stormDrain!.dropInletCount).toBe(1)
    expect(schedule.stormDrain!.drywellCount).toBe(1)
    expect(schedule.stormDrain!.infiltrationChamberCount).toBe(1)
    expect(schedule.stormDrain!.stormPipeRunCount).toBe(3)
    expect(schedule.stormDrain!.totalStormPipeFt).toBeGreaterThan(80)
    expect(schedule.stormDrain!.storageSufficient).toBe(true)

    // Priced BOM & Canonical Pascal BOM (CSI Division 33 -> UniFormat G3030)
    const bom = buildPlumbingBom(scene as never)
    expect(bom.lines.some((l) => l.item.includes('Catch Basin'))).toBe(true)
    expect(bom.lines.some((l) => l.item.includes('Drop Inlet'))).toBe(true)
    expect(bom.lines.some((l) => l.item.includes('Drywell'))).toBe(true)
    expect(bom.lines.some((l) => l.item.includes('Infiltration Chamber'))).toBe(true)
    expect(bom.lines.some((l) => l.item.includes('HDPE-STORM'))).toBe(true)
    expect(bom.lines.some((l) => l.item.includes('Crushed-Stone Bedding'))).toBe(true)
    // Interior pipe hangers should NOT be billed for underground storm-drain-only scenes
    expect(bom.lines.some((l) => l.item.includes('Pipe Hangers'))).toBe(false)

    const pascalBom = buildPlumbingPascalBom(scene as never)
    const stormLines = pascalBom.lines.filter((l) => l.classification.csiDivision === '33')
    expect(stormLines.length).toBeGreaterThanOrEqual(6)
    for (const sl of stormLines) {
      expect(sl.classification.uniFormat).toBe('G3030')
    }
  })

  test('plumbing_route_pipe routes single storm-drain run downhill around building footprint', () => {
    const scene: Record<string, unknown> = {
      level_0: { id: 'level_0', type: 'level' },
      w1: { id: 'w1', type: 'wall', parentId: 'level_0', start: [0, 0], end: [8, 0], thickness: 0.16, height: 2.6 },
      w2: { id: 'w2', type: 'wall', parentId: 'level_0', start: [8, 0], end: [8, 6], thickness: 0.16, height: 2.6 },
      w3: { id: 'w3', type: 'wall', parentId: 'level_0', start: [8, 6], end: [0, 6], thickness: 0.16, height: 2.6 },
      w4: { id: 'w4', type: 'wall', parentId: 'level_0', start: [0, 6], end: [0, 0], thickness: 0.16, height: 2.6 },
    }

    const res = plumbingAgentOperations.plumbing_route_pipe(
      scene as never,
      {
        from: [-2, -0.8, 3],
        to: [10, -1.2, 3],
        system: 'storm-drain',
      },
      { activeLevelId: 'level_0' },
    )
    expect(res.result.system).toBe('storm-drain')
    expect(res.result.detoured).toBe(true)
    expect(res.result.slopeInPerFt).toBeGreaterThanOrEqual(0.12)
    expect(res.result.penetrations).toHaveLength(0)
  })

  test('auditScenePlumbing flags storm-drain violations: uphill, flat slope, bad material, undersized, cross-connection, shallow cover, unconnected inlet, and storage deficit', () => {
    const badScene: Record<string, unknown> = {
      level_0: { id: 'level_0', type: 'level' },
      grade_1: { id: 'grade_1', type: 'surfaces:site-grade', datumElevationM: 0 },
      wc_1: { id: 'wc_1', type: 'plumbing:fixture', parentId: 'level_0', fixtureKind: 'water-closet', position: [1, 0.15, 1] },
      cb_1: {
        id: 'cb_1',
        type: 'plumbing:equipment',
        parentId: 'level_0',
        equipmentKind: 'catch-basin',
        position: [0, 0, -2],
        contributingAreaSqft: 6000,
      },
      di_orphan: {
        id: 'di_orphan',
        type: 'plumbing:equipment',
        parentId: 'level_0',
        equipmentKind: 'drop-inlet',
        position: [-5, 0, -2],
        contributingAreaSqft: 1000,
      },
      dw_tiny: {
        id: 'dw_tiny',
        type: 'plumbing:equipment',
        parentId: 'level_0',
        equipmentKind: 'drywell',
        position: [10, 0, -2],
        storageVolumeCuFt: 25,
        infiltrationRateInPerHr: 0.1,
      },
      sd_uphill_badmat: {
        id: 'sd_uphill_badmat',
        type: 'plumbing:pipe-run',
        parentId: 'level_0',
        system: 'storm-drain',
        material: 'pex-a',
        nominalSize: '3"',
        sourceNodeId: 'cb_1',
        targetNodeId: 'wc_1',
        path: [
          [0, -0.35, -2],
          [8, -0.15, -2],
        ],
      },
      dwv_cross: {
        id: 'dwv_cross',
        type: 'plumbing:pipe-run',
        parentId: 'level_0',
        system: 'dwv-drain',
        material: 'pvc-dwv',
        nominalSize: '3"',
        sourceNodeId: 'wc_1',
        targetNodeId: 'cb_1',
        hasCleanout: true,
        path: [
          [1, -0.3, 1],
          [0, -0.5, -2],
        ],
      },
    }

    const audit = auditScenePlumbing(badScene as never)
    const titles = audit.findings.map((f) => `${f.codeRef}: ${f.title}`)
    expect(titles.some((t) => t.includes('IPC 1101.3') && t.includes('Storm drain cross-connected'))).toBe(true)
    expect(titles.some((t) => t.includes('IPC 1101.3') && t.includes('Sanitary DWV drain cross-connected'))).toBe(true)
    expect(titles.some((t) => t.includes('IPC 1106.3') && t.includes('below 4" minimum'))).toBe(true)
    expect(titles.some((t) => t.includes('IPC 1102.4'))).toBe(true)
    expect(titles.some((t) => t.includes('Storm drain routes uphill'))).toBe(true)
    expect(titles.some((t) => t.includes('Civil SD / Min Cover'))).toBe(true)
    expect(titles.some((t) => t.includes('Civil SD / Connectivity'))).toBe(true)
    expect(titles.some((t) => t.includes('Civil SD / Detention'))).toBe(true)

    // Concrete blanket flag suppresses shallow cover warning
    ;(badScene.sd_uphill_badmat as Record<string, unknown>).hasConcreteBlanket = true
    const blanketAudit = auditScenePlumbing({ ...badScene } as never)
    expect(blanketAudit.findings.some((f) => f.codeRef === 'Civil SD / Min Cover')).toBe(false)
  })

  test('Phase 1 Gemini 4 Carbon /audit-fix regressions: upright arch & shallow drywell CAD, un-clamped Manning slope, clearExistingStormPipes + outfallPoint, BOM div33 sizes, & rim/parametrics sync', () => {
    // 1. Infiltration chamber arch sits upright on gravel bed along Z (never rotated onto X or plunging below bed)
    const icGroup = buildEquipmentCad({ equipmentKind: 'infiltration-chamber' })
    const icBox = new Box3().setFromObject(icGroup)
    expect(icBox.min.y).toBeGreaterThanOrEqual(-1.0) // Gravel bed bottom at -0.98m; old rotated arch plunged to -1.41m!
    expect(icBox.max.z - icBox.min.z).toBeCloseTo(2.49, 1) // 2.13 + 0.36 gravel pad along Z
    expect(icBox.max.x - icBox.min.x).toBeCloseTo(1.66, 1) // 1.30 + 0.36 gravel pad along X

    // Shallow drywell (structureDepthM: 0.6) keeps inlet boot attached inside cylinder body
    const shallowDw = buildEquipmentCad({ equipmentKind: 'drywell', structureDepthM: 0.6 })
    const dwBox = new Box3().setFromObject(shallowDw)
    expect(dwBox.min.y).toBeGreaterThanOrEqual(-0.62)

    // 2. Manning audit uses actual measured horizontal slope (never clamps below-code slope upward)
    const surchargedScene: Record<string, unknown> = {
      level_0: { id: 'level_0', type: 'level' },
      sd_surcharged: {
        id: 'sd_surcharged',
        type: 'plumbing:pipe-run',
        parentId: 'level_0',
        system: 'storm-drain',
        material: 'hdpe-storm',
        nominalSize: '6"',
        stormFlowCfs: 0.45, // 6" HDPE at 0.50% has ~0.40 CFS capacity (< 0.45), whereas clamped 1.04% had ~0.57 CFS
        path: [
          [0, -0.7, 0],
          [10, -0.75, 0], // 0.50% slope (0.06"/ft)
        ],
      },
    }
    const manningAudit = auditScenePlumbing(surchargedScene as never)
    expect(manningAudit.findings.some((f) => f.codeRef === 'IPC 1106.3 / Civil Manning')).toBe(true)

    // 3. clearExistingStormPipes prunes prior runs BEFORE planning; outfallPoint omits dangling sd_outfall_virtual
    const outfallScene: Record<string, unknown> = {
      level_0: { id: 'level_0', type: 'level' },
    }
    const ctx = { activeLevelId: 'level_0' }
    const cb = plumbingAgentOperations.plumbing_place_equipment(
      outfallScene as never,
      { equipmentKind: 'catch-basin', position: [0, 0.2, 0], contributingAreaSqft: 1000 },
      ctx,
    )
    for (const c of cb.changes?.create ?? []) outfallScene[c.node.id] = c.node

    const run1 = plumbingAgentOperations.plumbing_route_storm_drain(
      outfallScene as never,
      { outfallPoint: [10, -1.2, 0] },
      ctx,
    )
    expect(run1.result.createdPipeRunIds).toEqual(['plumbpipe_sd_1'])
    const firstNode = run1.changes.create![0]!.node as unknown as Record<string, unknown>
    expect(firstNode.targetNodeId).toBeUndefined() // No dangling 'sd_outfall_virtual'
    outfallScene[firstNode.id as string] = firstNode

    const run2 = plumbingAgentOperations.plumbing_route_storm_drain(
      outfallScene as never,
      { outfallPoint: [10, -1.2, 0], clearExistingStormPipes: true },
      ctx,
    )
    expect(run2.result.ok).toBe(true)
    expect(run2.changes.delete).toEqual(['plumbpipe_sd_1'])
    expect(run2.result.createdPipeRunIds).toEqual(['plumbpipe_sd_1']) // Pruned before planning!

    // 4. BOM pricing & CSI 33/G3030 classification for 18" pvc-dwv & 6" rcp-concrete storm runs
    const multiMatScene: Record<string, unknown> = {
      level_0: { id: 'level_0', type: 'level' },
      p_rcp: {
        id: 'p_rcp',
        type: 'plumbing:pipe-run',
        parentId: 'level_0',
        system: 'storm-drain',
        material: 'rcp-concrete',
        nominalSize: '6"',
        path: [[0, -0.8, 0], [5, -0.9, 0]],
      },
      p_pvc18: {
        id: 'p_pvc18',
        type: 'plumbing:pipe-run',
        parentId: 'level_0',
        system: 'storm-drain',
        material: 'pvc-dwv',
        nominalSize: '18"',
        path: [[0, -1.0, 2], [5, -1.1, 2]],
      },
    }
    const multiBom = buildPlumbingBom(multiMatScene as never)
    const rcpLine = multiBom.lines.find((l) => l.item.includes('RCP-CONCRETE'))!
    const pvc18Line = multiBom.lines.find((l) => l.item.includes('18" PVC-DWV'))!
    expect(rcpLine.unitMaterialUsd).toBe(88)
    expect(pvc18Line.unitMaterialUsd).toBe(640)
    const multiPascalBom = buildPlumbingPascalBom(multiMatScene as never)
    for (const line of multiPascalBom.lines) {
      expect(line.classification.csiDivision).toBe('33')
      expect(line.classification.uniFormat).toBe('G3030')
    }

    // 5. rimElevationY syncs CAD & ports + parametrics derive defaults for storm-drain
    const cbRimNode = PlumbingEquipmentNode.parse({
      id: 'plumbeq_rim_1',
      type: 'plumbing:equipment',
      equipmentKind: 'catch-basin',
      position: [0, 0, 0],
      rimElevationY: 0.5,
    })
    const cbRimPorts = getPlumbingEquipmentPorts(cbRimNode)
    expect(cbRimPorts.find((p) => p.id === 'storm-out')!.position[1]).toBeCloseTo(0.5 - 0.76, 3)
    const cbRimGeom = buildPlumbingEquipmentGeometry(cbRimNode, { nodes: {} } as never)
    expect(cbRimGeom.children[0]!.position.y).toBeCloseTo(0.5, 3)

    const eqDerived = plumbingEquipmentParametrics.derive!(
      { ...cbRimNode, equipmentKind: 'catch-basin', rimElevationY: 0.8 },
      { equipmentKind: 'catch-basin', rimElevationY: 0.8 },
      { ...cbRimNode, equipmentKind: 'water-heater-tank-electric' },
    )
    expect(eqDerived.position).toEqual([0, 0.8, 0])
    expect(eqDerived.hasDrainPan).toBe(false)
    expect(eqDerived.structureDepthM).toBe(1.22)

    const pipeDerived = plumbingPipeRunParametrics.derive!(
      PlumbingPipeRunNode.parse({
        id: 'plumbpipe_d1',
        type: 'plumbing:pipe-run',
        system: 'storm-drain',
        path: [[0, -0.8, 0], [5, -0.9, 0]],
      }),
      { system: 'storm-drain' },
      undefined,
    )
    expect(pipeDerived.material).toBe('hdpe-storm')
    expect(pipeDerived.nominalSize).toBe('6"')
    expect(pipeDerived.showFramingPenetrations).toBe(false)
    expect(pipeDerived.xraySubSlab).toBe(true)

    // Phase 4 delta regressions:
    // A. plumbing_route_pipe persists coerced storm size/material (no mismatch with routed geometry)
    const coercedRes = plumbingAgentOperations.plumbing_route_pipe(
      { level_0: { id: 'level_0', type: 'level' } } as never,
      { from: [0, -0.8, 0], to: [8, -1.0, 0], system: 'storm-drain', material: 'pex-a', nominalSize: '2"' },
      { activeLevelId: 'level_0' },
    )
    const coercedNode = coercedRes.changes.create![0]!.node as unknown as Record<string, unknown>
    expect(coercedNode.material).toBe('hdpe-storm')
    expect(coercedNode.nominalSize).toBe('6"')

    // B. Cross-connection catches storm -> backwater-valve & dwv-vent -> catch-basin; allows clear-water sump-pump
    const crossScene: Record<string, unknown> = {
      level_0: { id: 'level_0', type: 'level' },
      cb: { id: 'cb', type: 'plumbing:equipment', parentId: 'level_0', equipmentKind: 'catch-basin', position: [0, 0, -2] },
      bwv: { id: 'bwv', type: 'plumbing:equipment', parentId: 'level_0', equipmentKind: 'backwater-valve', position: [3, 0, 0] },
      sump: { id: 'sump', type: 'plumbing:equipment', parentId: 'level_0', equipmentKind: 'sump-pump', position: [5, 0, 0] },
      sd_bwv: {
        id: 'sd_bwv',
        type: 'plumbing:pipe-run',
        parentId: 'level_0',
        system: 'storm-drain',
        material: 'hdpe-storm',
        nominalSize: '6"',
        sourceNodeId: 'cb',
        targetNodeId: 'bwv',
        path: [[0, -0.8, -2], [3, -0.9, 0]],
      },
      sd_sump: {
        id: 'sd_sump',
        type: 'plumbing:pipe-run',
        parentId: 'level_0',
        system: 'storm-drain',
        material: 'hdpe-storm',
        nominalSize: '6"',
        sourceNodeId: 'sump',
        targetNodeId: 'cb',
        path: [[5, -0.7, 0], [0, -0.8, -2]],
      },
      vent_cb: {
        id: 'vent_cb',
        type: 'plumbing:pipe-run',
        parentId: 'level_0',
        system: 'dwv-vent',
        material: 'pvc-dwv',
        nominalSize: '2"',
        sourceNodeId: 'cb',
        path: [[0, 0, -2], [0, 3, -2]],
      },
    }
    const crossAudit = auditScenePlumbing(crossScene as never)
    expect(crossAudit.findings.some((f) => f.codeRef === 'IPC 1101.3' && f.nodeIds.includes('sd_bwv'))).toBe(true)
    expect(crossAudit.findings.some((f) => f.codeRef === 'IPC 1101.3' && f.nodeIds.includes('vent_cb'))).toBe(true)
    expect(crossAudit.findings.some((f) => f.codeRef === 'IPC 1101.3' && f.nodeIds.includes('sd_sump'))).toBe(false)

    // C. Weighted runoffCoeff in schedule & outfall-discharging inlet excluded from drywell storage audit
    const splitAuditScene: Record<string, unknown> = {
      level_0: { id: 'level_0', type: 'level' },
      cb_outfall: {
        id: 'cb_outfall',
        type: 'plumbing:equipment',
        parentId: 'level_0',
        equipmentKind: 'catch-basin',
        position: [0, 0, -2],
        contributingAreaSqft: 5000,
        runoffCoeff: 0.35,
      },
      sd_to_outfall: {
        id: 'sd_to_outfall',
        type: 'plumbing:pipe-run',
        parentId: 'level_0',
        system: 'storm-drain',
        material: 'hdpe-storm',
        nominalSize: '6"',
        sourceNodeId: 'cb_outfall',
        path: [[0, -0.8, -2], [8, -0.9, -2]],
      },
      di_small: {
        id: 'di_small',
        type: 'plumbing:equipment',
        parentId: 'level_0',
        equipmentKind: 'drop-inlet',
        position: [0, 0, 10],
        contributingAreaSqft: 200,
        runoffCoeff: 0.35,
      },
      dw_ok: {
        id: 'dw_ok',
        type: 'plumbing:equipment',
        parentId: 'level_0',
        equipmentKind: 'drywell',
        position: [5, 0, 10],
        storageVolumeCuFt: 80,
      },
      sd_to_dw: {
        id: 'sd_to_dw',
        type: 'plumbing:pipe-run',
        parentId: 'level_0',
        system: 'storm-drain',
        material: 'hdpe-storm',
        nominalSize: '6"',
        sourceNodeId: 'di_small',
        targetNodeId: 'dw_ok',
        path: [[0, -0.7, 10], [5, -0.8, 10]],
      },
    }
    const splitSched = buildPlumbingSchedule(splitAuditScene as never)
    expect(splitSched.stormDrain!.peakStormFlowCfs).toBeLessThan(0.2) // weighted C=0.35 (not 0.85 -> 0.41 CFS)
    const splitAudit = auditScenePlumbing(splitAuditScene as never)
    expect(splitAudit.findings.some((f) => f.codeRef === 'Civil SD / Detention')).toBe(false)

    // D. Bi-directional position[1] -> rimElevationY sync in parametrics
    const posDerived = plumbingEquipmentParametrics.derive!(
      { ...cbRimNode, equipmentKind: 'catch-basin', position: [0, 0.6, 0], rimElevationY: 0.2 },
      { position: [0, 0.6, 0] },
      { ...cbRimNode, equipmentKind: 'catch-basin', position: [0, 0.2, 0], rimElevationY: 0.2 },
    )
    expect(posDerived.rimElevationY).toBe(0.6)
  })

  test('Round 3 Carbon audit regressions: depth clamps, shallow port sync, X/Z drag rim preservation, transition cleanup, overflowed drywells, pipe-to-pipe cross-connects, civil OD cover & virtual outfall hygiene', () => {
    // 1. Shallow structureDepthM clamps cleanly (no cliff fallback to 1.83 m; infiltration chamber stays below y=0 rim)
    const shallowDrywell = buildEquipmentCad({ equipmentKind: 'drywell', structureDepthM: 0.5 })
    const shallowDwBox = new Box3().setFromObject(shallowDrywell)
    expect(shallowDwBox.min.y).toBeGreaterThan(-0.7) // clamped to 0.6 m, NOT jumped to 1.83 m

    const shallowIc = buildEquipmentCad({ equipmentKind: 'infiltration-chamber', structureDepthM: 0.45 })
    const shallowIcBox = new Box3().setFromObject(shallowIc)
    expect(shallowIcBox.max.y).toBeLessThanOrEqual(0.03) // arch + ribs stay under y=0.01 lid (clamped depth 0.72 m)

    // 2. Shallow catch-basin snap ports align with clamped CAD boot instead of detaching below vault
    const shallowCbNode = PlumbingEquipmentNode.parse({
      id: 'plumbeq_cb_shallow',
      type: 'plumbing:equipment',
      equipmentKind: 'catch-basin',
      position: [0, 0, 0],
      structureDepthM: 0.5,
    })
    const shallowCbPorts = getPlumbingEquipmentPorts(shallowCbNode)
    const outPort = shallowCbPorts.find((p) => p.id === 'storm-out')!
    expect(outPort.position[1]).toBeCloseTo(-0.25, 2)

    // 3. Horizontal X/Z floorplan drag preserves independent rimElevationY when position[1] is unchanged
    const offsetCb = PlumbingEquipmentNode.parse({
      id: 'plumbeq_cb_offset',
      type: 'plumbing:equipment',
      equipmentKind: 'catch-basin',
      position: [1, 0, 1],
      rimElevationY: -0.45,
    })
    const horizDrag = plumbingEquipmentParametrics.derive!(
      { ...offsetCb, position: [4, 0, 2] },
      { position: [4, 0, 2] },
      offsetCb,
    )
    expect(horizDrag.rimElevationY).toBeUndefined()

    // 4a. Switching storm equipmentKind clears stale inlet/storage fields
    const toDrywell = plumbingEquipmentParametrics.derive!(
      { ...offsetCb, equipmentKind: 'drywell', contributingAreaSqft: 1200, storageVolumeCuFt: 0 },
      { equipmentKind: 'drywell' },
      offsetCb,
    )
    expect(toDrywell.contributingAreaSqft).toBe(0)
    expect(toDrywell.storageVolumeCuFt).toBeGreaterThan(0)

    const toBasin = plumbingEquipmentParametrics.derive!(
      { ...offsetCb, equipmentKind: 'catch-basin', contributingAreaSqft: 0, storageVolumeCuFt: 180 },
      { equipmentKind: 'catch-basin' },
      { ...offsetCb, equipmentKind: 'drywell', storageVolumeCuFt: 180 },
    )
    expect(toBasin.storageVolumeCuFt).toBe(0)
    expect(toBasin.contributingAreaSqft).toBe(1200)

    // 4b. Switching pipe run system AWAY from 'storm-drain' resets storm-only material & oversize civil diameter
    const sdPipeNode = PlumbingPipeRunNode.parse({
      id: 'plumbpipe_sd_switch',
      type: 'plumbing:pipe-run',
      system: 'storm-drain',
      material: 'hdpe-storm',
      nominalSize: '12"',
      path: [[0, -0.8, 0], [5, -0.9, 0]],
    })
    const switchedToCold = plumbingPipeRunParametrics.derive!(
      { ...sdPipeNode, system: 'cold-water' },
      { system: 'cold-water' },
      sdPipeNode,
    )
    expect(switchedToCold.material).toBe('pex-a')
    expect(switchedToCold.nominalSize).toBe('1/2"')

    // 5. Overflowed drywell (cb -> dw -> outfall) does NOT emit false detention warning, and schedule agrees on storageSufficient
    const overflowScene: Record<string, unknown> = {
      level_0: { id: 'level_0', type: 'level' },
      cb_1: {
        id: 'cb_1',
        type: 'plumbing:equipment',
        parentId: 'level_0',
        equipmentKind: 'catch-basin',
        position: [0, 0, -2],
        contributingAreaSqft: 2000,
      },
      dw_1: {
        id: 'dw_1',
        type: 'plumbing:equipment',
        parentId: 'level_0',
        equipmentKind: 'drywell',
        position: [5, 0, -2],
        storageVolumeCuFt: 50,
      },
      sd_in: {
        id: 'sd_in',
        type: 'plumbing:pipe-run',
        parentId: 'level_0',
        system: 'storm-drain',
        material: 'hdpe-storm',
        nominalSize: '6"',
        sourceNodeId: 'cb_1',
        targetNodeId: 'dw_1',
        path: [[0, -0.8, -2], [5, -0.9, -2]],
      },
      sd_overflow: {
        id: 'sd_overflow',
        type: 'plumbing:pipe-run',
        parentId: 'level_0',
        system: 'storm-drain',
        material: 'hdpe-storm',
        nominalSize: '6"',
        sourceNodeId: 'dw_1',
        path: [[5, -0.9, -2], [11, -1.0, -2]],
      },
    }
    const overflowAudit = auditScenePlumbing(overflowScene as never)
    expect(overflowAudit.findings.some((f) => f.codeRef === 'Civil SD / Detention')).toBe(false)
    const overflowSched = buildPlumbingSchedule(overflowScene as never)
    expect(overflowSched.stormDrain!.storageSufficient).toBe(true)

    // 6. Sanitary cross-connection is NOT treated as an exterior storm outfall, and pipe-to-pipe tie-ins trigger IPC 1101.3
    const crossPipeScene: Record<string, unknown> = {
      level_0: { id: 'level_0', type: 'level' },
      cb_1: {
        id: 'cb_1',
        type: 'plumbing:equipment',
        parentId: 'level_0',
        equipmentKind: 'catch-basin',
        position: [0, 0, -2],
        contributingAreaSqft: 6000,
      },
      dw_tiny: {
        id: 'dw_tiny',
        type: 'plumbing:equipment',
        parentId: 'level_0',
        equipmentKind: 'drywell',
        position: [6, 0, -2],
        storageVolumeCuFt: 25,
      },
      dwv_main: {
        id: 'dwv_main',
        type: 'plumbing:pipe-run',
        parentId: 'level_0',
        system: 'dwv-drain',
        material: 'pvc-dwv',
        nominalSize: '4"',
        path: [[0, -0.5, 0], [6, -0.7, 0]],
      },
      sd_to_dwv: {
        id: 'sd_to_dwv',
        type: 'plumbing:pipe-run',
        parentId: 'level_0',
        system: 'storm-drain',
        material: 'hdpe-storm',
        nominalSize: '6"',
        sourceNodeId: 'cb_1',
        targetNodeId: 'dwv_main',
        path: [[0, -0.8, -2], [0, -0.85, 0]],
      },
      dwv_to_sd: {
        id: 'dwv_to_sd',
        type: 'plumbing:pipe-run',
        parentId: 'level_0',
        system: 'dwv-drain',
        material: 'pvc-dwv',
        nominalSize: '3"',
        sourceNodeId: 'dwv_main',
        targetNodeId: 'sd_to_dwv',
        path: [[1, -0.5, 0], [1, -0.8, -1]],
      },
    }
    const crossPipeAudit = auditScenePlumbing(crossPipeScene as never)
    expect(crossPipeAudit.findings.some((f) => f.codeRef === 'IPC 1101.3' && f.nodeIds.includes('sd_to_dwv'))).toBe(true)
    expect(crossPipeAudit.findings.some((f) => f.codeRef === 'IPC 1101.3' && f.nodeIds.includes('dwv_to_sd'))).toBe(true)
    // cb_1 (6000 sqft) linked to in-scene dwv_main is NOT excluded as a valid storm outfall -> detention deficit still surfaces
    expect(crossPipeAudit.findings.some((f) => f.codeRef === 'Civil SD / Detention')).toBe(true)

    // 7. Burial cover check uses civil getStormPipeOuterDiameterM (15" RCP OD = 15.3" = 0.3886 m -> 0.96 - 0.3886 = 0.571 m < 0.61 m)
    const rcpCoverScene: Record<string, unknown> = {
      level_0: { id: 'level_0', type: 'level' },
      grade_0: { id: 'grade_0', type: 'surfaces:site-grade', datumElevationM: 0 },
      sd_rcp: {
        id: 'sd_rcp',
        type: 'plumbing:pipe-run',
        parentId: 'level_0',
        system: 'storm-drain',
        material: 'rcp-concrete',
        nominalSize: '15"',
        path: [[0, -0.96, 0], [10, -1.06, 0]],
      },
    }
    const rcpCoverAudit = auditScenePlumbing(rcpCoverScene as never)
    expect(rcpCoverAudit.findings.some((f) => f.codeRef === 'Civil SD / Min Cover')).toBe(true)

    // 8. planStormDrainNetwork keeps structureCount pure & omits virtual targetNodeId; plumbing_place_equipment aligns position[1] with rimElevationY
    const placedCb = plumbingAgentOperations.plumbing_place_equipment(
      { level_0: { id: 'level_0', type: 'level' } as never },
      { levelId: 'level_0', equipmentKind: 'catch-basin', position: [2, 0, -2], rimElevationY: 0.5 },
      { activeLevelId: 'level_0' },
    )
    const createdCb = placedCb.changes!.create![0]!.node as unknown as Record<string, unknown>
    expect((createdCb.position as number[])[1]).toBe(0.5)
    expect(createdCb.rimElevationY).toBe(0.5)

    const virtualOutfallPlan = planStormDrainNetwork(
      {
        level_0: { id: 'level_0', type: 'level' },
        [createdCb.id as string]: createdCb as never,
      },
      { levelId: 'level_0', outfallPoint: [10, -1.0, -2] },
    )
    expect(virtualOutfallPlan.structureCount).toBe(1) // NOT 2
    expect(virtualOutfallPlan.pipeRuns).toHaveLength(1)
    expect(virtualOutfallPlan.pipeRuns[0]!.targetNodeId).toBeUndefined()

    // 9. Phase 4 delta: storm lateral-to-trunk pipe tie-in & multi-outlet drywell both trace to outfall in audit & schedule
    const lateralAndMultiOutletScene: Record<string, unknown> = {
      level_0: { id: 'level_0', type: 'level' },
      cb_lat: {
        id: 'cb_lat',
        type: 'plumbing:equipment',
        parentId: 'level_0',
        equipmentKind: 'catch-basin',
        position: [0, 0, -4],
        contributingAreaSqft: 4000,
      },
      dw_1: {
        id: 'dw_1',
        type: 'plumbing:equipment',
        parentId: 'level_0',
        equipmentKind: 'drywell',
        position: [6, 0, -2],
        storageVolumeCuFt: 40,
      },
      dw_2: {
        id: 'dw_2',
        type: 'plumbing:equipment',
        parentId: 'level_0',
        equipmentKind: 'drywell',
        position: [10, 0, -2],
        storageVolumeCuFt: 40,
      },
      sd_trunk: {
        id: 'sd_trunk',
        type: 'plumbing:pipe-run',
        parentId: 'level_0',
        system: 'storm-drain',
        material: 'hdpe-storm',
        nominalSize: '8"',
        sourceNodeId: 'dw_1',
        // Daylight outfall (targetNodeId omitted)
        path: [[6, -0.9, -2], [14, -1.0, -2]],
      },
      sd_equalizer: {
        id: 'sd_equalizer',
        type: 'plumbing:pipe-run',
        parentId: 'level_0',
        system: 'storm-drain',
        material: 'hdpe-storm',
        nominalSize: '6"',
        sourceNodeId: 'dw_1',
        targetNodeId: 'dw_2', // Second outlet on dw_1 MUST NOT overwrite sd_trunk outfall edge
        path: [[6, -0.9, -2], [10, -0.95, -2]],
      },
      sd_lat: {
        id: 'sd_lat',
        type: 'plumbing:pipe-run',
        parentId: 'level_0',
        system: 'storm-drain',
        material: 'hdpe-storm',
        nominalSize: '6"',
        sourceNodeId: 'cb_lat',
        targetNodeId: 'sd_trunk', // Pipe-to-pipe lateral tie-in to outfall trunk
        path: [[0, -0.8, -4], [6, -0.9, -2]],
      },
    }
    expect(auditScenePlumbing(lateralAndMultiOutletScene as never).findings.some((f) => f.codeRef === 'Civil SD / Detention')).toBe(false)
    expect(buildPlumbingSchedule(lateralAndMultiOutletScene as never).stormDrain!.storageSufficient).toBe(true)

    // 10. Phase 4 delta: pipe-run system exit resets per-system invalid material/size & clears xraySubSlab on dwv-vent
    const pvcStorm6 = PlumbingPipeRunNode.parse({
      id: 'plumbpipe_pvc_sd6',
      type: 'plumbing:pipe-run',
      system: 'storm-drain',
      material: 'pvc-dwv',
      nominalSize: '6"',
      xraySubSlab: true,
      path: [[0, -0.8, 0], [5, -0.9, 0]],
    })
    const exitToCold = plumbingPipeRunParametrics.derive!(
      { ...pvcStorm6, system: 'cold-water' },
      { system: 'cold-water' },
      pvcStorm6,
    )
    expect(exitToCold.material).toBe('pex-a')
    expect(exitToCold.nominalSize).toBe('1/2"')

    const exitToVent = plumbingPipeRunParametrics.derive!(
      { ...pvcStorm6, system: 'dwv-vent' },
      { system: 'dwv-vent' },
      pvcStorm6,
    )
    expect(exitToVent.nominalSize).toBe('2"')
    expect(exitToVent.xraySubSlab).toBe(false)

    // Preserves valid 4" diameter when switching storm-drain -> dwv-drain
    const storm4 = PlumbingPipeRunNode.parse({
      id: 'plumbpipe_sd4',
      type: 'plumbing:pipe-run',
      system: 'storm-drain',
      material: 'pvc-sdr35',
      nominalSize: '4"',
      path: [[0, -0.8, 0], [5, -0.9, 0]],
    })
    const exitToDwv4 = plumbingPipeRunParametrics.derive!(
      { ...storm4, system: 'dwv-drain' },
      { system: 'dwv-drain' },
      storm4,
    )
    expect(exitToDwv4.material).toBe('pvc-dwv')
    expect(exitToDwv4.nominalSize).toBeUndefined()

    // 11. Phase 4 delta: asymmetric condensate discharge & non-storm pipe targeting storm structure trigger IPC 1101.3
    const asymCrossScene: Record<string, unknown> = {
      level_0: { id: 'level_0', type: 'level' },
      cb_x: { id: 'cb_x', type: 'plumbing:equipment', parentId: 'level_0', equipmentKind: 'catch-basin', position: [0, 0, -2] },
      cond_line: {
        id: 'cond_line',
        type: 'plumbing:pipe-run',
        parentId: 'level_0',
        system: 'condensate',
        material: 'pvc-dwv',
        nominalSize: '3/4"',
        targetNodeId: 'cb_x', // Allowed: condensate draining INTO catch basin
        path: [[0, 0.5, 0], [0, -0.5, -2]],
      },
      sd_into_cond: {
        id: 'sd_into_cond',
        type: 'plumbing:pipe-run',
        parentId: 'level_0',
        system: 'storm-drain',
        material: 'hdpe-storm',
        nominalSize: '6"',
        sourceNodeId: 'cb_x',
        targetNodeId: 'cond_line', // Forbidden: storm draining INTO indoor condensate
        path: [[0, -0.8, -2], [0, -0.9, 0]],
      },
      cold_into_cb: {
        id: 'cold_into_cb',
        type: 'plumbing:pipe-run',
        parentId: 'level_0',
        system: 'cold-water',
        material: 'pex-a',
        nominalSize: '3/4"',
        targetNodeId: 'cb_x', // Forbidden: potable water connected to storm catch basin
        path: [[0, 1.0, 0], [0, -0.2, -2]],
      },
    }
    const asymAudit = auditScenePlumbing(asymCrossScene as never)
    expect(asymAudit.findings.some((f) => f.codeRef === 'IPC 1101.3' && f.nodeIds.includes('cond_line'))).toBe(false)
    expect(asymAudit.findings.some((f) => f.codeRef === 'IPC 1101.3' && f.nodeIds.includes('sd_into_cond'))).toBe(true)
    expect(asymAudit.findings.some((f) => f.codeRef === 'IPC 1101.3' && f.nodeIds.includes('cold_into_cb'))).toBe(true)
  })
})
