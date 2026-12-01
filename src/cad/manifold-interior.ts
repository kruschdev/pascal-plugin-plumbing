/**
 * 4 Clean-Room MIT Procedural 3D CAD Builders for Plumbing Manifolds +
 * Interactive 3D PEX Manifold & Wet-Wall Cutaway View Builder (`buildWiredManifoldCutawayCad`).
 *
 * Plumbing's signature interactive 3D showcase parallel to Electrical's Cover-Off Panel Interior View.
 * Zero React or `@pascal-app/editor` imports.
 */

import { BoxGeometry, CylinderGeometry, Group, Mesh } from 'three'
import type { ManifoldKind } from '../ipc/tables'
import { createPlumbingMaterialPool } from './materials'

export type ManifoldPortAssignment = {
  portIndex: number
  side: 'hot' | 'cold' | 'gas'
  label: string
  pipeSize: string
  active: boolean
}

export type ManifoldCutawayViewMode = 'open-manifold' | 'enclosure-closed' | 'wet-wall-cutaway'

export function buildManifoldCad(params: {
  manifoldKind: ManifoldKind
  portCount?: number
  coverRemoved?: boolean
  roughInOnly?: boolean
}): Group {
  const { manifoldKind, portCount = 12, coverRemoved = false, roughInOnly = false } = params
  if (roughInOnly) {
    // Compact stub-out union & supply inlet nipples only (avoids 3D Z-fighting over a placed real-world manifold SKU)
    const pool = createPlumbingMaterialPool()
    const g = new Group()
    g.name = `plumbing-manifold-${manifoldKind}-rough-in`
    const stubMat = manifoldKind === 'gas-csst' ? pool.csstYellow : pool.brass
    const collarGeo = new CylinderGeometry(0.018, 0.018, 0.05, 12)
    if (manifoldKind === 'gas-csst') {
      const m = new Mesh(collarGeo, stubMat)
      m.position.set(0, -0.18, 0.02)
      g.add(m)
    } else {
      const hotStub = new Mesh(collarGeo, pool.pexHotRed)
      hotStub.position.set(-0.085, -0.18, 0.02)
      const coldStub = new Mesh(collarGeo, pool.pexColdBlue)
      coldStub.position.set(0.085, -0.18, 0.02)
      const bracket = new Mesh(new BoxGeometry(0.22, 0.02, 0.016), pool.galvanizedSteel)
      bracket.position.set(0, -0.18, 0.01)
      g.add(hotStub, coldStub, bracket)
    }
    return g
  }
  return buildWiredManifoldCutawayCad({
    manifoldKind,
    portCount,
    viewMode: coverRemoved ? 'open-manifold' : 'enclosure-closed',
  })
}

/**
 * Build a detailed 3D PEX Home-Run Manifold, Copper Header, or CSST Gas Manifold,
 * optionally mounted inside an exposed 2x6 wet-wall framing cutaway with active hot/cold
 * home-run PEX loops, brass quarter-turn ball valves, nail plates, and adjacent 3" PVC stack.
 */
export function buildWiredManifoldCutawayCad(options: {
  manifoldKind: ManifoldKind
  portCount?: number
  viewMode?: ManifoldCutawayViewMode
  ports?: ReadonlyArray<ManifoldPortAssignment>
}): Group {
  const {
    manifoldKind,
    portCount = 12,
    viewMode = 'open-manifold',
  } = options
  const ports = options?.ports ?? []
  const pool = createPlumbingMaterialPool()
  const g = new Group()
  g.name = `plumbing-manifold-${manifoldKind}-${viewMode}`

  const add = (mesh: Mesh, x: number, y: number, z: number) => {
    mesh.position.set(x, y, z)
    mesh.castShadow = true
    mesh.receiveShadow = true
    g.add(mesh)
    return mesh
  }

  const perSide = Math.max(4, Math.min(18, Math.ceil(portCount / 2)))
  const cabinetW = manifoldKind === 'gas-csst' ? 0.36 : 0.44
  const cabinetH =
    manifoldKind === 'gas-csst'
      ? Math.max(0.56, 0.24 + Math.min(8, portCount) * 0.052)
      : Math.max(0.56, 0.22 + perSide * 0.048)
  const cabinetD = 0.11

  // Optional 2x6 Wet-Wall Framing Cutaway Surround
  if (viewMode === 'wet-wall-cutaway') {
    const bayW = 0.72
    const wallH = Math.max(1.35, cabinetH + 0.55)
    // Left, center, and right 2x6 wood studs (1.5" x 5.5" = 0.0381 x 0.1397 m)
    const studGeo = new BoxGeometry(0.038, wallH, 0.14)
    add(new Mesh(studGeo, pool.woodStud), -bayW / 2, 0, -0.02)
    add(new Mesh(studGeo, pool.woodStud), bayW / 2, 0, -0.02)
    add(new Mesh(studGeo, pool.woodStud), bayW / 2 + 0.406, 0, -0.02)
    // Top & bottom horizontal wood blocking cleats anchoring the recessed manifold box to the 2x6 studs
    const cleatGeo = new BoxGeometry(bayW - 0.02, 0.038, 0.11)
    add(new Mesh(cleatGeo, pool.woodStud), 0, cabinetH / 2 + 0.018, -0.01)
    add(new Mesh(cleatGeo, pool.woodStud), 0, -cabinetH / 2 - 0.018, -0.01)
    // Bottom sole plate + double top plate
    add(new Mesh(new BoxGeometry(bayW + 0.50, 0.038, 0.14), pool.woodStud), 0.20, -wallH / 2, -0.02)
    add(new Mesh(new BoxGeometry(bayW + 0.50, 0.076, 0.14), pool.woodStud), 0.20, wallH / 2, -0.02)
    // Galvanized steel nail plates (IRC R602.6 protection, seated flush on stud front face)
    const nailPlateGeo = new BoxGeometry(0.042, 0.13, 0.004)
    add(new Mesh(nailPlateGeo, pool.galvanizedSteel), -bayW / 2, -0.18, 0.051)
    add(new Mesh(nailPlateGeo, pool.galvanizedSteel), bayW / 2, -0.18, 0.051)
    // Adjacent 3" PVC DWV Soil/Vent Stack in neighboring 2x6 bay
    add(new Mesh(new CylinderGeometry(0.044, 0.044, wallH + 0.12, 20), pool.pvcWhite), bayW / 2 + 0.20, 0, -0.02)
    add(new Mesh(new CylinderGeometry(0.052, 0.052, 0.10, 20), pool.pvcWhite), bayW / 2 + 0.20, -0.25, -0.02)
    // Drywall backing sheet flush against stud rear face
    add(new Mesh(new BoxGeometry(bayW + 0.52, wallH, 0.012), pool.drywallWhite), 0.20, 0, -0.095)
  }

  // Open-front recessed steel manifold backbox (thin backplate + 4 side flanges so headers & valves are 100% visible!)
  const wallT = 0.012
  const horizFlangeGeo = new BoxGeometry(cabinetW, wallT, cabinetD)
  const vertFlangeGeo = new BoxGeometry(wallT, cabinetH, cabinetD)
  add(new Mesh(new BoxGeometry(cabinetW, cabinetH, wallT), pool.galvanizedSteel), 0, 0, -cabinetD / 2)
  add(new Mesh(horizFlangeGeo, pool.galvanizedSteel), 0, cabinetH / 2, 0)
  add(new Mesh(horizFlangeGeo, pool.galvanizedSteel), 0, -cabinetH / 2, 0)
  add(new Mesh(vertFlangeGeo, pool.galvanizedSteel), -cabinetW / 2, 0, 0)
  add(new Mesh(vertFlangeGeo, pool.galvanizedSteel), cabinetW / 2, 0, 0)

  const hasExplicitPorts = options?.ports !== undefined

  if (manifoldKind === 'gas-csst') {
    const activeGasIndices = new Set(
      ports.filter((p) => p.side === 'gas' && p.active).map((p) => p.portIndex),
    )
    // Brass CSST gas distribution block with mounting standoffs, continuous black-iron inlet, & yellow shutoffs
    add(new Mesh(new BoxGeometry(0.06, cabinetH - 0.16, 0.05), pool.brass), 0, 0, 0.02)
    const standoffGeo = new BoxGeometry(0.04, 0.04, 0.055)
    add(new Mesh(standoffGeo, pool.galvanizedSteel), 0, cabinetH * 0.22, -0.025)
    add(new Mesh(standoffGeo, pool.galvanizedSteel), 0, -cabinetH * 0.22, -0.025)
    add(new Mesh(new CylinderGeometry(0.016, 0.016, 0.22, 12), pool.blackIron), 0, -cabinetH / 2 - 0.01, 0.02)
    const gasCount = Math.min(8, portCount)
    let gasPortGeo: CylinderGeometry | null = null
    let gasStubGeo: CylinderGeometry | null = null
    let gasPlugGeo: CylinderGeometry | null = null
    for (let i = 0; i < gasCount; i++) {
      const y = cabinetH / 2 - 0.12 - i * 0.052
      const side = i % 2 === 0 ? -1 : 1
      const isActive = !hasExplicitPorts || activeGasIndices.has(i)
      gasPortGeo ??= new CylinderGeometry(0.010, 0.010, 0.10, 10)
      add(new Mesh(gasPortGeo, pool.brass), side * 0.065, y, 0.02).rotation.z =
        Math.PI / 2
      if (isActive) {
        if (viewMode !== 'enclosure-closed') {
          gasStubGeo ??= new CylinderGeometry(0.009, 0.009, 0.16, 10)
          add(new Mesh(gasStubGeo, pool.csstYellow), side * 0.11, y - 0.075, 0.02)
        }
      } else {
        // Capped spare port (dark plug)
        gasPlugGeo ??= new CylinderGeometry(0.011, 0.011, 0.018, 10)
        add(new Mesh(gasPlugGeo, pool.darkRubber), side * 0.112, y, 0.02).rotation.z =
          Math.PI / 2
      }
    }
  } else {
    // Hot (Red, left) & Cold (Blue, right) vertical distribution trunks
    const headerH = cabinetH - 0.10
    const hotMat = manifoldKind === 'copper-header' ? pool.copper : pool.pexHotRed
    const coldMat = manifoldKind === 'copper-header' ? pool.copper : pool.pexColdBlue

    const headerGeo = new CylinderGeometry(0.022, 0.022, headerH, 16)
    add(new Mesh(headerGeo, hotMat), -0.085, 0, 0.02)
    add(new Mesh(headerGeo, coldMat), 0.085, 0, 0.02)
    // Header mounting brackets to backplate
    const bracketGeo = new BoxGeometry(0.22, 0.024, 0.065)
    add(new Mesh(bracketGeo, pool.galvanizedSteel), 0, headerH * 0.36, -0.02)
    add(new Mesh(bracketGeo, pool.galvanizedSteel), 0, -headerH * 0.36, -0.02)

    // Bottom 3/4" main feed risers + main brass isolation ball valves seated directly into header bases
    const mainRiserGeo = new CylinderGeometry(0.015, 0.015, 0.20, 12)
    const mainValveGeo = new CylinderGeometry(0.023, 0.023, 0.06, 12)
    add(new Mesh(mainRiserGeo, pool.pexHotRed), -0.085, -cabinetH / 2 - 0.04, 0.02)
    add(new Mesh(mainRiserGeo, pool.pexColdBlue), 0.085, -cabinetH / 2 - 0.04, 0.02)
    add(new Mesh(mainValveGeo, pool.brass), -0.085, -cabinetH / 2 + 0.04, 0.02)
    add(new Mesh(mainValveGeo, pool.brass), 0.085, -cabinetH / 2 + 0.04, 0.02)

    // Per-port quarter-turn ball valves + color-coded PEX home-run stubs (active open vs inactive closed)
    const activeHotIndices = new Set(
      ports.filter((p) => p.side === 'hot' && p.active).map((p) => p.portIndex),
    )
    const activeColdIndices = new Set(
      ports.filter((p) => p.side === 'cold' && p.active).map((p) => p.portIndex),
    )
    const hotPortCount = Math.max(perSide, ports.filter((p) => p.side === 'hot').length)
    const coldPortCount = Math.max(perSide, ports.filter((p) => p.side === 'cold').length)
    const rows = Math.min(18, Math.max(hotPortCount, coldPortCount))

    const valveBodyGeo = new CylinderGeometry(0.009, 0.009, 0.075, 10)
    const valveHandleGeo = new BoxGeometry(0.026, 0.009, 0.012)
    let pexStubGeo: CylinderGeometry | null = null

    for (let i = 0; i < rows; i++) {
      const y = headerH / 2 - 0.05 - i * ((headerH - 0.10) / Math.max(1, rows - 1))
      const hotActive = !hasExplicitPorts || activeHotIndices.has(i)
      const coldActive = !hasExplicitPorts || activeColdIndices.has(i)

      // Hot side port (left): brass valve + seated handle (parallel=open/red when active, perpendicular=closed/dark when spare)
      add(new Mesh(valveBodyGeo, pool.brass), -0.13, y, 0.02).rotation.z = Math.PI / 2
      const hotHandle = add(
        new Mesh(valveHandleGeo, hotActive ? pool.pexHotRed : pool.darkRubber),
        -0.13,
        y + 0.009,
        0.026,
      )
      if (!hotActive) hotHandle.rotation.z = Math.PI / 2
      if (viewMode !== 'enclosure-closed' && hotActive) {
        pexStubGeo ??= new CylinderGeometry(0.008, 0.008, 0.14, 8)
        add(new Mesh(pexStubGeo, pool.pexHotRed), -0.162, y - 0.065, 0.02)
      }

      // Cold side port (right): brass valve + seated handle
      add(new Mesh(valveBodyGeo, pool.brass), 0.13, y, 0.02).rotation.z = Math.PI / 2
      const coldHandle = add(
        new Mesh(valveHandleGeo, coldActive ? pool.pexColdBlue : pool.darkRubber),
        0.13,
        y + 0.009,
        0.026,
      )
      if (!coldActive) coldHandle.rotation.z = Math.PI / 2
      if (viewMode !== 'enclosure-closed' && coldActive) {
        pexStubGeo ??= new CylinderGeometry(0.008, 0.008, 0.14, 8)
        add(new Mesh(pexStubGeo, pool.pexColdBlue), 0.162, y - 0.065, 0.02)
      }
    }
  }

  // Hinged steel access door when closed
  if (viewMode === 'enclosure-closed') {
    add(new Mesh(new BoxGeometry(cabinetW + 0.02, cabinetH + 0.02, 0.016), pool.enamelSteel), 0, 0, 0.055)
    add(new Mesh(new BoxGeometry(0.16, 0.04, 0.005), pool.enamelBlue), 0, cabinetH * 0.34, 0.065)
    add(new Mesh(new BoxGeometry(0.018, 0.06, 0.018), pool.chrome), cabinetW * 0.42, 0, 0.068)
  }

  return g
}
