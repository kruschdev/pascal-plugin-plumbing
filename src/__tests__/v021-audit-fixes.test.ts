import { describe, expect, test } from 'bun:test'
import { Box3, Mesh, MeshStandardMaterial } from 'three'
import { plumbingAgentOperations } from '../agent-operations'
import { buildEquipmentCad } from '../cad/equipment'
import { buildManifoldCad } from '../cad/manifold-interior'
import {
  countDetectedFurnishingFixtures,
  inferCatalogOrFurnishingPlumbingRole,
  planConnectSingleFixture,
  planPlumbingAutoPopulate,
  planSyncPlumbingFixtures,
} from '../ipc/autopopulate'
import { buildPlumbingBom } from '../ipc/pricing'
import { routePressurizedPipeRun, routeVentRun } from '../ipc/routing'
import { buildPlumbingSchedule } from '../ipc/schedule'
import { PlumbingEquipmentNode, buildPlumbingEquipmentFloorplan, plumbingEquipmentRenderDefinition } from '../nodes/equipment'
import { PlumbingFixtureNode, buildPlumbingFixtureFloorplan } from '../nodes/fixture'
import {
  PlumbingManifoldNode,
  buildPlumbingManifoldFloorplan,
  plumbingManifoldRenderDefinition,
} from '../nodes/manifold'
import {
  PlumbingPipeRunNode,
  buildPlumbingPipeRunGeometry,
  plumbingPipeRunRenderDefinition,
} from '../nodes/pipe-run'

function makeBoxHouse(): Record<string, Record<string, unknown>> {
  return {
    level_1: { id: 'level_1', type: 'level', name: 'Main Floor', elevation: 0 },
    w_n: { id: 'w_n', type: 'wall', parentId: 'level_1', start: [-4, -3], end: [4, -3], height: 2.74, thickness: 0.16 },
    w_s: { id: 'w_s', type: 'wall', parentId: 'level_1', start: [-4, 3], end: [4, 3], height: 2.74, thickness: 0.16 },
    w_w: { id: 'w_w', type: 'wall', parentId: 'level_1', start: [-4, -3], end: [-4, 3], height: 2.74, thickness: 0.16 },
    w_e: { id: 'w_e', type: 'wall', parentId: 'level_1', start: [4, -3], end: [4, 3], height: 2.74, thickness: 0.16 },
    w_mid: { id: 'w_mid', type: 'wall', parentId: 'level_1', start: [0, -3], end: [0, 3], height: 2.74, thickness: 0.16 },
    z_bath: {
      id: 'z_bath',
      type: 'zone',
      parentId: 'level_1',
      name: 'Guest Bath',
      category: 'bathroom',
      polygon: [[-4, -3], [0, -3], [0, 3], [-4, 3]],
    },
    z_util: {
      id: 'z_util',
      type: 'zone',
      parentId: 'level_1',
      name: 'Utility & Laundry',
      category: 'laundry',
      polygon: [[0, -3], [4, -3], [4, 3], [0, 3]],
    },
  }
}

describe('v0.2.1 Audit Fixes Regression Suite', () => {
  test('BUG-V2-01: xraySubSlab only disables depthTest on below-grade pipe meshes, keeping above-grade risers depth-tested', () => {
    const mixedDrain = PlumbingPipeRunNode.parse({
      ...plumbingPipeRunRenderDefinition.defaults(),
      id: 'plumbpipe_mixed_drain',
      name: '2" Mixed-Elevation DWV Drain',
      system: 'dwv-drain',
      material: 'abs-dwv',
      nominalSize: '2"',
      path: [
        [0, 0.55, 0],
        [0, -0.35, 0],
        [2.5, -0.45, 0],
      ],
      xraySubSlab: true,
    })

    const group = buildPlumbingPipeRunGeometry(mixedDrain, {} as never)
    group.updateMatrixWorld(true)

    let belowGradeXrayCount = 0
    let aboveGradeDepthTestedCount = 0
    group.traverse((obj) => {
      if (!(obj instanceof Mesh) || !(obj.material instanceof MeshStandardMaterial)) return
      const box = new Box3().setFromObject(obj)
      if (box.max.y < 0.04) {
        expect(obj.material.depthTest).toBe(false)
        expect(obj.renderOrder).toBe(30)
        belowGradeXrayCount += 1
      } else {
        expect(obj.material.depthTest).toBe(true)
        expect(obj.renderOrder).toBe(0)
        aboveGradeDepthTestedCount += 1
      }
    })
    expect(belowGradeXrayCount).toBeGreaterThan(0)
    expect(aboveGradeDepthTestedCount).toBeGreaterThan(0)
  })

  test('BUG-V2-03: plumbing_place_fixture uses occupancy-aware WSFU and reports missing core status', () => {
    const bareScene = makeBoxHouse()
    const commercialWc = plumbingAgentOperations.plumbing_place_fixture(
      bareScene as never,
      {
        levelId: 'level_1',
        fixtureKind: 'water-closet',
        occupancy: 'commercial',
        position: [-2, 0.15, -2.5],
        autoConnect: true,
      },
      { activeLevelId: 'level_1' },
    )
    const createdFix = commercialWc.changes.create![0]!.node as unknown as Record<string, unknown>
    expect(createdFix.wsfuCold).toBe(10)
    expect(createdFix.wsfuTotal).toBe(10)
    expect(commercialWc.result.hasSupplySource).toBe(false)
    expect(commercialWc.result.hasDwvStack).toBe(false)
  })

  test('BUG-V2-04 & CON-V2-03: tankless gas WH roughInOnly CAD & rough-in floorplan symbol are compact and valid', () => {
    const fullBox = new Box3().setFromObject(
      buildEquipmentCad({ equipmentKind: 'water-heater-tankless-gas', roughInOnly: false }),
    )
    const roughBox = new Box3().setFromObject(
      buildEquipmentCad({ equipmentKind: 'water-heater-tankless-gas', roughInOnly: true }),
    )
    expect(roughBox.isEmpty()).toBe(false)
    expect(roughBox.getSize(fullBox.min.clone()).y).toBeLessThan(fullBox.getSize(fullBox.max.clone()).y)

    const roughFixNode = PlumbingFixtureNode.parse({
      id: 'plumbfix_rough_fp',
      type: 'plumbing:fixture',
      fixtureKind: 'water-closet',
      roughInOnly: true,
      position: [0, 0.15, 0],
    })
    const fpGeom = buildPlumbingFixtureFloorplan(roughFixNode, {} as never)
    expect(fpGeom.kind).toBe('group')
    if (fpGeom.kind === 'group') {
      expect(fpGeom.children.some((c) => c.kind === 'circle')).toBe(true)
    }

    const parsedMan = PlumbingManifoldNode.parse({
      ...plumbingManifoldRenderDefinition.defaults(),
      id: 'plumbman_linked',
      furnishingSourceId: 'sku_man',
      catalogSku: 'SC-PEX-MAN-8',
      roughInOnly: true,
    })
    expect(parsedMan.furnishingSourceId).toBe('sku_man')
    expect(parsedMan.catalogSku).toBe('SC-PEX-MAN-8')
    expect(parsedMan.roughInOnly).toBe(true)

    // Phase 4 Catch #2: roughInOnly manifold CAD, geometryKey, and 2D floorplan markers on manifold & equipment
    const fullManBox = new Box3().setFromObject(buildManifoldCad({ manifoldKind: 'pex-homerun', roughInOnly: false }))
    const roughManBox = new Box3().setFromObject(buildManifoldCad({ manifoldKind: 'pex-homerun', roughInOnly: true }))
    expect(roughManBox.isEmpty()).toBe(false)
    expect(roughManBox.getSize(fullManBox.min.clone()).y).toBeLessThan(fullManBox.getSize(fullManBox.max.clone()).y)
    const manKeyFull = plumbingManifoldRenderDefinition.geometryKey!({ ...parsedMan, roughInOnly: false })
    const manKeyRough = plumbingManifoldRenderDefinition.geometryKey!(parsedMan)
    expect(manKeyFull).not.toBe(manKeyRough)
    const manFp = buildPlumbingManifoldFloorplan(parsedMan, {} as never)
    expect(manFp.kind).toBe('group')
    if (manFp.kind === 'group') expect(manFp.children.some((c) => c.kind === 'circle')).toBe(true)

    const roughEqNode = PlumbingEquipmentNode.parse({
      ...plumbingEquipmentRenderDefinition.defaults(),
      id: 'plumbeq_rough_fp',
      equipmentKind: 'water-heater-tankless-gas',
      roughInOnly: true,
    })
    const eqFp = buildPlumbingEquipmentFloorplan(roughEqNode, {} as never)
    expect(eqFp.kind).toBe('group')
    if (eqFp.kind === 'group') expect(eqFp.children.some((c) => c.kind === 'circle')).toBe(true)
  })

  test('BUG-V2-05, BUG-V2-08 & OPT-V2-09: schedule excludes gas manifold headers from BTU total, tracks external hot WSFU, and BOM deduplicates all roughInOnly fixtures', () => {
    const scene: Record<string, Record<string, unknown>> = {
      level_1: { id: 'level_1', type: 'level', name: 'Main Floor', elevation: 0 },
      eq_meter: {
        id: 'eq_meter',
        type: 'plumbing:equipment',
        parentId: 'level_1',
        equipmentKind: 'gas-meter',
        position: [-4, 0.9, 0],
        gasBtuh: 0,
      },
      eq_wh: {
        id: 'eq_wh',
        type: 'plumbing:equipment',
        parentId: 'level_1',
        equipmentKind: 'water-heater-tank-gas',
        position: [-2, 0, 0],
        gasBtuh: 40000,
      },
      ext_range: {
        id: 'ext_range',
        type: 'catalog:sku-item',
        parentId: 'level_1',
        name: 'Gas Range',
        position: [2, 0, 0],
      },
      ext_coffee_maker: {
        id: 'ext_coffee_maker',
        type: 'catalog:sku-item',
        parentId: 'level_1',
        name: 'Plumbed Espresso Machine',
        position: [2, 0, 1],
      },
      ext_fridge: {
        id: 'ext_fridge',
        type: 'catalog:sku-item',
        parentId: 'level_1',
        name: 'French-Door Refrigerator',
        position: [2, 0, -1],
      },
      man_gas: {
        id: 'man_gas',
        type: 'plumbing:manifold',
        parentId: 'level_1',
        manifoldKind: 'gas-csst',
        position: [0, 1.3, 0],
      },
      pipe_gas_header: {
        id: 'pipe_gas_header',
        type: 'plumbing:pipe-run',
        parentId: 'level_1',
        system: 'fuel-gas',
        material: 'black-iron',
        nominalSize: '1"',
        path: [[-4, 0.9, 0], [0, 1.3, 0]],
        gasBtuh: 105000,
        sourceNodeId: 'eq_meter',
        targetNodeId: 'man_gas',
      },
      pipe_gas_range: {
        id: 'pipe_gas_range',
        type: 'plumbing:pipe-run',
        parentId: 'level_1',
        system: 'fuel-gas',
        material: 'black-iron',
        nominalSize: '1/2"',
        path: [[0, 1.3, 0], [2, 0.45, 0]],
        gasBtuh: 65000,
        sourceNodeId: 'man_gas',
        targetNodeId: 'ext_range',
      },
      pipe_ext_hot: {
        id: 'pipe_ext_hot',
        type: 'plumbing:pipe-run',
        parentId: 'level_1',
        system: 'hot-water',
        material: 'pex-a',
        nominalSize: '1/2"',
        path: [[0, 1.3, 0], [2, 0.45, 1]],
        wsfuLoad: 2.0,
        targetNodeId: 'ext_coffee_maker',
      },
      pipe_ext_cold: {
        id: 'pipe_ext_cold',
        type: 'plumbing:pipe-run',
        parentId: 'level_1',
        system: 'cold-water',
        material: 'pex-a',
        nominalSize: '1/2"',
        path: [[0, 1.3, 0], [2, 0.45, -1]],
        wsfuLoad: 0.5,
        targetNodeId: 'ext_fridge',
      },
      // roughInOnly fixture WITHOUT catalogSku should still deduplicate porcelain/trim in BOM!
      fix_rough_no_sku: {
        id: 'fix_rough_no_sku',
        type: 'plumbing:fixture',
        parentId: 'level_1',
        fixtureKind: 'water-closet',
        position: [-2, 0.15, -2],
        roughInOnly: true,
        dfu: 3,
        wsfuCold: 2.2,
        wsfuHot: 0,
        wsfuTotal: 2.2,
      },
    }

    const schedule = buildPlumbingSchedule(scene as never)
    expect(schedule.loads.totalGasBtuh).toBe(105000) // 40k WH + 65k range = 105k (manifold header 105k NOT double-counted as 210k!)
    expect(schedule.loads.totalWsfuHot).toBeGreaterThanOrEqual(2.0)

    const bom = buildPlumbingBom(scene as never, { schedule })
    expect(bom.lines.some((l) => l.item.includes('rough-in stub-out, SKU linked'))).toBe(true)
    const angleStopLine = bom.lines.find((l) => l.item.includes('Quarter-Turn Angle Stop'))
    // 1 WC + 2 external supply targets (ext_coffee_maker + ext_fridge) => >= 3 angle stops
    expect(angleStopLine?.quantity).toBeGreaterThanOrEqual(3)
  })

  test('BUG-V2-06 & BUG-V2-07: vent horizontal stays >= flood rim + 6in to stack and pressurized wall snaps stay orthogonal', () => {
    const scene = makeBoxHouse()
    const vent = routeVentRun({
      from: [-3.8, 0.53, -2.5],
      stackPoint: [0, 0],
      floodRimHeightM: 0.85,
      ceilingHeightM: 2.74,
      nominalSize: '1-1/2"',
      material: 'abs-dwv',
      cavityContext: { nodes: scene as never, levelId: 'level_1' },
    })
    const minLegalVentY = 0.85 + 0.1524 - 0.01
    for (let i = 1; i < vent.path.length; i++) {
      const a = vent.path[i - 1]!
      const b = vent.path[i]!
      const horiz = Math.hypot(b[0] - a[0], b[2] - a[2])
      if (horiz > 0.15) {
        expect(Math.min(a[1], b[1])).toBeGreaterThanOrEqual(minLegalVentY)
      }
    }

    const press = routePressurizedPipeRun({
      from: [3.4, 1.35, 2.4],
      to: [-3.2, 0.53, -2.3],
      routingPlaneY: 2.5,
      nominalSize: '1/2"',
      material: 'pex-a',
      euclideanInCavity: false,
      cavityContext: { nodes: scene as never, levelId: 'level_1' },
    })
    for (let i = 1; i < press.path.length; i++) {
      const a = press.path[i - 1]!
      const b = press.path[i]!
      const dx = Math.abs(b[0] - a[0])
      const dy = Math.abs(b[1] - a[1])
      const dz = Math.abs(b[2] - a[2])
      const activeAxes = [dx > 0.03, dy > 0.03, dz > 0.03].filter(Boolean).length
      expect(activeAxes).toBeLessThanOrEqual(1)
    }
  })

  test('BUG-V2-09: planSyncPlumbingFixtures preserves existing copper/ABS materials, routes dryer vent, respects includeFuelGas=false, and dedups double-basin per basin', () => {
    const scene = makeBoxHouse()
    const init = plumbingAgentOperations.plumbing_autopopulate(
      scene as never,
      {
        levelId: 'level_1',
        supplyTopology: 'trunk-and-branch',
        supplyMaterial: 'copper-l',
        dwvMaterial: 'abs-dwv',
        foundationType: 'slab',
        includeFuelGas: false,
        includeDryerVent: false,
      },
      { activeLevelId: 'level_1' },
    )
    const live: Record<string, Record<string, unknown>> = { ...scene }
    for (const c of init.changes?.create ?? []) {
      live[(c.node as { id: string }).id] = c.node as unknown as Record<string, unknown>
    }

    // Drop a late electric dryer and a late gas range (with no gas meter present & includeFuelGas: false)
    live.late_dryer = {
      id: 'late_dryer',
      type: 'catalog:sku-item',
      parentId: 'level_1',
      name: 'LG 27" Electric Dryer',
      sku: 'LG-DLEX4000B',
      customTrade: 'fixtures',
      customRecipeId: 'appliance-washer-dryer',
      position: [3.2, 0, 2.2],
      rotation: Math.PI,
    }
    live.late_range = {
      id: 'late_range',
      type: 'catalog:sku-item',
      parentId: 'level_1',
      name: 'GE 30" Gas Range',
      sku: 'GE-PGS930YPFS',
      customTrade: 'fixtures',
      customRecipeId: 'appliance-range-30in',
      position: [3.8, 0, -2.5],
      rotation: -Math.PI / 2,
    }
    // Drop a double-basin vanity where ONE basin already has a lavatory at the left offset
    live.existing_left_basin = {
      id: 'existing_left_basin',
      type: 'plumbing:fixture',
      parentId: 'level_1',
      fixtureKind: 'lavatory',
      position: [-2.38, 0.53, -2.6],
      rotation: 0,
    }
    live.late_double_vanity = {
      id: 'late_double_vanity',
      type: 'catalog:sku-item',
      parentId: 'level_1',
      name: '60" Double-Basin Vanity',
      sku: 'HDC-VAN-60D',
      customTrade: 'fixtures',
      customRecipeId: 'cabinet-vanity-sink',
      position: [-2.0, 0, -2.6],
      rotation: 0,
      dimensionsMm: [1524, 1000, 550],
    }

    const sync = planSyncPlumbingFixtures(live as never, {
      levelId: 'level_1',
      includeFuelGas: false,
    })

    // 1. Existing copper-l and abs-dwv materials preserved automatically!
    const supplyPipes = sync.pipeRuns.filter((r) => r.system === 'cold-water' || r.system === 'hot-water')
    const dwvPipes = sync.pipeRuns.filter((r) => r.system === 'dwv-drain' || r.system === 'dwv-vent')
    expect(supplyPipes.length).toBeGreaterThan(0)
    expect(supplyPipes.every((r) => r.material === 'copper-l')).toBe(true)
    expect(dwvPipes.length).toBeGreaterThan(0)
    expect(dwvPipes.every((r) => r.material === 'abs-dwv')).toBe(true)

    // 2. Late electric dryer gets 4" rigid aluminum dryer vent!
    const dryerVent = sync.pipeRuns.find((r) => r.system === 'dryer-vent' && r.sourceNodeId === 'late_dryer')
    expect(dryerVent).toBeDefined()
    expect(dryerVent!.nominalSize).toBe('4"')

    // 3. includeFuelGas=false emits zero fuel-gas pipes and does not inflate newlyLinkedFurnishings for late_range
    expect(sync.pipeRuns.some((r) => r.system === 'fuel-gas')).toBe(false)

    // 4. Double-basin vanity spawns ONLY the missing right basin (not masked by left basin)
    const newVanityBasins = sync.fixtures.filter((f) => f.furnishingSourceId === 'late_double_vanity')
    expect(newVanityBasins.length).toBe(1)
    expect(newVanityBasins[0]!.name).toContain('Right Basin')

    // 5. newlyLinkedFurnishings counts late_dryer + late_double_vanity = 2 (NOT late_range)
    expect(sync.newlyLinkedFurnishings).toBe(2)

    // 6. Trunk-and-branch cold/hot connection taps the existing cold/hot trunk spine
    const rightBasinCold = sync.pipeRuns.find(
      (r) => r.targetNodeId === newVanityBasins[0]!.id && r.system === 'cold-water',
    )
    expect(rightBasinCold?.name).toContain('Branch')
  })

  test('BUG-V2-10, BUG-V2-11, BUG-V2-12 & OPT-V2-05: manifold SKU linkage, wall-edge room attribution, bounds clamping, and regex negative guards', () => {
    // OPT-V2-05 strict negative guards + hyphenated manifold SKU
    expect(inferCatalogOrFurnishingPlumbingRole({ id: 'a', type: 'item', name: 'Mini Fridge Beverage Cooler' })).toBeNull()
    expect(inferCatalogOrFurnishingPlumbingRole({ id: 'b', type: 'item', name: 'Wall Hair Dryer' })).toBeNull()
    expect(inferCatalogOrFurnishingPlumbingRole({ id: 'c', type: 'item', name: 'Pressure Washer 3000 PSI' })).toBeNull()
    expect(inferCatalogOrFurnishingPlumbingRole({ id: 'd', type: 'item', name: 'Recessed Downlight 6in' })).toBeNull()
    expect(inferCatalogOrFurnishingPlumbingRole({ id: 'e', type: 'item', name: 'Recessed Alcove Bathtub' })).toMatchObject({
      role: 'fixture',
      fixtureKind: 'bathtub',
    })
    expect(
      inferCatalogOrFurnishingPlumbingRole({
        id: 'f',
        type: 'catalog:sku-item',
        name: 'Sioux Chief Copper/PEX Manifold',
        sku: 'SC-PEX-MAN-8',
      }),
    ).toMatchObject({ role: 'manifold', portCount: 8, sku: 'SC-PEX-MAN-8' })

    const scene = makeBoxHouse()
    // Wall-edge furnishing sitting exactly on north wall boundary (z = -3.0)
    scene.edge_toilet = {
      id: 'edge_toilet',
      type: 'catalog:sku-item',
      parentId: 'level_1',
      name: 'Kohler Toilet',
      sku: 'KOH-EDGE-1',
      customRecipeId: 'fixture-toilet-two-piece',
      position: [-2.0, 0, -3.0],
      rotation: 0,
    }
    scene.sku_manifold = {
      id: 'sku_manifold',
      type: 'catalog:sku-item',
      parentId: 'level_1',
      name: 'Sioux Chief 8-Port PEX Manifold',
      sku: 'SC-PEX-MAN-8',
      customRecipeId: 'plumbing-pex-manifold',
      position: [2.5, 1.35, -2.7],
      rotation: 0,
    }

    const plan = planPlumbingAutoPopulate(scene as never, { levelId: 'level_1' })
    const edgeWc = plan.fixtures.find((f) => f.furnishingSourceId === 'edge_toilet')
    expect(edgeWc?.roomName).toBe('Guest Bath')

    expect(plan.manifolds.length).toBe(1)
    expect(plan.manifolds[0]!.portCount).toBe(8)
    expect(plan.manifolds[0]!.furnishingSourceId).toBe('sku_manifold')
    expect(plan.manifolds[0]!.catalogSku).toBe('SC-PEX-MAN-8')
    expect(plan.manifolds[0]!.roughInOnly).toBe(true)
    expect(plan.manifolds[0]!.name).toContain('[SC-PEX-MAN-8]')

    // Verify manifold SKU counts as linked
    const merged: Record<string, Record<string, unknown>> = { ...scene }
    for (const m of plan.manifolds) merged[m.id] = { ...m, type: 'plumbing:manifold', parentId: 'level_1' }
    for (const f of plan.fixtures) merged[f.id] = { ...f, type: 'plumbing:fixture', parentId: 'level_1' }
    for (const r of plan.pipeRuns) merged[r.id] = { ...r, type: 'plumbing:pipe-run', parentId: 'level_1' }
    expect(countDetectedFurnishingFixtures(merged as never, 'level_1').unlinked).toBe(0)

    // Verify planConnectSingleFixture prefers vertical 3" stack over arbitrary small vent branch
    const withBranchAndStack: Record<string, Record<string, unknown>> = {
      ...scene,
      small_vent_branch: {
        id: 'small_vent_branch',
        type: 'plumbing:pipe-run',
        parentId: 'level_1',
        system: 'dwv-vent',
        material: 'pvc-dwv',
        nominalSize: '1-1/2"',
        isMainVentStack: false,
        path: [[-3, 0.5, -2], [-3, 2.5, -2], [0, 2.5, -2]],
      },
      large_vertical_stack: {
        id: 'large_vertical_stack',
        type: 'plumbing:pipe-run',
        parentId: 'level_1',
        system: 'dwv-vent',
        material: 'pvc-dwv',
        nominalSize: '3"',
        isMainVentStack: false,
        path: [[0, -0.4, 0], [0, 3.2, 0]],
      },
    }
    const conn = planConnectSingleFixture(
      withBranchAndStack as never,
      {
        id: 'manual_sink',
        name: 'Manual Sink',
        fixtureKind: 'lavatory',
        position: [2, 0.53, -2.5],
        rotation: 0,
        dfu: 1,
        wsfuCold: 0.75,
        wsfuHot: 0.75,
        drainSize: '1-1/2"',
        ventSize: '1-1/2"',
        supplySize: '1/2"',
      },
      { levelId: 'level_1' },
    )
    const drain = conn.pipeRuns.find((r) => r.system === 'dwv-drain')
    expect(drain?.targetNodeId).toBe('large_vertical_stack')
  })
})
