/**
 * 12 Clean-Room MIT Procedural 3D CAD Builders for Plumbing Mechanical Equipment.
 * Zero React or `@pascal-app/editor` imports.
 */

import { BoxGeometry, CylinderGeometry, Group, Mesh, SphereGeometry, TorusGeometry } from 'three'
import type { EquipmentKind } from '../ipc/tables'
import { createPlumbingMaterialPool } from './materials'

export function buildEquipmentCad(params: {
  equipmentKind: EquipmentKind
  capacityGal?: number
  hasDrainPan?: boolean
  roughInOnly?: boolean
  structureDepthM?: number
}): Group {
  const {
    equipmentKind,
    capacityGal = 50,
    hasDrainPan = true,
    roughInOnly = false,
    structureDepthM,
  } = params
  const pool = createPlumbingMaterialPool()
  const g = new Group()
  g.name = roughInOnly ? `plumbing-equipment-roughin-${equipmentKind}` : `plumbing-equipment-${equipmentKind}`

  const add = (mesh: Mesh, x: number, y: number, z: number) => {
    mesh.position.set(x, y, z)
    mesh.castShadow = true
    mesh.receiveShadow = true
    g.add(mesh)
    return mesh
  }

  switch (equipmentKind) {
    case 'water-heater-tank-electric':
    case 'water-heater-tank-gas':
    case 'water-heater-hpwh': {
      const r = capacityGal >= 70 ? 0.30 : 0.26
      const h = equipmentKind === 'water-heater-hpwh' ? 1.68 : capacityGal >= 70 ? 1.62 : 1.48
      const baseY = hasDrainPan ? 0.04 : 0
      // Drain pan (IPC 504.7)
      if (hasDrainPan) {
        add(new Mesh(new CylinderGeometry(r + 0.045, r + 0.045, 0.05, 24), pool.galvanizedSteel), 0, 0.025, 0)
      }
      const tankH = equipmentKind === 'water-heater-hpwh' ? h - 0.36 : h
      // When linked to a placed real-world catalog water heater SKU, render only dielectric top unions +
      // drain pan + copper T&P discharge line so zero duplicate tank cylinder Z-fights with the SKU mesh.
      if (roughInOnly) {
        add(new Mesh(new CylinderGeometry(0.016, 0.016, 0.16, 12), pool.pexColdBlue), 0.1, baseY + h + 0.06, 0)
        add(new Mesh(new CylinderGeometry(0.016, 0.016, 0.16, 12), pool.pexHotRed), -0.1, baseY + h + 0.06, 0)
        add(new Mesh(new CylinderGeometry(0.014, 0.014, 0.09, 10), pool.brass), r + 0.04, baseY + tankH * 0.78, 0).rotation.z = Math.PI / 2
        add(new Mesh(new CylinderGeometry(0.011, 0.011, tankH * 0.72, 10), pool.copper), r + 0.08, baseY + tankH * 0.42, 0)
        break
      }
      // Tank cylinder seated on pan (baseY = 0.04) or directly on floor (baseY = 0)
      const bodyMat = pool.enamelSteel
      add(new Mesh(new CylinderGeometry(r, r, tankH, 28), bodyMat), 0, baseY + tankH / 2, 0)
      // Blue trim ring
      add(new Mesh(new CylinderGeometry(r + 0.004, r + 0.004, 0.08, 28), pool.enamelBlue), 0, baseY + tankH - 0.12, 0)
      // Top hot/cold nipples
      add(new Mesh(new CylinderGeometry(0.016, 0.016, 0.14, 12), pool.pexColdBlue), 0.1, baseY + tankH + 0.07, 0)
      add(new Mesh(new CylinderGeometry(0.016, 0.016, 0.14, 12), pool.pexHotRed), -0.1, baseY + tankH + 0.07, 0)
      // Side T&P relief valve + copper discharge drop
      add(new Mesh(new CylinderGeometry(0.014, 0.014, 0.09, 10), pool.brass), r + 0.03, baseY + tankH * 0.78, 0).rotation.z = Math.PI / 2
      add(new Mesh(new CylinderGeometry(0.011, 0.011, tankH * 0.72, 10), pool.copper), r + 0.07, baseY + tankH * 0.42, 0)

      if (equipmentKind === 'water-heater-tank-gas') {
        // Draft hood & flue pipe
        add(new Mesh(new CylinderGeometry(0.055, 0.11, 0.14, 16), pool.galvanizedSteel), 0, baseY + tankH + 0.07, 0)
        add(new Mesh(new CylinderGeometry(0.055, 0.055, 0.42, 16), pool.galvanizedSteel), 0, baseY + tankH + 0.34, 0)
        // Lower gas control valve
        add(new Mesh(new BoxGeometry(0.11, 0.11, 0.09), pool.darkRubber), 0, baseY + 0.30, r + 0.04)
      } else if (equipmentKind === 'water-heater-hpwh') {
        // Top compressor heat pump shroud + intake louver
        add(new Mesh(new CylinderGeometry(r + 0.008, r + 0.008, 0.36, 28), pool.galvanizedSteel), 0, baseY + tankH + 0.18, 0)
        add(new Mesh(new BoxGeometry(0.18, 0.10, 0.03), pool.darkRubber), 0, baseY + tankH + 0.18, r + 0.015)
      } else {
        // Electric junction box & element access panels
        add(new Mesh(new BoxGeometry(0.14, 0.18, 0.03), pool.galvanizedSteel), 0, baseY + 0.38, r + 0.01)
        add(new Mesh(new BoxGeometry(0.14, 0.18, 0.03), pool.galvanizedSteel), 0, baseY + 1.01, r + 0.01)
      }
      break
    }

    case 'water-heater-tankless-gas': {
      // Bottom service valves (cold, hot, gas) — in roughInOnly mode render only stubs so placed SKU doesn't Z-fight
      if (roughInOnly) {
        add(new Mesh(new CylinderGeometry(0.014, 0.014, 0.18, 10), pool.pexColdBlue), 0.10, 0.96, 0)
        add(new Mesh(new CylinderGeometry(0.014, 0.014, 0.18, 10), pool.pexHotRed), -0.10, 0.96, 0)
        add(new Mesh(new CylinderGeometry(0.015, 0.015, 0.18, 10), pool.csstYellow), 0.0, 0.96, 0)
        break
      }
      add(new Mesh(new BoxGeometry(0.38, 0.62, 0.26), pool.enamelSteel), 0, 1.35, 0)
      add(new Mesh(new BoxGeometry(0.12, 0.08, 0.02), pool.darkRubber), 0, 1.35, 0.135)
      // Top concentric vent
      add(new Mesh(new CylinderGeometry(0.045, 0.045, 0.30, 16), pool.pvcWhite), 0, 1.81, 0)
      // Bottom service valves (cold, hot, gas, condensate)
      add(new Mesh(new CylinderGeometry(0.014, 0.014, 0.16, 10), pool.pexColdBlue), 0.10, 0.96, 0)
      add(new Mesh(new CylinderGeometry(0.014, 0.014, 0.16, 10), pool.pexHotRed), -0.10, 0.96, 0)
      add(new Mesh(new CylinderGeometry(0.015, 0.015, 0.16, 10), pool.csstYellow), 0.0, 0.96, 0)
      break
    }

    case 'expansion-tank': {
      add(new Mesh(new CylinderGeometry(0.10, 0.10, 0.24, 20), pool.enamelSteel), 0, 0, 0)
      add(new Mesh(new SphereGeometry(0.10, 20, 14), pool.enamelSteel), 0, 0.12, 0)
      add(new Mesh(new SphereGeometry(0.10, 20, 14), pool.enamelSteel), 0, -0.12, 0)
      add(new Mesh(new CylinderGeometry(0.015, 0.015, 0.07, 10), pool.brass), 0, 0.23, 0)
      break
    }

    case 'main-shutoff-prv': {
      // Copper riser + full-port ball valve + bell-shaped brass PRV + gauge nipple & dial
      add(new Mesh(new CylinderGeometry(0.016, 0.016, 0.56, 14), pool.copper), 0, 0, 0)
      add(new Mesh(new CylinderGeometry(0.028, 0.028, 0.08, 14), pool.brass), 0, -0.14, 0)
      add(new Mesh(new BoxGeometry(0.12, 0.015, 0.02), pool.pexColdBlue), 0.06, -0.14, 0.02)
      // PRV bell housing
      add(new Mesh(new CylinderGeometry(0.024, 0.042, 0.12, 16), pool.brass), 0.06, 0.04, 0).rotation.z = -Math.PI / 2
      // Brass gauge tee nipple + pressure gauge dial
      add(new Mesh(new CylinderGeometry(0.009, 0.009, 0.046, 12), pool.brass), 0, 0.16, 0.022).rotation.x = Math.PI / 2
      add(new Mesh(new CylinderGeometry(0.036, 0.036, 0.024, 18), pool.chrome), 0, 0.16, 0.045).rotation.x = Math.PI / 2
      break
    }

    case 'water-softener': {
      // Resin cylinder tank + control head + square salt brine tank + connecting brine draw tube
      add(new Mesh(new CylinderGeometry(0.14, 0.14, 1.24, 22), pool.enamelBlue), -0.22, 0.62, 0)
      add(new Mesh(new BoxGeometry(0.18, 0.16, 0.16), pool.darkRubber), -0.22, 1.32, 0)
      add(new Mesh(new BoxGeometry(0.38, 0.92, 0.38), pool.pvcWhite), 0.22, 0.46, 0)
      add(new Mesh(new BoxGeometry(0.40, 0.04, 0.40), pool.darkRubber), 0.22, 0.94, 0)
      // Brine draw line connecting control head across to brine tank lid
      add(new Mesh(new CylinderGeometry(0.008, 0.008, 0.42, 10), pool.pexColdBlue), -0.02, 1.28, -0.04).rotation.z = Math.PI / 2
      add(new Mesh(new CylinderGeometry(0.008, 0.008, 0.36, 10), pool.pexColdBlue), 0.18, 1.11, -0.04)
      break
    }

    case 'sump-pump':
    case 'sewage-ejector': {
      const r = equipmentKind === 'sewage-ejector' ? 0.28 : 0.24
      add(new Mesh(new CylinderGeometry(r, r * 0.92, 0.62, 24), pool.absBlack), 0, 0.31, 0)
      add(new Mesh(new CylinderGeometry(r + 0.02, r + 0.02, 0.03, 24), pool.castIron), 0, 0.63, 0)
      // Discharge PVC riser + brass check valve
      add(new Mesh(new CylinderGeometry(0.028, 0.028, 0.65, 14), pool.pvcWhite), 0.08, 0.95, 0)
      add(new Mesh(new CylinderGeometry(0.038, 0.038, 0.11, 14), pool.darkRubber), 0.08, 0.85, 0)
      if (equipmentKind === 'sewage-ejector') {
        // Dedicated 2" vent pipe on sealed sewage ejector cover
        add(new Mesh(new CylinderGeometry(0.028, 0.028, 0.65, 14), pool.ventGreen), -0.09, 0.95, 0)
      }
      break
    }

    case 'recirc-pump': {
      add(new Mesh(new CylinderGeometry(0.065, 0.065, 0.16, 18), pool.pexRecircOrange), 0, 0, 0).rotation.z = Math.PI / 2
      add(new Mesh(new CylinderGeometry(0.055, 0.055, 0.09, 18), pool.brass), -0.09, 0, 0)
      add(new Mesh(new BoxGeometry(0.08, 0.07, 0.06), pool.darkRubber), 0.02, 0.08, 0)
      break
    }

    case 'gas-meter': {
      // Utility gas meter box + dual riser pipes + regulator
      add(new Mesh(new BoxGeometry(0.32, 0.36, 0.22), pool.galvanizedSteel), 0, 0, 0)
      add(new Mesh(new CylinderGeometry(0.018, 0.018, 0.45, 12), pool.blackIron), -0.11, 0.32, 0)
      add(new Mesh(new CylinderGeometry(0.018, 0.018, 0.45, 12), pool.blackIron), 0.11, 0.32, 0)
      add(new Mesh(new TorusGeometry(0.045, 0.014, 10, 18), pool.galvanizedSteel), -0.11, 0.35, 0.03)
      break
    }

    case 'backwater-valve': {
      add(new Mesh(new CylinderGeometry(0.062, 0.062, 0.34, 18), pool.pvcWhite), 0, 0, 0).rotation.z = Math.PI / 2
      add(new Mesh(new CylinderGeometry(0.075, 0.075, 0.14, 18), pool.pvcWhite), 0, 0.08, 0)
      add(new Mesh(new CylinderGeometry(0.08, 0.08, 0.03, 18), pool.absBlack), 0, 0.16, 0)
      break
    }

    case 'catch-basin': {
      // Precast concrete 24"x24" vault below grade (y=0 at rim) + cast-iron slotted traffic grate + knock-out boots
      const depth =
        typeof structureDepthM === 'number' && Number.isFinite(structureDepthM)
          ? Math.max(0.4, structureDepthM)
          : 1.22
      const w = 0.61
      add(new Mesh(new BoxGeometry(w, depth, w), pool.precastConcrete), 0, -depth / 2, 0)
      // Perimeter cast-iron frame collar at rim
      add(new Mesh(new BoxGeometry(w + 0.05, 0.04, w + 0.05), pool.stormGrateIron), 0, 0.01, 0)
      // Slotted ductile-iron traffic grate bars
      for (let i = -2; i <= 2; i++) {
        add(new Mesh(new BoxGeometry(w - 0.08, 0.02, 0.032), pool.castIron), 0, 0.03, i * 0.095)
      }
      // Side outlet & inlet rubber pipe boots at invert
      const bootY = -Math.min(depth - 0.25, 0.76)
      add(new Mesh(new CylinderGeometry(0.095, 0.095, 0.14, 16), pool.darkRubber), w / 2 + 0.04, bootY, 0).rotation.z =
        Math.PI / 2
      add(new Mesh(new CylinderGeometry(0.095, 0.095, 0.14, 16), pool.darkRubber), -w / 2 - 0.04, bootY + 0.04, 0).rotation.z =
        Math.PI / 2
      break
    }

    case 'drop-inlet': {
      // Compact 18"x18" yard / curb drop inlet basin + domed/bar cast-iron grate + side outlet bell
      const depth =
        typeof structureDepthM === 'number' && Number.isFinite(structureDepthM)
          ? Math.max(0.35, structureDepthM)
          : 0.91
      const w = 0.46
      add(new Mesh(new BoxGeometry(w, depth, w), pool.precastConcrete), 0, -depth / 2, 0)
      add(new Mesh(new BoxGeometry(w + 0.04, 0.035, w + 0.04), pool.stormGrateIron), 0, 0.008, 0)
      for (let i = -2; i <= 2; i++) {
        add(new Mesh(new BoxGeometry(0.025, 0.02, w - 0.06), pool.castIron), i * 0.075, 0.026, 0)
      }
      const bootY = -Math.min(depth - 0.18, 0.66)
      add(new Mesh(new CylinderGeometry(0.08, 0.08, 0.12, 16), pool.hdpeCorrugated), w / 2 + 0.04, bootY, 0).rotation.z =
        Math.PI / 2
      break
    }

    case 'drywell': {
      // Perforated 48" diameter precast concrete seepage well + crushed-stone surround + manhole inspection lid
      const depth =
        typeof structureDepthM === 'number' && Number.isFinite(structureDepthM)
          ? Math.max(0.6, structureDepthM)
          : 1.83
      const r = 0.61
      // Outer crushed-stone gravel envelope ring
      add(new Mesh(new CylinderGeometry(r + 0.24, r + 0.24, depth * 0.85, 24), pool.gravelBed), 0, -depth * 0.57, 0)
      // Precast concrete cylinder body
      add(new Mesh(new CylinderGeometry(r, r, depth, 24), pool.precastConcrete), 0, -depth / 2, 0)
      // Tapered cone top & cast-iron inspection cover at grade
      add(new Mesh(new CylinderGeometry(0.32, r, 0.22, 24), pool.precastConcrete), 0, -0.11, 0)
      add(new Mesh(new CylinderGeometry(0.34, 0.34, 0.04, 20), pool.stormGrateIron), 0, 0.01, 0)
      // Inlet stub boot clamped safely inside the cylinder body even at shallow burial depth
      const bootY = -Math.min(depth - 0.2, 0.76)
      add(new Mesh(new CylinderGeometry(0.095, 0.095, 0.18, 16), pool.hdpeCorrugated), -r - 0.06, bootY, 0).rotation.z =
        Math.PI / 2
      break
    }

    case 'infiltration-chamber': {
      // Subsurface arched corrugated polypropylene chamber (SC-740 class) on crushed-stone bedding
      // Minimum 0.72 m depth keeps the 0.684 m arch crown + stiffening ribs safely below the y=0 grade lid
      const depth =
        typeof structureDepthM === 'number' && Number.isFinite(structureDepthM)
          ? Math.max(0.72, structureDepthM)
          : 0.76
      const w = 1.3
      const len = 2.13
      // Crushed-stone aggregate bedding foundation
      add(new Mesh(new BoxGeometry(w + 0.36, 0.22, len + 0.36), pool.gravelBed), 0, -depth - 0.11, 0)
      // Arched half-cylinder chamber shell: Rx(pi/2)*Ry(pi/2) maps local (x in [0,R], y in [-len/2,len/2], z in [-R,R])
      // to upright arch sitting on the gravel bed (X in [-R,R], Y in [0,+R], Z in [-len/2,len/2])
      const arch = add(
        new Mesh(new CylinderGeometry(w / 2, w / 2, len, 20, 1, false, 0, Math.PI), pool.hdpeCorrugated),
        0,
        -depth,
        0,
      )
      arch.rotation.set(Math.PI / 2, Math.PI / 2, 0)
      // Structural stiffening corrugation ribs along length
      for (let i = -3; i <= 3; i++) {
        const rib = add(
          new Mesh(new TorusGeometry(w / 2 + 0.012, 0.022, 8, 18, Math.PI), pool.pvcGreenSdr35),
          0,
          -depth,
          i * (len / 7.5),
        )
        rib.rotation.z = 0
      }
      // Vertical 6" inspection port riser up to grade
      add(new Mesh(new CylinderGeometry(0.085, 0.085, depth, 14), pool.pvcWhite), 0, -depth / 2, len * 0.35)
      add(new Mesh(new CylinderGeometry(0.11, 0.11, 0.03, 14), pool.stormGrateIron), 0, 0.01, len * 0.35)
      break
    }
  }

  return g
}
