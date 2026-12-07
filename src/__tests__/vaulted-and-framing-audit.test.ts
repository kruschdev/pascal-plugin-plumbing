import { describe, expect, it } from 'bun:test'
import {
  type FramingMemberObstacle,
  compileBuildingAnatomy,
  compileLegalCavityGraph,
  extractVaultedCeilingVolumes,
  isPointInVaultedCeilingVolume,
  pathClearOfVaultedCeilings,
} from '@kruschdev/pascal-mep-kernel'
import { auditScenePlumbing } from '../ipc/audit'
import type { SceneNodeLike } from '../ipc/framing-interop'
import { routePlumbingViaLegalCavity } from '../ipc/routing'

function buildVaultedRoomScene(): Record<string, SceneNodeLike> {
  return {
    bldg1: { id: 'bldg1', type: 'building', name: 'Main House' },
    lvl1: { id: 'lvl1', type: 'level', parentId: 'bldg1', elevation: 0, height: 2.7 },
    wNorth: {
      id: 'wNorth',
      type: 'wall',
      parentId: 'lvl1',
      start: [0, -4],
      end: [8, -4],
      height: 2.7,
      thickness: 0.15,
    },
    wSouth: {
      id: 'wSouth',
      type: 'wall',
      parentId: 'lvl1',
      start: [0, 4],
      end: [8, 4],
      height: 2.7,
      thickness: 0.15,
    },
    wWest: {
      id: 'wWest',
      type: 'wall',
      parentId: 'lvl1',
      start: [0, -4],
      end: [0, 4],
      height: 2.7,
      thickness: 0.15,
    },
    wEast: {
      id: 'wEast',
      type: 'wall',
      parentId: 'lvl1',
      start: [8, -4],
      end: [8, 4],
      height: 2.7,
      thickness: 0.15,
    },
    roof1: {
      id: 'roof1',
      type: 'roof',
      parentId: 'lvl1',
      roofType: 'gable',
      position: [4, 2.7, 0],
      width: 8.4,
      depth: 8.4,
      pitch: 8,
    },
    ceilVault: {
      id: 'ceilVault',
      type: 'ceiling',
      parentId: 'lvl1',
      name: 'Great Room',
      polygon: [
        [0, -4],
        [8, -4],
        [8, 4],
        [0, 4],
      ],
      metadata: {
        vaulted: true,
        spanAxis: 'z',
        spanMin: -4,
        spanMax: 4,
        runMin: 0,
        runMax: 8,
        interiorSpringlineM: 2.7,
        peakHeightM: 4.5,
        ridgeCenterCoord: 0,
      },
    },
  }
}

describe('Vaulted ceiling cavity exclusion & plumbing framing clash audit', () => {
  it('excludes vaulted ceiling airspace from compiled plumbing cavity graphs and routed runs', () => {
    const nodes = buildVaultedRoomScene()
    const vaultedCeilings = extractVaultedCeilingVolumes(nodes, 'lvl1')
    expect(vaultedCeilings.length).toBeGreaterThan(0)

    // Mid-room attic-band point at Y = 3.1m sits inside the vaulted room airspace
    expect(isPointInVaultedCeilingVolume(4, 3.1, 0, vaultedCeilings[0]!)).toBe(true)

    const anatomy = compileBuildingAnatomy(nodes)
    const graph = compileLegalCavityGraph(anatomy, 'lvl1', {
      roofClearanceM: 0.1,
      halfY: 0.024,
      halfXZ: 0.024,
      subFloorElevationM: -0.3,
      vaultedCeilings,
    })

    for (const v of graph.vertices) {
      if (v.band === 'attic' || v.band === 'overhead-plenum') {
        expect(isPointInVaultedCeilingVolume(v.pos[0], v.pos[1], v.pos[2], vaultedCeilings[0]!, 0.024)).toBe(
          false,
        )
      }
    }

    const routed = routePlumbingViaLegalCavity({
      nodes,
      levelId: 'lvl1',
      from: [0.05, 1.2, -3.92],
      to: [7.95, 2.55, 3.92],
      mode: 'non-descending-vent',
      nominalSize: '1-1/2"',
      material: 'pvc-dwv',
      floodRimHeightM: 0.9,
      preferWallFollowing: true,
    })

    if (routed.path.length >= 2) {
      expect(pathClearOfVaultedCeilings(routed.path, vaultedCeilings, 0.024)).toBe(true)
    }
  })

  it('allows legal perpendicular stud/joist bores and flags uncuttable LVL beam/rafter/truss clashes', () => {
    const nodes: Record<string, SceneNodeLike> = {
      bldg1: { id: 'bldg1', type: 'building' },
      lvl1: { id: 'lvl1', type: 'level', parentId: 'bldg1', elevation: 0, height: 2.7 },
      pipeSupply1: {
        id: 'pipeSupply1',
        type: 'plumbing:pipe-run',
        parentId: 'lvl1',
        system: 'cold-water',
        nominalSizeIn: 0.5,
        material: 'pex-a',
        path: [
          [0.2, 1.2, 0.0],
          [2.0, 1.2, 0.0],
        ],
      },
      pipeBeamHit: {
        id: 'pipeBeamHit',
        type: 'plumbing:pipe-run',
        parentId: 'lvl1',
        system: 'cold-water',
        nominalSizeIn: 1.0,
        material: 'pex-a',
        path: [
          [2.2, 2.55, 0.0],
          [3.8, 2.55, 0.0],
        ],
      },
    }

    const legalStud: FramingMemberObstacle = {
      id: 'stud-legal-1',
      kind: 'stud',
      label: '2x6 Interior Stud',
      levelId: 'lvl1',
      start: [1.0, 0.0, 0.0],
      end: [1.0, 2.7, 0.0],
      widthM: 0.038,
      depthM: 0.14,
    }

    const uncuttableLvlBeam: FramingMemberObstacle = {
      id: 'beam-lvl-1',
      kind: 'beam',
      role: 'lvl-beam',
      label: '3.5x11.875 LVL Ridge Beam',
      levelId: 'lvl1',
      start: [3.0, 2.55, -2.0],
      end: [3.0, 2.55, 2.0],
      widthM: 0.089,
      depthM: 0.302,
    }

    const uncuttableTruss: FramingMemberObstacle = {
      id: 'truss-1',
      kind: 'truss',
      label: 'Roof Truss Web #4',
      levelId: 'lvl1',
      start: [3.4, 2.35, 0.0],
      end: [3.4, 2.85, 0.0],
      widthM: 0.038,
      depthM: 0.089,
    }

    const legalOnly = auditScenePlumbing(nodes, {
      framingObstacles: [legalStud],
    })
    const legalFramingErrors = legalOnly.findings.filter((f) => f.nodeIds.includes('stud-legal-1'))
    expect(legalFramingErrors).toHaveLength(0)

    const withStructural = auditScenePlumbing(nodes, {
      framingObstacles: [legalStud, uncuttableLvlBeam, uncuttableTruss],
    })
    const beamClash = withStructural.findings.find(
      (f) => f.severity === 'error' && f.nodeIds.includes('pipeBeamHit') && f.nodeIds.includes('beam-lvl-1'),
    )
    const trussClash = withStructural.findings.find(
      (f) => f.severity === 'error' && f.nodeIds.includes('pipeBeamHit') && f.nodeIds.includes('truss-1'),
    )
    expect(beamClash).toBeDefined()
    expect(trussClash).toBeDefined()
  })

  it('bypasses auditCache when framingObstacles are supplied after a framing-blind audit on the same nodes reference', () => {
    const nodes: Record<string, SceneNodeLike> = {
      bldg1: { id: 'bldg1', type: 'building' },
      lvl1: { id: 'lvl1', type: 'level', parentId: 'bldg1', elevation: 0, height: 2.7 },
      pipe1: {
        id: 'pipe1',
        type: 'plumbing:pipe-run',
        parentId: 'lvl1',
        system: 'hot-water',
        nominalSizeIn: 0.75,
        material: 'pex-a',
        path: [
          [0, 2.5, 0],
          [4, 2.5, 0],
        ],
      },
    }

    const rafterObstacle: FramingMemberObstacle = {
      id: 'rafter-clash-1',
      kind: 'rafter',
      label: '2x10 Rafter',
      levelId: 'lvl1',
      start: [2.0, 2.5, -2.0],
      end: [2.0, 2.5, 2.0],
      widthM: 0.038,
      depthM: 0.235,
    }

    const blindResult = auditScenePlumbing(nodes)
    expect(blindResult.findings.some((f) => f.nodeIds.includes('rafter-clash-1'))).toBe(false)

    const framingResult = auditScenePlumbing(nodes, {
      framingObstacles: [rafterObstacle],
    })
    expect(
      framingResult.findings.some(
        (f) => f.severity === 'error' && f.nodeIds.includes('pipe1') && f.nodeIds.includes('rafter-clash-1'),
      ),
    ).toBe(true)
    expect(framingResult.errorCount).toBeGreaterThan(blindResult.errorCount)

    const blindAgain = auditScenePlumbing(nodes)
    expect(blindAgain.findings.some((f) => f.nodeIds.includes('rafter-clash-1'))).toBe(false)
  })
})
