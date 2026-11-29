import { describe, expect, it } from 'bun:test'
import { Box3, Mesh } from 'three'
import { plumbingAgentOperations } from '../agent-operations'
import { plumbingAgentTools } from '../agent-tools'
import { buildPipeRunCad } from '../cad/fittings'
import { buildWiredManifoldCutawayCad } from '../cad/manifold-interior'
import { auditScenePlumbing } from '../ipc/audit'
import { planPlumbingAutoPopulate } from '../ipc/autopopulate'
import {
  type SceneNodeLike,
  computePipeFramingPenetrations,
  extractBonesPlumbingContext,
  getEquipmentElectricalDemand,
} from '../ipc/framing-interop'
import { buildPlumbingBom, formatPlumbingBomCsv } from '../ipc/pricing'
import {
  extractWallSegments,
  measureDrainPathSlope,
  routePressurizedPipeRun,
  routeVentRun,
} from '../ipc/routing'
import { buildPlumbingSchedule, formatPlumbingScheduleCsv } from '../ipc/schedule'
import { sizeWaterHeater } from '../ipc/sizing'
import { csvEscape } from '../ipc/tables'
import { PlumbingFixtureNode, getPlumbingFixturePorts } from '../nodes/fixture'
import { PlumbingManifoldNode, getPlumbingManifoldPorts } from '../nodes/manifold'
import {
  PlumbingPipeRunNode,
  getPlumbingPipeRunPorts,
  plumbingPipeRunRenderDefinition,
} from '../nodes/pipe-run'
import { usePlumbingUi } from '../ui/store'

function makeBaseHouse(): Record<string, SceneNodeLike> {
  return {
    level_1: { id: 'level_1', type: 'level', name: 'Ground Floor', elevation: 0, height: 2.74 },
    wall_s: { id: 'wall_s', type: 'wall', parentId: 'level_1', start: [0, 0], end: [10, 0], height: 2.74, thickness: 0.15 },
    wall_e: { id: 'wall_e', type: 'wall', parentId: 'level_1', start: [10, 0], end: [10, 8], height: 2.74, thickness: 0.15 },
    wall_n: { id: 'wall_n', type: 'wall', parentId: 'level_1', start: [10, 8], end: [0, 8], height: 2.74, thickness: 0.15 },
    wall_w: { id: 'wall_w', type: 'wall', parentId: 'level_1', start: [0, 8], end: [0, 0], height: 2.74, thickness: 0.15 },
    wall_mid: { id: 'wall_mid', type: 'wall', parentId: 'level_1', start: [5, 0], end: [5, 8], height: 2.74, thickness: 0.15 },
    zone_bath: {
      id: 'zone_bath',
      type: 'zone',
      parentId: 'level_1',
      name: 'Main Bathroom',
      polygon: [
        [0, 0],
        [5, 0],
        [5, 4],
        [0, 4],
      ],
    },
    zone_kit: {
      id: 'zone_kit',
      type: 'zone',
      parentId: 'level_1',
      name: 'Kitchen',
      polygon: [
        [5, 0],
        [10, 0],
        [10, 4],
        [5, 4],
      ],
    },
    zone_util: {
      id: 'zone_util',
      type: 'zone',
      parentId: 'level_1',
      name: 'Utility Room',
      polygon: [
        [0, 4],
        [5, 4],
        [5, 8],
        [0, 8],
      ],
    },
  }
}

describe('Round 3 Gemini 4 Carbon Audit Regression Suite (BUG-P3-01..16, OPT-P3-01..08, CON-P3-01..06)', () => {
  it('BUG-P3-01: autopopulate emits Cold Header feeding PEX manifold and routes Hot Header from hot nipple (-0.1)', () => {
    const plan = planPlumbingAutoPopulate(makeBaseHouse(), {
      levelId: 'level_1',
      supplyTopology: 'manifold',
    })
    const wh = plan.equipment.find((e) => e.equipmentKind.startsWith('water-heater-'))
    const manifold = plan.manifolds.find((m) => m.manifoldKind !== 'gas-csst')
    expect(wh).toBeDefined()
    expect(manifold).toBeDefined()

    const coldHeader = plan.pipeRuns.find(
      (r) => r.system === 'cold-water' && r.targetNodeId === manifold!.id,
    )
    const hotHeader = plan.pipeRuns.find(
      (r) => r.system === 'hot-water' && r.sourceNodeId === wh!.id && r.targetNodeId === manifold!.id,
    )
    expect(coldHeader).toBeDefined()
    expect(hotHeader).toBeDefined()
    // Hot header starts on left (hot) nipple wh.position[0] - 0.1
    expect(hotHeader!.path[0]![0]).toBeCloseTo(wh!.position[0] - 0.1, 2)
  })

  it('BUG-P3-02 & OPT-P3-01: multi-story building drain aggregates upper-story WCs & inherits upper main vent stack', () => {
    const nodes: Record<string, SceneNodeLike> = {
      level_1: { id: 'level_1', type: 'level', elevation: 0, height: 2.74 },
      level_2: { id: 'level_2', type: 'level', elevation: 2.74, height: 2.74 },
      w1: { id: 'w1', type: 'wall', parentId: 'level_1', start: [0, 0], end: [6, 0], height: 2.74, thickness: 0.15 },
      w2: { id: 'w2', type: 'wall', parentId: 'level_2', start: [0, 0], end: [6, 0], height: 2.74, thickness: 0.15 },
      wc1: { id: 'wc1', type: 'plumbing:fixture', parentId: 'level_1', fixtureKind: 'water-closet', dfu: 3, position: [1, 0, 1] },
      wc2: { id: 'wc2', type: 'plumbing:fixture', parentId: 'level_1', fixtureKind: 'water-closet', dfu: 3, position: [2, 0, 1] },
      wc3: { id: 'wc3', type: 'plumbing:fixture', parentId: 'level_2', fixtureKind: 'water-closet', dfu: 3, position: [1, 0, 1] },
      wc4: { id: 'wc4', type: 'plumbing:fixture', parentId: 'level_2', fixtureKind: 'water-closet', dfu: 3, position: [2, 0, 1] },
      main_drain: {
        id: 'main_drain',
        type: 'plumbing:pipe-run',
        parentId: 'level_1',
        name: 'Main Building Drain',
        system: 'dwv-drain',
        material: 'pvc-dwv',
        nominalSize: '3"',
        dfuLoad: 12,
        path: [
          [1, -0.3, 1],
          [5, -0.4, 1],
        ],
      },
      main_vent_l2: {
        id: 'main_vent_l2',
        type: 'plumbing:pipe-run',
        parentId: 'level_2',
        name: '3" Main Vent Stack',
        system: 'dwv-vent',
        material: 'pvc-dwv',
        nominalSize: '3"',
        isMainVentStack: true,
        path: [
          [1, 0, 1],
          [1, 3.2, 1],
        ],
      },
    }
    const audit = auditScenePlumbing(nodes)
    // 4 WCs across L1 + L2 require a 4" main building drain (IPC Table 710.1(1))
    expect(
      audit.findings.some((f) => f.nodeIds.includes('main_drain') && f.title.toLowerCase().includes('undersized')),
    ).toBe(true)
    // Main vent stack on L2 satisfies L1 (no missing-main-vent warning)
    expect(audit.findings.some((f) => f.id.startsWith('missing-main-vent'))).toBe(false)
  })

  it('BUG-P3-03 & BUG-P3-04: flags DWV pipe on domestic water, uses flush-tank on commercial hot water, enforces 4" dryer vent & IFGC gas rules', () => {
    const nodes: Record<string, SceneNodeLike> = {
      level_1: { id: 'level_1', type: 'level', elevation: 0, height: 2.74 },
      bad_potable: {
        id: 'bad_potable',
        type: 'plumbing:pipe-run',
        parentId: 'level_1',
        name: 'Bad PVC Supply',
        system: 'cold-water',
        material: 'pvc-dwv',
        nominalSize: '3/4"',
        wsfuLoad: 5,
        path: [
          [0, 1, 0],
          [3, 1, 0],
        ],
      },
      comm_hot: {
        id: 'comm_hot',
        type: 'plumbing:pipe-run',
        parentId: 'level_1',
        name: 'Commercial Hot Line',
        system: 'hot-water',
        material: 'pex-a',
        nominalSize: '1"',
        wsfuLoad: 12,
        path: [
          [0, 1.2, 0],
          [3, 1.2, 0],
        ],
      },
      small_dryer: {
        id: 'small_dryer',
        type: 'plumbing:pipe-run',
        parentId: 'level_1',
        name: '3" Dryer Duct',
        system: 'dryer-vent',
        material: 'rigid-aluminum',
        nominalSize: '3"',
        path: [
          [0, 0.5, 0],
          [2, 0.5, 0],
        ],
      },
      bad_gas_mat: {
        id: 'bad_gas_mat',
        type: 'plumbing:pipe-run',
        parentId: 'level_1',
        name: 'Plastic Gas Line',
        system: 'fuel-gas',
        material: 'pex-a',
        nominalSize: '3/4"',
        gasBtuh: 0,
        hasSedimentTrap: true,
        hasShutoffWithin6Ft: true,
        path: [
          [0, 0.5, 0],
          [75, 0.5, 0], // > 200 ft to also trigger fuelGasMaxLenRule with gasBtuh=0
        ],
      },
    }
    const audit = auditScenePlumbing(nodes, { occupancy: 'commercial' })
    expect(audit.findings.some((f) => f.nodeIds.includes('bad_potable') && f.codeRef === 'IPC 605.4')).toBe(true)
    // 12 WSFU flush-tank = ~9.2 GPM in 1" PEX (~4.8 ft/s <= 8 ft/s), whereas commercial flushometer would have been ~29 GPM (>15 ft/s)
    expect(audit.findings.some((f) => f.nodeIds.includes('comm_hot') && f.codeRef === 'IPC 604.3')).toBe(false)
    expect(audit.findings.some((f) => f.nodeIds.includes('small_dryer') && f.codeRef === 'IRC M1502.4.2')).toBe(true)
    expect(audit.findings.some((f) => f.nodeIds.includes('bad_gas_mat') && f.codeRef === 'IFGC 403')).toBe(true)
    expect(audit.findings.some((f) => f.nodeIds.includes('bad_gas_mat') && f.codeRef.includes('IFGC'))).toBe(true)
  })

  it('BUG-P3-05, BUG-P3-06, OPT-P3-02, CON-P3-04: BOM P-trap takeoff, Pass 1 electrical validation, water heater sizing & RFC 4180 CSV', () => {
    const nodes: Record<string, SceneNodeLike> = {
      level_1: { id: 'level_1', type: 'level', elevation: 0, height: 2.74 },
      level_2: { id: 'level_2', type: 'level', elevation: 2.74, height: 2.74 },
      lav: { id: 'lav', type: 'plumbing:fixture', parentId: 'level_1', fixtureKind: 'lavatory' }, // no explicit hasPTrap -> defaults true
      ksink: { id: 'ksink', type: 'plumbing:fixture', parentId: 'level_1', fixtureKind: 'kitchen-sink' },
      wc: { id: 'wc', type: 'plumbing:fixture', parentId: 'level_1', fixtureKind: 'water-closet' }, // integral trap -> needsPTrap false
      dw: { id: 'dw', type: 'plumbing:fixture', parentId: 'level_1', fixtureKind: 'dishwasher' }, // drains to disposer -> needsPTrap false
      wh: {
        id: 'wh',
        type: 'plumbing:equipment',
        parentId: 'level_1',
        equipmentKind: 'water-heater-tank-electric',
        watts: 4500,
      },
      // Mismatched Pass 1 device (120V 15A 1P cannot power a 240V 30A 2P water heater!)
      wrong_dev: {
        id: 'wrong_dev',
        type: 'electrical:device',
        parentId: 'level_1',
        mepSourceNodeId: 'wh',
        voltage: 120,
        poles: 1,
        breakerAmps: 15,
        dedicatedCircuit: true,
        circuitNumber: 3,
      },
    }
    const schedule = buildPlumbingSchedule(nodes)
    const whCoord = schedule.electricalCoordination.find((c) => c.sourceNodeId === 'wh')
    expect(whCoord?.wired).toBe(false)

    const bom = buildPlumbingBom(nodes, {
      schedule,
      laborRateUsd: -50,
      materialMarkupPct: -10,
      salesTaxPct: -5,
    })
    const ptrapLine = bom.lines.find((l) => l.item.includes('P-Trap'))
    expect(ptrapLine?.quantity).toBe(2) // lav + kitchen-sink only
    expect(bom.subtotalLaborUsd).toBeGreaterThanOrEqual(0)
    expect(bom.markupUsd).toBe(0)
    expect(bom.taxUsd).toBe(0)

    expect(sizeWaterHeater({ peakGpm: 0, bathrooms: 2, bedrooms: 3 }).recommendedTanklessGpm).toBe(0)
    expect(sizeWaterHeater({ peakGpm: 16, bathrooms: 4, bedrooms: 0, occupancy: 'commercial' }).recommendedTanklessGpm).toBe(16)

    // Commercial flushometer restroom: water heater sizes from hot WSFU (flush-tank), never cold flushometer GPM
    const commSched = buildPlumbingSchedule(
      {
        level_1: { id: 'level_1', type: 'level', elevation: 0, height: 2.74 },
        wc1: { id: 'wc1', type: 'plumbing:fixture', parentId: 'level_1', fixtureKind: 'water-closet' },
        lav1: { id: 'lav1', type: 'plumbing:fixture', parentId: 'level_1', fixtureKind: 'lavatory' },
      },
      { occupancy: 'commercial' },
    )
    expect(commSched.loads.peakDemandGpm).toBeGreaterThan(20)
    expect(commSched.loads.waterHeaterRecommendation.recommendedTanklessGpm).toBeLessThanOrEqual(8)

    expect(csvEscape('Line1\nLine2')).toBe('"Line1\nLine2"')
    expect(csvEscape('A\rB')).toBe('"A\rB"')
    const csv = formatPlumbingScheduleCsv(schedule)
    expect(csv.split('\n')[0]).toContain('Total WSFU')
    expect(formatPlumbingBomCsv(bom)).toContain('Grand Total')
  })

  it('BUG-P3-07, BUG-P3-08, BUG-P3-09: uphill drain slope, non-descending dry vent (IPC 905.2), orthogonal pressurized pipe & NaN wall guard', () => {
    // All-uphill horizontal drain must report negative overallSlopeInPerFt (not +0.25)
    const uphill = measureDrainPathSlope([
      [0, -0.4, 0],
      [2, -0.2, 0],
    ])
    expect(uphill.hasUphillSegment).toBe(true)
    expect(uphill.overallSlopeInPerFt).toBeLessThan(0)

    // Vent starting higher than floodRim + 6" must never drop below from[1]
    const vent = routeVentRun({
      from: [1, 1.5, 1],
      stackPoint: [3, 1],
      floodRimHeightM: 0.9,
      ceilingHeightM: 2.74,
      nominalSize: '2"',
      material: 'pvc-dwv',
    })
    for (const pt of vent.path) {
      expect(pt[1]).toBeGreaterThanOrEqual(1.5 - 1e-4)
    }

    // Rigid pressurized pipe (euclideanInCavity: false) must remain strictly orthogonal around obstacles
    const rigid = routePressurizedPipeRun({
      from: [0, 0.5, 0],
      to: [4, 0.5, 0],
      routingPlaneY: 2.5,
      nominalSize: '3/4"',
      material: 'copper-l',
      euclideanInCavity: false,
      obstacles: [
        {
          id: 'col_1',
          nodeId: 'col_1',
          category: 'structural',
          structuralKind: 'column',
          label: 'Column',
          box: {
            minX: 1.8,
            maxX: 2.2,
            minY: 0,
            maxY: 3.0,
            minZ: -0.2,
            maxZ: 0.2,
          },
        },
      ],
    })
    for (let i = 1; i < rigid.path.length; i++) {
      const a = rigid.path[i - 1]!
      const b = rigid.path[i]!
      const dx = Math.abs(b[0] - a[0])
      const dz = Math.abs(b[2] - a[2])
      // Every horizontal move must be purely along X or purely along Z
      expect(dx < 1e-3 || dz < 1e-3).toBe(true)
    }

    // extractWallSegments skips NaN wall endpoints cleanly
    const walls = extractWallSegments(
      {
        level_1: { id: 'level_1', type: 'level' },
        bad_wall: { id: 'bad_wall', type: 'wall', parentId: 'level_1', start: [Number.NaN, 0], end: [5, 0] },
        good_wall: { id: 'good_wall', type: 'wall', parentId: 'level_1', start: [0, 0], end: [5, 0] },
      },
      'level_1',
    )
    expect(walls.length).toBe(1)
    expect(walls[0]!.id).toBe('good_wall')
  })

  it('BUG-P3-10 & BUG-P3-11: discovers extra Pascal fixtures, prevents coincident stacking, keeps hose bibbs exterior & snaps to concave West wall', () => {
    // L-shaped concave house where West wall spans z=[0..4] (x=0) and z=[4..8] is indented at x=3
    const concave: Record<string, SceneNodeLike> = {
      level_1: { id: 'level_1', type: 'level', elevation: 0, height: 2.74 },
      w1: { id: 'w1', type: 'wall', parentId: 'level_1', start: [0, 0], end: [10, 0], height: 2.74, thickness: 0.15 },
      w2: { id: 'w2', type: 'wall', parentId: 'level_1', start: [10, 0], end: [10, 8], height: 2.74, thickness: 0.15 },
      w3: { id: 'w3', type: 'wall', parentId: 'level_1', start: [10, 8], end: [3, 8], height: 2.74, thickness: 0.15 },
      w4: { id: 'w4', type: 'wall', parentId: 'level_1', start: [3, 8], end: [3, 4], height: 2.74, thickness: 0.15 },
      w5: { id: 'w5', type: 'wall', parentId: 'level_1', start: [3, 4], end: [0, 4], height: 2.74, thickness: 0.15 },
      w6: { id: 'w6', type: 'wall', parentId: 'level_1', start: [0, 4], end: [0, 0], height: 2.74, thickness: 0.15 },
      z_bath: {
        id: 'z_bath',
        type: 'zone',
        parentId: 'level_1',
        name: 'Bath',
        polygon: [
          [0, 0],
          [5, 0],
          [5, 4],
          [0, 4],
        ],
      },
      z_kit: {
        id: 'z_kit',
        type: 'zone',
        parentId: 'level_1',
        name: 'Kitchen',
        polygon: [
          [5, 0],
          [10, 0],
          [10, 4],
          [5, 4],
        ],
      },
      z_util: {
        id: 'z_util',
        type: 'zone',
        parentId: 'level_1',
        name: 'Utility',
        polygon: [
          [3, 4],
          [10, 4],
          [10, 8],
          [3, 8],
        ],
      },
      item_fd: {
        id: 'item_fd',
        type: 'item',
        parentId: 'level_1',
        name: 'Floor Drain',
        position: [4.5, 0, 5.5],
      },
      item_disp: {
        id: 'item_disp',
        type: 'item',
        parentId: 'level_1',
        name: 'Garbage Disposal',
        position: [7.5, 0.5, 0.3],
      },
    }
    const plan = planPlumbingAutoPopulate(concave, { levelId: 'level_1' })
    expect(plan.fixtures.some((f) => f.fixtureKind === 'floor-drain')).toBe(true)
    expect(plan.fixtures.some((f) => f.fixtureKind === 'garbage-disposal')).toBe(true)

    // No two placed fixtures share the exact same XZ point
    for (let i = 0; i < plan.fixtures.length; i++) {
      for (let j = i + 1; j < plan.fixtures.length; j++) {
        const a = plan.fixtures[i]!.position
        const b = plan.fixtures[j]!.position
        expect(Math.hypot(a[0] - b[0], a[2] - b[2])).toBeGreaterThan(0.05)
      }
    }

    // Water entry PRV snapped onto actual West wall span z in [0..4] (at x ~ 0), not floating in the [0..3, 4..8] outdoor notch
    const prv = plan.equipment.find((e) => e.equipmentKind === 'main-shutoff-prv')
    expect(prv).toBeDefined()
    expect(prv!.position[2]).toBeLessThanOrEqual(4.05)
  })

  it('BUG-P3-12, BUG-P3-14, CON-P3-05, OPT-P3-07: manifold CAD & ports, pipe-run ports/geometryKey, fixture ports & safe fitting CAD', () => {
    // Gas-CSST manifold hides stubs in enclosure-closed and fits stubs within cabinetH
    const openGas = buildWiredManifoldCutawayCad({ manifoldKind: 'gas-csst', portCount: 8, viewMode: 'open-manifold' })
    const closedGas = buildWiredManifoldCutawayCad({ manifoldKind: 'gas-csst', portCount: 8, viewMode: 'enclosure-closed' })
    expect(openGas.children.length).toBeGreaterThan(0)
    expect(closedGas.children.length).toBeGreaterThan(0)
    const openBox = new Box3().setFromObject(openGas)
    const cabinetH = Math.max(0.56, 0.24 + 8 * 0.052)
    // Inlet pipe extends to -(cabinetH/2 + 0.12); stubs must not extend below cabinet bottom
    expect(openBox.min.y).toBeCloseTo(-(cabinetH / 2 + 0.12), 2)

    // Manifold ports align with dynamic cabinetH and z = 0.02
    const manNode = PlumbingManifoldNode.parse({
      id: 'plumbman_1',
      manifoldKind: 'pex-homerun',
      portCount: 24,
      position: [1, 1.35, 2],
      rotation: 0,
    })
    const manPorts = getPlumbingManifoldPorts(manNode)
    const expectedCabinetH = Math.max(0.56, 0.22 + 12 * 0.048)
    expect(manPorts[0]!.position[1]).toBeCloseTo(1.35 - (expectedCabinetH / 2 + 0.14), 4)
    expect(manPorts[0]!.position[2]).toBeCloseTo(2.02, 4)

    // Pipe-run ports classify condensate -> dwv, dryer-vent -> exhaust, use nominal diameter & skip duplicate endpoints
    const condNode = PlumbingPipeRunNode.parse({
      id: 'plumbpipe_1',
      system: 'condensate',
      nominalSize: '3/4"',
      path: [
        [0, 1, 0],
        [0, 1, 0], // duplicate start vertex
        [2, 1, 0],
      ],
    })
    const condPorts = getPlumbingPipeRunPorts(condNode)
    expect(condPorts[0]!.system).toBe('dwv')
    expect(condPorts[0]!.diameter).toBe(0.75)
    expect(condPorts[0]!.direction[0]).toBeCloseTo(-1, 3)

    const dryerNode = PlumbingPipeRunNode.parse({
      id: 'plumbpipe_2',
      system: 'dryer-vent',
      nominalSize: '4"',
      path: [
        [0, 0.5, 0],
        [3, 0.5, 0],
      ],
    })
    expect(getPlumbingPipeRunPorts(dryerNode)[0]!.system).toBe('exhaust')
    expect(getPlumbingPipeRunPorts(dryerNode)[0]!.diameter).toBe(4)

    // geometryKey includes parentId
    const keyA = plumbingPipeRunRenderDefinition.geometryKey!({ ...dryerNode, parentId: 'level_1' })
    const keyB = plumbingPipeRunRenderDefinition.geometryKey!({ ...dryerNode, parentId: 'level_2' })
    expect(keyA).not.toBe(keyB)

    // Fixture defaults & supply port gating
    const defFix = PlumbingFixtureNode.parse({ id: 'plumbfix_1' })
    expect(defFix.position[1]).toBe(0.53)
    const drainOnly = PlumbingFixtureNode.parse({
      id: 'plumbfix_2',
      fixtureKind: 'floor-drain',
      wsfuCold: 0,
      wsfuHot: 0,
      drainSize: '2"',
      supplySize: '1/2"',
    })
    const drainPorts = getPlumbingFixturePorts(drainOnly)
    expect(drainPorts.map((p) => p.id)).toEqual(['drain'])
    expect(drainPorts[0]!.diameter).toBe(2)

    // buildPipeRunCad handles zero-length pipeDirection, downward vertical pipe, and plate nail plates without NaN
    const cad = buildPipeRunCad({
      id: 'safe_test',
      path: [
        [0, 2, 0],
        [0, 0, 0],
      ],
      system: 'dwv-drain',
      material: 'pvc-dwv',
      nominalSize: '3"',
      hasCleanout: true,
      penetrations: [
        {
          position: [0, 0.02, 0],
          pipeDirection: [0, 0, 0], // degenerate zero direction
          wallNormal: [0, 2], // unnormalized
          holeSawIn: 3.625,
          needsNailPlate: true,
          codeCompliant: true,
          memberKind: 'sole-plate',
        },
      ],
    })
    let meshCount = 0
    cad.traverse((obj) => {
      if (obj instanceof Mesh) {
        meshCount += 1
        expect(Number.isFinite(obj.position.x)).toBe(true)
        expect(Number.isFinite(obj.quaternion.w)).toBe(true)
      }
    })
    // Segment + cleanout plug + bore sleeve + 2 sole-plate nail plates = 5 meshes
    expect(meshCount).toBe(5)
  })

  it('BUG-P3-13, OPT-P3-05, CON-P3-01: penetration vertex dedup, 120V customWatts, scoped WH flags, multi-level clear safety, occupancy forwarding & default roomName', () => {
    // Vertex right on a plate boundary (y = 0.0381) must NOT double-count sole-plate penetration
    const walls = extractWallSegments(
      {
        level_1: { id: 'level_1', type: 'level' },
        w1: { id: 'w1', type: 'wall', parentId: 'level_1', start: [0, 0], end: [4, 0], height: 2.74, thickness: 0.15 },
      },
      'level_1',
    )
    const pens = computePipeFramingPenetrations({
      pipeRunId: 'p1',
      path: [
        [2, -0.2, 0],
        [2, 0.0381, 0], // exact vertex at top of sole plate
        [2, 1.0, 0],
      ],
      pipeSize: '2"',
      material: 'pvc-dwv',
      walls,
      bonesContext: extractBonesPlumbingContext({ level_1: { id: 'level_1', type: 'level' } }, 'level_1'),
    })
    expect(pens.filter((p) => p.memberKind === 'sole-plate').length).toBe(1)

    // 120V customWatts honored
    const sumpDemand = getEquipmentElectricalDemand('sump-pump', 1800)
    expect(sumpDemand?.loadVa).toBe(1800)
    expect(sumpDemand?.breakerAmps).toBe(20)

    // structural:assembly overrides merge on top of bones:framing overrides + framingSystem='lgs' inheritance
    const bonesCtx = extractBonesPlumbingContext(
      {
        level_1: { id: 'level_1', type: 'level' },
        bf: {
          id: 'bf',
          type: 'bones:framing',
          parentId: 'level_1',
          wallOverrides: { w1: { construction: 'cmu' }, w2: { isWetWall: true } },
        },
        sa: {
          id: 'sa',
          type: 'structural:assembly',
          parentId: 'level_1',
          framingSystem: 'lgs',
          wallOverrides: { w1: { isWetWall: true } },
        },
      },
      'level_1',
    )
    expect(bonesCtx.wallRules.get('w1')?.isWetWall).toBe(true)
    expect(bonesCtx.wallRules.get('w2')?.isWetWall).toBe(true)
    expect(bonesCtx.wallRules.get('w2')?.construction).toBe('lgs')

    // plumbing_place_equipment scopes WH safety flags
    const scene: Record<string, SceneNodeLike> = {
      level_1: { id: 'level_1', type: 'level', elevation: 0, height: 2.74 },
      level_2: { id: 'level_2', type: 'level', elevation: 2.74, height: 2.74 },
      orphan_eq: { id: 'orphan_eq', type: 'plumbing:equipment', equipmentKind: 'gas-meter', position: [0, 0.9, 0] },
      l2_fix: { id: 'l2_fix', type: 'plumbing:fixture', parentId: 'level_2', fixtureKind: 'lavatory', position: [1, 0.53, 1] },
    }
    const sumpOp = plumbingAgentOperations.plumbing_place_equipment(
      scene as never,
      { levelId: 'level_1', equipmentKind: 'sump-pump', position: [1, 0, 1] },
      { activeLevelId: null },
    )
    const sumpNode = sumpOp.changes.create![0]!.node as unknown as Record<string, unknown>
    expect(sumpNode.hasDrainPan).toBe(false)
    expect(sumpNode.hasTpDischarge).toBe(false)
    expect(sumpNode.hasExpansionTank).toBe(false)

    // plumbing_place_fixture derives sensible default roomName
    const kitFixOp = plumbingAgentOperations.plumbing_place_fixture(
      scene as never,
      { levelId: 'level_1', fixtureKind: 'kitchen-sink', position: [2, 0.45, 1] },
      { activeLevelId: null },
    )
    expect((kitFixOp.changes.create![0]!.node as unknown as Record<string, unknown>).roomName).toBe('Kitchen')

    // Multi-level plumbing_autopopulate preserves root orphan_eq and level_2 nodes
    const autoOp = plumbingAgentOperations.plumbing_autopopulate(
      scene as never,
      { levelId: 'level_1', clearExisting: true },
      { activeLevelId: null },
    )
    expect(autoOp.changes.delete ?? []).not.toContain('orphan_eq')
    expect(autoOp.changes.delete ?? []).not.toContain('l2_fix')

    // Agent tools expose occupancy on plumbing_generate_schedule & plumbing_audit_ipc
    const schedTool = plumbingAgentTools.tools.find((t) => t.name === 'plumbing_generate_schedule')
    const auditTool = plumbingAgentTools.tools.find((t) => t.name === 'plumbing_audit_ipc')
    expect(schedTool?.input && 'occupancy' in schedTool.input).toBe(true)
    expect(auditTool?.input && 'occupancy' in auditTool.input).toBe(true)
  })

  it('CON-P3-03: selecting a gas water heater in UI store auto-enables includeFuelGas', () => {
    const store = usePlumbingUi.getState()
    store.setIncludeFuelGas(false)
    store.setWaterHeaterKind('water-heater-tank-gas')
    expect(usePlumbingUi.getState().includeFuelGas).toBe(true)
    // Reset to defaults
    store.setWaterHeaterKind('water-heater-tank-electric')
    store.setIncludeFuelGas(false)
  })
})
