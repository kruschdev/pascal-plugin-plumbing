import { describe, expect, test } from 'bun:test'
import { Box3, Mesh, MeshStandardMaterial } from 'three'
import { plumbingAgentOperations } from '../agent-operations'
import { buildEquipmentCad } from '../cad/equipment'
import { buildFixtureCad } from '../cad/fixtures'
import { auditScenePlumbing } from '../ipc/audit'
import {
  countDetectedFurnishingFixtures,
  getFixtureSupplyPoint,
  inferCatalogOrFurnishingPlumbingRole,
  planPlumbingAutoPopulate,
} from '../ipc/autopopulate'
import { buildPlumbingBom } from '../ipc/pricing'
import { extractWallSegments } from '../ipc/routing'
import { buildPlumbingSchedule } from '../ipc/schedule'
import {
  PlumbingPipeRunNode,
  buildPlumbingPipeRunGeometry,
  plumbingPipeRunRenderDefinition,
} from '../nodes/pipe-run'

function makeFurnishedCraftsmanScene(): Record<string, Record<string, unknown>> {
  return {
    level_1: { id: 'level_1', type: 'level', name: 'Main Floor', elevation: 0 },
    w_n: { id: 'w_n', type: 'wall', parentId: 'level_1', start: [-5, -4], end: [5, -4], height: 2.74, thickness: 0.16 },
    w_s: { id: 'w_s', type: 'wall', parentId: 'level_1', start: [-5, 4], end: [5, 4], height: 2.74, thickness: 0.16 },
    w_w: { id: 'w_w', type: 'wall', parentId: 'level_1', start: [-5, -4], end: [-5, 4], height: 2.74, thickness: 0.16 },
    w_e: { id: 'w_e', type: 'wall', parentId: 'level_1', start: [5, -4], end: [5, 4], height: 2.74, thickness: 0.16 },
    w_wet: { id: 'w_wet', type: 'wall', parentId: 'level_1', start: [0, -4], end: [0, 4], height: 2.74, thickness: 0.16 },
    z_bath: {
      id: 'z_bath',
      type: 'zone',
      parentId: 'level_1',
      name: 'Main Bathroom',
      category: 'bathroom',
      polygon: [[-5, -4], [0, -4], [0, 0], [-5, 0]],
    },
    z_kitchen: {
      id: 'z_kitchen',
      type: 'zone',
      parentId: 'level_1',
      name: 'Kitchen',
      category: 'kitchen',
      polygon: [[0, -4], [5, -4], [5, 0], [0, 0]],
    },
    z_laundry: {
      id: 'z_laundry',
      type: 'zone',
      parentId: 'level_1',
      name: 'Laundry & Utility',
      category: 'laundry',
      polygon: [[0, 0], [5, 0], [5, 4], [0, 4]],
    },
    z_living: {
      id: 'z_living',
      type: 'zone',
      parentId: 'level_1',
      name: 'Living Room',
      category: 'living',
      polygon: [[-5, 0], [0, 0], [0, 4], [-5, 4]],
    },
    // Real-world Catalog SKUs in Bathroom
    sku_toilet: {
      id: 'sku_toilet',
      type: 'catalog:sku-item',
      parentId: 'level_1',
      name: 'Kohler Highline Classic 1.28 GPF Elongated Two-Piece Toilet',
      sku: 'KOH-K3999-EL',
      customTrade: 'fixtures',
      customRecipeId: 'fixture-toilet-two-piece',
      position: [-0.45, 0, -3.2],
      rotation: -Math.PI / 2,
    },
    sku_vanity_double: {
      id: 'sku_vanity_double',
      type: 'catalog:sku-item',
      parentId: 'level_1',
      name: 'Home Decorators Collection 60" Double-Basin Bath Vanity w/ Quartz Top & Faucet',
      sku: 'HDC-VAN-60D',
      customTrade: 'fixtures',
      customRecipeId: 'cabinet-vanity-sink',
      position: [-2.8, 0, -3.6],
      rotation: 0,
      dimensionsMm: [1524, 1014, 559],
    },
    sku_shower: {
      id: 'sku_shower',
      type: 'catalog:sku-item',
      parentId: 'level_1',
      name: 'Delta 60" x 36" Frameless Glass Walk-In Shower Enclosure',
      sku: 'DLT-SIMP-6036',
      customTrade: 'fixtures',
      customRecipeId: 'fixture-walkin-shower',
      position: [-4.1, 0, -1.2],
      rotation: Math.PI / 2,
    },
    // Non-plumbing lighting SKU containing "Vanity" must be strictly excluded!
    sku_vanity_light: {
      id: 'sku_vanity_light',
      type: 'catalog:sku-item',
      parentId: 'level_1',
      name: 'Hampton Bay 24" 3-Light Linden Brushed-Nickel Bath Vanity Bar w/ Frosted Glass Shades',
      sku: 'HB-VAN-3LT-24IN',
      customTrade: 'lighting',
      customRecipeId: 'lighting-vanity-sconce',
      position: [-2.8, 1.9, -3.85],
      rotation: 0,
    },
    // Real-world Catalog SKUs in Kitchen (sink stacked directly on sink-base cabinet -> deduped to 1!)
    sku_sink_base: {
      id: 'sku_sink_base',
      type: 'catalog:sku-item',
      parentId: 'level_1',
      name: 'Hampton Bay 36" Farmhouse / Undermount Shaker Sink Base Cabinet (SB36)',
      sku: 'HB-SB36-SHK',
      customTrade: 'fixtures',
      customRecipeId: 'cabinet-sink-base-farmhouse',
      position: [2.4, 0, -3.55],
      rotation: 0,
    },
    sku_kitchen_sink: {
      id: 'sku_kitchen_sink',
      type: 'catalog:sku-item',
      parentId: 'level_1',
      name: 'Kraus 33" x 21" Stainless Apron Kitchen Sink + High-Arc Faucet',
      sku: 'KRA-KHF200-33',
      customTrade: 'fixtures',
      customRecipeId: 'fixture-kitchen-sink',
      position: [2.4, 0.72, -3.55],
      rotation: 0,
    },
    sku_base_cabinet: {
      id: 'sku_base_cabinet',
      type: 'catalog:sku-item',
      parentId: 'level_1',
      name: 'Hampton Bay 30" Shaker Base Kitchen Cabinet w/ Quartz Top (B30)',
      sku: 'HB-B30-SHK',
      customTrade: 'fixtures',
      customRecipeId: 'cabinet-base-shaker',
      position: [1.2, 0, -3.55],
      rotation: 0,
    },
    sku_gas_range: {
      id: 'sku_gas_range',
      type: 'catalog:sku-item',
      parentId: 'level_1',
      name: 'GE Profile 30" Stainless Steel Slide-In Gas Range & Convection Oven',
      sku: 'GE-PGS930YPFS',
      customTrade: 'fixtures',
      customRecipeId: 'appliance-range-30in',
      position: [4.3, 0, -2.5],
      rotation: -Math.PI / 2,
    },
    sku_fridge: {
      id: 'sku_fridge',
      type: 'catalog:sku-item',
      parentId: 'level_1',
      name: 'GE 36" Stainless Steel French-Door Refrigerator',
      sku: 'GE-GWE23GYNFS',
      customTrade: 'fixtures',
      customRecipeId: 'appliance-french-fridge',
      position: [4.3, 0, -1.1],
      rotation: -Math.PI / 2,
    },
    // Real-world Laundry & Water Heater SKUs
    sku_washer: {
      id: 'sku_washer',
      type: 'catalog:sku-item',
      parentId: 'level_1',
      name: 'LG 27" 4.5 cu.ft. Ultra-Large Front-Load Washer',
      sku: 'LG-WM4000HBA',
      customTrade: 'fixtures',
      customRecipeId: 'appliance-washer-dryer',
      position: [1.5, 0, 3.4],
      rotation: Math.PI,
    },
    sku_dryer: {
      id: 'sku_dryer',
      type: 'catalog:sku-item',
      parentId: 'level_1',
      name: 'LG 27" 7.4 cu.ft. Front-Load Electric Dryer',
      sku: 'LG-DLEX4000B',
      customTrade: 'fixtures',
      customRecipeId: 'appliance-washer-dryer',
      position: [2.4, 0, 3.4],
      rotation: Math.PI,
    },
    sku_wh: {
      id: 'sku_wh',
      type: 'catalog:sku-item',
      parentId: 'level_1',
      name: 'A.O. Smith Signature 50-Gal Tall Gas Residential Storage Water Heater',
      sku: 'AOS-GCR50',
      customTrade: 'fixtures',
      customRecipeId: 'fixture-water-heater',
      position: [4.2, 0, 3.2],
      rotation: 0,
    },
    // Living room furniture (must be ignored by plumbing)
    furn_sofa: {
      id: 'furn_sofa',
      type: 'furnishings:item',
      parentId: 'level_1',
      name: '3-Seat Upholstered Sofa',
      itemKind: 'sofa-3seat',
      position: [-2.5, 0, 2.0],
      rotation: 0,
    },
    furn_tv: {
      id: 'furn_tv',
      type: 'furnishings:electronics',
      parentId: 'level_1',
      name: 'Wall-Mounted 65" 4K OLED TV',
      itemKind: 'tv-oled-wall',
      position: [-2.5, 1.3, 3.8],
      rotation: Math.PI,
    },
  }
}

describe('Furnishings & Real-World Catalog SKU Plumbing Interop', () => {
  test('classifies real-world catalog plumbing fixtures, appliances, and strict negative guards accurately', () => {
    const scene = makeFurnishedCraftsmanScene()
    expect(inferCatalogOrFurnishingPlumbingRole(scene.sku_toilet as never)).toMatchObject({
      role: 'fixture',
      fixtureKind: 'water-closet',
      basins: 1,
      sku: 'KOH-K3999-EL',
    })
    expect(inferCatalogOrFurnishingPlumbingRole(scene.sku_vanity_double as never)).toMatchObject({
      role: 'fixture',
      fixtureKind: 'lavatory',
      basins: 2,
      sku: 'HDC-VAN-60D',
    })
    expect(inferCatalogOrFurnishingPlumbingRole(scene.sku_kitchen_sink as never)).toMatchObject({
      role: 'fixture',
      fixtureKind: 'kitchen-sink',
      priority: 2,
    })
    expect(inferCatalogOrFurnishingPlumbingRole(scene.sku_sink_base as never)).toMatchObject({
      role: 'fixture',
      fixtureKind: 'kitchen-sink',
      priority: 1,
    })
    expect(inferCatalogOrFurnishingPlumbingRole(scene.sku_gas_range as never)).toMatchObject({
      role: 'gas-appliance',
      btuh: 65000,
    })
    expect(inferCatalogOrFurnishingPlumbingRole(scene.sku_fridge as never)).toMatchObject({
      role: 'ice-maker',
      wsfuCold: 0.5,
    })
    expect(inferCatalogOrFurnishingPlumbingRole(scene.sku_washer as never)).toMatchObject({
      role: 'fixture',
      fixtureKind: 'clothes-washer',
    })
    expect(inferCatalogOrFurnishingPlumbingRole(scene.sku_dryer as never)).toMatchObject({
      role: 'dryer',
      isGas: false,
    })
    expect(inferCatalogOrFurnishingPlumbingRole(scene.sku_wh as never)).toMatchObject({
      role: 'water-heater',
      equipmentKind: 'water-heater-tank-gas',
      capacityGal: 50,
    })
    // Strict negative exclusions
    expect(inferCatalogOrFurnishingPlumbingRole(scene.sku_vanity_light as never)).toBeNull()
    expect(inferCatalogOrFurnishingPlumbingRole(scene.sku_base_cabinet as never)).toBeNull()
    expect(inferCatalogOrFurnishingPlumbingRole(scene.furn_sofa as never)).toBeNull()
    expect(inferCatalogOrFurnishingPlumbingRole(scene.furn_tv as never)).toBeNull()
  })

  test('auto-populates real-world toilets, double vanities, deduped kitchen sinks, gas range, fridge ice-maker, dryer vent, and water heater with 0 IPC errors', () => {
    const scene = makeFurnishedCraftsmanScene()
    const op = plumbingAgentOperations.plumbing_autopopulate(
      scene as never,
      { levelId: 'level_1', foundationType: 'slab', dwvMaterial: 'abs-dwv', supplyMaterial: 'pex-a' },
      { activeLevelId: 'level_1' },
    )

    expect(op.result.audit.errorCount).toBe(0)
    expect(op.result.audit.warningCount).toBe(0)

    const createdNodes = (op.changes?.create ?? []).map((c) => c.node as unknown as Record<string, unknown>)
    const fixtures = createdNodes.filter((n) => n.type === 'plumbing:fixture')
    const equipment = createdNodes.filter((n) => n.type === 'plumbing:equipment')
    const pipes = createdNodes.filter((n) => n.type === 'plumbing:pipe-run')

    // 1. Toilet gets COLD ONLY + 3" DWV drain + 2" re-vent (ZERO hot water!) and roughInOnly=true
    const toilet = fixtures.find((f) => f.furnishingSourceId === 'sku_toilet')!
    expect(toilet).toBeDefined()
    expect(toilet.fixtureKind).toBe('water-closet')
    expect(toilet.catalogSku).toBe('KOH-K3999-EL')
    expect(toilet.roughInOnly).toBe(true)
    const toiletCold = pipes.filter((p) => p.targetNodeId === toilet.id && p.system === 'cold-water')
    const toiletHot = pipes.filter((p) => p.targetNodeId === toilet.id && p.system === 'hot-water')
    const toiletDrain = pipes.filter((p) => p.sourceNodeId === toilet.id && p.system === 'dwv-drain')
    const toiletVent = pipes.filter((p) => p.sourceNodeId === toilet.id && p.system === 'dwv-vent')
    expect(toiletCold.length).toBe(1)
    expect(toiletHot.length).toBe(0)
    expect(toiletDrain.length).toBe(1)
    expect(toiletDrain[0]!.nominalSize).toBe('3"')
    expect(toiletVent.length).toBe(1)

    // 2. Double-basin vanity spawns 2 coordinated lavatories, EACH with Cold + Hot + DWV + Re-vent
    const doubleVanityBasins = fixtures.filter((f) => f.furnishingSourceId === 'sku_vanity_double')
    expect(doubleVanityBasins.length).toBe(2)
    expect(Math.abs((doubleVanityBasins[0]!.position as number[])[0]! - (doubleVanityBasins[1]!.position as number[])[0]!)).toBeGreaterThan(0.5)
    for (const basin of doubleVanityBasins) {
      expect(basin.roughInOnly).toBe(true)
      expect(pipes.some((p) => p.targetNodeId === basin.id && p.system === 'cold-water')).toBe(true)
      expect(pipes.some((p) => p.targetNodeId === basin.id && p.system === 'hot-water')).toBe(true)
      expect(pipes.some((p) => p.sourceNodeId === basin.id && p.system === 'dwv-drain')).toBe(true)
      expect(pipes.some((p) => p.sourceNodeId === basin.id && p.system === 'dwv-vent')).toBe(true)
    }

    // 3. Shower suppresses duplicate tub-shower-combo in Main Bathroom
    const bathTubCombos = fixtures.filter((f) => f.roomName === 'Main Bathroom' && f.fixtureKind === 'tub-shower-combo')
    expect(bathTubCombos.length).toBe(0)
    expect(fixtures.some((f) => f.furnishingSourceId === 'sku_shower' && f.fixtureKind === 'shower')).toBe(true)

    // 4. Stacked Kitchen Sink + Sink Base Cabinet dedups cleanly to ONE kitchen-sink linked to KRA-KHF200-33
    const kitchenSinks = fixtures.filter((f) => f.fixtureKind === 'kitchen-sink')
    expect(kitchenSinks.length).toBe(1)
    expect(kitchenSinks[0]!.furnishingSourceId).toBe('sku_kitchen_sink')
    expect(kitchenSinks[0]!.catalogSku).toBe('KRA-KHF200-33')

    // 5. Gas Range gets automatic IFGC fuel-gas line (65 kBTU/hr, drip leg & shutoff)
    const rangeGas = pipes.find((p) => p.system === 'fuel-gas' && p.targetNodeId === 'sku_gas_range')
    expect(rangeGas).toBeDefined()
    expect(rangeGas!.gasBtuh).toBe(65000)
    expect(rangeGas!.hasSedimentTrap).toBe(true)
    expect(rangeGas!.hasShutoffWithin6Ft).toBe(true)

    // 6. French-Door Refrigerator gets 1/2" Cold-Water Ice-Maker line (NO hot, NO drain)
    const fridgeCold = pipes.filter((p) => p.targetNodeId === 'sku_fridge' && p.system === 'cold-water')
    const fridgeHot = pipes.filter((p) => p.targetNodeId === 'sku_fridge' && p.system === 'hot-water')
    expect(fridgeCold.length).toBe(1)
    expect(fridgeCold[0]!.nominalSize).toBe('1/2"')
    expect(fridgeHot.length).toBe(0)

    // 7. Electric Dryer does NOT receive water lines; anchors 4" Rigid Aluminum Dryer Vent directly!
    expect(fixtures.some((f) => f.furnishingSourceId === 'sku_dryer')).toBe(false)
    const dryerVent = pipes.find((p) => p.system === 'dryer-vent')
    expect(dryerVent).toBeDefined()
    expect(dryerVent!.sourceNodeId).toBe('sku_dryer')
    expect(dryerVent!.nominalSize).toBe('4"')

    // 8. Real-world Water Heater SKU anchors mechanical core & uses roughInOnly=true
    const wh = equipment.find((e) => e.equipmentKind === 'water-heater-tank-gas')
    expect(wh).toBeDefined()
    expect(wh!.furnishingSourceId).toBe('sku_wh')
    expect(wh!.catalogSku).toBe('AOS-GCR50')
    expect(wh!.roughInOnly).toBe(true)

    // 9. BOM separates linked-SKU rough-ins so porcelain/trim isn't double-billed
    const simulated: Record<string, Record<string, unknown>> = { ...scene }
    for (const c of op.changes?.create ?? []) {
      simulated[(c.node as { id: string }).id] = c.node as unknown as Record<string, unknown>
    }
    const schedule = buildPlumbingSchedule(simulated as never)
    expect(schedule.fixtures.some((f) => f.catalogSku === 'KOH-K3999-EL')).toBe(true)
    expect(schedule.loads.totalGasBtuh).toBe(105000) // 40 kBTU/h gas WH + 65 kBTU/h gas range
    expect(countDetectedFurnishingFixtures(simulated as never, 'level_1').unlinked).toBe(0)
    const bom = buildPlumbingBom(simulated as never, { schedule })
    expect(bom.lines.some((l) => l.item.includes('rough-in stub-out, SKU linked'))).toBe(true)
  })

  test('rotation-aware supply points align side-by-side on N/S/E/W walls and roughInOnly CAD avoids Z-fighting', () => {
    const northSink = { fixtureKind: 'lavatory' as const, position: [2, 0.53, 0] as [number, number, number], rotation: 0 }
    const eastSink = { fixtureKind: 'lavatory' as const, position: [2, 0.53, 0] as [number, number, number], rotation: Math.PI / 2 }

    const nCold = getFixtureSupplyPoint(northSink, 'cold')
    const nHot = getFixtureSupplyPoint(northSink, 'hot')
    expect(nCold[0]).toBeGreaterThan(nHot[0])
    expect(nCold[2]).toBeCloseTo(nHot[2], 2)

    // Rotated 90 deg -> Cold & Hot separate along Z axis instead of X axis!
    const eCold = getFixtureSupplyPoint(eastSink, 'cold')
    const eHot = getFixtureSupplyPoint(eastSink, 'hot')
    expect(Math.abs(eCold[2] - eHot[2])).toBeGreaterThan(0.1)
    expect(eCold[0]).toBeCloseTo(eHot[0], 2)

    // Compact rough-in CAD for toilet & water heater builds valid non-empty geometry smaller than full porcelain/tank
    const fullWcBox = new Box3().setFromObject(buildFixtureCad({ fixtureKind: 'water-closet', roughInOnly: false }))
    const roughWcBox = new Box3().setFromObject(buildFixtureCad({ fixtureKind: 'water-closet', roughInOnly: true }))
    expect(roughWcBox.isEmpty()).toBe(false)
    expect(roughWcBox.max.y).toBeLessThan(fullWcBox.max.y)

    const roughWhBox = new Box3().setFromObject(
      buildEquipmentCad({ equipmentKind: 'water-heater-tank-gas', capacityGal: 50, roughInOnly: true }),
    )
    expect(roughWhBox.isEmpty()).toBe(false)
  })

  test('streamlined live placement autoConnect routes exact water/DWV/vent lines in 1 step and syncOnly connects newly dropped SKUs', () => {
    // 1. Start with a simple auto-populated house
    const baseScene: Record<string, Record<string, unknown>> = {
      level_1: { id: 'level_1', type: 'level', name: 'Main Floor', elevation: 0 },
      w_n: { id: 'w_n', type: 'wall', parentId: 'level_1', start: [-4, -3], end: [4, -3], height: 2.74, thickness: 0.16 },
      w_s: { id: 'w_s', type: 'wall', parentId: 'level_1', start: [-4, 3], end: [4, 3], height: 2.74, thickness: 0.16 },
      w_w: { id: 'w_w', type: 'wall', parentId: 'level_1', start: [-4, -3], end: [-4, 3], height: 2.74, thickness: 0.16 },
      w_e: { id: 'w_e', type: 'wall', parentId: 'level_1', start: [4, -3], end: [4, 3], height: 2.74, thickness: 0.16 },
      z_bath: {
        id: 'z_bath',
        type: 'zone',
        parentId: 'level_1',
        name: 'Bathroom',
        category: 'bathroom',
        polygon: [[-4, -3], [0, -3], [0, 3], [-4, 3]],
      },
    }
    const init = plumbingAgentOperations.plumbing_autopopulate(
      baseScene as never,
      { levelId: 'level_1', foundationType: 'crawlspace' },
      { activeLevelId: 'level_1' },
    )
    const liveScene: Record<string, Record<string, unknown>> = { ...baseScene }
    for (const c of init.changes?.create ?? []) {
      liveScene[(c.node as { id: string }).id] = c.node as unknown as Record<string, unknown>
    }

    // 2. User places a new Toilet manually with autoConnect: true -> gets Cold + 3" DWV + 2" Vent (NO Hot!)
    const placedToilet = plumbingAgentOperations.plumbing_place_fixture(
      liveScene as never,
      { levelId: 'level_1', fixtureKind: 'water-closet', position: [2.2, 0.15, -2.2], autoConnect: true },
      { activeLevelId: 'level_1' },
    )
    expect(placedToilet.result.connectedSystems).toEqual(['cold-water', 'dwv-drain', 'dwv-vent'])
    expect(placedToilet.result.connectedPipeRunCount).toBe(3)
    for (const c of placedToilet.changes?.create ?? []) {
      liveScene[(c.node as { id: string }).id] = c.node as unknown as Record<string, unknown>
    }

    // 3. User places a new Lavatory Sink manually with autoConnect: true -> gets Cold + Hot + DWV + Vent (4 pipes!)
    const placedSink = plumbingAgentOperations.plumbing_place_fixture(
      liveScene as never,
      { levelId: 'level_1', fixtureKind: 'lavatory', position: [2.2, 0.53, 1.5], autoConnect: true },
      { activeLevelId: 'level_1' },
    )
    expect(placedSink.result.connectedSystems).toEqual(['cold-water', 'hot-water', 'dwv-drain', 'dwv-vent'])
    expect(placedSink.result.connectedPipeRunCount).toBe(4)
    for (const c of placedSink.changes?.create ?? []) {
      liveScene[(c.node as { id: string }).id] = c.node as unknown as Record<string, unknown>
    }

    // 4. User drops a new real-world Catalog SKU Toilet & Vanity later and runs syncOnly: true!
    liveScene.late_sku_toilet = {
      id: 'late_sku_toilet',
      type: 'catalog:sku-item',
      parentId: 'level_1',
      name: 'TOTO Drake Elongated Toilet',
      sku: 'TOTO-DRAKE-EL',
      customTrade: 'fixtures',
      customRecipeId: 'fixture-toilet-two-piece',
      position: [3.2, 0, 2.2],
      rotation: Math.PI,
    }
    liveScene.late_sku_vanity = {
      id: 'late_sku_vanity',
      type: 'catalog:sku-item',
      parentId: 'level_1',
      name: 'Glacier Bay 36" Single-Basin Bath Vanity w/ Quartz Top & Faucet',
      sku: 'GB-VAN-36S',
      customTrade: 'fixtures',
      customRecipeId: 'cabinet-vanity-sink',
      position: [1.0, 0, 2.5],
      rotation: Math.PI,
    }
    const beforeSync = countDetectedFurnishingFixtures(liveScene as never, 'level_1')
    expect(beforeSync.total).toBe(2)
    expect(beforeSync.unlinked).toBe(2)

    const synced = plumbingAgentOperations.plumbing_autopopulate(
      liveScene as never,
      { levelId: 'level_1', syncOnly: true },
      { activeLevelId: 'level_1' },
    )
    expect(synced.changes?.delete).toBeUndefined()
    expect(synced.result.fixtureCount).toBe(2)
    expect(synced.result.pipeRunCount).toBe(7) // 3 for toilet + 4 for vanity
    expect(synced.result.audit.errorCount).toBe(0)

    for (const c of synced.changes?.create ?? []) {
      liveScene[(c.node as { id: string }).id] = c.node as unknown as Record<string, unknown>
    }
    const afterSync = countDetectedFurnishingFixtures(liveScene as never, 'level_1')
    expect(afterSync.unlinked).toBe(0)

    // Full scene passes IPC audit cleanly
    const finalAudit = auditScenePlumbing(liveScene as never)
    expect(finalAudit.errorCount).toBe(0)
  })

  test('handles dishwasher hot-only, hose-bibb cold-only, standalone sink-base cabinet, gas dryer, and late refrigerator ice-maker sync', () => {
    const scene: Record<string, Record<string, unknown>> = {
      level_1: { id: 'level_1', type: 'level', name: 'Main Floor', elevation: 0 },
      w_n: { id: 'w_n', type: 'wall', parentId: 'level_1', start: [-4, -3], end: [4, -3], height: 2.74, thickness: 0.16 },
      w_s: { id: 'w_s', type: 'wall', parentId: 'level_1', start: [-4, 3], end: [4, 3], height: 2.74, thickness: 0.16 },
      w_w: { id: 'w_w', type: 'wall', parentId: 'level_1', start: [-4, -3], end: [-4, 3], height: 2.74, thickness: 0.16 },
      w_e: { id: 'w_e', type: 'wall', parentId: 'level_1', start: [4, -3], end: [4, 3], height: 2.74, thickness: 0.16 },
      z_kitchen: {
        id: 'z_kitchen',
        type: 'zone',
        parentId: 'level_1',
        name: 'Kitchen',
        category: 'kitchen',
        polygon: [[-4, -3], [4, -3], [4, 3], [-4, 3]],
      },
      // Standalone sink-base cabinet without separate apron sink SKU still produces kitchen-sink rough-in
      sku_sb: {
        id: 'sku_sb',
        type: 'catalog:sku-item',
        parentId: 'level_1',
        name: 'American Woodmark 36" Reading Shaker Sink Base w/ Tilt-Out Trays (SB36)',
        sku: 'AW-SB36-RDG',
        customTrade: 'fixtures',
        customRecipeId: 'cabinet-sink-base-farmhouse',
        position: [0, 0, -2.6],
        rotation: 0,
      },
      // Gas Dryer receives 4" rigid dryer vent AND 22 kBTU/hr fuel-gas line (no water lines!)
      sku_gas_dryer: {
        id: 'sku_gas_dryer',
        type: 'catalog:sku-item',
        parentId: 'level_1',
        name: 'LG 27" Front-Load Gas Dryer',
        sku: 'LG-DLGX4001B',
        customTrade: 'fixtures',
        customRecipeId: 'appliance-washer-dryer',
        position: [-3.2, 0, 2.2],
        rotation: Math.PI,
      },
    }

    const plan = planPlumbingAutoPopulate(scene as never, { levelId: 'level_1', foundationType: 'crawlspace' })
    expect(plan.fixtures.some((f) => f.fixtureKind === 'kitchen-sink' && f.furnishingSourceId === 'sku_sb')).toBe(true)
    expect(plan.fixtures.some((f) => f.furnishingSourceId === 'sku_gas_dryer')).toBe(false)
    expect(plan.pipeRuns.some((p) => p.system === 'dryer-vent' && p.sourceNodeId === 'sku_gas_dryer')).toBe(true)
    expect(plan.pipeRuns.some((p) => p.system === 'fuel-gas' && p.targetNodeId === 'sku_gas_dryer' && p.gasBtuh === 22000)).toBe(true)

    const op = plumbingAgentOperations.plumbing_autopopulate(
      scene as never,
      { levelId: 'level_1', foundationType: 'crawlspace' },
      { activeLevelId: 'level_1' },
    )
    const live: Record<string, Record<string, unknown>> = { ...scene }
    for (const c of op.changes?.create ?? []) {
      live[(c.node as { id: string }).id] = c.node as unknown as Record<string, unknown>
    }

    // Dishwasher autoConnect -> HOT ONLY + DWV + vent (no cold!)
    const dw = plumbingAgentOperations.plumbing_place_fixture(
      live as never,
      { levelId: 'level_1', fixtureKind: 'dishwasher', position: [1.5, 0.4, -2.5], autoConnect: true },
      { activeLevelId: 'level_1' },
    )
    expect(dw.result.connectedSystems).toEqual(['hot-water', 'dwv-drain', 'dwv-vent'])

    // Hose Bibb autoConnect -> COLD ONLY (no hot, no drain!)
    const bibb = plumbingAgentOperations.plumbing_place_fixture(
      live as never,
      { levelId: 'level_1', fixtureKind: 'hose-bibb', position: [4.05, 0.46, 0.5], rotation: Math.PI / 2, autoConnect: true },
      { activeLevelId: 'level_1' },
    )
    expect(bibb.result.connectedSystems).toEqual(['cold-water'])

    // Late-dropped French-Door Refrigerator synced incrementally -> 1/2" Cold Ice-Maker Line
    live.late_fridge = {
      id: 'late_fridge',
      type: 'catalog:sku-item',
      parentId: 'level_1',
      name: 'GE 36" Stainless Steel French-Door Refrigerator',
      sku: 'GE-GWE23GYNFS',
      customTrade: 'fixtures',
      customRecipeId: 'appliance-french-fridge',
      position: [3.2, 0, -2.4],
      rotation: 0,
    }
    const syncFridge = plumbingAgentOperations.plumbing_autopopulate(
      live as never,
      { levelId: 'level_1', syncOnly: true },
      { activeLevelId: 'level_1' },
    )
    const createdPipes = (syncFridge.changes?.create ?? []).map((c) => c.node as unknown as Record<string, unknown>)
    expect(createdPipes.some((p) => p.system === 'cold-water' && p.targetNodeId === 'late_fridge')).toBe(true)
    expect(createdPipes.some((p) => p.system === 'hot-water' && p.targetNodeId === 'late_fridge')).toBe(false)
    expect(syncFridge.result.audit.errorCount).toBe(0)
  })

  test('conceals vertical risers and horizontal supply/vent chases inside wall cavities on slab-on-grade scenes', () => {
    const scene = makeFurnishedCraftsmanScene()
    // Standard raised-heel roof above 2.74 m walls (e.g., 12" energy heel / trusses at y = 3.15 m)
    scene.roof_main = {
      id: 'roof_main',
      type: 'roof-segment',
      parentId: 'level_1',
      position: [0, 3.15, 0],
      width: 11,
      depth: 9,
      roofHeight: 1.5,
      roofType: 'gable',
    }
    const plan = planPlumbingAutoPopulate(scene as never, {
      levelId: 'level_1',
      codeEdition: 'IPC-2021',
      occupancy: 'residential',
      supplyTopology: 'manifold',
      foundationType: 'slab',
      supplyMaterial: 'pex-a',
      dwvMaterial: 'abs-dwv',
      waterHeaterKind: 'water-heater-tank-gas',
      includeFuelGas: true,
      includeDryerVent: true,
      includeHotRecirc: true,
    })

    const walls = extractWallSegments(scene as never, 'level_1')
    const distToNearestWall = (x: number, z: number): number => {
      let best = Infinity
      for (const w of walls) {
        const dx = w.end[0] - w.start[0]
        const dz = w.end[1] - w.start[1]
        const len2 = dx * dx + dz * dz || 1
        const t = Math.max(0, Math.min(1, ((x - w.start[0]) * dx + (z - w.start[1]) * dz) / len2))
        const px = w.start[0] + t * dx
        const pz = w.start[1] + t * dz
        const d = Math.hypot(x - px, z - pz)
        if (d < best) best = d
      }
      return best
    }

    // Every dry re-vent and overhead supply/gas vertical riser (> 0.30 m tall) must stay inside its backing wall cavity
    let verticalWallRisers = 0
    for (const run of plan.pipeRuns) {
      if (run.system !== 'dwv-vent' && run.system !== 'cold-water' && run.system !== 'hot-water' && run.system !== 'fuel-gas') {
        continue
      }
      if (/Header/.test(run.name)) continue
      for (let i = 1; i < run.path.length; i++) {
        const a = run.path[i - 1]!
        const b = run.path[i]!
        const horiz = Math.hypot(b[0] - a[0], b[2] - a[2])
        const vert = Math.abs(b[1] - a[1])
        if (horiz < 0.05 && vert > 0.35 && Math.max(a[1], b[1]) > 0.1) {
          verticalWallRisers += 1
          const d = distToNearestWall((a[0] + b[0]) / 2, (a[2] + b[2]) / 2)
          expect(d).toBeLessThanOrEqual(0.16)
        }
        // Horizontal overhead runs (> 0.9 m) stay concealed inside wall height (< 2.74 m) and along wall centerlines
        if (horiz > 0.9 && Math.min(a[1], b[1]) >= 2.0) {
          expect(Math.max(a[1], b[1])).toBeLessThan(2.74)
          const dMid = distToNearestWall((a[0] + b[0]) / 2, (a[2] + b[2]) / 2)
          expect(dMid).toBeLessThanOrEqual(0.16)
        }
      }
    }
    expect(verticalWallRisers).toBeGreaterThanOrEqual(10)

    // Still passes IPC / IFGC / IRC audit with 0 errors
    const merged: Record<string, Record<string, unknown>> = { ...scene }
    for (const eq of plan.equipment) merged[eq.id] = { ...eq, type: 'plumbing:equipment', parentId: 'level_1' }
    for (const man of plan.manifolds) merged[man.id] = { ...man, type: 'plumbing:manifold', parentId: 'level_1' }
    for (const fix of plan.fixtures) merged[fix.id] = { ...fix, type: 'plumbing:fixture', parentId: 'level_1' }
    for (const run of plan.pipeRuns) merged[run.id] = { ...run, type: 'plumbing:pipe-run', parentId: 'level_1' }
    const audit = auditScenePlumbing(merged as never, { codeEdition: 'IPC-2021' })
    expect(audit.errorCount).toBe(0)
  })

  test('xraySubSlab renders below-grade DWV drains through opaque ground plane while leaving above-grade vents depth-tested', () => {
    const baseDrain = PlumbingPipeRunNode.parse({
      ...plumbingPipeRunRenderDefinition.defaults(),
      id: 'plumbpipe_subslab_test',
      name: '3" Main Building Drain',
      system: 'dwv-drain',
      material: 'abs-dwv',
      nominalSize: '3"',
      path: [
        [0, -0.35, 0],
        [4, -0.45, 0],
      ],
      xraySubSlab: false,
    })
    const xrayDrain = PlumbingPipeRunNode.parse({
      ...baseDrain,
      xraySubSlab: true,
    })

    // geometryKey must invalidate cached Three.js meshes when xraySubSlab toggles
    const keyOff = plumbingPipeRunRenderDefinition.geometryKey!(baseDrain)
    const keyOn = plumbingPipeRunRenderDefinition.geometryKey!(xrayDrain)
    expect(keyOff).not.toBe(keyOn)

    const groupOff = buildPlumbingPipeRunGeometry(baseDrain, {} as never)
    const groupOn = buildPlumbingPipeRunGeometry(xrayDrain, {} as never)

    let offDepthTests = 0
    groupOff.traverse((obj) => {
      if (obj instanceof Mesh && obj.material instanceof MeshStandardMaterial) {
        expect(obj.material.depthTest).toBe(true)
        expect(obj.renderOrder).toBe(0)
        offDepthTests += 1
      }
    })
    expect(offDepthTests).toBeGreaterThan(0)

    let onXrayMeshes = 0
    groupOn.traverse((obj) => {
      if (obj instanceof Mesh && obj.material instanceof MeshStandardMaterial) {
        expect(obj.material.depthTest).toBe(false)
        expect(obj.material.depthWrite).toBe(false)
        expect(obj.material.transparent).toBe(true)
        expect(obj.renderOrder).toBe(30)
        expect(obj.material.emissiveIntensity).toBeGreaterThan(0)
        onXrayMeshes += 1
      }
    })
    expect(onXrayMeshes).toBeGreaterThan(0)

    // Above-grade / dwv-vent runs must remain normally depth-tested even if xraySubSlab is set
    const ventNode = PlumbingPipeRunNode.parse({
      ...plumbingPipeRunRenderDefinition.defaults(),
      id: 'plumbpipe_vent_test',
      system: 'dwv-vent',
      material: 'abs-dwv',
      nominalSize: '3"',
      path: [
        [0, -0.35, 0],
        [0, 3.2, 0],
      ],
      xraySubSlab: true,
    })
    const ventGroup = buildPlumbingPipeRunGeometry(ventNode, {} as never)
    ventGroup.traverse((obj) => {
      if (obj instanceof Mesh && obj.material instanceof MeshStandardMaterial) {
        expect(obj.material.depthTest).toBe(true)
        expect(obj.renderOrder).toBe(0)
      }
    })
  })
})
