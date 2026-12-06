/**
 * `plumbing:pipe-run` — 3D Gravity-Sloped DWV, Vent Stack, Cold/Hot/Recirc Supply,
 * Fuel Gas (IFGC), Condensate, and Rigid Dryer Vent Pipe Runs.
 * Automatically renders 3D framing bore collars & steel nail plates at Bones stud/plate crossings!
 * Render-safe module: zero `@pascal-app/editor` imports.
 */

import {
  BaseNode,
  type FloorplanGeometry,
  type GeometryContext,
  type NodeDefinition,
  type NodePort,
  nodeType,
  objectId,
} from '@pascal-app/core'
import { Box3, Group, Mesh, MeshStandardMaterial } from 'three'
import { z } from 'zod'
import { buildPipeRunCad } from '../cad/fittings'
import { systemColorMeta } from '../cad/materials'
import {
  type SceneNodeLike,
  computePipeFramingPenetrations,
  extractBonesPlumbingContext,
  resolveNodeLevelId,
} from '../ipc/framing-interop'
import { extractWallSegments } from '../ipc/routing'
import {
  PIPE_NOMINAL_INCHES,
  type PipeMaterial,
  type PipeNominalSize,
  type PlumbingSystem,
  getPipeOuterDiameterM,
} from '../ipc/tables'
import { PipeNominalSizeEnum } from './fixture'

const Vec3Schema = z.tuple([z.number(), z.number(), z.number()])

export const PlumbingSystemEnum = z.enum([
  'cold-water',
  'hot-water',
  'hot-recirc',
  'dwv-drain',
  'dwv-vent',
  'fuel-gas',
  'condensate',
  'dryer-vent',
  'storm-drain',
])

export const PipeMaterialEnum = z.enum([
  'pex-a',
  'pex-b',
  'copper-l',
  'copper-m',
  'cpvc',
  'pvc-dwv',
  'abs-dwv',
  'cast-iron',
  'csst',
  'black-iron',
  'rigid-aluminum',
  'hdpe-storm',
  'pvc-sdr35',
  'rcp-concrete',
])

export const PlumbingPipeRunNode = BaseNode.extend({
  id: objectId('plumbpipe'),
  type: nodeType('plumbing:pipe-run'),
  path: z.array(Vec3Schema).min(2),
  system: PlumbingSystemEnum.default('cold-water'),
  material: PipeMaterialEnum.default('pex-a'),
  nominalSize: PipeNominalSizeEnum.default('1/2"'),
  slopeInPerFt: z.number().min(0).max(2).default(0),
  dfuLoad: z.number().min(0).max(1000).default(0),
  wsfuLoad: z.number().min(0).max(1000).default(0),
  gasBtuh: z.number().min(0).max(2000000).default(0),
  trapArmLengthFt: z.number().min(0).max(50).optional(),
  sourceNodeId: z.string().optional(),
  targetNodeId: z.string().optional(),
  wallId: z.string().optional(),
  hasCleanout: z.boolean().default(false),
  hasSedimentTrap: z.boolean().default(true),
  hasShutoffWithin6Ft: z.boolean().default(true),
  isHorizontalSanTee: z.boolean().default(false),
  isMainVentStack: z.boolean().default(false),
  showFramingPenetrations: z.boolean().default(true),
  /** When true, sub-slab / below-grade runs render through the opaque ground plane & floor slab (X-Ray Ground). */
  xraySubSlab: z.boolean().default(false),
  /** Optional revision token bumped when adjacent walls/framing change to invalidate cached 3D bore collars. */
  framingRevision: z.number().int().min(0).optional(),
  /** Cumulative contributing drainage area (sq ft) for civil storm-drain (`storm-drain`) pipe runs. */
  contributingAreaSqft: z.number().min(0).max(500000).optional(),
  /** Rational Method peak storm runoff (CFS) carried by a civil storm-drain pipe run. */
  stormFlowCfs: z.number().min(0).max(500).optional(),
  /** Concrete blanket / CLSM encasement protection when burial cover is below civil minimum. */
  hasConcreteBlanket: z.boolean().optional(),
})

export type PlumbingPipeRunNode = z.infer<typeof PlumbingPipeRunNode>

function isFinitePt(p: unknown): p is [number, number, number] {
  return (
    Array.isArray(p) &&
    p.length >= 3 &&
    typeof p[0] === 'number' &&
    typeof p[1] === 'number' &&
    typeof p[2] === 'number' &&
    Number.isFinite(p[0]) &&
    Number.isFinite(p[1]) &&
    Number.isFinite(p[2])
  )
}

function normalizeDir(
  a: readonly [number, number, number],
  b: readonly [number, number, number],
  sign: 1 | -1,
): [number, number, number] {
  const dx = (b[0] - a[0]) * sign
  const dy = (b[1] - a[1]) * sign
  const dz = (b[2] - a[2]) * sign
  const len = Math.hypot(dx, dy, dz)
  if (!Number.isFinite(len) || len < 1e-5) return [0, 1, 0]
  return [dx / len, dy / len, dz / len]
}

export function getPlumbingPipeRunPorts(node: PlumbingPipeRunNode): NodePort[] {
  const validPath = Array.isArray(node.path) ? node.path.filter(isFinitePt) : []
  const start = validPath[0]
  const end = validPath[validPath.length - 1]
  if (!start || !end || validPath.length < 2) return []
  let second = end
  for (let i = 1; i < validPath.length; i++) {
    const p = validPath[i]!
    const len = Math.hypot(p[0] - start[0], p[1] - start[1], p[2] - start[2])
    if (Number.isFinite(len) && len >= 1e-5) {
      second = p
      break
    }
  }
  let prev = start
  for (let i = validPath.length - 2; i >= 0; i--) {
    const p = validPath[i]!
    const len = Math.hypot(end[0] - p[0], end[1] - p[1], end[2] - p[2])
    if (Number.isFinite(len) && len >= 1e-5) {
      prev = p
      break
    }
  }
  const sys =
    node.system === 'storm-drain'
      ? 'storm'
      : node.system.startsWith('dwv') || node.system === 'condensate'
        ? 'dwv'
        : node.system === 'fuel-gas'
          ? 'gas'
          : node.system === 'dryer-vent'
            ? 'exhaust'
            : 'water'
  const diameter = PIPE_NOMINAL_INCHES[node.nominalSize as PipeNominalSize] ?? 1
  return [
    { id: 'start', position: start, direction: normalizeDir(start, second, -1), diameter, system: sys },
    { id: 'end', position: end, direction: normalizeDir(prev, end, 1), diameter, system: sys },
  ]
}

export function buildPlumbingPipeRunGeometry(
  node: PlumbingPipeRunNode,
  ctx: GeometryContext,
): Group {
  const validPath = Array.isArray(node.path) ? node.path.filter(isFinitePt) : []
  let penetrations: ReturnType<typeof computePipeFramingPenetrations> = []
  if (
    validPath.length >= 2 &&
    node.showFramingPenetrations &&
    node.system !== 'storm-drain' &&
    ctx &&
    typeof ctx === 'object' &&
    'nodes' in ctx &&
    ctx.nodes
  ) {
    const record = ctx.nodes as unknown as Readonly<Record<string, SceneNodeLike>>
    const levelId = resolveNodeLevelId(record, node as unknown as SceneNodeLike) ?? node.parentId ?? null
    const walls = extractWallSegments(record, levelId)
    const bones = extractBonesPlumbingContext(record, levelId)
    penetrations = computePipeFramingPenetrations({
      pipeRunId: node.id,
      path: validPath,
      pipeSize: node.nominalSize as PipeNominalSize,
      material: node.material as PipeMaterial,
      walls,
      bonesContext: bones,
    })
  }

  const group = buildPipeRunCad({
    id: node.id,
    path: validPath,
    system: node.system as PlumbingSystem,
    material: node.material as PipeMaterial,
    nominalSize: node.nominalSize as PipeNominalSize,
    hasCleanout: node.hasCleanout,
    penetrations,
  })

  // Sub-Slab X-Ray Ground Visibility: render ONLY below-grade pipe segments/fittings (maxY < 0.04 m)
  // through Pascal's opaque y=0 ground plane and floor slab so above-grade risers & bore collars stay
  // properly depth-tested behind opaque walls and cabinets.
  const isStormXray = node.system === 'storm-drain'
  const hasBelowGradePoint = isStormXray || validPath.some((p) => p[1] < -0.005)
  if (node.xraySubSlab && hasBelowGradePoint && node.system !== 'dwv-vent') {
    const isDarkDwv =
      (node.system === 'dwv-drain' && (node.material === 'abs-dwv' || node.material === 'cast-iron')) ||
      (node.system === 'storm-drain' && node.material === 'hdpe-storm')
    group.updateMatrixWorld(true)
    const meshBox = new Box3()
    const xrayCloneByBase = new Map<MeshStandardMaterial, MeshStandardMaterial>()
    const getXrayClone = (base: MeshStandardMaterial): MeshStandardMaterial => {
      let next = xrayCloneByBase.get(base)
      if (!next) {
        next = base.clone()
        next.depthTest = false
        next.depthWrite = false
        next.transparent = true
        next.opacity = 0.92
        if (isDarkDwv) {
          next.emissive.setHex(0x38bdf8)
          next.emissiveIntensity = 0.28
        }
        next.needsUpdate = true
        xrayCloneByBase.set(base, next)
      }
      return next
    }
    group.traverse((obj) => {
      if (!(obj instanceof Mesh)) return
      if (!isStormXray) {
        meshBox.setFromObject(obj)
        if (!Number.isFinite(meshBox.max.y) || meshBox.max.y >= 0.04) return
      }
      obj.renderOrder = 30
      if (Array.isArray(obj.material)) {
        obj.material = obj.material.map((m) =>
          m instanceof MeshStandardMaterial ? getXrayClone(m) : m,
        )
      } else if (obj.material instanceof MeshStandardMaterial) {
        obj.material = getXrayClone(obj.material)
      }
    })
    if (xrayCloneByBase.size > 0) {
      const stillReferenced = new Set<unknown>()
      group.traverse((obj) => {
        if (!(obj instanceof Mesh)) return
        if (Array.isArray(obj.material)) {
          for (const m of obj.material) stillReferenced.add(m)
        } else {
          stillReferenced.add(obj.material)
        }
      })
      for (const baseMat of xrayCloneByBase.keys()) {
        if (!stillReferenced.has(baseMat)) {
          baseMat.dispose()
        }
      }
    }
  }

  return group
}

export function buildPlumbingPipeRunFloorplan(
  node: PlumbingPipeRunNode,
  ctx: GeometryContext,
): FloorplanGeometry {
  const view = ctx.viewState
  const selected = (view?.selected || view?.highlighted) ?? false
  const meta = systemColorMeta(node.system as PlumbingSystem)
  const stroke = selected && view?.palette ? view.palette.selectedStroke : meta.hex
  const children: FloorplanGeometry[] = []
  const validPath = Array.isArray(node.path) ? node.path.filter(isFinitePt) : []

  let drewHorizontal = false
  for (let i = 0; i < validPath.length - 1; i++) {
    const a = validPath[i]!
    const b = validPath[i + 1]!
    const len = Math.hypot(b[0] - a[0], b[2] - a[2])
    if (!Number.isFinite(len) || len < 1e-3) continue
    drewHorizontal = true
    children.push({
      kind: 'line',
      x1: a[0],
      y1: a[2],
      x2: b[0],
      y2: b[2],
      stroke,
      strokeWidth: selected ? 0.042 : node.system === 'dwv-drain' ? 0.032 : 0.022,
      strokeDasharray: meta.dash2d ? '0.14 0.07' : undefined,
    })
  }

  const start = validPath[0]
  if (!drewHorizontal && start && validPath.length >= 2) {
    // Pure vertical pipe stack (e.g., 3"/4" Main Vent Stack): render a visible 2D riser circle + crosshair
    const odM = getPipeOuterDiameterM(node.nominalSize as PipeNominalSize, node.material as PipeMaterial)
    const r = Math.max(0.085, (odM / 2) * 1.6)
    const sw = selected ? 0.036 : 0.024
    children.push(
      {
        kind: 'circle',
        cx: start[0],
        cy: start[2],
        r,
        fill: meta.hex,
        fillOpacity: 0.22,
        stroke,
        strokeWidth: sw,
      },
      {
        kind: 'line',
        x1: start[0] - r * 0.85,
        y1: start[2],
        x2: start[0] + r * 0.85,
        y2: start[2],
        stroke,
        strokeWidth: 0.018,
      },
      {
        kind: 'line',
        x1: start[0],
        y1: start[2] - r * 0.85,
        x2: start[0],
        y2: start[2] + r * 0.85,
        stroke,
        strokeWidth: 0.018,
      },
    )
  }

  if (selected && start) {
    children.push({ kind: 'move-handle', point: [start[0], start[2]] })
  }
  return { kind: 'group', children }
}

export const plumbingPipeRunRenderDefinition: NodeDefinition<typeof PlumbingPipeRunNode> = {
  kind: 'plumbing:pipe-run',
  schemaVersion: 1,
  schema: PlumbingPipeRunNode,
  category: 'utility',
  distributionRole: 'run',
  defaults: () => ({
    object: 'node',
    parentId: null,
    visible: true,
    metadata: {},
    name: 'Pipe Run',
    path: [
      [0, 0.5, 0],
      [1, 0.5, 0],
    ],
    system: 'cold-water',
    material: 'pex-a',
    nominalSize: '1/2"',
    slopeInPerFt: 0,
    dfuLoad: 0,
    wsfuLoad: 0,
    gasBtuh: 0,
    hasCleanout: false,
    hasSedimentTrap: true,
    hasShutoffWithin6Ft: true,
    isHorizontalSanTee: false,
    isMainVentStack: false,
    showFramingPenetrations: true,
    xraySubSlab: false,
  }),
  capabilities: {
    selectable: { hitVolume: 'bbox' },
    duplicable: true,
    deletable: true,
    snappable: {},
  },
  geometry: buildPlumbingPipeRunGeometry,
  geometryKey: (n) =>
    JSON.stringify([
      n.parentId ?? null,
      n.path,
      n.system,
      n.material,
      n.nominalSize,
      n.hasCleanout,
      n.showFramingPenetrations,
      n.xraySubSlab ?? false,
      n.wallId ?? null,
      n.framingRevision ?? 0,
    ]),
  ports: getPlumbingPipeRunPorts,
  floorplan: buildPlumbingPipeRunFloorplan,
  presentation: {
    label: 'Pipe Run',
    description:
      'Gravity-sloped 3D DWV drain, vent stack, cold/hot/recirc supply, fuel gas, or rigid dryer vent run with framing bore collars.',
    icon: { kind: 'iconify', name: 'lucide:git-branch' },
    paletteSection: 'structure',
  },
  mcp: {
    description: '3D plumbing pipe polyline in level-local meters tracking system, material, nominalSize, gravity slope, DFU/WSFU/gas loads, and framing penetrations.',
  },
}
