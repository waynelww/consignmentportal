'use client'

// The 3D view itself (three.js). Read-only: it draws the saved layout and never
// writes anything. Loaded only through View3D (dynamic, ssr: false).
//
// Cost on a phone: boxes and flat tiles only, one light set, no shadows, render
// on demand (a frame only while the camera moves), pixel ratio capped at 1.5,
// sock photos fetched only when switched on and drawn at 128 px.

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { Download, Maximize, RotateCcw, ZoomIn, ZoomOut } from 'lucide-react'
import { cn } from '@/lib/utils'
import { formatMeasure } from '@/lib/layout/format'
import { buildScene3D, type ColourRef, type Edge, type SceneBox, type Scene3DModel, type CameraPreset } from '@/lib/layout/scene3d'
import { stackHeight, stackLevels } from '@/lib/layout/stacks'
import {
  PEG_HOLE_PITCH_M,
  PEG_HOOK_OUT_M,
  PEG_SLOT_PITCH_M,
  buildPegRacks,
  pegCardCentre,
  pegCardSize,
  pegHolePoints,
  standSlotYs,
  type PegRack,
} from '@/lib/layout/pegboard-view'
import { buildCounters, COUNTER, type CounterModel, type CounterPrim } from '@/lib/layout/counter-view'
import {
  buildProps, DROPBALL_CM, DROPBALL_COLOURS, DROPBALL_TEXT, WHEEL_LABELS, wheelSegmentCentre, type PropModel,
} from '@/lib/layout/special-view'
import type { View3DProps } from './View3D'
import { DEFAULT_HOOK_PAIRS } from '@/lib/layout/hooks'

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
  /** Zooms the camera by this factor on distance to the target (clamped to the min/max limits). */
  zoom: (factor: number) => void
  /** Frames the whole booth from the current angle. */
  fit: () => void
  photos: Map<string, PhotoTile>
  pegAssets: PegAssets
}

interface Disposable { dispose: () => void }

/** Geometry and materials shared by every pegboard rack. Made once per view, disposed on unmount. */
interface PegAssets {
  unitBox: THREE.BoxGeometry
  unitPlane: THREE.PlaneGeometry
  hole: THREE.CircleGeometry
  hook: THREE.CylinderGeometry
  slot: THREE.BoxGeometry
  bulb: THREE.SphereGeometry
  black: THREE.MeshLambertMaterial
  stand: THREE.MeshLambertMaterial
  rail: THREE.MeshLambertMaterial
  metal: THREE.MeshLambertMaterial
  holeMat: THREE.MeshBasicMaterial
  slotMat: THREE.MeshBasicMaterial
  bulbMat: THREE.MeshBasicMaterial
  /** Counter (Table) parts. */
  unitCyl: THREE.CylinderGeometry
  white: THREE.MeshLambertMaterial
  wheel: THREE.MeshLambertMaterial
  machine: THREE.MeshLambertMaterial
  tray: THREE.MeshLambertMaterial
  holeDark: THREE.MeshBasicMaterial
}

const AXIS_Y = new THREE.Vector3(0, 1, 0)
const LOGO_H_M = 0.35
/** Name label height above a counter's cabinet top: clears the patch board and the QR sign. */
const COUNTER_LABEL_TOP_M = COUNTER.postH + COUNTER.signS + 0.05

function makePegAssets(): PegAssets {
  // Pre-turned so its axis runs along the rack's local z (out of the board).
  const hook = new THREE.CylinderGeometry(0.0025, 0.0025, 0.045, 5)
  hook.rotateX(Math.PI / 2)
  return {
    unitBox: new THREE.BoxGeometry(1, 1, 1),
    unitPlane: new THREE.PlaneGeometry(1, 1),
    hole: new THREE.CircleGeometry(0.007, 8),
    hook,
    slot: new THREE.BoxGeometry(0.022, 0.01, 0.004),
    bulb: new THREE.SphereGeometry(0.012, 8, 6),
    black: new THREE.MeshLambertMaterial({ color: '#141414' }),
    stand: new THREE.MeshLambertMaterial({ color: '#4B5563' }),
    rail: new THREE.MeshLambertMaterial({ color: '#D1D5DB' }),
    metal: new THREE.MeshLambertMaterial({ color: '#B6BCC8' }),
    holeMat: new THREE.MeshBasicMaterial({ color: '#8A8F98' }),
    slotMat: new THREE.MeshBasicMaterial({ color: '#0B0B0B' }),
    bulbMat: new THREE.MeshBasicMaterial({ color: '#FFEFC2', toneMapped: false }),
    unitCyl: new THREE.CylinderGeometry(0.5, 0.5, 1, 14),
    white: new THREE.MeshLambertMaterial({ color: '#F8FAFC' }),
    wheel: new THREE.MeshLambertMaterial({ color: '#1F2937' }),
    machine: new THREE.MeshLambertMaterial({ color: '#4B5563' }),
    tray: new THREE.MeshLambertMaterial({ color: '#9CA3AF' }),
    holeDark: new THREE.MeshBasicMaterial({ color: '#050505' }),
  }
}

function disposePegAssets(a: PegAssets) {
  for (const d of Object.values(a)) (d as Disposable).dispose()
}

/** World matrix of a point in a rack's local frame (x 0..width, z 0..depth, y up), with a size. */
function rackMatrix(p: PegRack, lx: number, ly: number, lz: number, sx = 1, sy = 1, sz = 1): THREE.Matrix4 {
  const ox = lx - p.width / 2
  const oz = lz - p.depth / 2
  const c = Math.cos(p.theta)
  const s = Math.sin(p.theta)
  // Same turn as a group with rotation.y = theta: (x, z) -> (x c + z s, -x s + z c).
  const pos = new THREE.Vector3(p.x + ox * c + oz * s, ly, p.z - ox * s + oz * c)
  const quat = new THREE.Quaternion().setFromAxisAngle(AXIS_Y, p.theta)
  return new THREE.Matrix4().compose(pos, quat, new THREE.Vector3(sx, sy, sz))
}

/** A logo board: the rack's top image when set, else the fixture name on black. Canvas kept at 256 px or less. */
function boardTexture(name: string, widthM: number, imageUrl: string | null, request: () => void, live: () => boolean): THREE.CanvasTexture {
  const w = 256
  const h = Math.round(Math.min(256, Math.max(48, (w * LOGO_H_M) / Math.max(widthM, 0.2))))
  const canvas = canvasOf(w, h)
  const ctx = canvas.getContext('2d')!
  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.SRGBColorSpace
  texture.generateMipmaps = false
  texture.minFilter = THREE.LinearFilter
  const paint = (img: HTMLImageElement | null) => {
    ctx.fillStyle = '#0B0B0B'
    ctx.fillRect(0, 0, w, h)
    if (img && img.naturalWidth > 0) {
      const s = Math.min((w - 16) / img.naturalWidth, (h - 16) / img.naturalHeight)
      const dw = img.naturalWidth * s
      const dh = img.naturalHeight * s
      ctx.drawImage(img, (w - dw) / 2, (h - dh) / 2, dw, dh)
    } else {
      drawText(ctx, name, w, h, '#FFFFFF', 14)
    }
  }
  paint(null)
  if (imageUrl) {
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.onload = () => {
      if (!live()) return
      paint(img)
      texture.needsUpdate = true
      request()
    }
    // A failed or blocked logo keeps the name.
    img.src = imageUrl
  }
  return texture
}

/**
 * The counter's front sticker: diagonal black and white stripes, a yellow strip along the
 * top and bottom edges, and the logo on a white centre. Loaded like the rack logo: a
 * failed or blocked image keeps the text. Canvas kept at 512 px or less.
 */
function stickerTexture(imageUrl: string, widthM: number, heightM: number, request: () => void, live: () => boolean): THREE.CanvasTexture {
  const w = 512
  const h = Math.round(Math.min(512, Math.max(64, (w * heightM) / Math.max(widthM, 0.2))))
  const canvas = canvasOf(w, h)
  const ctx = canvas.getContext('2d')!
  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.SRGBColorSpace
  texture.generateMipmaps = false
  texture.minFilter = THREE.LinearFilter
  const paint = (img: HTMLImageElement | null) => {
    ctx.fillStyle = '#FFFFFF'
    ctx.fillRect(0, 0, w, h)
    ctx.fillStyle = '#0B0B0B'
    const period = h * 0.5
    for (let x = -h; x < w + h; x += period) {
      ctx.beginPath()
      ctx.moveTo(x, 0)
      ctx.lineTo(x + period / 2, 0)
      ctx.lineTo(x + period / 2 + h, h)
      ctx.lineTo(x + h, h)
      ctx.closePath()
      ctx.fill()
    }
    const edge = Math.max(4, Math.round(h * 0.07))
    ctx.fillStyle = '#FACC15'
    ctx.fillRect(0, 0, w, edge)
    ctx.fillRect(0, h - edge, w, edge)
    const pw = w * 0.56
    const ph = h * 0.6
    ctx.fillStyle = '#FFFFFF'
    ctx.fillRect((w - pw) / 2, (h - ph) / 2, pw, ph)
    if (img && img.naturalWidth > 0) {
      const s = Math.min((pw - 16) / img.naturalWidth, (ph - 16) / img.naturalHeight)
      const dw = img.naturalWidth * s
      const dh = img.naturalHeight * s
      ctx.drawImage(img, (w - dw) / 2, (h - dh) / 2, dw, dh)
    } else {
      ctx.fillStyle = '#0B0B0B'
      ctx.font = `bold ${Math.round(ph * 0.4)}px sans-serif`
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.fillText('XOCKS', w / 2, h / 2)
    }
  }
  paint(null)
  const img = new Image()
  img.crossOrigin = 'anonymous'
  img.onload = () => {
    if (!live()) return
    paint(img)
    texture.needsUpdate = true
    request()
  }
  img.src = imageUrl
  return texture
}

/** The patch board face: "Pick Your Patch!" on black. Drawn in the canvas, no image. */
function patchBoardTexture(): THREE.CanvasTexture {
  const w = 256
  const h = 160
  const canvas = canvasOf(w, h)
  const ctx = canvas.getContext('2d')!
  ctx.fillStyle = '#0B0B0B'
  ctx.fillRect(0, 0, w, h)
  ctx.fillStyle = '#FACC15'
  ctx.font = 'bold 34px sans-serif'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText('PICK YOUR', w / 2, h * 0.38)
  ctx.fillText('PATCH!', w / 2, h * 0.66)
  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.SRGBColorSpace
  texture.generateMipmaps = false
  texture.minFilter = THREE.LinearFilter
  return texture
}

/** A placeholder QR face (finder squares and a fixed pattern). Not a real code. */
function qrTexture(): THREE.CanvasTexture {
  const s = 128
  const canvas = canvasOf(s, s)
  const ctx = canvas.getContext('2d')!
  ctx.fillStyle = '#FFFFFF'
  ctx.fillRect(0, 0, s, s)
  const n = 21
  const cell = s / n
  ctx.fillStyle = '#0B0B0B'
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      if ((i * 7 + j * 13) % 5 === 0) ctx.fillRect(i * cell, j * cell, cell, cell)
    }
  }
  for (const [x, y] of [[0, 0], [n - 7, 0], [0, n - 7]]) {
    ctx.fillStyle = '#FFFFFF'
    ctx.fillRect((x + 0.5) * cell, (y + 0.5) * cell, 6 * cell, 6 * cell)
    ctx.fillStyle = '#0B0B0B'
    ctx.fillRect((x + 1.5) * cell, (y + 1.5) * cell, 4 * cell, 4 * cell)
  }
  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.SRGBColorSpace
  texture.generateMipmaps = false
  texture.minFilter = THREE.LinearFilter
  return texture
}

/**
 * The spinning wheel's labels: white, clockwise from the top, each running outward along its
 * segment. A dark outline keeps them readable on the yellow segments. Transparent elsewhere.
 */
function wheelLabelTexture(): THREE.CanvasTexture {
  const size = 1024
  const c = canvasOf(size, size)
  const ctx = c.getContext('2d')!
  const R = size / 2
  const inner = R * 0.28
  const maxLen = R * 0.9 - inner
  ctx.textBaseline = 'middle'
  ctx.textAlign = 'left'
  ctx.lineJoin = 'round'
  WHEEL_LABELS.forEach((label, i) => {
    ctx.save()
    ctx.translate(R, R)
    // Canvas y runs down, so the outward direction at angle phi is rotate(-phi).
    ctx.rotate(-wheelSegmentCentre(i))
    let fs = 60
    ctx.font = `bold ${fs}px Arial, Helvetica, sans-serif`
    while (ctx.measureText(label).width > maxLen && fs > 20) {
      fs -= 2
      ctx.font = `bold ${fs}px Arial, Helvetica, sans-serif`
    }
    ctx.lineWidth = Math.max(4, fs / 8)
    ctx.strokeStyle = '#1A1A1A'
    ctx.strokeText(label, inner, 0)
    ctx.fillStyle = '#FFFFFF'
    ctx.fillText(label, inner, 0)
    ctx.restore()
  })
  const tex = new THREE.CanvasTexture(c)
  tex.needsUpdate = true
  return tex
}

/** The drop ball board's face in centimetres (see DROPBALL_CM): green frame, cream face, red header, slots, base. */
function dropballFaceTexture(): THREE.CanvasTexture {
  const k = 9.6 // pixels per centimetre: 768 × 1440 for 80 × 150 cm
  const W = DROPBALL_CM.w
  const H = DROPBALL_CM.h
  const c = canvasOf(W * k, H * k)
  const ctx = c.getContext('2d')!
  const X = (u: number) => u * k
  const Y = (v: number) => (H - v) * k // v measured up from the board's bottom edge
  const rect = (u0: number, u1: number, v0: number, v1: number, colour: string) => {
    ctx.fillStyle = colour
    ctx.fillRect(X(u0), Y(v1), X(u1) - X(u0), Y(v0) - Y(v1))
  }
  const text = (s: string, u: number, v: number, px: number, colour: string, maxCm: number) => {
    let size = px
    ctx.font = `bold ${size}px Arial, Helvetica, sans-serif`
    while (ctx.measureText(s).width > maxCm * k && size > 12) {
      size -= 2
      ctx.font = `bold ${size}px Arial, Helvetica, sans-serif`
    }
    ctx.fillStyle = colour
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText(s, X(u), Y(v))
  }
  const L = DROPBALL_CM.frameL
  const RT = W - DROPBALL_CM.frameR
  const slotW = (RT - L) / DROPBALL_CM.slots

  // Frame (green), cream face, red header band at the top.
  rect(0, W, 0, H, DROPBALL_COLOURS.frame)
  rect(L, RT, DROPBALL_CM.baseH, DROPBALL_CM.headerBottom, DROPBALL_COLOURS.face)
  rect(L, RT, DROPBALL_CM.headerBottom, DROPBALL_CM.headerTop, DROPBALL_COLOURS.red)
  text(DROPBALL_TEXT.header, (L + RT) / 2, (DROPBALL_CM.headerBottom + DROPBALL_CM.headerTop) / 2, 60, DROPBALL_COLOURS.white, RT - L - 6)

  // Slots along the bottom: thin red bars between them and a red line on top, numbered 1 to 8.
  for (let s = 1; s < DROPBALL_CM.slots; s++) rect(L + s * slotW - 0.4, L + s * slotW + 0.4, DROPBALL_CM.baseH, DROPBALL_CM.slotTop, DROPBALL_COLOURS.red)
  rect(L, RT, DROPBALL_CM.slotTop - 0.4, DROPBALL_CM.slotTop + 0.4, DROPBALL_COLOURS.red)
  for (let s = 0; s < DROPBALL_CM.slots; s++) {
    text(String(s + 1), L + (s + 0.5) * slotW, (DROPBALL_CM.baseH + DROPBALL_CM.slotTop) / 2, 46, DROPBALL_COLOURS.red, slotW - 1)
  }

  // Base strip (green, already the background) with white XOCKS.
  text(DROPBALL_TEXT.base, W / 2, DROPBALL_CM.baseH / 2, 52, DROPBALL_COLOURS.white, W - 10)

  // Vertical slogan on the left frame: reads from the bottom up.
  ctx.save()
  ctx.translate(X(L / 2), Y(H / 2))
  ctx.rotate(-Math.PI / 2)
  let fs = 40
  ctx.font = `bold ${fs}px Arial, Helvetica, sans-serif`
  while (ctx.measureText(DROPBALL_TEXT.side).width > (H - 20) * k && fs > 14) {
    fs -= 2
    ctx.font = `bold ${fs}px Arial, Helvetica, sans-serif`
  }
  ctx.fillStyle = DROPBALL_COLOURS.white
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText(DROPBALL_TEXT.side, 0, 0)
  ctx.restore()

  // Pegs are 3D (instanced), so the face only carries the print.
  const tex = new THREE.CanvasTexture(c)
  tex.needsUpdate = true
  return tex
}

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
function buildContents(rt: Runtime, model: Scene3DModel, photos: boolean, request: () => void, pegs: PegRack[], cardSize: number, counters: CounterModel[], props: PropModel[]): Disposable[] {
  const made: Disposable[] = []
  const add = <T extends THREE.Object3D>(o: T, parent: THREE.Object3D = rt.group): T => { parent.add(o); return o }
  const track = <T extends Disposable>(d: T): T => { made.push(d); return d }
  // Async image loads check this, so a late photo never touches a rebuilt or disposed scene.
  let live = true
  made.push({ dispose: () => { live = false } })
  const assets = rt.pegAssets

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

  // Pegboard racks: instanced holes, hooks, slots, bulbs and cards, one InstancedMesh each for the whole booth.
  const holes: THREE.Matrix4[] = []
  const hooks: THREE.Matrix4[] = []
  const slots: THREE.Matrix4[] = []
  const bulbs: THREE.Matrix4[] = []
  const cards = new Map<PhotoTile, THREE.Matrix4[]>()
  const pegById = new Map(pegs.map((p) => [p.id, p]))
  const counterById = new Map(counters.map((c) => [c.id, c]))
  const propById = new Map(props.map((p) => [p.id, p]))

  for (const b of model.boxes) {
    const peg = pegById.get(b.id)
    const counter = counterById.get(b.id)
    const prop = propById.get(b.id)
    if (peg) {
      addNameLabel(b, true)
      addPegRack(peg)
    } else if (counter) {
      addNameLabel(b, true, COUNTER_LABEL_TOP_M)
      addCounter(counter)
    } else if (prop) {
      // The wheel's pointer stands a little above the box, so its name sits higher.
      addNameLabel(b, true, prop.kind === 'wheel' ? 0.1 : 0)
      addProp(prop)
    } else {
      addBox(b)
    }
  }

  instanced(assets.hole, assets.holeMat, holes)
  instanced(assets.hook, assets.metal, hooks)
  instanced(assets.slot, assets.slotMat, slots)
  instanced(assets.bulb, assets.bulbMat, bulbs)
  cards.forEach((list, tile) => {
    const mat = track(new THREE.MeshBasicMaterial({ map: tile.texture, toneMapped: false }))
    instanced(assets.unitPlane, mat, list)
  })

  function instanced(geo: THREE.BufferGeometry, mat: THREE.Material, list: THREE.Matrix4[]) {
    if (list.length === 0) return
    const im = add(new THREE.InstancedMesh(geo, mat, list.length))
    list.forEach((m, i) => im.setMatrixAt(i, m))
    im.instanceMatrix.needsUpdate = true
    track(im)
  }

  /**
   * A display prop: the spinning wheel or the drop ball. Its primitives come from special-view.ts
   * (local frame 0..width, 0..depth, centred here). Holds no stock; a few meshes each.
   */
  function addProp(p: PropModel) {
    const g = add(new THREE.Group())
    g.position.set(p.x, 0, p.z)
    g.rotation.y = p.theta
    const ox = p.width / 2
    const oz = p.depth / 2
    const mats = new Map<string, THREE.Material>()
    const mat = (colour: string): THREE.Material => {
      let m = mats.get(colour)
      if (!m) {
        m = track(new THREE.MeshLambertMaterial({ color: colour, side: THREE.DoubleSide }))
        mats.set(colour, m)
      }
      return m
    }
    const at = (mesh: THREE.Object3D, x: number, y: number, z: number): THREE.Object3D => {
      mesh.position.set(x - ox, y, z - oz)
      return mesh
    }
    for (const prim of p.prims) {
      if (prim.shape === 'rod') {
        const a = new THREE.Vector3(prim.a.x - ox, prim.a.y, prim.a.z - oz)
        const b = new THREE.Vector3(prim.b.x - ox, prim.b.y, prim.b.z - oz)
        const dir = b.clone().sub(a)
        const mesh = new THREE.Mesh(track(new THREE.CylinderGeometry(prim.r, prim.r, dir.length(), 8)), mat(prim.colour))
        mesh.position.copy(a).add(b).multiplyScalar(0.5)
        mesh.quaternion.setFromUnitVectors(AXIS_Y, dir.normalize())
        g.add(mesh)
      } else if (prim.shape === 'cyl') {
        const mesh = at(new THREE.Mesh(track(new THREE.CylinderGeometry(prim.r, prim.r, prim.h, 24)), mat(prim.colour)), prim.c.x, prim.c.y, prim.c.z)
        if (prim.axis === 'z') mesh.rotation.x = Math.PI / 2
        g.add(mesh)
      } else if (prim.shape === 'box') {
        g.add(at(new THREE.Mesh(track(new THREE.BoxGeometry(prim.s.x, prim.s.y, prim.s.z)), mat(prim.colour)), prim.c.x, prim.c.y, prim.c.z))
      } else if (prim.shape === 'sector') {
        g.add(at(new THREE.Mesh(track(new THREE.CircleGeometry(prim.r, 16, prim.a0, prim.a1 - prim.a0)), mat(prim.colour)), prim.c.x, prim.c.y, prim.c.z))
      } else if (prim.shape === 'poly') {
        const shape = new THREE.Shape(prim.pts.map(([x, y]) => new THREE.Vector2(x - ox, y)))
        const mesh = new THREE.Mesh(track(new THREE.ShapeGeometry(shape)), mat(prim.colour))
        mesh.position.z = prim.z - oz
        g.add(mesh)
      } else if (prim.shape === 'sheet') {
        const tex = track(prim.texture === 'wheel-labels' ? wheelLabelTexture() : dropballFaceTexture())
        const sheetMat = track(new THREE.MeshBasicMaterial({ map: tex, transparent: prim.texture === 'wheel-labels', toneMapped: false, side: THREE.DoubleSide }))
        g.add(at(new THREE.Mesh(track(new THREE.PlaneGeometry(prim.w, prim.h)), sheetMat), prim.c.x, prim.c.y, prim.c.z))
      } else if (prim.shape === 'pegs') {
        // One instanced mesh for every peg on the board.
        const im = add(new THREE.InstancedMesh(track(new THREE.CylinderGeometry(prim.r, prim.r, prim.h, 10)), mat(prim.colour), prim.points.length), g)
        const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(Math.PI / 2, 0, 0))
        const m = new THREE.Matrix4()
        prim.points.forEach((pt, i) => {
          m.compose(new THREE.Vector3(pt.x - ox, pt.y, pt.z - oz), q, new THREE.Vector3(1, 1, 1))
          im.setMatrixAt(i, m)
        })
        im.instanceMatrix.needsUpdate = true
        track(im)
      }
    }
  }

  /** A counter (the Table): cabinet, wings, clips, sticker, patch board, QR, machines. Holds no stock. */
  function addCounter(c: CounterModel) {
    const g = add(new THREE.Group())
    g.position.set(c.x, 0, c.z)
    g.rotation.y = c.theta
    const faces = new Map<CounterPrim['kind'], THREE.Material>()
    const faceMat = (kind: CounterPrim['kind']): THREE.Material => {
      let m = faces.get(kind)
      if (m) return m
      if (kind === 'sticker') {
        m = track(new THREE.MeshBasicMaterial({ map: track(stickerTexture(c.logoUrl, c.width, c.height - COUNTER.top - COUNTER.body0, request, () => live)), toneMapped: false }))
      } else if (kind === 'patch_board' || kind === 'patch_small') {
        m = track(new THREE.MeshBasicMaterial({ map: track(patchBoardTexture()), toneMapped: false }))
      } else if (kind === 'qr_sign') {
        m = track(new THREE.MeshBasicMaterial({ map: track(qrTexture()), toneMapped: false }))
      } else {
        m = kindMaterial(kind)
      }
      faces.set(kind, m)
      return m
    }
    const kindMaterial = (kind: CounterPrim['kind']): THREE.Material => {
      switch (kind) {
        case 'wheel': return assets.wheel
        case 'clip': return assets.white
        case 'hole': return assets.holeDark
        case 'patch_tray': return assets.tray
        case 'qr_post': return assets.metal
        case 'machine': return assets.machine
        default: return assets.black
      }
    }
    for (const p of c.prims) {
      const geo = p.shape === 'box' ? assets.unitBox : p.shape === 'cyl' ? assets.unitCyl : assets.unitPlane
      const m = new THREE.Mesh(geo, faceMat(p.kind))
      m.scale.set(p.sx, p.sy, p.sz)
      m.position.set(p.x - c.width / 2, p.y, p.z - c.depth / 2)
      m.rotation.x = p.rotX
      g.add(m)
    }
  }

  function addPegRack(p: PegRack) {
    const g = add(new THREE.Group())
    g.position.set(p.x, 0, p.z)
    g.rotation.y = p.theta
    const hw = p.width / 2
    const hd = p.depth / 2
    for (const b of p.boxes) {
      const mat = b.kind === 'stand' ? assets.stand : b.kind === 'light_rail' ? assets.rail : assets.black
      const m = new THREE.Mesh(assets.unitBox, mat)
      m.scale.set(b.x1 - b.x0, b.y1 - b.y0, b.z1 - b.z0)
      m.position.set((b.x0 + b.x1) / 2 - hw, (b.y0 + b.y1) / 2, (b.z0 + b.z1) / 2 - hd)
      g.add(m)
      if (b.kind === 'logo_board') {
        // The face of the logo board, just in front of the black slab.
        const tex = track(boardTexture(p.name, p.width, p.topImageUrl, request, () => live))
        const face = new THREE.Mesh(assets.unitPlane, track(new THREE.MeshBasicMaterial({ map: tex, toneMapped: false })))
        face.scale.set(b.x1 - b.x0, b.y1 - b.y0, 1)
        face.position.set((b.x0 + b.x1) / 2 - hw, (b.y0 + b.y1) / 2, b.z1 + 0.002 - hd)
        g.add(face)
      }
    }
    for (const b of p.boxes) {
      if (b.kind === 'pegboard') {
        for (const pt of pegHolePoints(b, PEG_HOLE_PITCH_M)) holes.push(rackMatrix(p, pt.x, pt.y, pt.z))
      } else if (b.kind === 'stand') {
        for (const y of standSlotYs(b, PEG_SLOT_PITCH_M)) {
          slots.push(rackMatrix(p, (b.x0 + b.x1) / 2, y, b.z1 + 0.002))
        }
      }
    }
    for (const h of p.hooks) hooks.push(rackMatrix(p, h.x, h.y, h.z + PEG_HOOK_OUT_M))
    for (const bl of p.bulbs) bulbs.push(rackMatrix(p, bl.x, bl.y, bl.z))
    if (photos && p.skus.length > 0) {
      // One card per hook that has a colour on it. Empty hooks show just the hook.
      p.hooks.forEach((h, k) => {
        const colour = p.hookSkus[k]
        if (!colour) return
        const tile = photoTileFor(rt, colour, request)
        const c = pegCardCentre(h, cardSize, p.depth)
        const list = cards.get(tile) ?? []
        list.push(rackMatrix(p, c.x, c.y, c.z, cardSize, cardSize, 1))
        cards.set(tile, list)
      })
    }
  }

  function addNameLabel(b: SceneBox, pegboard: boolean, extraTop = 0) {
    // Name above the fixture (always faces the camera). Racks hang their photos on the front, so no top offset.
    // A stack's name sits above its top box (extraTop is the height of the boxes below it).
    const label = nameSprite(b.name)
    track(label.texture)
    track(label.sprite.material)
    const hasTop = !pegboard && photos && b.photoKind === 'top' && b.skus.length > 0
    label.sprite.position.set(b.x, b.h + extraTop + LABEL_H_M * 0.75 + (hasTop ? 0.04 : 0), b.z)
    add(label.sprite)
  }

  function addBox(b: SceneBox) {
    // A stack of N Stock boxes: N boxes of the same footprint, one on top of the other. Each has its own
    // outline, so the dark edge between two boxes shows where one ends and the next begins.
    const levels = stackLevels(b.h, b.stack)
    const geo = track(new THREE.BoxGeometry(b.w, b.h, b.d))
    const mat = track(new THREE.MeshLambertMaterial({ color: b.color }))
    const edgeGeo = track(new THREE.EdgesGeometry(geo))
    const edgeMat = track(new THREE.LineBasicMaterial({ color: '#0A0A0A', transparent: true, opacity: 0.5 }))
    for (const level of levels) {
      const mesh = add(new THREE.Mesh(geo, mat))
      mesh.position.set(b.x, (level.bottom + level.top) / 2, b.z)
      mesh.add(new THREE.LineSegments(edgeGeo, edgeMat))
    }
    const topY = stackHeight(b.h, b.stack)

    addNameLabel(b, false, topY - b.h)

    if (!photos || b.skus.length === 0) return
    const n = Math.min(b.skus.length, MAX_TILES)
    const tiles = b.skus.slice(0, n).map((c) => photoTileFor(rt, c, request))

    if (b.photoKind === 'top') {
      const cols = Math.max(1, Math.min(n, Math.floor(b.w / 0.18)))
      const rows = Math.ceil(n / cols)
      const size = Math.min(b.w / cols * 0.86, b.d / rows * 0.86, TILE_MAX_M)
      if (size < 0.02) return
      const group = add(new THREE.Group())
      group.position.set(b.x, topY + 0.004, b.z)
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
    const size = Math.min(faceW / cols * 0.86, (topY * 0.8) / rows, TILE_MAX_M)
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
      const v = topY / 2 + ((rows - 1) / 2 - r) * (size * 1.02)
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

/** One zoom step: 20% of the distance to the booth's target, each press. */
const ZOOM_IN = 0.8
const ZOOM_OUT = 1.2

/**
 * A zoom button. A press zooms once; holding it keeps zooming. Keyboard activation
 * (Enter or Space, which fires a click with detail 0) zooms once. Min 40 px for phones.
 */
function HoldZoomButton({ label, factor, onZoom, children }: { label: string; factor: number; onZoom: (f: number) => void; children: ReactNode }) {
  const timers = useRef<{ delay?: ReturnType<typeof setTimeout>; repeat?: ReturnType<typeof setInterval> }>({})
  const stop = useCallback(() => {
    clearTimeout(timers.current.delay)
    clearInterval(timers.current.repeat)
    timers.current = {}
  }, [])
  useEffect(() => stop, [stop])
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className="flex min-h-10 min-w-10 items-center justify-center rounded-lg bg-gray-100 text-gray-800 hover:bg-gray-200"
      onPointerDown={(e) => {
        if (e.button !== 0) return
        stop()
        onZoom(factor)
        timers.current.delay = setTimeout(() => {
          timers.current.repeat = setInterval(() => onZoom(factor), 120)
        }, 350)
      }}
      onPointerUp={stop}
      onPointerLeave={stop}
      onPointerCancel={stop}
      onClick={(e) => { if (e.detail === 0) onZoom(factor) }}
    >
      {children}
    </button>
  )
}

export function View3DScene({ content, fixtures, colours, eventName, photos: photoMode, note, parts, hookPairs }: View3DProps) {
  const model = useMemo(() => buildScene3D(content, fixtures, colours), [content, fixtures, colours])
  const partNames = useMemo(() => Object.fromEntries((parts ?? []).map((p) => [p.id, p.name])), [parts])
  const pegs = useMemo(
    () => buildPegRacks({ content, fixtures, boxes: model.boxes, front: model.front, partNames, colours, hookPairs: hookPairs ?? DEFAULT_HOOK_PAIRS }),
    [content, fixtures, model, partNames, colours, hookPairs],
  )
  const cardSize = useMemo(() => pegCardSize(pegs), [pegs])
  const counters = useMemo(
    () => buildCounters({ content, fixtures, boxes: model.boxes, front: model.front }),
    [content, fixtures, model],
  )
  const props = useMemo(
    () => buildProps({ content, fixtures, boxes: model.boxes, front: model.front }),
    [content, fixtures, model],
  )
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

    const pegAssets = makePegAssets()
    // Zoom goal: distance to the target that the frames are easing towards (null = not zooming).
    let zoomGoal: number | null = null
    const zoomBy = (factor: number) => {
      const current = zoomGoal ?? camera.position.distanceTo(controls.target)
      zoomGoal = Math.min(controls.maxDistance, Math.max(controls.minDistance, current * factor))
      rt.request()
    }
    const fitView = () => {
      const fit = modelRef.current.fit
      zoomGoal = null
      const offset = camera.position.clone().sub(controls.target)
      if (offset.lengthSq() === 0) offset.set(0, 1, 0)
      offset.setLength(fit.distance)
      controls.target.set(...fit.target)
      camera.position.copy(controls.target).add(offset)
      controls.update()
      rt.request()
    }
    const rt: Runtime = { renderer, camera, controls, scene, group, raf: 0, request: () => {}, zoom: zoomBy, fit: fitView, photos: new Map(), pegAssets }
    const frame = () => {
      rt.raf = 0
      if (zoomGoal !== null) {
        // Ease the distance towards the goal; snap when close, so the zoom always ends exactly on it.
        const offset = camera.position.clone().sub(controls.target)
        const d = offset.length()
        if (d === 0) {
          zoomGoal = null
        } else {
          const goal = zoomGoal
          const next = Math.abs(goal - d) < 0.001 * goal ? goal : d + (goal - d) * 0.3
          offset.setLength(next)
          camera.position.copy(controls.target).add(offset)
          if (next === goal) zoomGoal = null
        }
      }
      const moving = controls.update()
      renderer.render(scene, camera)
      if (moving || zoomGoal !== null) rt.request()
    }
    rt.request = () => { if (!rt.raf) rt.raf = requestAnimationFrame(frame) }
    controls.addEventListener('change', rt.request)

    // Keyboard: + or = zooms in, - zooms out, while the picture has focus.
    renderer.domElement.tabIndex = 0
    renderer.domElement.setAttribute('aria-label', '3D view of the booth. Plus and minus keys zoom in and out.')
    const onKey = (e: KeyboardEvent) => {
      if (e.key === '+' || e.key === '=') { e.preventDefault(); zoomBy(ZOOM_IN) }
      else if (e.key === '-' || e.key === '_') { e.preventDefault(); zoomBy(ZOOM_OUT) }
    }
    renderer.domElement.addEventListener('keydown', onKey)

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
      renderer.domElement.removeEventListener('keydown', onKey)
      controls.dispose()
      group.clear()
      rt.photos.forEach((t) => t.texture.dispose())
      rt.photos.clear()
      disposePegAssets(pegAssets)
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
    const made = buildContents(rt, model, photos, rt.request, pegs, cardSize, counters, props)
    rt.request()
    return () => {
      rt.group.clear()
      made.forEach((d) => d.dispose())
    }
  }, [model, photos, pegs, cardSize, counters, props])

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
          <div className="flex items-center gap-1" role="group" aria-label="Zoom">
            <HoldZoomButton label="Zoom out" factor={ZOOM_OUT} onZoom={(f) => runtime.current?.zoom(f)}>
              <ZoomOut size={16} />
            </HoldZoomButton>
            <HoldZoomButton label="Zoom in" factor={ZOOM_IN} onZoom={(f) => runtime.current?.zoom(f)}>
              <ZoomIn size={16} />
            </HoldZoomButton>
            <button type="button" aria-label="Fit whole booth in view" onClick={() => runtime.current?.fit()}
              className="flex min-h-10 min-w-10 items-center justify-center gap-1 rounded-lg bg-gray-100 px-2 text-xs font-semibold text-gray-800 hover:bg-gray-200">
              <Maximize size={14} /> Fit
            </button>
          </div>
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
        {' · '}Drag to turn, scroll or pinch to zoom, two fingers or right-drag to move. Zoom buttons, or + and − with the picture focused. Read-only.
      </p>
      <div ref={hostRef} data-testid="view-3d" className="w-full overflow-hidden rounded-lg border border-gray-200" style={{ touchAction: 'none' }} />
    </div>
  )
}
