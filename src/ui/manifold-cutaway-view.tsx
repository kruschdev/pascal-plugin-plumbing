'use client'

/**
 * Interactive 3D PEX Manifold & 2x6 Wet-Wall Framing Cutaway Viewer (`src/ui/manifold-cutaway-view.tsx`).
 * Plumbing's signature interactive 3D cutaway view inside the split-pane Plumbing Schedule.
 */

import { useEffect, useMemo, useRef, useState } from 'react'
import {
  AmbientLight,
  Box3,
  type BufferGeometry,
  Color,
  DirectionalLight,
  type Group,
  type Material,
  type Object3D,
  PerspectiveCamera,
  Scene,
  Vector3,
  WebGLRenderer,
} from 'three'
import {
  type ManifoldCutawayViewMode,
  type ManifoldPortAssignment,
  buildWiredManifoldCutawayCad,
} from '../cad/manifold-interior'
import type { ManifoldKind } from '../ipc/tables'

function disposeObject3DTree(root: Object3D): void {
  const geometries = new Set<BufferGeometry>()
  const materials = new Set<Material>()
  root.traverse((obj) => {
    const candidate = obj as Object3D & {
      geometry?: BufferGeometry
      material?: Material | Material[]
    }
    if (candidate.geometry && typeof candidate.geometry.dispose === 'function') {
      geometries.add(candidate.geometry)
    }
    if (Array.isArray(candidate.material)) {
      for (const m of candidate.material) {
        if (m && typeof m.dispose === 'function') materials.add(m)
      }
    } else if (candidate.material && typeof candidate.material.dispose === 'function') {
      materials.add(candidate.material)
    }
  })
  for (const geo of geometries) geo.dispose()
  for (const mat of materials) mat.dispose()
}

type CutawayContext = {
  scene: Scene
  camera: PerspectiveCamera
  renderer: WebGLRenderer
  model: Group | null
  rotY: number
}

export default function ManifoldCutawayView({
  manifoldKind,
  portCount,
  viewMode,
  ports,
  onChangeViewMode,
}: {
  manifoldKind: ManifoldKind
  portCount: number
  viewMode: ManifoldCutawayViewMode
  ports?: ReadonlyArray<ManifoldPortAssignment>
  onChangeViewMode: (m: ManifoldCutawayViewMode) => void
}) {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const ctxRef = useRef<CutawayContext | null>(null)
  const draggingRef = useRef(false)
  const [webglError, setWebglError] = useState<string | null>(null)

  const portsKey = useMemo(() => (ports === undefined ? '__demo__' : JSON.stringify(ports)), [ports])
  const stablePorts = useMemo(() => ports, [portsKey])

  // Effect 1: Create & persist WebGLRenderer / Scene / Camera across prop updates
  useEffect(() => {
    const el = containerRef.current
    if (!el) return

    const width = Math.max(320, el.clientWidth || 520)
    const height = 340

    let renderer: WebGLRenderer
    try {
      renderer = new WebGLRenderer({ antialias: true })
    } catch {
      setWebglError('WebGL is unavailable in this browser context. 3D cutaway preview disabled.')
      return
    }
    setWebglError(null)

    const scene = new Scene()
    scene.background = new Color(0x0f172a)

    const camera = new PerspectiveCamera(42, width / height, 0.05, 20)
    camera.position.set(0.32, 0.12, 1.95)
    camera.lookAt(0.14, 0, 0)

    renderer.setSize(width, height)
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
    renderer.domElement.style.touchAction = 'none'
    renderer.domElement.style.userSelect = 'none'
    el.innerHTML = ''
    el.appendChild(renderer.domElement)

    scene.add(new AmbientLight(0xffffff, 0.85))
    const key = new DirectionalLight(0xffffff, 1.3)
    key.position.set(2, 3, 4)
    scene.add(key)

    const ctx: CutawayContext = {
      scene,
      camera,
      renderer,
      model: null,
      rotY: -0.18,
    }
    ctxRef.current = ctx

    let prevX = 0

    const onDown = (e: PointerEvent) => {
      draggingRef.current = true
      prevX = e.clientX
    }
    const onMove = (e: PointerEvent) => {
      if (!draggingRef.current || !ctx.model) return
      ctx.rotY += (e.clientX - prevX) * 0.01
      prevX = e.clientX
      ctx.model.rotation.y = ctx.rotY
      renderer.render(scene, camera)
    }
    const onUpOrCancel = () => {
      draggingRef.current = false
    }

    renderer.domElement.addEventListener('pointerdown', onDown)
    renderer.domElement.addEventListener('pointercancel', onUpOrCancel)
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUpOrCancel)
    window.addEventListener('pointercancel', onUpOrCancel)

    const resizeObserver =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver((entries) => {
            const nextW = Math.max(320, Math.round(entries[0]?.contentRect.width || el.clientWidth || 520))
            camera.aspect = nextW / height
            camera.updateProjectionMatrix()
            renderer.setSize(nextW, height)
            renderer.render(scene, camera)
          })
        : null
    resizeObserver?.observe(el)

    return () => {
      resizeObserver?.disconnect()
      draggingRef.current = false
      renderer.domElement.removeEventListener('pointerdown', onDown)
      renderer.domElement.removeEventListener('pointercancel', onUpOrCancel)
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUpOrCancel)
      window.removeEventListener('pointercancel', onUpOrCancel)
      if (ctx.model) {
        scene.remove(ctx.model)
        disposeObject3DTree(ctx.model)
        ctx.model = null
      }
      scene.clear()
      renderer.dispose()
      renderer.forceContextLoss()
      ctxRef.current = null
      el.innerHTML = ''
    }
  }, [])

  // Effect 2: Rebuild & swap ONLY the 3D manifold mesh group when parameters change, scaling camera radius via Box3
  useEffect(() => {
    const ctx = ctxRef.current
    if (!ctx) return

    if (ctx.model) {
      ctx.scene.remove(ctx.model)
      disposeObject3DTree(ctx.model)
      ctx.model = null
    }

    const model = buildWiredManifoldCutawayCad({
      manifoldKind,
      portCount,
      viewMode,
      ...(stablePorts !== undefined ? { ports: stablePorts } : {}),
    })

    const box = new Box3().setFromObject(model)
    const size = new Vector3()
    const center = new Vector3()
    box.getSize(size)
    box.getCenter(center)
    const fovRad = (ctx.camera.fov * Math.PI) / 180
    const halfTan = Math.tan(fovRad / 2)
    const aspect = Math.max(0.5, ctx.camera.aspect || 1.5)
    const fitDistV = Math.max(0.35, size.y / 2) / halfTan
    const fitDistH = Math.max(0.25, Math.hypot(size.x, size.z) / 2) / (halfTan * aspect)
    const camRadius = Math.max(1.55, Math.max(fitDistV, fitDistH) * 1.22)
    ctx.camera.position.set(center.x + camRadius * 0.16, center.y + camRadius * 0.06, center.z + camRadius)
    ctx.camera.lookAt(center.x, center.y, center.z)

    model.rotation.y = ctx.rotY
    ctx.scene.add(model)
    ctx.model = model
    ctx.renderer.render(ctx.scene, ctx.camera)
  }, [manifoldKind, portCount, viewMode, stablePorts])

  const caption =
    manifoldKind === 'gas-csst'
      ? 'Drag horizontally to orbit. Shows brass CSST fuel-gas distribution block, black-iron main feed, yellow CSST appliance branches, galvanized steel nail plates (IRC R602.6), and adjacent 3" PVC DWV stack inside a 2x6 wet wall.'
      : manifoldKind === 'copper-header'
        ? 'Drag horizontally to orbit. Shows Type L Copper hot & cold distribution headers, brass quarter-turn isolation ball valves, galvanized steel nail plates (IRC R602.6), and adjacent 3" PVC DWV stack inside a 2x6 wet wall.'
        : 'Drag horizontally to orbit. Shows color-coded Red Hot & Blue Cold PEX-A home-run quarter-turn ball valves, galvanized steel nail plates (IRC R602.6), and adjacent 3" PVC DWV stack inside a 2x6 wet wall.'

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <strong style={{ fontSize: 12 }}>3D Cutaway Mode:</strong>
        {(
          [
            ['wet-wall-cutaway', '2x6 Wet-Wall & 3" Stack Cutaway'],
            ['open-manifold', 'Manifold Cover Off'],
            ['enclosure-closed', 'Steel Enclosure Closed'],
          ] as const
        ).map(([mode, label]) => (
          <button
            key={mode}
            type="button"
            onClick={() => onChangeViewMode(mode)}
            style={{
              padding: '4px 9px',
              borderRadius: 6,
              fontSize: 11,
              cursor: 'pointer',
              border: '1px solid rgba(56,189,248,0.5)',
              background: viewMode === mode ? 'rgba(56,189,248,0.25)' : 'transparent',
              color: 'inherit',
            }}
          >
            {label}
          </button>
        ))}
      </div>

      {webglError ? (
        <div
          style={{
            width: '100%',
            height: 340,
            borderRadius: 8,
            border: '1px solid var(--border, rgba(255,255,255,0.16))',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 16,
            fontSize: 12,
            opacity: 0.85,
          }}
        >
          {webglError}
        </div>
      ) : (
        <div
          ref={containerRef}
          onPointerCancel={() => {
            draggingRef.current = false
          }}
          style={{
            width: '100%',
            height: 340,
            borderRadius: 8,
            overflow: 'hidden',
            border: '1px solid var(--border, rgba(255,255,255,0.16))',
            cursor: 'grab',
            touchAction: 'none',
            userSelect: 'none',
          }}
        />
      )}

      <div style={{ fontSize: 11, opacity: 0.8 }}>{caption}</div>
    </div>
  )
}
