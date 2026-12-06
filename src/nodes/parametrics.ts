/**
 * Auto-derived Pascal Inspector Parametrics for all 4 `plumbing:*` node kinds.
 */

import type { ParametricDescriptor } from '@pascal-app/core'
import { getEquipmentElectricalDemand, getFixtureElectricalDemand } from '../ipc/framing-interop'
import { STORM_STRUCTURE_DEFAULT_SPECS } from '../ipc/storm-drain'
import { type EquipmentKind, FIXTURE_SPECS, type FixtureKind, isStormEquipmentKind, round2 } from '../ipc/tables'
import { EquipmentKindEnum, type PlumbingEquipmentNode } from './equipment'
import { FixtureKindEnum, PipeNominalSizeEnum, type PlumbingFixtureNode } from './fixture'
import { ManifoldKindEnum, type PlumbingManifoldNode } from './manifold'
import { PipeMaterialEnum, type PlumbingPipeRunNode, PlumbingSystemEnum } from './pipe-run'

export const plumbingEquipmentParametrics: ParametricDescriptor<PlumbingEquipmentNode> = {
  groups: [
    {
      label: 'Equipment & Capacity',
      fields: [
        { key: 'equipmentKind', kind: 'enum', options: [...EquipmentKindEnum.options] },
        { key: 'capacityGal', kind: 'number', unit: 'gal', min: 0, max: 500, step: 5 },
        { key: 'gasBtuh', kind: 'number', unit: 'BTU/h', min: 0, max: 500000, step: 5000 },
        { key: 'watts', kind: 'number', unit: 'W', min: 0, max: 50000, step: 500 },
        { key: 'roomVolumeCuFt', kind: 'number', unit: 'cu ft', min: 0, max: 50000, step: 50, label: 'Room Volume (HPWH >= 700 cu ft)' },
      ],
    },
    {
      label: 'IPC Safety & Compliance',
      fields: [
        { key: 'hasDrainPan', kind: 'boolean', label: 'Safety Drain Pan (IPC 504.7)' },
        { key: 'hasTpDischarge', kind: 'boolean', label: 'T&P Relief Pipe (IPC 504.6)' },
        { key: 'hasExpansionTank', kind: 'boolean', label: 'Expansion Tank (IPC 607.3)' },
      ],
    },
    {
      label: 'Civil Storm-Drain Structure (SD)',
      fields: [
        { key: 'rimElevationY', kind: 'number', unit: 'm', min: -10, max: 100, step: 0.05, label: 'Rim Elevation' },
        { key: 'invertElevationY', kind: 'number', unit: 'm', min: -15, max: 100, step: 0.05, label: 'Invert Elevation' },
        { key: 'structureDepthM', kind: 'number', unit: 'm', min: 0.2, max: 10, step: 0.1, label: 'Burial Depth' },
        { key: 'sumpDepthM', kind: 'number', unit: 'm', min: 0, max: 3, step: 0.05, label: 'Sediment Sump Depth' },
        { key: 'contributingAreaSqft', kind: 'number', unit: 'sq ft', min: 0, max: 500000, step: 100, label: 'Catchment Area' },
        { key: 'runoffCoeff', kind: 'number', min: 0.05, max: 1, step: 0.05, label: 'Runoff Coeff (C)' },
        { key: 'storageVolumeCuFt', kind: 'number', unit: 'cu ft', min: 0, max: 50000, step: 10, label: 'Detention Storage' },
        { key: 'infiltrationRateInPerHr', kind: 'number', unit: 'in/hr', min: 0, max: 50, step: 0.25, label: 'Percolation Rate' },
      ],
    },
  ],
  derive: (next, patch, previous) => {
    const kind = next.equipmentKind as EquipmentKind
    const kindChanged =
      'equipmentKind' in patch &&
      patch.equipmentKind !== undefined &&
      (!previous || patch.equipmentKind !== previous.equipmentKind)
    const wattsChanged = 'watts' in patch && typeof patch.watts === 'number'
    const rimChanged =
      'rimElevationY' in patch &&
      typeof patch.rimElevationY === 'number' &&
      Number.isFinite(patch.rimElevationY) &&
      !('position' in patch)
    const posChanged =
      'position' in patch &&
      Array.isArray(patch.position) &&
      typeof patch.position[1] === 'number' &&
      Number.isFinite(patch.position[1]) &&
      (!previous || patch.position[1] !== previous.position[1]) &&
      !('rimElevationY' in patch)

    const rimSync =
      rimChanged && isStormEquipmentKind(kind)
        ? { position: [next.position[0], patch.rimElevationY as number, next.position[2]] as [number, number, number] }
        : posChanged && isStormEquipmentKind(kind)
          ? { rimElevationY: next.position[1] }
          : {}

    if (kindChanged && isStormEquipmentKind(kind)) {
      const spec = STORM_STRUCTURE_DEFAULT_SPECS[kind]
      return {
        ...rimSync,
        watts: 0,
        electricalDemand: null,
        ...(!('gasBtuh' in patch) ? { gasBtuh: 0 } : {}),
        ...(!('hasDrainPan' in patch) ? { hasDrainPan: false } : {}),
        ...(!('hasTpDischarge' in patch) ? { hasTpDischarge: false } : {}),
        ...(!('hasExpansionTank' in patch) ? { hasExpansionTank: false } : {}),
        ...(!('structureDepthM' in patch) ? { structureDepthM: spec.defaultStructureDepthM } : {}),
        ...(!('sumpDepthM' in patch) ? { sumpDepthM: spec.defaultSumpDepthM } : {}),
        ...(!('storageVolumeCuFt' in patch) ? { storageVolumeCuFt: spec.defaultStorageVolumeCuFt } : {}),
        ...(!('contributingAreaSqft' in patch) ? { contributingAreaSqft: spec.isInlet ? 1200 : 0 } : {}),
      }
    }

    if (kindChanged && !wattsChanged) {
      const demand = getEquipmentElectricalDemand(kind)
      const defaultGasBtuh =
        kind === 'water-heater-tank-gas'
          ? 40000
          : kind === 'water-heater-tankless-gas'
            ? 199000
            : 0
      return {
        ...rimSync,
        watts: demand?.loadVa ?? 0,
        electricalDemand: demand,
        ...(!('gasBtuh' in patch) ? { gasBtuh: defaultGasBtuh } : {}),
      }
    }

    if (kindChanged || wattsChanged) {
      const customWatts = typeof next.watts === 'number' && next.watts > 0 ? next.watts : undefined
      const demand = getEquipmentElectricalDemand(kind, customWatts)
      return {
        ...rimSync,
        watts: demand ? (customWatts ?? demand.loadVa) : (wattsChanged ? next.watts : 0),
        electricalDemand: demand,
      }
    }

    return rimSync
  },
}

export const plumbingManifoldParametrics: ParametricDescriptor<PlumbingManifoldNode> = {
  groups: [
    {
      label: 'Manifold Configuration',
      fields: [
        { key: 'manifoldKind', kind: 'enum', options: [...ManifoldKindEnum.options], display: 'segmented' },
        { key: 'portCount', kind: 'number', min: 4, max: 36, step: 2 },
        { key: 'coverRemoved', kind: 'boolean', label: 'Expose Open Manifold Valves' },
      ],
    },
  ],
}

export const plumbingFixtureParametrics: ParametricDescriptor<PlumbingFixtureNode> = {
  groups: [
    {
      label: 'Fixture & IPC Units',
      fields: [
        { key: 'fixtureKind', kind: 'enum', options: [...FixtureKindEnum.options] },
        { key: 'dfu', kind: 'number', unit: 'DFU', min: 0, max: 20, step: 0.5 },
        { key: 'wsfuCold', kind: 'number', unit: 'WSFU', min: 0, max: 20, step: 0.5 },
        { key: 'wsfuHot', kind: 'number', unit: 'WSFU', min: 0, max: 20, step: 0.5 },
      ],
    },
    {
      label: 'Rough-In Sizing & Protection',
      fields: [
        { key: 'hasPTrap', kind: 'boolean', label: 'P-Trap Installed (IPC 1002.1)' },
        { key: 'hasVacuumBreaker', kind: 'boolean', label: 'Anti-Siphon Vacuum Breaker' },
      ],
    },
  ],
  derive: (next, patch, previous) => {
    const kind = next.fixtureKind as FixtureKind
    const spec = FIXTURE_SPECS[kind]
    const kindChanged =
      'fixtureKind' in patch &&
      patch.fixtureKind !== undefined &&
      (!previous || patch.fixtureKind !== previous.fixtureKind)

    if (kindChanged && spec) {
      const wsfuCold = 'wsfuCold' in patch ? next.wsfuCold : spec.wsfuCold
      const wsfuHot = 'wsfuHot' in patch ? next.wsfuHot : spec.wsfuHot
      const wsfuTotal =
        'wsfuTotal' in patch
          ? next.wsfuTotal
          : 'wsfuCold' in patch || 'wsfuHot' in patch
            ? round2(wsfuCold + wsfuHot)
            : spec.wsfuTotal
      return {
        ...(!('dfu' in patch) ? { dfu: spec.dfuIpc } : {}),
        wsfuCold,
        wsfuHot,
        wsfuTotal,
        ...(!('trapSize' in patch) ? { trapSize: spec.minTrapIn } : {}),
        ...(!('drainSize' in patch) ? { drainSize: spec.minDrainIn } : {}),
        ...(!('ventSize' in patch) ? { ventSize: spec.minVentIn } : {}),
        ...(!('supplySize' in patch) ? { supplySize: spec.supplySizeIn } : {}),
        ...(!('hasPTrap' in patch) ? { hasPTrap: spec.needsPTrap } : {}),
        ...(!('hasVacuumBreaker' in patch) ? { hasVacuumBreaker: kind === 'hose-bibb' } : {}),
        electricalDemand: getFixtureElectricalDemand(kind),
      }
    }

    if (('wsfuCold' in patch || 'wsfuHot' in patch) && !('wsfuTotal' in patch)) {
      return {
        wsfuTotal: round2(next.wsfuCold + next.wsfuHot),
      }
    }

    return {}
  },
}

export const plumbingPipeRunParametrics: ParametricDescriptor<PlumbingPipeRunNode> = {
  groups: [
    {
      label: 'System & Material',
      fields: [
        { key: 'system', kind: 'enum', options: [...PlumbingSystemEnum.options] },
        { key: 'material', kind: 'enum', options: [...PipeMaterialEnum.options] },
        { key: 'nominalSize', kind: 'enum', options: [...PipeNominalSizeEnum.options] },
      ],
    },
    {
      label: 'Slope, Loads & Framing Bore Visualization',
      fields: [
        { key: 'slopeInPerFt', kind: 'number', unit: 'in/ft', min: 0, max: 2, step: 0.125 },
        { key: 'trapArmLengthFt', kind: 'number', unit: 'ft', min: 0, max: 50, step: 0.5 },
        { key: 'dfuLoad', kind: 'number', unit: 'DFU', min: 0, max: 1000, step: 1 },
        { key: 'wsfuLoad', kind: 'number', unit: 'WSFU', min: 0, max: 1000, step: 0.5 },
        { key: 'gasBtuh', kind: 'number', unit: 'BTU/h', min: 0, max: 2000000, step: 5000 },
        { key: 'hasCleanout', kind: 'boolean', label: 'Cleanout Installed (IPC 708.1)' },
        { key: 'hasSedimentTrap', kind: 'boolean', label: 'Gas Drip Leg (IFGC 408.4)' },
        { key: 'isMainVentStack', kind: 'boolean', label: 'Main Vent Stack Through Roof (IPC 903.1)' },
        { key: 'isHorizontalSanTee', kind: 'boolean', label: 'Horizontal Sanitary Tee (Flagged per IPC 706.3)' },
        { key: 'showFramingPenetrations', kind: 'boolean', label: 'Show 3D Stud Bore Rings & Nail Plates' },
        { key: 'contributingAreaSqft', kind: 'number', unit: 'sq ft', min: 0, max: 500000, step: 100, label: 'Storm Catchment Area (SD)' },
        { key: 'stormFlowCfs', kind: 'number', unit: 'CFS', min: 0, max: 500, step: 0.05, label: 'Storm Peak Flow (SD)' },
        { key: 'hasConcreteBlanket', kind: 'boolean', label: 'Concrete Blanket Encasement (Shallow Cover)' },
      ],
    },
  ],
  derive: (next, patch, previous) => {
    const sysChanged =
      'system' in patch &&
      patch.system !== undefined &&
      (!previous || patch.system !== previous.system)
    if (sysChanged && next.system === 'storm-drain') {
      return {
        ...(!('material' in patch) ? { material: 'hdpe-storm' as const } : {}),
        ...(!('nominalSize' in patch) ? { nominalSize: '6"' as const } : {}),
        ...(!('showFramingPenetrations' in patch) ? { showFramingPenetrations: false } : {}),
        ...(!('xraySubSlab' in patch) ? { xraySubSlab: true } : {}),
      }
    }
    if (sysChanged && previous?.system === 'storm-drain' && next.system !== 'storm-drain') {
      const allowedMaterialsBySystem: Record<string, ReadonlySet<string>> = {
        'cold-water': new Set(['pex-a', 'pex-b', 'copper-l', 'copper-m', 'cpvc']),
        'hot-water': new Set(['pex-a', 'pex-b', 'copper-l', 'copper-m', 'cpvc']),
        'hot-recirc': new Set(['pex-a', 'pex-b', 'copper-l', 'copper-m', 'cpvc']),
        'dwv-drain': new Set(['pvc-dwv', 'abs-dwv', 'cast-iron']),
        'dwv-vent': new Set(['pvc-dwv', 'abs-dwv', 'cast-iron']),
        'fuel-gas': new Set(['black-iron', 'csst', 'copper-l']),
        condensate: new Set(['pvc-dwv', 'cpvc', 'copper-l']),
        'dryer-vent': new Set(['rigid-aluminum']),
      }
      const allowedSizesBySystem: Record<string, ReadonlySet<string>> = {
        'cold-water': new Set(['1/2"', '3/4"', '1"', '1-1/4"', '1-1/2"', '2"']),
        'hot-water': new Set(['1/2"', '3/4"', '1"', '1-1/4"', '1-1/2"', '2"']),
        'hot-recirc': new Set(['1/2"', '3/4"', '1"']),
        'dwv-drain': new Set(['1-1/4"', '1-1/2"', '2"', '3"', '4"', '6"']),
        'dwv-vent': new Set(['1-1/4"', '1-1/2"', '2"', '3"', '4"']),
        'fuel-gas': new Set(['1/2"', '3/4"', '1"', '1-1/4"', '1-1/2"', '2"']),
        condensate: new Set(['3/4"', '1"', '1-1/4"']),
        'dryer-vent': new Set(['4"']),
      }
      const defaultMat =
        next.system === 'dwv-drain' || next.system === 'dwv-vent'
          ? ('pvc-dwv' as const)
          : next.system === 'fuel-gas'
            ? ('black-iron' as const)
            : next.system === 'dryer-vent'
              ? ('rigid-aluminum' as const)
              : next.system === 'condensate'
                ? ('pvc-dwv' as const)
                : ('pex-a' as const)
      const defaultSize =
        next.system === 'dwv-drain'
          ? ('3"' as const)
          : next.system === 'dwv-vent'
            ? ('2"' as const)
            : next.system === 'dryer-vent'
              ? ('4"' as const)
              : next.system === 'fuel-gas' || next.system === 'condensate'
                ? ('3/4"' as const)
                : ('1/2"' as const)
      const matInvalid = !allowedMaterialsBySystem[next.system]?.has(next.material)
      const sizeInvalid = !allowedSizesBySystem[next.system]?.has(next.nominalSize)
      return {
        ...(!('material' in patch) && matInvalid ? { material: defaultMat } : {}),
        ...(!('nominalSize' in patch) && sizeInvalid ? { nominalSize: defaultSize } : {}),
        ...(next.system === 'dwv-vent' && !('xraySubSlab' in patch) ? { xraySubSlab: false } : {}),
      }
    }
    return {}
  },
}
