'use client'

// Event Layout Builder — the planning editor (Plan tab).
// Mouse and touch share one pointer path: window-level pointermove / pointerup
// listeners, so a finger or a mouse drags fixtures from the library onto the
// grid, moves them, and the spot is checked before anything changes.

import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as RPointerEvent } from 'react'
import { toast } from 'sonner'
import { Copy, RotateCw, Trash2, ZoomIn, ZoomOut, Search, Type, AlertTriangle, Undo2, Save, Lock, X } from 'lucide-react'
import { cn } from '@/lib/utils'
import { LayoutCanvas, type CanvasGhost, type CanvasItem, type CanvasZone } from './LayoutCanvas'
import { canPlace, firstFreeSpot, gridSize, insideGrid, rectOf, type Rect } from '@/lib/layout/geometry'
import { defaultPairsEach, pairsFor, pegboardPanels, planPairsFor } from '@/lib/layout/outputs'
import { pruneBoards } from '@/lib/layout/boards'
import { STACK_MAX, STACK_MIN, isStackable, stackOf, storedStack } from '@/lib/layout/stacks'
import { checkLayoutGeometry } from '@/lib/layout/validate'
import { diffLayout } from '@/lib/layout/diff'
import { formatMeasure } from '@/lib/layout/format'
import { itemHooks, layoutHooks } from '@/lib/layout/hooks'
import { materialiseHooks, offersStockPanels, rackPanels } from '@/lib/layout/rack-hooks'
import { colourName, rackSummary, setRackHookType, setRackHooksPerPanel, setRackPanels, stockPanelFit, toggleRackColour } from '@/lib/layout/rack-panel'
import { coloursOnOtherRacks, duplicateWarnings, duplicateWarningsOn } from '@/lib/layout/rack-colours'
import { type HookType, RACK_PANEL_OPTIONS, type HooksPerBoard, type RackPanelCount } from '@/lib/layout/types'
import { RackHookEditor } from './RackHookEditor'
import { colourModeOf, withManualSwitch } from '@/lib/layout/colour-mode'
import type { AutoResponse } from '@/lib/layout/auto-colours'
import { PART_VARIANT_LABELS } from '@/lib/layout/parts'
import {
  CELL_UNITS, DEFAULT_HOOKS_PER_BOARD, DEFAULT_HOOK_TYPE, HOOK_TYPES, HOOK_TYPE_LABELS, HOOKS_PER_BOARD_OPTIONS, LAYOUT_UNITS, LAYOUT_UNIT_LABELS, MAX_GRID_CELLS, PRODUCT_TYPES, PRODUCT_TYPE_LABELS,
  holdsNoStock, type CellUnit, type FixtureDef, type LayoutContent, type LayoutExtra, type LayoutProductType, type LayoutUnit, type LayoutZone, type PlacedFixture,
} from '@/lib/layout/types'
import type { AdminLayoutView, ColourOption } from '@/lib/layout/view-types'

/** Fills the hook and extras fields for content saved before they existed (or restored from an old version). */
function withHookDefaults(c: LayoutContent): LayoutContent {
  return {
    ...c,
    hooks_per_board: c.hooks_per_board === 7 ? 7 : DEFAULT_HOOKS_PER_BOARD,
    hook_type: c.hook_type === 'short' ? 'short' : DEFAULT_HOOK_TYPE,
    extras: (c.extras ?? []).map((x) => ({ part_id: x.part_id, qty: x.qty })),
    items: c.items.map((it) => ({ ...it, hooks_per_board: it.hooks_per_board ?? null, hook_type: it.hook_type ?? null })),
  }
}

type Pt = { x: number; y: number }
type Drag =
  | { kind: 'item' | 'zone'; id: string; start: Pt; origin: Pt; w: number; h: number; moved: boolean; cur: Pt; valid: boolean }
  | { kind: 'new'; fixtureId: string; w: number; h: number; start: Pt; moved: boolean; over: Pt | null; valid: boolean }

interface Ctx {
  draft: LayoutContent
  grid: { w: number; h: number }
  px: number
  spec: LayoutContent['cell']
  defs: Map<string, FixtureDef>
  colours: Map<string, ColourOption>
}

const uid = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`)

function occupiedRects(c: Ctx, exceptId?: string): Rect[] {
  const out: Rect[] = []
  for (const it of c.draft.items) {
    if (it.id === exceptId) continue
    const def = c.defs.get(it.fixture_id)
    if (def) out.push(rectOf(it, def, c.spec))
  }
  return out
}

function newItem(fixtureId: string, x: number, y: number): PlacedFixture {
  return { id: uid(), fixture_id: fixtureId, x, y, rotation: 0, types: [], product_ids: [], auto_pairs: true, pairs: {}, patches: false, hooks_per_board: null, hook_type: DEFAULT_HOOK_TYPE, colour_mode: 'auto' }
}

/** Writes the server's fill into the draft, for racks that are still Auto. Other racks are left alone. */
function applyAutoFill(content: LayoutContent, racks: AutoResponse['racks']): LayoutContent {
  return {
    ...content,
    items: content.items.map((i) => {
      const fill = racks[i.id]
      if (!fill || colourModeOf(i) !== 'auto') return i
      const { pairs: _p, auto_pairs: _a, boards: _b, ...rest } = i
      const out: PlacedFixture = { ...rest, product_ids: fill.product_ids, hooks: fill.hooks, colour_mode: 'auto' }
      if (Object.keys(fill.boards).length > 0) out.boards = fill.boards
      return out
    }),
  }
}

/** Keeps only colours whose type is still chosen; drops their pairs too. */
function withTypes(item: PlacedFixture, types: LayoutProductType[], colours: Map<string, ColourOption>): PlacedFixture {
  const product_ids = item.product_ids.filter((pid) => types.includes(colours.get(pid)?.category as LayoutProductType))
  const pairs: Record<string, number> = {}
  for (const pid of product_ids) if (item.pairs && pid in item.pairs) pairs[pid] = item.pairs[pid]
  const hooks = item.hooks ? Object.fromEntries(Object.entries(item.hooks).filter(([pid]) => product_ids.includes(pid))) : undefined
  return { ...item, types, product_ids, pairs, hooks, boards: pruneBoards(item.boards, product_ids) }
}

export function LayoutBuilder({ view, eventId, onSaved, onDirtyChange }: { view: AdminLayoutView; eventId: string; onSaved: () => void; onDirtyChange?: (dirty: boolean) => void }) {
  const fixtures = view.fixtures
  const colourList = view.colours
  // Older racks with typed or automatic pairs are converted to hooks here (rack-hooks.ts). The
  // conversion is only saved when the layout is saved; `savedTypedIds` drives the one-time note.
  const savedMaterial = useMemo(() => {
    const cat = new Map(view.colours.map((c) => [c.id, c.category ?? 'other']))
    return materialiseHooks(withHookDefaults(view.layout.content), new Map(view.fixtures.map((f) => [f.id, f])), view.hook_pairs, (pid) => cat.get(pid) ?? 'other')
  }, [view.layout.content, view.fixtures, view.colours, view.hook_pairs])
  const savedContent = savedMaterial.content
  const savedTypedIds = useMemo(() => new Set(savedMaterial.typed), [savedMaterial])
  const savedVersion = view.layout.version
  const partChoices = useMemo(() => view.parts.filter((p) => p.active), [view.parts])
  const partById = useMemo(() => new Map(view.parts.map((p) => [p.id, p])), [view.parts])

  const [draft, setDraft] = useState<LayoutContent>(savedContent)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [zoom, setZoom] = useState(1)
  const [wrapWidth, setWrapWidth] = useState(640)
  const [saving, setSaving] = useState(false)
  const [reasonOpen, setReasonOpen] = useState(false)
  const [reason, setReason] = useState('')
  const [drag, setDrag] = useState<Drag | null>(null)
  const [search, setSearch] = useState('')
  const [colourSearch, setColourSearch] = useState('')
  const [pickerFor, setPickerFor] = useState<string | null>(null)
  // One-line note under a rack's Panels toggle, e.g. "Hooks trimmed to fit 3 panels". Not stored.
  const [panelNotes, setPanelNotes] = useState<Record<string, string>>({})

  // Notes for saved Manual racks that no longer fit their stock panels (an old layout without `panels` reads
  // as 3 on a 4- or 5-panel rack): hooks are read trimmed, most hooks first, and a pin below the stock panels
  // reads as Any board. Auto racks are refilled by the page-open refresh instead. Not stored.
  const loadPanelNotes = useMemo(() => {
    const cat = new Map(view.colours.map((c) => [c.id, c.category ?? 'other']))
    const names = new Map(view.colours.map((c) => [c.id, c]))
    const out: Record<string, string> = {}
    const layout = layoutHooks(savedContent)
    for (const item of savedContent.items) {
      const def = view.fixtures.find((f) => f.id === item.fixture_id)
      if (!def || !offersStockPanels(def) || colourModeOf(item) !== 'manual') continue
      const fit = stockPanelFit(item, def, layout, view.hook_pairs, (pid) => cat.get(pid) ?? 'other')
      const n = rackPanels(item, def)
      const lines: string[] = []
      if (fit.trimmed > 0) lines.push(`Hooks trimmed to fit ${n} panels`)
      for (const p of fit.pinsOff) lines.push(`${colourName(names.get(p.id))} was on Board ${p.board}, which is not on a ${n}-stock-panel rack: now Any board`)
      if (lines.length) out[item.id] = lines.join('. ')
    }
    return out
  }, [savedContent, view.fixtures, view.colours, view.hook_pairs])

  // Reset the editor when another version is saved (page reload).
  useEffect(() => {
    setDraft(savedContent)
    setPanelNotes(loadPanelNotes)
    setSelectedId(null)
    setAutoFilled(new Set())
    setAutoNote(null)
    // savedVersion changes exactly when the server copy changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [savedVersion])

  const defs = useMemo(() => new Map(fixtures.map((f) => [f.id, f])), [fixtures])
  const colourById = useMemo(() => new Map(colourList.map((c) => [c.id, c])), [colourList])
  const rackCategoryOf = (pid: string) => colourById.get(pid)?.category ?? 'other'
  const grid = useMemo(() => gridSize(draft), [draft])
  const gridBad = grid.w > MAX_GRID_CELLS || grid.h > MAX_GRID_CELLS
  const baseCell = Math.max(10, Math.min(44, Math.floor((wrapWidth - 24) / Math.max(1, grid.w))))
  const cell = Math.max(8, Math.round(baseCell * zoom))

  const boardRef = useRef<HTMLDivElement | null>(null)
  const wrapRef = useRef<HTMLDivElement | null>(null)
  const dragRef = useRef<Drag | null>(null)
  const ctxRef = useRef<Ctx>({ draft, grid, px: cell, spec: draft.cell, defs, colours: colourById })
  useEffect(() => {
    ctxRef.current = { draft, grid, px: cell, spec: draft.cell, defs, colours: colourById }
  })

  useEffect(() => {
    const el = wrapRef.current
    if (!el) return
    const ro = new ResizeObserver(() => setWrapWidth(el.clientWidth || 640))
    ro.observe(el)
    setWrapWidth(el.clientWidth || 640)
    return () => ro.disconnect()
  }, [])

  const dirty = useMemo(() => JSON.stringify(draft) !== JSON.stringify(savedContent), [draft, savedContent])
  // The page's 3D view says when the Plan has unsaved changes.
  useEffect(() => { onDirtyChange?.(dirty) }, [dirty, onDirtyChange])

  // Auto colours (Auto/Manual per rack). Final layouts are never refreshed. See lib/layout/auto-colours.ts.
  const isFinal = view.status === 'final'
  const dirtyRef = useRef(false)
  useEffect(() => { dirtyRef.current = dirty }, [dirty])
  const [autoFilled, setAutoFilled] = useState<Set<string>>(new Set())
  const [autoReasons, setAutoReasons] = useState<Record<string, Record<string, string>>>({})
  const [autoNote, setAutoNote] = useState<string | null>(null)
  const openedRef = useRef(false)

  // Auto result for the draft: merged into the unsaved changes, nothing saved.
  async function fillDraft(content: LayoutContent, rackIds: string[] | null) {
    try {
      const res = await fetch(`/api/events/${eventId}/layout/auto`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'draft', content, rack_ids: rackIds ?? undefined }),
      })
      const body = (await res.json().catch(() => null)) as AutoResponse | { error?: string } | null
      if (!res.ok || !body || !('changed' in body)) {
        toast.error((body as { error?: string } | null)?.error ?? 'Could not refresh auto colours')
        return
      }
      setAutoReasons((r) => ({ ...r, ...body.reasons }))
      // Every rack the refill covered is marked auto-filled (see responseOf), so a save keeps it Auto.
      setDraft((prev) => applyAutoFill(prev, body.racks))
      setAutoFilled((s) => new Set([...s, ...Object.keys(body.racks)]))
    } catch {
      toast.error('Could not reach the server to refresh auto colours. Your changes are still here.')
    }
  }

  // When the page opens: refresh the Auto racks of the saved layout. A new version only if a rack changed.
  // If the editor has unsaved changes, the result goes into those instead of being saved.
  useEffect(() => {
    if (isFinal || openedRef.current) return
    openedRef.current = true
    void (async () => {
      if (dirtyRef.current) { await fillDraft(draft, null); return }
      try {
        const res = await fetch(`/api/events/${eventId}/layout/auto`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ mode: 'save', base_version: savedVersion }),
        })
        const body = (await res.json().catch(() => null)) as AutoResponse | null
        if (!res.ok || !body || !('changed' in body)) return
        setAutoReasons(body.reasons)
        if (body.changed.length === 0) return
        const n = body.changed.length
        toast.success(`Auto colours refreshed: ${n} rack${n === 1 ? '' : 's'} (version ${body.version})`)
        if (dirtyRef.current) {
          setAutoNote(`Auto colours were saved as version ${body.version}. Your unsaved changes are kept. Reload the page to see the new colours before you save.`)
        } else {
          onSaved()
        }
      } catch {
        // Auto colours are a convenience: the editor works without them.
      }
    })()
    // Runs once per page open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  /**
   * Sets a rack's panels (3 or 4). Hooks that no longer fit are trimmed (Manual) or refilled (Auto).
   * The rack keeps its Auto or Manual mode: this is not a colour change, so withManualSwitch is not used.
   */
  function setRackPanelCount(id: string, n: RackPanelCount) {
    const item = draft.items.find((i) => i.id === id)
    const def = item && defs.get(item.fixture_id)
    if (!item || !def) return
    const { item: next, trimmed, movedPins } = setRackPanels(item, def, n, layoutHooks(draft), view.hook_pairs, rackCategoryOf)
    const nextContent: LayoutContent = { ...draft, items: draft.items.map((i) => (i.id === id ? next : i)) }
    setDraft(nextContent)
    setPanelNotes((p) => {
      const out = { ...p }
      const lines: string[] = []
      if (trimmed > 0 && colourModeOf(next) === 'manual') lines.push(`Hooks trimmed to fit ${n} panels`)
      for (const pid of movedPins) {
        lines.push(`${colourName(colourById.get(pid))} was on Board ${item.boards?.[pid]}, which is not on a ${n}-stock-panel rack: now Any board`)
      }
      if (lines.length) out[id] = lines.join('. ')
      else delete out[id]
      return out
    })
    if (!isFinal && colourModeOf(next) === 'auto') void fillDraft(nextContent, [id])
  }

  /**
   * Sets a rack's own hooks per panel (6 or 7). Hooks that no longer fit are trimmed (Manual) or refilled (Auto).
   * Same rules as the stock panels: the rack keeps its Auto or Manual mode.
   */
  function setRackHooksPerPanelCount(id: string, n: HooksPerBoard) {
    const item = draft.items.find((i) => i.id === id)
    const def = item && defs.get(item.fixture_id)
    if (!item || !def) return
    const { item: next, trimmed } = setRackHooksPerPanel(item, def, n, layoutHooks(draft), view.hook_pairs, rackCategoryOf)
    const nextContent: LayoutContent = { ...draft, items: draft.items.map((i) => (i.id === id ? next : i)) }
    setDraft(nextContent)
    setPanelNotes((p) => {
      const out = { ...p }
      if (trimmed > 0 && colourModeOf(next) === 'manual') out[id] = `Hooks trimmed to fit ${n} hooks per panel`
      else delete out[id]
      return out
    })
    if (!isFinal && colourModeOf(next) === 'auto') void fillDraft(nextContent, [id])
  }

  /** Sets a rack's own hook type (Medium or Short). Hooks stay; pairs per hook follow the type. */
  function setRackHookTypeChoice(id: string, type: HookType) {
    const item = draft.items.find((i) => i.id === id)
    if (!item) return
    const next = setRackHookType(item, type)
    const nextContent: LayoutContent = { ...draft, items: draft.items.map((i) => (i.id === id ? next : i)) }
    setDraft(nextContent)
    if (!isFinal && colourModeOf(next) === 'auto') void fillDraft(nextContent, [id])
  }

  /** A hand change to a rack's colours, hooks or boards: the rack becomes Manual (see withManualSwitch). */
  function updateRack(id: string, fn: (it: PlacedFixture) => PlacedFixture) {
    setDraft((prev) => ({ ...prev, items: prev.items.map((i) => (i.id === id ? withManualSwitch(i, fn(i)) : i)) }))
  }

  /** Back to auto: the rack is Auto again and its colours and hooks are refilled from the latest sales. */
  function backToAuto(id: string) {
    const next: LayoutContent = { ...draft, items: draft.items.map((i) => (i.id === id ? { ...i, colour_mode: 'auto' as const } : i)) }
    setDraft(next)
    void fillDraft(next, [id])
  }
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange])
  useEffect(() => {
    if (!dirty) return
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = '' }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [dirty])

  const problems = useMemo(() => checkLayoutGeometry(draft, fixtures, {
    fixtureName: (id) => defs.get(id)?.name ?? 'A fixture',
  }), [draft, fixtures, defs])

  const usedCount = useMemo(() => {
    const m = new Map<string, number>()
    for (const it of draft.items) m.set(it.fixture_id, (m.get(it.fixture_id) ?? 0) + 1)
    return m
  }, [draft.items])
  const overOwned = fixtures.filter((f) => f.active && (usedCount.get(f.id) ?? 0) > f.quantity_owned)

  const pendingLines = useMemo(() => {
    if (!dirty) return [] as string[]
    return diffLayout(savedVersion > 0 ? savedContent : null, draft, {
      fixtureName: (id) => defs.get(id)?.name ?? 'A fixture',
      colourLabel: (id) => colourById.get(id)?.sku ?? 'a colour',
      partName: (id) => partById.get(id)?.name ?? 'A removed part',
      rackPanels: (item) => { const d = defs.get(item.fixture_id); return pegboardPanels(d) > 0 ? rackPanels(item, d) : undefined },
    })
  }, [dirty, draft, savedContent, savedVersion, defs, colourById, partById])

  // ── Drag: one path for mouse and touch ───────────────────────────────────
  const api = useRef<{ move: (e: PointerEvent) => void; up: (e: PointerEvent) => void }>({ move: () => {}, up: () => {} })

  const stableMove = useCallback((e: PointerEvent) => api.current.move(e), [])
  const stableUp = useCallback((e: PointerEvent) => api.current.up(e), [])

  const endDrag = useCallback(() => {
    window.removeEventListener('pointermove', stableMove)
    window.removeEventListener('pointerup', stableUp)
    window.removeEventListener('pointercancel', stableUp)
    dragRef.current = null
    setDrag(null)
  }, [stableMove, stableUp])

  const beginDrag = useCallback((d: Drag) => {
    dragRef.current = d
    setDrag(d)
    window.addEventListener('pointermove', stableMove)
    window.addEventListener('pointerup', stableUp)
    window.addEventListener('pointercancel', stableUp)
  }, [stableMove, stableUp])

  function placeAt(fixtureId: string, x: number, y: number): boolean {
    const c = ctxRef.current
    const def = c.defs.get(fixtureId)
    if (!def) return false
    const rect = rectOf({ x, y, rotation: 0 }, def, c.spec)
    if (!canPlace(rect, c.grid, occupiedRects(c))) {
      toast.error('That spot is taken or outside the booth')
      return false
    }
    const item = newItem(fixtureId, x, y)
    setDraft((prev) => ({ ...prev, items: [...prev.items, item] }))
    setSelectedId(item.id)
    return true
  }

  function placeFirst(fixtureId: string) {
    const c = ctxRef.current
    const def = c.defs.get(fixtureId)
    if (!def) return
    const { w, h } = rectOf({ x: 0, y: 0, rotation: 0 }, def, c.spec)
    const spot = firstFreeSpot(w, h, c.grid, occupiedRects(c))
    if (!spot) { toast.error(`No room left on the booth for ${def.name}`); return }
    placeAt(fixtureId, spot.x, spot.y)
  }

  function startLibraryDrag(e: RPointerEvent<HTMLDivElement>, f: FixtureDef) {
    if (e.button !== undefined && e.button !== 0) return
    const { w, h } = rectOf({ x: 0, y: 0, rotation: 0 }, f, draft.cell)
    beginDrag({ kind: 'new', fixtureId: f.id, w, h, start: { x: e.clientX, y: e.clientY }, moved: false, over: null, valid: false })
  }

  function startItemDrag(e: RPointerEvent<HTMLDivElement>, id: string) {
    const c = ctxRef.current
    const it = c.draft.items.find((i) => i.id === id)
    const def = it && c.defs.get(it.fixture_id)
    if (!it || !def) return
    const r = rectOf(it, def, c.spec)
    setSelectedId(id)
    beginDrag({ kind: 'item', id, start: { x: e.clientX, y: e.clientY }, origin: { x: r.x, y: r.y }, w: r.w, h: r.h, moved: false, cur: { x: r.x, y: r.y }, valid: true })
  }

  function startZoneDrag(e: RPointerEvent<HTMLDivElement>, id: string) {
    const z = ctxRef.current.draft.zones.find((i) => i.id === id)
    if (!z) return
    setSelectedId(id)
    beginDrag({ kind: 'zone', id, start: { x: e.clientX, y: e.clientY }, origin: { x: z.x, y: z.y }, w: z.w, h: z.h, moved: false, cur: { x: z.x, y: z.y }, valid: true })
  }

  api.current.move = (e: PointerEvent) => {
    const d = dragRef.current
    const c = ctxRef.current
    if (!d) return
    const dx = e.clientX - d.start.x
    const dy = e.clientY - d.start.y
    const movedNow = d.moved || Math.hypot(dx, dy) > 5
    if (d.kind === 'new') {
      const rect = boardRef.current?.getBoundingClientRect()
      if (!rect) return
      const over = e.clientX >= rect.left && e.clientX <= rect.right && e.clientY >= rect.top && e.clientY <= rect.bottom
      const x = Math.floor((e.clientX - rect.left) / c.px) - Math.floor(d.w / 2)
      const y = Math.floor((e.clientY - rect.top) / c.px) - Math.floor(d.h / 2)
      const valid = over && canPlace({ x, y, w: d.w, h: d.h }, c.grid, occupiedRects(c))
      const next: Drag = { ...d, moved: movedNow, over: over ? { x, y } : null, valid }
      dragRef.current = next
      setDrag(next)
      return
    }
    const x = d.origin.x + Math.round(dx / c.px)
    const y = d.origin.y + Math.round(dy / c.px)
    const rect = { x, y, w: d.w, h: d.h }
    const valid = d.kind === 'item'
      ? canPlace(rect, c.grid, occupiedRects(c, d.id))
      : insideGrid(rect, c.grid)
    const next: Drag = { ...d, moved: movedNow, cur: { x, y }, valid }
    dragRef.current = next
    setDrag(next)
  }

  api.current.up = () => {
    const d = dragRef.current
    endDrag()
    if (!d) return
    if (d.kind === 'new') {
      if (!d.moved) { placeFirst(d.fixtureId); return }
      if (d.over && d.valid) placeAt(d.fixtureId, d.over.x, d.over.y)
      else if (d.over) toast.error('That spot is taken or outside the booth')
      return
    }
    const moved = d.cur.x !== d.origin.x || d.cur.y !== d.origin.y
    if (!moved) return
    if (!d.valid) { toast.error('That spot is taken or outside the booth'); return }
    const { x, y } = d.cur
    if (d.kind === 'item') {
      setDraft((prev) => ({ ...prev, items: prev.items.map((i) => (i.id === d.id ? { ...i, x, y } : i)) }))
    } else {
      setDraft((prev) => ({ ...prev, zones: prev.zones.map((z) => (z.id === d.id ? { ...z, x, y } : z)) }))
    }
  }

  useEffect(() => () => endDrag(), [endDrag])

  // ── Fixture actions ─────────────────────────────────────────────────────
  function selectedItem(): PlacedFixture | undefined {
    return draft.items.find((i) => i.id === selectedId)
  }

  function rotate(id: string) {
    const c = ctxRef.current
    const it = c.draft.items.find((i) => i.id === id)
    const def = it && c.defs.get(it.fixture_id)
    if (!it || !def) return
    const next: 0 | 90 = it.rotation === 0 ? 90 : 0
    const rect = rectOf({ ...it, rotation: next }, def, c.spec)
    if (!canPlace(rect, c.grid, occupiedRects(c, id))) { toast.error('No room to turn it here'); return }
    setDraft((prev) => ({ ...prev, items: prev.items.map((i) => (i.id === id ? { ...i, rotation: next } : i)) }))
  }

  function duplicate(id: string) {
    const c = ctxRef.current
    const it = c.draft.items.find((i) => i.id === id)
    const def = it && c.defs.get(it.fixture_id)
    if (!it || !def) return
    const { w, h } = rectOf(it, def, c.spec)
    const spot = firstFreeSpot(w, h, c.grid, occupiedRects(c))
    if (!spot) { toast.error('No room left on the booth for a copy'); return }
    if (pegboardPanels(def) > 0) {
      // A colour is on one rack only, so a copy of a rack starts with no colours and refills as Auto.
      // The copy starts at the layout default for hooks per panel, not the original's own value.
      const { boards: _b, pairs: _p, auto_pairs: _a, hooks_per_board: _h, hook_type: _t, ...rest } = it
      // Copies start at Medium too, like new racks.
      const copy: PlacedFixture = { ...rest, id: uid(), x: spot.x, y: spot.y, product_ids: [], hooks: {}, types: [...it.types], colour_mode: 'auto', hook_type: DEFAULT_HOOK_TYPE }
      const nextC: LayoutContent = { ...c.draft, items: [...c.draft.items, copy] }
      setDraft(nextC)
      setSelectedId(copy.id)
      if (!isFinal && copy.types.length > 0) void fillDraft(nextC, [copy.id])
      return
    }
    const copy: PlacedFixture = { ...it, id: uid(), x: spot.x, y: spot.y, product_ids: [...it.product_ids], types: [...it.types], pairs: { ...it.pairs } }
    setDraft((prev) => ({ ...prev, items: [...prev.items, copy] }))
    setSelectedId(copy.id)
  }

  function removeItem(id: string) {
    setDraft((prev) => ({ ...prev, items: prev.items.filter((i) => i.id !== id) }))
    setSelectedId(null)
  }

  function updateItem(id: string, fn: (it: PlacedFixture) => PlacedFixture) {
    setDraft((prev) => ({ ...prev, items: prev.items.map((i) => (i.id === id ? fn(i) : i)) }))
  }

  /** Stock box: how many are stacked here (1–6). 1 is stored as missing, so an unstacked box saves as before. */
  function setStack(id: string, n: number) {
    updateItem(id, (it) => {
      const { stack: _previous, ...rest } = it
      const next = storedStack(n)
      return next === undefined ? (rest as PlacedFixture) : { ...rest, stack: next }
    })
  }

  // Keyboard on desktop: Delete removes the selected fixture, R turns it.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const tag = (e.target as HTMLElement | null)?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return
      if (!selectedId) return
      const isItem = ctxRef.current.draft.items.some((i) => i.id === selectedId)
      if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault()
        if (isItem) removeItem(selectedId)
        else {
          setDraft((prev) => ({ ...prev, zones: prev.zones.filter((z) => z.id !== selectedId) }))
          setSelectedId(null)
        }
      }
      if ((e.key === 'r' || e.key === 'R') && isItem) rotate(selectedId)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
    // rotate / removeItem read only refs and setState, so the selection is the only dependency.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId])

  // ── Zones (free-text labels) ────────────────────────────────────────────
  function addZone() {
    const c = ctxRef.current
    const spot = firstFreeSpot(4, 1, c.grid, occupiedRects(c)) ?? { x: 0, y: 0 }
    const z: LayoutZone = { id: uid(), label: 'Zone', x: spot.x, y: spot.y, w: 4, h: 1 }
    setDraft((prev) => ({ ...prev, zones: [...prev.zones, z] }))
    setSelectedId(z.id)
  }

  function updateZone(id: string, patch: Partial<LayoutZone>) {
    setDraft((prev) => ({ ...prev, zones: prev.zones.map((z) => (z.id === id ? { ...z, ...patch } : z)) }))
  }

  // ── Save ─────────────────────────────────────────────────────────────────
  // ── Layout hooks and extras ─────────────────────────────────────────────
  // Extras: one row per part. A part can appear only once: the part menus leave out
  // parts already in another row, and adding takes the first active part not yet listed.
  const extras: LayoutExtra[] = draft.extras ?? []

  function setExtras(fn: (list: LayoutExtra[]) => LayoutExtra[]) {
    setDraft((prev) => ({ ...prev, extras: fn(prev.extras ?? []) }))
  }

  function partLabel(p: { name: string; size_variant: keyof typeof PART_VARIANT_LABELS }): string {
    return p.size_variant === 'none' ? p.name : `${p.name} (${PART_VARIANT_LABELS[p.size_variant]})`
  }

  function extraOptions(i: number): { id: string; label: string }[] {
    const x = extras[i]
    const used = new Set(extras.filter((_, j) => j !== i).map((e) => e.part_id))
    const cur = partById.get(x.part_id)
    const out = partChoices
      .filter((p) => p.id === x.part_id || !used.has(p.id))
      .map((p) => ({ id: p.id, label: partLabel(p) }))
    if (!cur) out.unshift({ id: x.part_id, label: 'Removed part (take it out)' })
    else if (!cur.active) out.unshift({ id: x.part_id, label: `${partLabel(cur)} (not active)` })
    return out
  }

  function addExtra() {
    const used = new Set(extras.map((e) => e.part_id))
    const free = partChoices.find((p) => !used.has(p.id))
    if (!free) {
      toast.error(partChoices.length === 0 ? 'No active parts yet. Add them to the parts library first.' : 'Every active part is already in the extras list.')
      return
    }
    setExtras((list) => [...list, { part_id: free.id, qty: 1 }])
  }

  function setExtraPart(i: number, partId: string) {
    if (extras.some((e, j) => j !== i && e.part_id === partId)) { toast.error('That part is already in the extras list'); return }
    setExtras((list) => list.map((x, j) => (j === i ? { ...x, part_id: partId } : x)))
  }

  function setExtraQty(i: number, qty: number) {
    setExtras((list) => list.map((x, j) => (j === i ? { ...x, qty } : x)))
  }

  function removeExtra(i: number) {
    setExtras((list) => list.filter((_, j) => j !== i))
  }

  async function save(withReason: string | null) {
    setSaving(true)
    try {
      const res = await fetch(`/api/events/${eventId}/layout`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ base_version: savedVersion, content: draft, reason: withReason, auto_rack_ids: [...autoFilled] }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) {
        toast.error(body.error ?? 'Could not save the layout')
        return
      }
      if (body.changed === false) {
        toast.message('Nothing to save: no change since the last version')
      } else {
        toast.success(`Saved as version ${body.version}`)
      }
      setReasonOpen(false)
      setReason('')
      onSaved()
    } catch {
      toast.error('Could not reach the server. Your changes are still here: try Save again.')
    } finally {
      setSaving(false)
    }
  }

  function requestSave() {
    if (problems.length) { toast.error(problems[0]); return }
    if (view.status === 'final') { setReasonOpen(true); return }
    void save(null)
  }

  // ── Canvas data ──────────────────────────────────────────────────────────
  const canvasItems: CanvasItem[] = draft.items.flatMap((it) => {
    const def = defs.get(it.fixture_id)
    if (!def) return []
    let r = rectOf(it, def, draft.cell)
    if (drag?.kind === 'item' && drag.id === it.id && drag.moved) r = { ...r, x: drag.cur.x, y: drag.cur.y }
    const pairs = Object.values(planPairsFor(it, def, layoutHooks(draft), view.hook_pairs, rackCategoryOf)).reduce((s, n) => s + n, 0)
    return [{
      id: it.id, x: r.x, y: r.y, w: r.w, h: r.h,
      name: def.name, color: def.color, photo_url: def.photo_url,
      pairs, colours: it.product_ids.length, patches: it.patches, selected: it.id === selectedId, stack: stackOf(it, def),
    }]
  })
  const canvasZones: CanvasZone[] = draft.zones.map((z) => {
    const moving = drag?.kind === 'zone' && drag.id === z.id && drag.moved
    return { id: z.id, label: z.label, x: moving ? drag!.cur.x : z.x, y: moving ? drag!.cur.y : z.y, w: z.w, h: z.h, selected: z.id === selectedId }
  })
  let ghost: CanvasGhost | null = null
  if (drag) {
    if (drag.kind === 'new' && drag.moved && drag.over) ghost = { x: drag.over.x, y: drag.over.y, w: drag.w, h: drag.h, valid: drag.valid }
    if (drag.kind !== 'new' && drag.moved) ghost = { x: drag.cur.x, y: drag.cur.y, w: drag.w, h: drag.h, valid: drag.valid }
  }

  const sel = selectedItem()
  const selDef = sel ? defs.get(sel.fixture_id) : undefined
  const selZone = draft.zones.find((z) => z.id === selectedId)
  const activeFixtures = fixtures.filter((f) => f.active && f.name.toLowerCase().includes(search.trim().toLowerCase()))
  // Colours on more than one pegboard rack (old layouts, or unsaved edits). A warning only: not blocked.
  const clashLines = useMemo(() => duplicateWarnings(draft, defs, (pid) => colourName(colourById.get(pid))), [draft, defs, colourById])

  const colourChoices = colourList.filter((c) => sel && sel.types.includes(c.category as LayoutProductType)
    && (!colourSearch.trim() || `${c.sku} ${c.name}`.toLowerCase().includes(colourSearch.trim().toLowerCase())))

  // The rack inspector (Plan tab): header, three buttons, Type, then the colours. Nothing else is shown.
  function renderInspector(item: PlacedFixture, def: FixtureDef) {
    const isRack = pegboardPanels(def) > 0
    const isCounter = def.style === 'counter'
    const pickerOpen = pickerFor === item.id
    const layout = layoutHooks(draft)
    const planned = pairsFor(item, def)
    const summary = isRack ? rackSummary(item, def, layout, view.hook_pairs, rackCategoryOf) : null
    const pairsOnDisplay = summary ? summary.pairs : Object.values(planned).reduce((s, n) => s + n, 0)
    const buttonClass = 'flex min-h-10 items-center justify-center gap-1.5 rounded-lg bg-gray-100 px-2 text-xs font-semibold hover:bg-gray-200'
    const removeClass = 'flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-gray-500 hover:bg-red-50 hover:text-red-600'
    const addClass = 'min-h-10 w-full rounded-lg border border-dashed border-gray-300 px-3 text-xs font-semibold text-gray-800 hover:bg-gray-50'
    const deleteFixture = () => {
      if (!window.confirm(`Delete ${def.name} from the plan?`)) return
      removeItem(item.id)
    }

    // A display prop (spinning wheel, drop ball, stock box) holds no stock: only its name and size,
    // and Rotate / Duplicate / Delete. No Type, colours or hooks, and it never reaches the stock list.
    if (holdsNoStock(def) && def.style !== 'counter') {
      const high = def.height != null && def.height > 0 ? ` · ${def.height} ${def.unit} high` : ''
      return (
        <div className="space-y-4">
          <div>
            <p className="text-sm font-semibold text-gray-900">{def.name}</p>
            <p className="text-xs font-semibold tabular-nums text-gray-800">{`${def.width} × ${def.depth} ${def.unit}${high}`}</p>
          </div>
          <div className="grid grid-cols-3 gap-2">
            <button type="button" onClick={() => rotate(item.id)} className={buttonClass}><RotateCw size={14} /> Rotate</button>
            <button type="button" onClick={() => duplicate(item.id)} className={buttonClass}><Copy size={14} /> Duplicate</button>
            <button type="button" onClick={deleteFixture} className={cn(buttonClass, 'bg-red-50 text-red-600 hover:bg-red-100')}><Trash2 size={14} /> Delete</button>
          </div>
          {isStackable(def) && (() => {
            const stack = stackOf(item, def)
            const stepClass = 'flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-white text-lg font-bold text-gray-800 shadow-sm hover:bg-gray-100 disabled:opacity-40'
            return (
              <div className="flex items-center justify-between gap-2 rounded-lg bg-gray-50 p-2">
                <div>
                  <p className="text-xs font-semibold text-gray-800">Stacked</p>
                  <p className="text-[11px] text-gray-500">Boxes on top of each other ({STACK_MIN} to {STACK_MAX})</p>
                </div>
                <div className="flex items-center gap-2">
                  <button type="button" aria-label="One box fewer" disabled={stack <= STACK_MIN}
                    onClick={() => setStack(item.id, stack - 1)} className={stepClass}>−</button>
                  <span className="w-6 text-center text-base font-bold tabular-nums" aria-live="polite">{stack}</span>
                  <button type="button" aria-label="One box more" disabled={stack >= STACK_MAX}
                    onClick={() => setStack(item.id, stack + 1)} className={stepClass}>+</button>
                </div>
              </div>
            )
          })()}
        </div>
      )
    }

    // Colours another pegboard rack already has: greyed in the picker, "on Regular rack 2".
    const elsewhere = isRack ? coloursOnOtherRacks(draft, defs, item.id) : new Map<string, string>()
    const rackClashes = isRack ? duplicateWarningsOn(draft, defs, item.id, (pid) => colourName(colourById.get(pid))) : []

    const colourPicker = (
      <div className="space-y-2">
        <div className="relative">
          <Search size={12} className="absolute left-2 top-3 text-gray-400" />
          <input value={colourSearch} onChange={(e) => setColourSearch(e.target.value)} placeholder="Search SKU or colour"
            className="min-h-10 w-full rounded-lg border border-gray-200 py-2 pl-7 pr-2 text-xs focus:outline-none" />
        </div>
        <div className="grid max-h-72 grid-cols-3 gap-1.5 overflow-y-auto pr-1">
          {colourChoices.slice(0, 200).map((c) => {
            const on = item.product_ids.includes(c.id)
            const blockedOn = !on ? elsewhere.get(c.id) : undefined
            return (
              <button key={c.id} type="button" disabled={!!blockedOn}
                onClick={() => (isRack
                  ? updateRack(item.id, (it) => toggleRackColour(it, c.id, def, layout, view.hook_pairs, rackCategoryOf))
                  : updateItem(item.id, (it) => toggleColour(it, c.id, def.display_capacity)))}
                className={cn('rounded-lg border p-1 text-left', on ? 'border-[#B45309] ring-2 ring-[#FFD700]' : blockedOn ? 'cursor-not-allowed border-gray-100 opacity-50' : 'border-gray-200 hover:bg-gray-50')}
                data-colour={c.sku}
                data-blocked-on={blockedOn}>
                <div className="aspect-square w-full overflow-hidden rounded-md bg-gray-100">
                  {c.image_url
                    // eslint-disable-next-line @next/next/no-img-element
                    ? <img src={c.image_url} alt="" className="h-full w-full object-cover" loading="lazy" />
                    : <div className="flex h-full items-center justify-center text-[10px] text-gray-400">no photo</div>}
                </div>
                <p className="mt-1 text-[10px] font-bold">{c.sku}</p>
                <p className="truncate text-[9px] text-gray-600">{colourName(c)}</p>
                {blockedOn && <p className="truncate text-[9px] font-semibold text-amber-800">on {blockedOn}</p>}
              </button>
            )
          })}
        </div>
        {colourChoices.length === 0 && <p className="text-[11px] text-gray-500">No colours match.</p>}
      </div>
    )

    return (
      <div className="space-y-4">
        <div>
          <p className="text-sm font-semibold text-gray-900">{def.name}</p>
          <p className="text-xs font-semibold tabular-nums text-gray-800">
            {summary ? `${summary.used} / ${summary.total} hooks · ${pairsOnDisplay} pairs` : `${pairsOnDisplay} pairs`}
          </p>
        </div>

        {isRack && (
          <div className="space-y-2">
            {offersStockPanels(def) && (
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs font-semibold text-gray-700">Stock panels:</p>
                <div role="group" aria-label="Stock panels" className="flex overflow-hidden rounded-lg border border-gray-200">
                  {RACK_PANEL_OPTIONS.map((n) => {
                    const on = rackPanels(item, def) === n
                    return (
                      <button key={n} type="button" aria-pressed={on} onClick={() => setRackPanelCount(item.id, n)}
                        className={cn('min-h-10 min-w-12 px-3 text-xs font-semibold', on ? 'bg-[#0A0A0A] text-[#FFD700]' : 'bg-white text-gray-700 hover:bg-gray-50')}>
                        {n}
                      </button>
                    )
                  })}
                </div>
              </div>
            )}
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs font-semibold text-gray-700">Hooks per panel:</p>
              <div role="group" aria-label="Hooks per panel" className="flex overflow-hidden rounded-lg border border-gray-200">
                {HOOKS_PER_BOARD_OPTIONS.map((n) => {
                  // A rack with no value of its own shows the layout default.
                  const on = itemHooks(item, layout).perBoard === n
                  return (
                    <button key={n} type="button" aria-pressed={on} onClick={() => setRackHooksPerPanelCount(item.id, n)}
                      className={cn('min-h-10 min-w-12 px-3 text-xs font-semibold', on ? 'bg-[#0A0A0A] text-[#FFD700]' : 'bg-white text-gray-700 hover:bg-gray-50')}>
                      {n}
                    </button>
                  )
                })}
              </div>
            </div>
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs font-semibold text-gray-700">Hook type:</p>
              <div role="group" aria-label="Hook type" className="flex overflow-hidden rounded-lg border border-gray-200">
                {HOOK_TYPES.map((t) => {
                  // A rack with nothing saved shows the layout's stored type.
                  const on = itemHooks(item, layout).type === t
                  return (
                    <button key={t} type="button" aria-pressed={on} onClick={() => setRackHookTypeChoice(item.id, t)}
                      className={cn('min-h-10 min-w-12 px-3 text-xs font-semibold', on ? 'bg-[#0A0A0A] text-[#FFD700]' : 'bg-white text-gray-700 hover:bg-gray-50')}>
                      {HOOK_TYPE_LABELS[t]}
                    </button>
                  )
                })}
              </div>
            </div>
            {panelNotes[item.id] && <p className="text-[11px] font-semibold text-amber-800">{panelNotes[item.id]}</p>}
          </div>
        )}

        <div className="grid grid-cols-3 gap-2">
          <button type="button" onClick={() => rotate(item.id)} className={buttonClass}><RotateCw size={14} /> Rotate</button>
          <button type="button" onClick={() => duplicate(item.id)} className={buttonClass}><Copy size={14} /> Duplicate</button>
          <button type="button" onClick={deleteFixture} className={cn(buttonClass, 'bg-red-50 text-red-600 hover:bg-red-100')}><Trash2 size={14} /> Delete</button>
        </div>

        {isCounter && (
          <label className="flex min-h-10 items-center gap-2 text-xs text-gray-800">
            <input type="checkbox" checked={item.patches}
              onChange={(e) => updateItem(item.id, (it) => ({ ...it, patches: e.target.checked }))} />
            Patches
          </label>
        )}

        {isCounter && (def.recipe ?? []).some((l) => l.optional) && (
          <label className="flex min-h-10 items-center gap-2 text-xs text-gray-800">
            <input type="checkbox" checked={item.bring_patch_machines !== false}
              onChange={(e) => updateItem(item.id, (it) => ({ ...it, bring_patch_machines: e.target.checked }))} />
            Bring patch machines ({(def.recipe ?? []).filter((l) => l.optional).reduce((s, l) => s + l.qty, 0)} on the recipe)
          </label>
        )}

        {!isCounter && (
          <div>
            <p className="mb-1.5 text-xs font-semibold text-gray-700">Type</p>
            <div className="flex flex-wrap gap-1.5">
              {PRODUCT_TYPES.map((t) => {
                const on = item.types.includes(t)
                return (
                  <button key={t} type="button"
                    onClick={() => {
                      const replaced = withTypes(item, on ? item.types.filter((x) => x !== t) : [...item.types, t], colourById)
                      const next: LayoutContent = { ...draft, items: draft.items.map((i) => (i.id === item.id ? replaced : i)) }
                      setDraft(next)
                      if (!isFinal && isRack && colourModeOf(replaced) === 'auto') void fillDraft(next, [item.id])
                    }}
                    className={cn('min-h-10 rounded-full border px-3 text-xs font-semibold', on ? 'border-[#0A0A0A] bg-[#0A0A0A] text-[#FFD700]' : 'border-gray-200 text-gray-600 hover:bg-gray-50')}>
                    {PRODUCT_TYPE_LABELS[t]}
                  </button>
                )
              })}
            </div>
          </div>
        )}

        {!isCounter && item.types.length > 0 && isRack && (
          <>
            <RackHookEditor key={item.id} item={item} def={def} layout={layout} hookPairs={view.hook_pairs}
              colourOf={(pid) => colourById.get(pid)} categoryOf={rackCategoryOf} converted={savedTypedIds.has(item.id)} clashes={rackClashes}
              auto={{ mode: colourModeOf(item), final: isFinal, reasons: autoReasons[item.id], onBackToAuto: () => backToAuto(item.id) }}
              pickerOpen={pickerOpen} onTogglePicker={() => setPickerFor(pickerOpen ? null : item.id)}
              onChange={(next) => updateRack(item.id, () => next)} />
            {pickerOpen && colourPicker}
          </>
        )}

        {!isCounter && !isRack && item.types.length > 0 && (
          <div className="space-y-2">
            <p className="text-xs font-semibold text-gray-700">Colours</p>
            {item.product_ids.map((pid) => {
              const c = colourById.get(pid)
              const sku = c?.sku ?? '?'
              return (
                <div key={pid} className="flex items-center gap-2 rounded-lg border border-gray-100 bg-white p-1.5">
                  {c?.image_url
                    // eslint-disable-next-line @next/next/no-img-element
                    ? <img src={c.image_url} alt="" className="h-9 w-9 shrink-0 rounded-md border border-gray-200 object-cover" loading="lazy" />
                    : <div className="h-9 w-9 shrink-0 rounded-md border border-gray-200 bg-gray-100" />}
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-mono text-xs font-semibold">{sku}</p>
                    <p className="truncate text-[11px] text-gray-600">{colourName(c)}</p>
                  </div>
                  {item.auto_pairs ? (
                    <span className="w-14 shrink-0 text-right text-xs font-semibold tabular-nums">{planned[pid] ?? 0}</span>
                  ) : (
                    <input type="number" min={0} step={1} aria-label={`Pairs: ${sku}`} value={item.pairs?.[pid] ?? 0}
                      onChange={(e) => updateItem(item.id, (it) => ({ ...it, pairs: { ...(it.pairs ?? {}), [pid]: Math.max(0, Math.floor(Number(e.target.value) || 0)) } }))}
                      className="h-10 w-16 shrink-0 rounded-lg border border-gray-200 px-2 text-right text-sm" />
                  )}
                  <button type="button" aria-label={`Remove ${sku}`}
                    onClick={() => updateItem(item.id, (it) => toggleColour(it, pid, def.display_capacity))} className={removeClass}>
                    <X size={16} />
                  </button>
                </div>
              )
            })}
            <button type="button" onClick={() => setPickerFor(pickerOpen ? null : item.id)} className={addClass}>
              {pickerOpen ? 'Done' : '+ Add colour'}
            </button>
            {pickerOpen && colourPicker}
            {item.product_ids.length > 0 && (
              <div className="flex gap-3 text-[11px] font-semibold">
                {item.auto_pairs ? (
                  <button type="button" onClick={() => updateItem(item.id, (it) => ({ ...it, auto_pairs: false, pairs: pairsFor({ ...it, auto_pairs: true }, def) }))} className="min-h-10 text-[#B45309] hover:underline">Type pairs by hand</button>
                ) : (
                  <button type="button" onClick={() => updateItem(item.id, (it) => ({ ...it, auto_pairs: true, pairs: {} }))} className="min-h-10 text-[#B45309] hover:underline">Use automatic split</button>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    )
  }

  return (
    <div className="space-y-4">
      {autoNote && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900 flex items-start justify-between gap-3">
          <span>{autoNote}</span>
          <button type="button" onClick={() => setAutoNote(null)} className="font-semibold underline shrink-0">Dismiss</button>
        </div>
      )}
      {/* Booth and grid settings */}
      <div className="bg-white rounded-xl shadow-sm border border-gray-100 p-4 grid gap-3 md:grid-cols-[repeat(3,minmax(0,1fr))_auto] items-end">
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-wide text-gray-500 mb-1">Booth size</p>
          <div className="flex gap-2">
            <NumField label="Width" value={draft.booth.width} min={0.1} step="any" onChange={(v) => setDraft((p) => ({ ...p, booth: { ...p.booth, width: v } }))} />
            <NumField label="Depth" value={draft.booth.depth} min={0.1} step="any" onChange={(v) => setDraft((p) => ({ ...p, booth: { ...p.booth, depth: v } }))} />
          </div>
        </div>
        <SelectField label="Booth unit" value={draft.booth.unit} options={LAYOUT_UNITS.map((u) => [u, LAYOUT_UNIT_LABELS[u]])}
          onChange={(v) => setDraft((p) => ({ ...p, booth: { ...p.booth, unit: v as LayoutUnit } }))} />
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-wide text-gray-500 mb-1">Grid cell</p>
          <div className="flex gap-2">
            <NumField label="Size" value={draft.cell.size} min={0.01} step="any" onChange={(v) => setDraft((p) => ({ ...p, cell: { ...p.cell, size: v } }))} />
            <SelectField label="Unit" value={draft.cell.unit} options={CELL_UNITS.map((u) => [u, LAYOUT_UNIT_LABELS[u]])}
              onChange={(v) => setDraft((p) => ({ ...p, cell: { ...p.cell, unit: v as CellUnit } }))} />
          </div>
        </div>
        <NumField label="Backup multiplier" value={draft.backup_multiplier} min={0} step={0.1}
          onChange={(v) => setDraft((p) => ({ ...p, backup_multiplier: v }))} />
        <div className="text-xs text-gray-600 md:text-right">
          <p>Grid <span className={cn('font-semibold', gridBad ? 'text-red-600' : 'text-gray-900')}>{grid.w} × {grid.h}</span> cells</p>
          <p>{formatMeasure(draft.booth.width, draft.booth.unit)} × {formatMeasure(draft.booth.depth, draft.booth.unit)}, cell {formatMeasure(draft.cell.size, draft.cell.unit)}</p>
        </div>
      </div>


      {clashLines.length > 0 && (
        <div className="space-y-2">
          {clashLines.map((l) => (
            <div key={l} className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
              <AlertTriangle size={14} className="mt-0.5 shrink-0" /> <span>{l}</span>
            </div>
          ))}
        </div>
      )}

      {(problems.length > 0 || overOwned.length > 0) && (
        <div className="space-y-2">
          {problems.map((p) => (
            <div key={p} className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">
              <AlertTriangle size={14} className="mt-0.5 shrink-0" /> {p}
            </div>
          ))}
          {overOwned.length > 0 && (
            <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
              <AlertTriangle size={14} className="mt-0.5 shrink-0" />
              <span>Warning, not blocked: this layout uses more than we own of {overOwned.map((f) => `${f.name} (${usedCount.get(f.id)} of ${f.quantity_owned})`).join(', ')}.</span>
            </div>
          )}
        </div>
      )}

      <div className="grid gap-4 lg:grid-cols-[230px_minmax(0,1fr)_300px]">
        {/* Library */}
        <div className="bg-white rounded-xl shadow-sm border border-gray-100 p-3 min-w-0">
          <p className="text-sm font-semibold text-gray-900 mb-2">Fixtures</p>
          <div className="relative mb-2">
            <Search size={13} className="absolute left-2 top-2.5 text-gray-400" />
            <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search"
              className="w-full pl-7 pr-2 py-2 text-xs border border-gray-200 rounded-lg focus:outline-none" />
          </div>
          <p className="text-[11px] text-gray-500 mb-2">Drag onto the grid, or tap to place in the first free spot.</p>
          <div className="space-y-1.5 max-h-[60vh] overflow-y-auto pr-1">
            {activeFixtures.length === 0 && (
              <p className="text-xs text-gray-400 py-4 text-center">{fixtures.length === 0 ? 'No fixtures yet. Add them on the Fixtures page.' : 'No match.'}</p>
            )}
            {activeFixtures.map((f) => {
              const used = usedCount.get(f.id) ?? 0
              const over = used > f.quantity_owned
              return (
                <div key={f.id} role="button" tabIndex={0}
                  onPointerDown={(e) => startLibraryDrag(e, f)}
                  onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); placeFirst(f.id) } }}
                  className="flex items-center gap-2 rounded-lg border border-gray-200 bg-white p-2 cursor-grab active:cursor-grabbing hover:border-gray-400 select-none"
                  style={{ touchAction: 'none' }}
                  data-fixture={f.name}>
                  <Thumb photo={f.photo_url} color={f.color} />
                  <div className="min-w-0 flex-1">
                    <p className="text-xs font-semibold text-gray-900 truncate">{f.name}</p>
                    <p className="text-[10px] text-gray-500">{formatMeasure(f.width, f.unit)} × {formatMeasure(f.depth, f.unit)} · {f.display_capacity} pairs</p>
                    <p className={cn('text-[10px] font-medium', over ? 'text-amber-700' : 'text-gray-500')}>{used} used / {f.quantity_owned} owned</p>
                  </div>
                </div>
              )
            })}
          </div>
          <button type="button" onClick={addZone}
            className="mt-3 w-full flex items-center justify-center gap-1.5 rounded-lg border border-dashed border-gray-300 py-2 text-xs font-semibold text-gray-700 hover:bg-gray-50">
            <Type size={13} /> Add label / zone
          </button>

          {/* Extras: parts that are not on a fixture */}
          <details className="mt-3 rounded-lg border border-gray-200 p-2">
            <summary className="cursor-pointer text-xs font-semibold text-gray-900 select-none">Extras ({extras.length})</summary>
            <p className="text-[11px] text-gray-500 mt-2 mb-2">Parts that are not on a fixture, e.g. foamboard or an extension cord. They go on the Parts list.</p>
            <div className="space-y-1.5">
              {extras.map((x, i) => (
                <div key={`${x.part_id}-${i}`} className="flex items-center gap-1.5">
                  <select value={x.part_id} onChange={(e) => setExtraPart(i, e.target.value)} aria-label="Part"
                    className="min-w-0 flex-1 px-1.5 py-1.5 text-[11px] border border-gray-200 rounded-lg bg-white">
                    {extraOptions(i).map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
                  </select>
                  <input type="number" min={1} max={9999} step={1} value={x.qty} aria-label="Quantity"
                    onChange={(e) => {
                      const v = Math.round(Number(e.target.value))
                      if (Number.isFinite(v)) setExtraQty(i, Math.min(9999, Math.max(1, v)))
                    }}
                    className="w-16 px-1.5 py-1.5 text-xs border border-gray-200 rounded-lg text-right" />
                  <button type="button" onClick={() => removeExtra(i)} aria-label="Remove extra"
                    className="shrink-0 p-1.5 rounded-lg text-red-600 hover:bg-red-50"><Trash2 size={13} /></button>
                </div>
              ))}
            </div>
            {extras.length === 0 && <p className="text-[11px] text-gray-400 mb-2">No extras yet.</p>}
            <button type="button" onClick={addExtra}
              className="mt-2 w-full rounded-lg border border-dashed border-gray-300 py-1.5 text-xs font-semibold text-gray-700 hover:bg-gray-50">Add extra</button>
          </details>
        </div>

        {/* Canvas */}
        <div className="bg-white rounded-xl shadow-sm border border-gray-100 p-3 min-w-0">
          <div className="flex items-center justify-between gap-2 mb-2">
            <p className="text-sm font-semibold text-gray-900">Booth grid</p>
            <div className="flex items-center gap-1">
              <button type="button" onClick={() => setZoom((z) => Math.max(0.6, +(z - 0.2).toFixed(1)))} className="p-2 rounded-lg bg-gray-100 hover:bg-gray-200" aria-label="Zoom out"><ZoomOut size={14} /></button>
              <button type="button" onClick={() => setZoom(1)} className="px-2 py-1 text-[11px] rounded-lg bg-gray-100 hover:bg-gray-200">{Math.round(zoom * 100)}%</button>
              <button type="button" onClick={() => setZoom((z) => Math.min(3, +(z + 0.2).toFixed(1)))} className="p-2 rounded-lg bg-gray-100 hover:bg-gray-200" aria-label="Zoom in"><ZoomIn size={14} /></button>
            </div>
          </div>
          <div ref={wrapRef} className="touch-exempt overflow-auto rounded-lg bg-gray-50 p-3 max-lg:max-h-[60dvh]" style={{ maxHeight: '70vh' }}>
            {gridBad ? (
              <div className="p-6 text-sm text-red-700">The grid is too big ({grid.w} × {grid.h}). Use a bigger grid cell: the limit is {MAX_GRID_CELLS} per side.</div>
            ) : (
              <LayoutCanvas
                grid={grid}
                cell={cell}
                boardRef={boardRef}
                items={canvasItems}
                zones={canvasZones}
                ghost={ghost}
                onItemPointerDown={startItemDrag}
                onZonePointerDown={startZoneDrag}
                onBoardPointerDown={() => setSelectedId(null)}
              />
            )}
          </div>
          <p className="text-[11px] text-gray-500 mt-2">
            Fixtures snap to cells and cannot overlap or leave the booth. Touch: press and drag. Desktop: also R turns and Delete removes the selected item.
          </p>
        </div>

        {/* Inspector */}
        <div className="bg-white rounded-xl shadow-sm border border-gray-100 p-4 min-w-0 space-y-4">
          {!sel && !selZone && (
            <div className="text-sm text-gray-500">
              <p className="font-semibold text-gray-900 mb-1">Nothing selected</p>
              <p className="text-xs">Tap a fixture on the grid to choose its product types, colours and pairs. Tap a label to rename or resize it.</p>
            </div>
          )}

          {selZone && (
            <div className="space-y-3">
              <p className="text-sm font-semibold text-gray-900">Label / zone</p>
              <label className="block text-xs text-gray-600">Text
                <input value={selZone.label} maxLength={60} onChange={(e) => updateZone(selZone.id, { label: e.target.value })}
                  className="mt-1 w-full px-2 py-2 border border-gray-200 rounded-lg text-sm" />
              </label>
              <div className="flex gap-2">
                <NumField label="Width (cells)" value={selZone.w} min={1} step={1} onChange={(v) => updateZone(selZone.id, { w: Math.max(1, Math.round(v)) })} />
                <NumField label="Height (cells)" value={selZone.h} min={1} step={1} onChange={(v) => updateZone(selZone.id, { h: Math.max(1, Math.round(v)) })} />
              </div>
              <p className="text-[11px] text-gray-500">Labels do not block fixtures.</p>
              <button type="button" onClick={() => { setDraft((p) => ({ ...p, zones: p.zones.filter((z) => z.id !== selZone.id) })); setSelectedId(null) }}
                className="flex items-center gap-1.5 text-xs font-semibold text-red-600 hover:underline"><Trash2 size={13} /> Delete label</button>
            </div>
          )}

          {sel && selDef && renderInspector(sel, selDef)}
        </div>
      </div>

      {/* Save bar */}
      <div className="sticky bottom-0 z-10 bg-white rounded-xl shadow-lg border border-gray-200 p-3 space-y-3">
        {reasonOpen && (
          <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 space-y-2">
            <p className="text-xs font-semibold text-amber-900">This layout is Final. Say briefly why it changed.</p>
            <input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} autoFocus
              placeholder="e.g. Organiser moved the entrance to the left"
              className="w-full px-3 py-2 text-sm border border-amber-300 rounded-lg bg-white" />
            <div className="flex gap-2 justify-end">
              <button type="button" onClick={() => setReasonOpen(false)} className="px-3 py-2 text-xs font-semibold text-gray-600">Cancel</button>
              <button type="button" disabled={saving || reason.trim().length < 3} onClick={() => save(reason.trim())}
                className="px-3 py-2 text-xs font-semibold rounded-lg bg-[#0A0A0A] text-[#FFD700] disabled:opacity-40">Save last-minute change</button>
            </div>
          </div>
        )}
        {dirty && pendingLines.length > 0 && (
          <div className="text-[11px] text-gray-700">
            <p className="font-semibold mb-1">{pendingLines.length} change{pendingLines.length === 1 ? '' : 's'} to save:</p>
            <ul className="list-disc pl-5 space-y-0.5 max-h-24 overflow-y-auto">
              {pendingLines.slice(0, 12).map((l, i) => <li key={i}>{l}</li>)}
              {pendingLines.length > 12 && <li>…and {pendingLines.length - 12} more</li>}
            </ul>
          </div>
        )}
        <div className="flex flex-wrap items-center gap-2 justify-between">
          <div className="flex items-center gap-2 text-xs">
            <span className={cn('rounded-full px-2.5 py-1 font-semibold', view.status === 'final' ? 'bg-[#0A0A0A] text-[#FFD700]' : 'bg-gray-100 text-gray-700')}>
              {view.status === 'final' ? 'Final' : 'Draft'}
            </span>
            {view.status === 'final' && <span className="text-gray-500">Saves need a reason</span>}
            <span className="text-gray-400">· version {savedVersion}</span>
            {dirty && <span className="font-semibold text-amber-700">Unsaved changes</span>}
          </div>
          <div className="flex items-center gap-2">
            {dirty && (
              <button type="button" onClick={() => { setDraft(savedContent); setSelectedId(null) }}
                className="flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-gray-600 hover:bg-gray-100 rounded-lg"><Undo2 size={13} /> Discard</button>
            )}
            <button type="button" disabled={!dirty || saving || problems.length > 0 || reasonOpen} onClick={requestSave}
              className="flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg bg-[#0A0A0A] text-[#FFD700] disabled:opacity-40">
              {view.status === 'final' ? <Lock size={13} /> : <Save size={13} />}
              {saving ? 'Saving…' : view.status === 'final' ? 'Save (needs a reason)' : 'Save layout'}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}

function toggleColour(it: PlacedFixture, pid: string, capacity: number): PlacedFixture {
  if (it.product_ids.includes(pid)) {
    const pairs = { ...it.pairs }
    delete pairs[pid]
    const product_ids = it.product_ids.filter((x) => x !== pid)
    return { ...it, product_ids, pairs, boards: pruneBoards(it.boards, product_ids) }
  }
  const next = [...it.product_ids, pid]
  // In typed mode a new colour starts at its even share; in automatic mode the split is computed.
  const pairs = { ...it.pairs, [pid]: defaultPairsEach(capacity, next.length) }
  return { ...it, product_ids: next, pairs }
}

function Thumb({ photo, color }: { photo: string | null; color: string | null }) {
  if (photo) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={photo} alt="" className="h-10 w-10 shrink-0 rounded-md object-cover border border-gray-200" loading="lazy" />
  }
  return <div className="h-10 w-10 shrink-0 rounded-md border border-gray-200" style={{ background: color ?? '#F3F4F6' }} />
}

function NumField({ label, value, onChange, min, step }: { label: string; value: number; onChange: (v: number) => void; min?: number; step?: number | 'any' }) {
  return (
    <label className="block min-w-0 flex-1 text-[11px] text-gray-600">
      {label}
      <input type="number" value={value} min={min} step={step} onChange={(e) => {
        const v = Number(e.target.value)
        if (Number.isFinite(v)) onChange(v)
      }}
        className="mt-0.5 w-full px-2 py-2 text-sm border border-gray-200 rounded-lg" />
    </label>
  )
}

function SelectField({ label, value, options, onChange }: { label: string; value: string; options: [string, string][]; onChange: (v: string) => void }) {
  return (
    <label className="block text-[11px] text-gray-600">
      {label}
      <select value={value} onChange={(e) => onChange(e.target.value)} className="mt-0.5 w-full px-2 py-2 text-sm border border-gray-200 rounded-lg bg-white">
        {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </select>
    </label>
  )
}
