'use client'

/**
 * InspectorExtension card for `plumbing:*` nodes:
 * Shows live NOT TO CODE / COMPLIANT status, DFU/WSFU/slope/velocity/framing-penetration metrics,
 * and cross-trade Electrical Power Demand info.
 */

import type { AnyNode } from '@pascal-app/core'
import { openEditorView, useScene } from '@pascal-app/editor'
import { useMemo } from 'react'
import { auditScenePlumbing } from '../ipc/audit'
import {
  type SceneNodeLike,
  type Vec3,
  computePipeFramingPenetrations,
  extractBonesPlumbingContext,
  resolveNodeLevelId,
} from '../ipc/framing-interop'
import { extractWallSegments, measureDrainPathSlope, polylineLengthM } from '../ipc/routing'
import { resolveNodeElectricalDemand } from '../ipc/schedule'
import { calculateSupplyHydraulics, wsfuToGpm } from '../ipc/sizing'
import { METERS_TO_FEET, type PipeMaterial, type PipeNominalSize, round2 } from '../ipc/tables'
import { PLUMBING_SCHEDULE_VIEW_ID } from './plumbing-panel'
import { usePlumbingUi } from './store'

export default function PlumbingInspectorCard({ node }: { node?: AnyNode }) {
  const nodes = useScene((s) => s.nodes) as unknown as Readonly<Record<string, SceneNodeLike>>
  const codeEdition = usePlumbingUi((s) => s.codeEdition)
  const occupancy = usePlumbingUi((s) => s.occupancy)
  const setActiveTab = usePlumbingUi((s) => s.setActiveTab)
  const setSelectedManifoldId = usePlumbingUi((s) => s.setSelectedManifoldId)

  const raw = node as unknown as SceneNodeLike | undefined
  const audit = useMemo(
    () => (raw ? auditScenePlumbing(nodes, { codeEdition, occupancy }) : null),
    [raw, nodes, codeEdition, occupancy],
  )
  const nodeFindings = useMemo(
    () => (raw && audit ? audit.findings.filter((f) => f.nodeIds.includes(raw.id)) : []),
    [audit, raw],
  )

  const pipeMetrics = useMemo(() => {
    if (!raw || raw.type !== 'plumbing:pipe-run' || !Array.isArray(raw.path)) return null
    const path = raw.path as ReadonlyArray<Vec3>
    const lengthFt = round2(polylineLengthM(path) * METERS_TO_FEET)
    const slope =
      raw.system === 'dwv-drain' || raw.system === 'storm-drain' ? measureDrainPathSlope(path) : null
    const material = (raw.material as PipeMaterial) || 'pex-a'
    const pipeSize = (raw.nominalSize as PipeNominalSize) || '1/2"'
    const wsfu = typeof raw.wsfuLoad === 'number' ? raw.wsfuLoad : 0
    let supplyHydraulics: ReturnType<typeof calculateSupplyHydraulics> | null = null
    if (
      (raw.system === 'cold-water' || raw.system === 'hot-water' || raw.system === 'hot-recirc') &&
      wsfu > 0 &&
      (material === 'pex-a' ||
        material === 'pex-b' ||
        material === 'copper-l' ||
        material === 'copper-m' ||
        material === 'cpvc')
    ) {
      const flushType =
        raw.system === 'cold-water' && occupancy === 'commercial' ? 'flushometer' : 'flush-tank'
      const gpm = wsfuToGpm(wsfu, flushType)
      supplyHydraulics = calculateSupplyHydraulics({
        gpm,
        size: pipeSize,
        material,
        isHot: raw.system === 'hot-water' || raw.system === 'hot-recirc',
        lengthFt: Math.max(10, lengthFt),
      })
    }
    const lvlId = resolveNodeLevelId(nodes, raw)
    const walls = extractWallSegments(nodes, lvlId)
    const bones = extractBonesPlumbingContext(nodes, lvlId)
    const pens =
      raw.system === 'storm-drain'
        ? []
        : computePipeFramingPenetrations({
            pipeRunId: raw.id,
            path,
            pipeSize,
            material,
            walls,
            bonesContext: bones,
          })
    return { lengthFt, slope, supplyHydraulics, pens }
  }, [nodes, raw, occupancy])

  if (!raw) return null

  const openTab = (tab: 'audit' | 'penetrations' | 'manifold') => {
    setActiveTab(tab)
    openEditorView(PLUMBING_SCHEDULE_VIEW_ID, { beside: true })
  }

  const demand = resolveNodeElectricalDemand(raw)

  return (
    <div style={{ padding: 10, display: 'flex', flexDirection: 'column', gap: 6, fontSize: 12 }}>
      <div
        style={{
          padding: '6px 8px',
          borderRadius: 6,
          background: nodeFindings.some((f) => f.severity === 'error')
            ? 'rgba(239,68,68,0.18)'
            : nodeFindings.length > 0
              ? 'rgba(245,158,11,0.18)'
              : 'rgba(34,197,94,0.15)',
          border: `1px solid ${
            nodeFindings.some((f) => f.severity === 'error')
              ? '#ef4444'
              : nodeFindings.length > 0
                ? '#f59e0b'
                : '#22c55e'
          }`,
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          fontWeight: 600,
          fontSize: 11,
        }}
      >
        <span>
          {nodeFindings.some((f) => f.severity === 'error')
            ? `NOT TO CODE (${nodeFindings.length})`
            : nodeFindings.length > 0
              ? `WARNINGS (${nodeFindings.length})`
              : `${codeEdition} COMPLIANT`}
        </span>
        <button
          type="button"
          onClick={() => openTab('audit')}
          style={{ background: 'transparent', border: 'none', color: '#38bdf8', cursor: 'pointer', fontSize: 11 }}
        >
          Audit
        </button>
      </div>

      {pipeMetrics && (
        <>
          <Row label="System / Size" value={`${String(raw.system)} · ${String(raw.nominalSize)} ${String(raw.material)}`} />
          <Row label="Run Length" value={`${pipeMetrics.lengthFt} ft`} />
          {pipeMetrics.slope && (
            <Row
              label={raw.system === 'storm-drain' ? 'Measured Storm Slope (SD)' : 'Measured DWV Slope'}
              value={`${pipeMetrics.slope.overallSlopeInPerFt}"/ft`}
              warn={pipeMetrics.slope.hasUphillSegment}
            />
          )}
          {raw.system === 'storm-drain' && typeof raw.stormFlowCfs === 'number' && raw.stormFlowCfs > 0 && (
            <Row
              label="Design Storm Runoff"
              value={`${round2(raw.stormFlowCfs)} CFS (${round2(raw.stormFlowCfs * 448.83)} GPM)`}
            />
          )}
          {pipeMetrics.supplyHydraulics && (
            <Row
              label="Supply Flow / Velocity"
              value={`${pipeMetrics.supplyHydraulics.gpm} GPM · ${pipeMetrics.supplyHydraulics.velocityFps} ft/s`}
              warn={!pipeMetrics.supplyHydraulics.velocityOk}
            />
          )}
          <Row label="Framing Penetrations" value={`${pipeMetrics.pens.length} stud/plate bore(s)`} />
          {pipeMetrics.pens.length > 0 && (
            <button type="button" onClick={() => openTab('penetrations')} style={linkBtnStyle}>
              View Drill Schedule &amp; Hole-Saw Sizes
            </button>
          )}
        </>
      )}

      {raw.type === 'plumbing:fixture' && (
        <>
          <Row label="DFU / WSFU" value={`${String(raw.dfu ?? 0)} DFU · ${String(raw.wsfuTotal ?? 0)} WSFU`} />
          <Row label="Drain / Vent / Supply" value={`${String(raw.drainSize ?? '-')} / ${String(raw.ventSize ?? '-')} / ${String(raw.supplySize ?? '-')}`} />
          {typeof raw.catalogSku === 'string' && raw.catalogSku ? (
            <Row label="Linked Catalog SKU" value={raw.catalogSku} />
          ) : typeof raw.furnishingSourceId === 'string' && raw.furnishingSourceId ? (
            <Row label="Linked Scene Item" value={raw.furnishingSourceId} />
          ) : null}
          {raw.roughInOnly === true && <Row label="CAD Mode" value="Rough-In Stub-Out Only" />}
        </>
      )}

      {raw.type === 'plumbing:equipment' && (
        <>
          {typeof raw.catalogSku === 'string' && raw.catalogSku ? (
            <Row label="Linked Catalog SKU" value={raw.catalogSku} />
          ) : typeof raw.furnishingSourceId === 'string' && raw.furnishingSourceId ? (
            <Row label="Linked Scene Item" value={raw.furnishingSourceId} />
          ) : null}
          {raw.roughInOnly === true && <Row label="CAD Mode" value="Rough-In Stub-Out Only" />}
        </>
      )}

      {raw.type === 'plumbing:manifold' && (
        <>
          <Row label="Manifold" value={`${String(raw.manifoldKind)} (${String(raw.portCount ?? 12)} ports)`} />
          {typeof raw.catalogSku === 'string' && raw.catalogSku ? (
            <Row label="Linked Catalog SKU" value={raw.catalogSku} />
          ) : typeof raw.furnishingSourceId === 'string' && raw.furnishingSourceId ? (
            <Row label="Linked Scene Item" value={raw.furnishingSourceId} />
          ) : null}
          {raw.roughInOnly === true && <Row label="CAD Mode" value="Rough-In Stub-Out Only" />}
          <button
            type="button"
            onClick={() => {
              setSelectedManifoldId(raw.id)
              openTab('manifold')
            }}
            style={linkBtnStyle}
          >
            Open 3D Manifold &amp; Wet-Wall Cutaway
          </button>
        </>
      )}

      {demand?.required && (
        <div style={{ padding: 6, borderRadius: 6, background: 'rgba(245,158,11,0.12)', fontSize: 11 }}>
          <strong>Electrical Coordination:</strong> {demand.voltage}V {demand.poles}P {demand.breakerAmps}A ({demand.loadVa} VA
          {demand.gfciRequired ? ', GFCI' : ''})
        </div>
      )}

      {nodeFindings.slice(0, 3).map((f) => (
        <div key={f.id} style={{ fontSize: 11, opacity: 0.9 }}>
          <strong>{f.codeRef}:</strong> {f.title}
        </div>
      ))}
    </div>
  )
}

function Row({ label, value, warn }: { label: string; value: string; warn?: boolean }) {
  return (
    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11 }}>
      <span style={{ opacity: 0.78 }}>{label}</span>
      <strong style={{ color: warn ? '#ef4444' : 'inherit' }}>{value}</strong>
    </div>
  )
}

const linkBtnStyle = {
  padding: '4px 8px',
  borderRadius: 5,
  border: '1px solid rgba(56,189,248,0.45)',
  background: 'rgba(56,189,248,0.12)',
  color: 'inherit',
  cursor: 'pointer',
  fontSize: 11,
}
