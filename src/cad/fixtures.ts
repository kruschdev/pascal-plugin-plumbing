/**
 * 18 Clean-Room MIT Procedural 3D CAD Builders for Residential & Commercial Plumbing Fixtures.
 * Zero React or `@pascal-app/editor` imports.
 */

import { BoxGeometry, CylinderGeometry, Group, Mesh, SphereGeometry, TorusGeometry } from 'three'
import type { FixtureKind } from '../ipc/tables'
import { createPlumbingMaterialPool } from './materials'

export function buildFixtureCad(params: { fixtureKind: FixtureKind; roughInOnly?: boolean }): Group {
  const { fixtureKind, roughInOnly = false } = params
  const pool = createPlumbingMaterialPool()
  const g = new Group()
  g.name = roughInOnly ? `plumbing-roughin-${fixtureKind}` : `plumbing-fixture-${fixtureKind}`

  const add = (mesh: Mesh, x: number, y: number, z: number) => {
    mesh.position.set(x, y, z)
    mesh.castShadow = true
    mesh.receiveShadow = true
    g.add(mesh)
    return mesh
  }

  // Compact rough-in stub-out mode when linked to a placed real-world catalog SKU / furnishing
  // so zero duplicate porcelain/cabinet/tub meshes Z-fight with the real fixture.
  if (roughInOnly && fixtureKind !== 'clothes-washer' && fixtureKind !== 'hose-bibb' && fixtureKind !== 'garbage-disposal') {
    const addAngleStop = (x: number, y: number, z: number, mat: typeof pool.pexColdBlue) => {
      // Wall escutcheon flange + quarter-turn chrome stop body + colored PEX stub-out
      add(new Mesh(new CylinderGeometry(0.026, 0.026, 0.008, 14), pool.chrome), x, y, z - 0.04).rotation.x = Math.PI / 2
      add(new Mesh(new CylinderGeometry(0.011, 0.011, 0.075, 10), mat), x, y, z - 0.01).rotation.x = Math.PI / 2
      add(new Mesh(new CylinderGeometry(0.014, 0.014, 0.032, 12), pool.chrome), x, y + 0.012, z + 0.02)
      add(new Mesh(new BoxGeometry(0.036, 0.008, 0.014), pool.chrome), x, y + 0.028, z + 0.028)
    }

    switch (fixtureKind) {
      case 'water-closet': {
        // 3" PVC closet flange on floor + rear-left 1/2" cold-water angle stop (no hot water!)
        add(new Mesh(new CylinderGeometry(0.088, 0.088, 0.016, 20), pool.pvcWhite), 0, 0.008, 0)
        add(new Mesh(new CylinderGeometry(0.045, 0.045, 0.14, 16), pool.pvcWhite), 0, 0.07, 0)
        addAngleStop(-0.14, 0.15, -0.22, pool.pexColdBlue)
        return g
      }
      case 'lavatory':
      case 'bar-sink':
      case 'kitchen-sink':
      case 'laundry-sink':
      case 'mop-sink': {
        const stubY = fixtureKind === 'lavatory' ? 0.53 : fixtureKind === 'mop-sink' ? 0.28 : 0.46
        const wallZ = fixtureKind === 'kitchen-sink' || fixtureKind === 'laundry-sink' ? -0.20 : -0.18
        // Rear DWV stub-out + hot (left) and cold (right) quarter-turn angle stops
        add(new Mesh(new CylinderGeometry(0.024, 0.024, 0.14, 14), pool.pvcWhite), 0, stubY - 0.04, wallZ + 0.04).rotation.x = Math.PI / 2
        add(new Mesh(new CylinderGeometry(0.036, 0.036, 0.01, 14), pool.chrome), 0, stubY - 0.04, wallZ - 0.02).rotation.x = Math.PI / 2
        addAngleStop(-0.08, stubY, wallZ, pool.pexHotRed)
        addAngleStop(0.08, stubY, wallZ, pool.pexColdBlue)
        return g
      }
      case 'bathtub':
      case 'shower':
      case 'tub-shower-combo': {
        // Floor drain waste hub + concealed brass pressure-balance rough-in valve body w/ hot & cold drops
        add(new Mesh(new CylinderGeometry(0.042, 0.042, 0.10, 16), pool.pvcWhite), 0, 0.05, 0)
        add(new Mesh(new CylinderGeometry(0.055, 0.055, 0.014, 16), pool.chrome), 0, 0.012, 0)
        const valveY = fixtureKind === 'shower' ? 1.12 : 0.84
        const valveZ = fixtureKind === 'shower' ? -0.40 : -0.32
        add(new Mesh(new BoxGeometry(0.11, 0.08, 0.05), pool.brass), 0, valveY, valveZ)
        add(new Mesh(new CylinderGeometry(0.009, 0.009, valveY - 0.1, 10), pool.pexHotRed), -0.08, (valveY + 0.1) / 2, valveZ)
        add(new Mesh(new CylinderGeometry(0.009, 0.009, valveY - 0.1, 10), pool.pexColdBlue), 0.08, (valveY + 0.1) / 2, valveZ)
        return g
      }
      case 'dishwasher': {
        // Hot-water-only angle stop + indirect drain barb stub-out
        addAngleStop(-0.08, 0.40, -0.20, pool.pexHotRed)
        add(new Mesh(new CylinderGeometry(0.018, 0.018, 0.10, 12), pool.pvcWhite), 0.06, 0.36, -0.18).rotation.x = Math.PI / 2
        return g
      }
      case 'bidet': {
        add(new Mesh(new CylinderGeometry(0.036, 0.036, 0.10, 14), pool.pvcWhite), 0, 0.05, 0)
        addAngleStop(-0.08, 0.20, -0.20, pool.pexHotRed)
        addAngleStop(0.08, 0.20, -0.20, pool.pexColdBlue)
        return g
      }
      case 'urinal': {
        add(new Mesh(new CylinderGeometry(0.030, 0.030, 0.12, 14), pool.pvcWhite), 0, 0.46, -0.10).rotation.x = Math.PI / 2
        addAngleStop(0, 0.96, -0.10, pool.pexColdBlue)
        return g
      }
      case 'drinking-fountain': {
        add(new Mesh(new CylinderGeometry(0.022, 0.022, 0.10, 12), pool.pvcWhite), 0, 0.48, -0.12).rotation.x = Math.PI / 2
        addAngleStop(0.06, 0.56, -0.12, pool.pexColdBlue)
        return g
      }
      case 'floor-drain':
      case 'grease-interceptor':
        break
    }
  }

  switch (fixtureKind) {
    case 'water-closet': {
      // Base pedestal, elongated bowl, rear bowl-to-tank deck bridge, tank, chrome flush lever, cold supply riser
      add(new Mesh(new CylinderGeometry(0.14, 0.17, 0.36, 20), pool.porcelain), 0, 0.18, 0.06)
      add(new Mesh(new CylinderGeometry(0.19, 0.15, 0.12, 22), pool.porcelain), 0, 0.38, 0.12)
      add(new Mesh(new BoxGeometry(0.24, 0.10, 0.18), pool.porcelain), 0, 0.38, -0.08)
      add(new Mesh(new BoxGeometry(0.40, 0.38, 0.19), pool.porcelain), 0, 0.56, -0.18)
      add(new Mesh(new BoxGeometry(0.42, 0.03, 0.21), pool.porcelain), 0, 0.76, -0.18)
      add(new Mesh(new BoxGeometry(0.06, 0.015, 0.02), pool.chrome), -0.15, 0.68, -0.075)
      add(new Mesh(new CylinderGeometry(0.010, 0.010, 0.29, 10), pool.chrome), -0.14, 0.245, -0.21)
      break
    }

    case 'lavatory':
    case 'bar-sink': {
      const w = fixtureKind === 'bar-sink' ? 0.46 : 0.60
      const d = fixtureKind === 'bar-sink' ? 0.44 : 0.48
      // Counter/basin deck + faucet + chrome P-trap & dual supply risers connected solidly to underside
      add(new Mesh(new BoxGeometry(w, 0.08, d), pool.porcelain), 0, 0.80, 0)
      add(new Mesh(new CylinderGeometry(0.14, 0.10, 0.16, 20), pool.porcelain), 0, 0.70, 0.02)
      add(new Mesh(new CylinderGeometry(0.016, 0.018, 0.14, 12), pool.chrome), 0, 0.89, -d * 0.34)
      add(new Mesh(new CylinderGeometry(0.012, 0.012, 0.12, 12), pool.chrome), 0, 0.94, -d * 0.22).rotation.x = Math.PI / 2
      // Under-sink drain tailpiece, oriented YZ P-trap U-bend, trap arm, and H/C supply risers up to counter deck
      add(new Mesh(new CylinderGeometry(0.020, 0.020, 0.26, 12), pool.pvcWhite), 0, 0.50, 0)
      const pTrap = add(new Mesh(new TorusGeometry(0.045, 0.019, 10, 16, Math.PI), pool.pvcWhite), 0, 0.37, -0.045)
      pTrap.rotation.set(Math.PI, Math.PI / 2, 0)
      add(new Mesh(new CylinderGeometry(0.019, 0.019, 0.10, 12), pool.pvcWhite), 0, 0.37, -0.14).rotation.x = Math.PI / 2
      add(new Mesh(new CylinderGeometry(0.009, 0.009, 0.40, 8), pool.pexHotRed), -0.10, 0.59, -0.14)
      add(new Mesh(new CylinderGeometry(0.009, 0.009, 0.40, 8), pool.pexColdBlue), 0.10, 0.59, -0.14)
      break
    }

    case 'kitchen-sink':
    case 'laundry-sink': {
      const isKitchen = fixtureKind === 'kitchen-sink'
      const w = isKitchen ? 0.84 : 0.62
      add(new Mesh(new BoxGeometry(w, 0.05, 0.54), pool.chrome), 0, 0.88, 0)
      add(new Mesh(new BoxGeometry(w - 0.08, 0.22, 0.44), pool.galvanizedSteel), 0, 0.75, 0)
      // High-arc gooseneck faucet
      add(new Mesh(new CylinderGeometry(0.018, 0.022, 0.24, 14), pool.chrome), 0, 1.01, -0.21)
      add(new Mesh(new TorusGeometry(0.08, 0.014, 10, 18, Math.PI), pool.chrome), 0, 1.13, -0.13).rotation.y = Math.PI / 2
      // Drain tailpiece & H/C supply risers
      add(new Mesh(new CylinderGeometry(0.024, 0.024, 0.28, 12), pool.pvcWhite), 0, 0.52, 0)
      add(new Mesh(new CylinderGeometry(0.010, 0.010, 0.36, 8), pool.pexHotRed), -0.12, 0.58, -0.16)
      add(new Mesh(new CylinderGeometry(0.010, 0.010, 0.36, 8), pool.pexColdBlue), 0.12, 0.58, -0.16)
      break
    }

    case 'bathtub':
    case 'tub-shower-combo': {
      add(new Mesh(new BoxGeometry(1.52, 0.46, 0.76), pool.porcelain), 0, 0.23, 0)
      add(new Mesh(new BoxGeometry(1.36, 0.34, 0.60), pool.enamelSteel), 0, 0.31, 0)
      // Continuous vertical copper rough-in riser tying tub deck -> tub spout -> mixing valve (-> shower arm)
      if (fixtureKind === 'tub-shower-combo') {
        add(new Mesh(new CylinderGeometry(0.012, 0.012, 1.76, 10), pool.copper), -0.75, 1.12, 0)
      } else {
        add(new Mesh(new CylinderGeometry(0.012, 0.012, 0.66, 10), pool.copper), -0.75, 0.57, 0)
      }
      // Mixing valve trim & tub spout at head end
      add(new Mesh(new CylinderGeometry(0.055, 0.055, 0.025, 16), pool.chrome), -0.74, 0.86, 0).rotation.z = Math.PI / 2
      add(new Mesh(new CylinderGeometry(0.018, 0.018, 0.14, 12), pool.chrome), -0.69, 0.62, 0).rotation.z = Math.PI / 2
      if (fixtureKind === 'tub-shower-combo') {
        // Horizontal chrome shower arm + angled shower head
        add(new Mesh(new CylinderGeometry(0.011, 0.011, 0.15, 10), pool.chrome), -0.69, 1.98, 0).rotation.z = Math.PI / 2
        add(new Mesh(new CylinderGeometry(0.045, 0.025, 0.06, 16), pool.chrome), -0.63, 1.96, 0).rotation.z = -Math.PI / 4
      }
      break
    }

    case 'shower': {
      add(new Mesh(new BoxGeometry(0.96, 0.10, 0.96), pool.porcelain), 0, 0.05, 0)
      add(new Mesh(new CylinderGeometry(0.055, 0.055, 0.02, 16), pool.chrome), 0, 0.105, 0)
      // Full-height rough-in riser from shower base up to shower arm & head
      add(new Mesh(new CylinderGeometry(0.014, 0.014, 1.94, 12), pool.copper), 0, 1.03, -0.45)
      add(new Mesh(new CylinderGeometry(0.06, 0.06, 0.025, 18), pool.chrome), 0, 1.15, -0.43).rotation.x = Math.PI / 2
      add(new Mesh(new CylinderGeometry(0.011, 0.011, 0.14, 10), pool.chrome), 0, 1.99, -0.39).rotation.x = Math.PI / 2
      add(new Mesh(new CylinderGeometry(0.055, 0.024, 0.06, 16), pool.chrome), 0, 1.97, -0.33).rotation.x = Math.PI / 4
      break
    }

    case 'clothes-washer': {
      // Recessed washer outlet box + red/blue quarter-turn ball valves + 2" standpipe
      add(new Mesh(new BoxGeometry(0.24, 0.22, 0.10), pool.pvcWhite), 0, 0, 0)
      add(new Mesh(new CylinderGeometry(0.018, 0.018, 0.06, 10), pool.pexHotRed), -0.06, 0.02, 0.03)
      add(new Mesh(new CylinderGeometry(0.018, 0.018, 0.06, 10), pool.pexColdBlue), 0.06, 0.02, 0.03)
      add(new Mesh(new CylinderGeometry(0.029, 0.029, 0.65, 14), pool.pvcWhite), 0, -0.42, 0)
      break
    }

    case 'dishwasher': {
      add(new Mesh(new BoxGeometry(0.58, 0.82, 0.56), pool.galvanizedSteel), 0, 0.41, 0)
      add(new Mesh(new BoxGeometry(0.46, 0.04, 0.03), pool.chrome), 0, 0.74, 0.29)
      break
    }

    case 'garbage-disposal': {
      add(new Mesh(new CylinderGeometry(0.095, 0.085, 0.30, 18), pool.absBlack), 0, 0, 0)
      add(new Mesh(new CylinderGeometry(0.048, 0.048, 0.05, 16), pool.chrome), 0, 0.17, 0)
      add(new Mesh(new CylinderGeometry(0.020, 0.020, 0.10, 12), pool.pvcWhite), 0.11, 0.02, 0).rotation.z = Math.PI / 2
      break
    }

    case 'hose-bibb': {
      // Frost-proof 12" stem + brass flange + angled sillcock + vacuum breaker cap
      add(new Mesh(new CylinderGeometry(0.014, 0.014, 0.30, 12), pool.copper), 0, 0, -0.12).rotation.x = Math.PI / 2
      add(new Mesh(new CylinderGeometry(0.038, 0.038, 0.016, 16), pool.brass), 0, 0, 0.02).rotation.x = Math.PI / 2
      add(new Mesh(new CylinderGeometry(0.018, 0.018, 0.09, 12), pool.brass), 0, -0.02, 0.07).rotation.x = Math.PI / 3
      add(new Mesh(new CylinderGeometry(0.022, 0.022, 0.03, 14), pool.chrome), 0, 0.035, 0.05) // Anti-siphon vacuum breaker
      add(new Mesh(new TorusGeometry(0.032, 0.008, 8, 16), pool.pexColdBlue), 0, 0.01, 0.11) // Handwheel
      break
    }

    case 'floor-drain': {
      add(new Mesh(new CylinderGeometry(0.08, 0.08, 0.02, 20), pool.chrome), 0, 0.01, 0)
      add(new Mesh(new CylinderGeometry(0.032, 0.032, 0.22, 16), pool.castIron), 0, -0.11, 0)
      break
    }

    case 'bidet': {
      add(new Mesh(new CylinderGeometry(0.14, 0.15, 0.36, 20), pool.porcelain), 0, 0.18, 0)
      add(new Mesh(new SphereGeometry(0.18, 18, 12), pool.porcelain), 0, 0.34, 0.04)
      add(new Mesh(new CylinderGeometry(0.014, 0.014, 0.08, 12), pool.chrome), 0, 0.42, -0.15)
      break
    }

    case 'urinal': {
      add(new Mesh(new BoxGeometry(0.36, 0.56, 0.28), pool.porcelain), 0, 0.65, 0)
      add(new Mesh(new CylinderGeometry(0.025, 0.025, 0.24, 14), pool.chrome), 0, 1.05, -0.08)
      add(new Mesh(new BoxGeometry(0.10, 0.02, 0.02), pool.chrome), 0.06, 1.08, -0.08)
      break
    }

    case 'mop-sink': {
      add(new Mesh(new BoxGeometry(0.61, 0.28, 0.61), pool.porcelain), 0, 0.14, 0)
      add(new Mesh(new CylinderGeometry(0.045, 0.045, 0.02, 14), pool.chrome), 0, 0.05, 0)
      // Stainless wall guard backing connecting basin rim up to service faucet body
      add(new Mesh(new BoxGeometry(0.32, 0.48, 0.02), pool.galvanizedSteel), 0, 0.50, -0.30)
      add(new Mesh(new BoxGeometry(0.22, 0.06, 0.08), pool.chrome), 0, 0.68, -0.28)
      break
    }

    case 'drinking-fountain': {
      add(new Mesh(new BoxGeometry(0.46, 0.48, 0.42), pool.galvanizedSteel), 0, 0.72, 0)
      add(new Mesh(new CylinderGeometry(0.014, 0.014, 0.09, 10), pool.chrome), 0.10, 0.99, 0.08)
      break
    }

    case 'grease-interceptor': {
      add(new Mesh(new BoxGeometry(0.84, 0.46, 0.56), pool.enamelBlue), 0, 0.23, 0)
      add(new Mesh(new BoxGeometry(0.86, 0.04, 0.58), pool.castIron), 0, 0.48, 0)
      add(new Mesh(new CylinderGeometry(0.042, 0.042, 0.14, 14), pool.castIron), -0.48, 0.30, 0).rotation.z = Math.PI / 2
      add(new Mesh(new CylinderGeometry(0.042, 0.042, 0.14, 14), pool.castIron), 0.48, 0.26, 0).rotation.z = Math.PI / 2
      break
    }
  }

  return g
}
