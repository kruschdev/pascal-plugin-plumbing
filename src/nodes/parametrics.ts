/**
 * Auto-derived Pascal Inspector Parametrics for all 4 `plumbing:*` node kinds.
 */

import type { ParametricDescriptor } from '@pascal-app/core'
import { getEquipmentElectricalDemand, getFixtureElectricalDemand } from '../ipc/framing-interop'
import { type EquipmentKind, FIXTURE_SPECS, type FixtureKind, round2 } from '../ipc/tables'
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
  ],
  derive: (next, patch, previous) => {
    const kind = next.equipmentKind as EquipmentKind
    const kindChanged =
      'equipmentKind' in patch &&
      patch.equipmentKind !== undefined &&
      (!previous || patch.equipmentKind !== previous.equipmentKind)
    const wattsChanged = 'watts' in patch && typeof patch.watts === 'number'

    if (kindChanged && !wattsChanged) {
      const demand = getEquipmentElectricalDemand(kind)
      const defaultGasBtuh =
        kind === 'water-heater-tank-gas'
          ? 40000
          : kind === 'water-heater-tankless-gas'
            ? 199000
            : 0
      return {
        watts: demand?.loadVa ?? 0,
        electricalDemand: demand,
        ...(!('gasBtuh' in patch) ? { gasBtuh: defaultGasBtuh } : {}),
      }
    }

    if (kindChanged || wattsChanged) {
      const customWatts = typeof next.watts === 'number' && next.watts > 0 ? next.watts : undefined
      const demand = getEquipmentElectricalDemand(kind, customWatts)
      return {
        watts: demand ? (customWatts ?? demand.loadVa) : (wattsChanged ? next.watts : 0),
        electricalDemand: demand,
      }
    }

    return {}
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
      ],
    },
  ],
}
