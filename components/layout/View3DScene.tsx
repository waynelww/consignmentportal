'use client'

// The 3D view itself (three.js). Read-only: it draws the saved layout and never
// writes anything. Loaded only through View3D (dynamic, ssr: false).
//
// Cost on a phone: boxes and flat tiles only, one light set, no shadows, render
// on demand (a frame only while the camera moves), pixel ratio capped at 1.5,
// sock photos fetched only when switched on and drawn at 128 px.

import { useEffect, useMemo, useRef, useState } from 'react'
import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { Download, RotateCcw } from 'lucide-react'
import { cn } from '@/lib/utils'
import { formatMeasure } from '@/lib/layout/format'
import { buildScene3D, type ColourRef, type Edge, type SceneBox, type Scene3DModel, type CameraPreset } from '@/lib/layout/scene3d'
import type { View3DProps } from './View3D'

type ViewName = 'top' | 'front' | 'corner'
const VIEW_LABEL: Record<ViewName, string> = { top: 'Top', front: 'Front', corner: 'Corner' }

const MAX_TILES = 12
const TILE_PX = 128
const TILE_MAX_M = 0.3
const LABEL_H_M = 0.34
const BG = '#F8F8F6'
const FRONT_DIR: Record<Edge, { x: number; z: number; rotY: number }> = {
  south: { x: 0, z: 1, rotY: 0 },
  north: { x: 0, z: -1, rotY: Math.PI },
  east: { x: 1, z: 0, rotY: Math.PI / 2 },
  west: { x: -1, z: 0, rotY: -Math.PI / 2 },
}
const EDGE_NAME: Record<Edge, string> = { north: 'top', south: 'bottom', east: 'right', west: 'left' }

interface PhotoTile {
  texture: THREE.CanvasTexture
  canvas: HTMLCanvasElement
}

interface Runtime {
  renderer: THREE.WebGLRenderer
  camera: THREE.PerspectiveCamera
  controls: OrbitControls
  scene: THREE.Scene
  group: THREE.Group
  raf: number
  request: () => void
  photos: Map<string, PhotoTile>
}

interface Disposable { dispose: () => void }

function isPhone(): boolean {
  if (typeof window === 'undefined') return false
  return window.matchMedia('(pointer: coarse)').matches || window.innerWidth < 768
}

function canvasOf(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  return c
}

/** A label drawn on a canvas: text centred, shrunk to fit. */
function drawText(ctx: CanvasRenderingContext2D, text: string, w: number, h: number, fg: string, pad: number) {
  let size = Math.floor(h * 0.5)
  ctx.font = `bold ${size}px system-ui, sans-serif`
  while (size > 8 && ctx.measureText(text).width > w - pad * 2) {
    size -= 2
    ctx.font = `bold ${size}px system-ui, sans-serif`
  }
  ctx.fillStyle = fg
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText(text, w / 2, h / 2 + 1, w - pad * 2)
}

/** A flat label for a zone on the floor. */
function zoneTexture(label: string, entrance: boolean, aspect: number): { canvas: HTMLCanvasElement; texture: THREE.CanvasTexture } {
  const h = 128
  const w = Math.round(Math.min(512, Math.max(64, h * aspect)))
  const canvas = canvasOf(w, h)
  const ctx = canvas.getContext('2d')!
  ctx.fillStyle = entrance ? 'rgba(167,243,208,0.92)' : 'rgba(253,230,138,0.82)'
  ctx.fillRect(0, 0, w, h)
  ctx.strokeStyle = entrance ? '#047857' : '#92400E'
  ctx.lineWidth = 4
  ctx.setLineDash([12, 8])
  ctx.strokeRect(3, 3, w - 6, h - 6)
  ctx.setLineDash([])
  drawText(ctx, label.toUpperCase(), w, h, entrance ? '#064E3B' : '#78350F', 14)
  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.SRGBColorSpace
  return { canvas, texture }
}

/** A name label that always faces the camera (a sprite). */
function nameSprite(name: string): { sprite: THREE.Sprite; texture: THREE.CanvasTexture; aspect: number } {
  const h = 64
  const probe = canvasOf(8, 8).getContext('2d')!
  probe.font = 'bold 30px system-ui, sans-serif'
  const w = Math.round(Math.min(480, Math.max(96, probe.measureText(name).width + 28)))
  const canvas = canvasOf(w, h)
  const ctx = canvas.getContext('2d')!
  ctx.fillStyle = 'rgba(255,255,255,0.92)'
  ctx.strokeStyle = 'rgba(10,10,10,0.6)'
  ctx.lineWidth = 3
  ctx.fillRect(2, 2, w - 4, h - 4)
  ctx.strokeRect(2, 2, w - 4, h - 4)
  drawText(ctx, name, w, h, '#0A0A0A', 12)
  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.SRGBColorSpace
  const aspect = w / h
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: texture, depthWrite: false }))
  sprite.scale.set(LABEL_H_M * aspect, LABEL_H_M, 1)
  return { sprite, texture, aspect }
}

/** Draws a SKU tile: the product photo cover-fitted, with the SKU on a strip. */
function drawSkuTile(canvas: HTMLCanvasElement, sku: string, img: HTMLImageElement | null) {
  const ctx = canvas.getContext('2d')!
  const W = canvas.width
  const H = canvas.height
  const strip = 22
  ctx.fillStyle = '#FFFFFF'
  ctx.fillRect(0, 0, W, H)
  if (img && img.naturalWidth > 0) {
    const s = Math.max(W / img.naturalWidth, (H - strip) / img.naturalHeight)
    const dw = img.naturalWidth * s
    const dh = img.naturalHeight * s
    ctx.drawImage(img, (W - dw) / 2, (H - strip - dh) / 2, dw, dh)
  }
  ctx.fillStyle = '#0A0A0A'
  ctx.fillRect(0, H - strip, W, strip)
  ctx.fillStyle = '#FFFFFF'
  ctx.font = 'bold 15px system-ui, sans-serif'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText(sku, W / 2, H - strip / 2 + 1, W - 8)
}

/** A SKU tile for a colour: placeholder at once, photo when it loads (cached). */
function photoTileFor(rt: Runtime, c: ColourRef, request: () => void): PhotoTile {
  const key = `${c.id}|${c.image_url ?? ''}`
  const hit = rt.photos.get(key)
  if (hit) return hit
  const canvas = canvasOf(TILE_PX, TILE_PX)
  drawSkuTile(canvas, c.sku, null)
  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.SRGBColorSpace
  texture.generateMipmaps = false
  texture.minFilter = THREE.LinearFilter
  const tile = { canvas, texture }
  rt.photos.set(key, tile)
  if (c.image_url) {
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.onload = () => {
      drawSkuTile(canvas, c.sku, img)
      texture.needsUpdate = true
      request()
    }
    // A failed or blocked photo keeps the SKU placeholder.
    img.src = c.image_url
  }
  return tile
}

/** Everything in the scene that depends on the layout and the photo switch. */
function buildContents(rt: Runtime, model: Scene3DModel, photos: boolean, request: () => void): Disposable[] {
  const made: Disposable[] = []
  const add = <T extends THREE.Object3D>(o: T, parent: THREE.Object3D = rt.group): T => { parent.add(o); return o }
  const track = <T extends Disposable>(d: T): T => { made.push(d); return d }

  // Floor at the true booth size.
  const floorGeo = track(new THREE.PlaneGeometry(model.width, model.depth))
  const floorMat = track(new THREE.MeshLambertMaterial({ color: '#FFFFFF' }))
  const floor = add(new THREE.Mesh(floorGeo, floorMat))
  floor.rotation.x = -Math.PI / 2

  // Light grid, one line per grid cell edge.
  const pts: number[] = []
  const y = 0.003
  for (let i = 0; i <= model.grid.w; i++) {
    const x = -model.width / 2 + i * model.cellX
    pts.push(x, y, -model.depth / 2, x, y, model.depth / 2)
  }
  for (let j = 0; j <= model.grid.h; j++) {
    const z = -model.depth / 2 + j * model.cellZ
    pts.push(-model.width / 2, y, z, model.width / 2, y, z)
  }
  const gridGeo = track(new THREE.BufferGeometry())
  gridGeo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3))
  add(new THREE.LineSegments(gridGeo, track(new THREE.LineBasicMaterial({ color: '#D6D3D1' }))))

  // Booth outline, and the front edge in amber.
  const hw = model.width / 2
  const hd = model.depth / 2
  const outline = [-hw, 0.008, -hd, hw, 0.008, -hd, hw, 0.008, -hd, hw, 0.008, hd, hw, 0.008, hd, -hw, 0.008, hd, -hw, 0.008, hd, -hw, 0.008, -hd]
  const outlineGeo = track(new THREE.BufferGeometry())
  outlineGeo.setAttribute('position', new THREE.Float32BufferAttribute(outline, 3))
  add(new THREE.LineSegments(outlineGeo, track(new THREE.LineBasicMaterial({ color: '#0A0A0A' }))))
  const f = FRONT_DIR[model.front]
  const fr = f.x !== 0 ? (f.x > 0 ? hw : -hw) : null
  const frontPts = fr !== null
    ? [fr, 0.01, -hd, fr, 0.01, hd]
    : [-hw, 0.01, f.z * hd, hw, 0.01, f.z * hd]
  const frontGeo = track(new THREE.BufferGeometry())
  frontGeo.setAttribute('position', new THREE.Float32BufferAttribute(frontPts, 3))
  add(new THREE.LineSegments(frontGeo, track(new THREE.LineBasicMaterial({ color: '#B45309' }))))

  // Zones (and the entrance) on the floor.
  for (const z of model.zones) {
    const { texture } = zoneTexture(z.label, z.entrance, Math.max(0.25, Math.min(4, z.w / Math.max(z.d, 0.01))))
    track(texture)
    const mat = track(new THREE.MeshBasicMaterial({ map: texture, transparent: true, depthWrite: false }))
    const plane = add(new THREE.Mesh(track(new THREE.PlaneGeometry(z.w, z.d)), mat))
    plane.rotation.x = -Math.PI / 2
    plane.position.set(z.x, 0.005, z.z)
  }

  for (const b of model.boxes) {
    addBox(b)
  }

  function addBox(b: SceneBox) {
    const geo = track(new THREE.BoxGeometry(b.w, b.h, b.d))
    const mesh = add(new THREE.Mesh(geo, track(new THREE.MeshLambertMaterial({ color: b.color }))))
    mesh.position.set(b.x, b.h / 2, b.z)
    const edges = new THREE.LineSegments(track(new THREE.EdgesGeometry(geo)), track(new THREE.LineBasicMaterial({ color: '#0A0A0A', transparent: true, opacity: 0.5 })))
    mesh.add(edges)

    // Name above the fixture (always faces the camera).
    const label = nameSprite(b.name)
    track(label.texture)
    track(label.sprite.material)
    const hasTop = photos && b.photoKind === 'top' && b.skus.length > 0
    label.sprite.position.set(b.x, b.h + LABEL_H_M * 0.75 + (hasTop ? 0.04 : 0), b.z)
    add(label.sprite)

    if (!photos || b.skus.length === 0) return
    const n = Math.min(b.skus.length, MAX_TILES)
    const tiles = b.skus.slice(0, n).map((c) => photoTileFor(rt, c, request))

    if (b.photoKind === 'top') {
      const cols = Math.max(1, Math.min(n, Math.floor(b.w / 0.18)))
      const rows = Math.ceil(n / cols)
      const size = Math.min(b.w / cols * 0.86, b.d / rows * 0.86, TILE_MAX_M)
      if (size < 0.02) return
      const group = add(new THREE.Group())
      group.position.set(b.x, b.h + 0.004, b.z)
      group.rotation.x = -Math.PI / 2
      tiles.forEach((t, i) => {
        const c = i % cols
        const r = Math.floor(i / cols)
        const u = -((cols - 1) / 2 - c) * (b.w / cols)
        const v = ((rows - 1) / 2 - r) * (b.d / rows)
        addTile(group, t, size, u, v, 0)
      })
      return
    }

    // Front face: the side that faces the front edge of the booth.
    const dir = FRONT_DIR[model.front]
    const horizontal = dir.x === 0
    const faceW = horizontal ? b.w : b.d
    const cols = Math.max(1, Math.min(n, Math.floor(faceW / 0.18)))
    const rows = Math.ceil(n / cols)
    const size = Math.min(faceW / cols * 0.86, (b.h * 0.8) / rows, TILE_MAX_M)
    if (size < 0.02) return
    const group = add(new THREE.Group())
    const eps = 0.004
    // The face the tiles sit on: the outward side of the box, a hair off the surface.
    group.position.set(b.x + dir.x * (b.w / 2 + eps), 0, b.z + dir.z * (b.d / 2 + eps))
    group.rotation.y = dir.rotY
    tiles.forEach((t, i) => {
      const c = i % cols
      const r = Math.floor(i / cols)
      const u = -((cols - 1) / 2 - c) * (faceW / cols)
      const v = b.h / 2 + ((rows - 1) / 2 - r) * (size * 1.02)
      addTile(group, t, size, u, v, 0)
    })
  }

  function addTile(parent: THREE.Object3D, tile: PhotoTile, size: number, x: number, y: number, z: number) {
    const mat = track(new THREE.MeshBasicMaterial({ map: tile.texture, toneMapped: false }))
    const mesh = new THREE.Mesh(track(new THREE.PlaneGeometry(size, size)), mat)
    mesh.position.set(x, y, z)
    parent.add(mesh)
  }

  return made
}

export function View3DScene({ content, fixtures, colours, eventName, photos: photoMode, note }: View3DProps) {
  const model = useMemo(() => buildScene3D(content, fixtures, colours), [content, fixtures, colours])
  const [photos, setPhotos] = useState(() => (photoMode === 'phone-off' ? !isPhone() : false))
  const [view, setView] = useState<ViewName>('corner')
  const [error, setError] = useState<string | null>(null)
  const hostRef = useRef<HTMLDivElement | null>(null)
  const runtime = useRef<Runtime | null>(null)
  const modelRef = useRef(model)
  const viewRef = useRef<ViewName>(view)

  useEffect(() => { modelRef.current = model }, [model])

  // One renderer for the life of the view. Created and disposed here only.
  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    let renderer: THREE.WebGLRenderer
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, powerPreference: 'default' })
    } catch {
      setError('The 3D view needs WebGL. Try another browser or device; the 2D plan still works.')
      return
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, isPhone() ? 1.5 : 2))
    renderer.setClearColor(BG, 1)
    host.appendChild(renderer.domElement)

    const scene = new THREE.Scene()
    scene.background = new THREE.Color(BG)
    scene.add(new THREE.AmbientLight('#FFFFFF', 0.85))
    const sun = new THREE.DirectionalLight('#FFFFFF', 1.1)
    sun.position.set(6, 12, 8)
    scene.add(sun)
    const group = new THREE.Group()
    scene.add(group)
    const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 500)

    const controls = new OrbitControls(camera, renderer.domElement)
    controls.enableDamping = true
    controls.dampingFactor = 0.12
    controls.screenSpacePanning = true
    controls.minPolarAngle = 0.02
    controls.maxPolarAngle = Math.PI / 2 - 0.04

    const rt: Runtime = { renderer, camera, controls, scene, group, raf: 0, request: () => {}, photos: new Map() }
    const frame = () => {
      rt.raf = 0
      const moving = controls.update()
      renderer.render(scene, camera)
      if (moving) rt.request()
    }
    rt.request = () => { if (!rt.raf) rt.raf = requestAnimationFrame(frame) }
    controls.addEventListener('change', rt.request)

    const resize = () => {
      const w = Math.max(240, host.clientWidth || 640)
      const h = Math.round(Math.min(560, Math.max(320, w * 0.7)))
      renderer.setSize(w, h)
      camera.aspect = w / h
      camera.updateProjectionMatrix()
      rt.request()
    }
    const ro = new ResizeObserver(resize)
    ro.observe(host)
    resize()
    runtime.current = rt

    return () => {
      ro.disconnect()
      cancelAnimationFrame(rt.raf)
      controls.removeEventListener('change', rt.request)
      controls.dispose()
      group.clear()
      rt.photos.forEach((t) => t.texture.dispose())
      rt.photos.clear()
      renderer.dispose()
      renderer.forceContextLoss()
      renderer.domElement.remove()
      runtime.current = null
    }
  }, [])

  // Scene contents follow the saved layout and the photo switch.
  useEffect(() => {
    const rt = runtime.current
    if (!rt) return
    const size = Math.max(model.width, model.depth, model.maxHeight, 1)
    rt.controls.minDistance = size * 0.25
    rt.controls.maxDistance = size * 4
    const made = buildContents(rt, model, photos, rt.request)
    rt.request()
    return () => {
      rt.group.clear()
      made.forEach((d) => d.dispose())
    }
  }, [model, photos])

  // Frame the booth once, when the view opens. Later saves keep the user's camera.
  useEffect(() => {
    applyPreset(viewRef.current)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  function applyPreset(name: ViewName) {
    const rt = runtime.current
    if (!rt) return
    const p: CameraPreset = modelRef.current.cameras[name]
    rt.camera.position.set(...p.position)
    rt.controls.target.set(...p.target)
    rt.controls.update()
    rt.request()
  }

  function go(name: ViewName) {
    viewRef.current = name
    setView(name)
    applyPreset(name)
  }

  function download() {
    const rt = runtime.current
    if (!rt) return
    // Render and read in the same task so the canvas still holds this frame.
    rt.renderer.render(rt.scene, rt.camera)
    rt.renderer.domElement.toBlob((blob) => {
      if (!blob) return
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      const slug = eventName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'event'
      a.href = url
      a.download = `${slug}-layout-3d-${viewRef.current}.png`
      document.body.appendChild(a)
      a.click()
      a.remove()
      setTimeout(() => URL.revokeObjectURL(url), 1000)
    }, 'image/png')
  }

  const frontText = model.entrance
    ? 'Front = the Entrance side'
    : `Front = the ${EDGE_NAME[model.front]} edge of the plan (no Entrance labelled)`

  if (error) {
    return <p className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-800">{error}</p>
  }

  return (
    <div className="space-y-3">
      {note && <p className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-900">{note}</p>}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1">
          {(Object.keys(VIEW_LABEL) as ViewName[]).map((v) => (
            <button key={v} type="button" onClick={() => go(v)} aria-pressed={view === v}
              className={cn('rounded-lg px-3 py-1.5 text-xs font-semibold', view === v ? 'bg-[#0A0A0A] text-[#FFD700]' : 'bg-gray-100 text-gray-800 hover:bg-gray-200')}>
              {VIEW_LABEL[v]}
            </button>
          ))}
          <button type="button" onClick={() => applyPreset(view)} className="flex items-center gap-1 rounded-lg bg-gray-100 px-3 py-1.5 text-xs font-semibold text-gray-800 hover:bg-gray-200">
            <RotateCcw size={13} /> Reset view
          </button>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-2 text-xs font-semibold text-gray-800">
            <input type="checkbox" checked={photos} onChange={(e) => setPhotos(e.target.checked)} /> Show sock photos
          </label>
          <button type="button" onClick={download} className="flex items-center gap-1 rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-xs font-semibold text-gray-800 hover:bg-gray-50">
            <Download size={13} /> Download image
          </button>
        </div>
      </div>
      <p className="text-[11px] text-gray-500">
        Booth {formatMeasure(content.booth.width, content.booth.unit)} × {formatMeasure(content.booth.depth, content.booth.unit)}
        {' · '}{frontText}
        {' · '}Drag to turn, scroll or pinch to zoom, two fingers or right-drag to move. Read-only.
      </p>
      <div ref={hostRef} data-testid="view-3d" className="w-full overflow-hidden rounded-lg border border-gray-200" style={{ touchAction: 'none' }} />
    </div>
  )
}
