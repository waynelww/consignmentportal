'use client'

// The booth grid. Presentational: LayoutBuilder owns the pointer logic and
// passes positions in, so mouse and touch share one code path. Items and
// zones are absolutely placed in cells; touch-action is off on them so a
// finger drags a fixture instead of scrolling the page.

import type { PointerEvent as ReactPointerEvent, RefObject } from 'react'
import { cn } from '@/lib/utils'
import { gridSize, rectOf } from '@/lib/layout/geometry'
import { planPairsFor } from '@/lib/layout/outputs'
import { DEFAULT_HOOK_PAIRS, layoutHooks, type HookPairs } from '@/lib/layout/hooks'
import { stackOf, stackedName } from '@/lib/layout/stacks'
import type { FixtureStyle, LayoutContent, RecipeLine } from '@/lib/layout/types'

export interface CanvasItem {
  id: string
  x: number
  y: number
  w: number
  h: number
  name: string
  color: string | null
  photo_url: string | null
  pairs: number
  colours: number
  patches: boolean
  selected: boolean
  /** Stock boxes stacked here (1 = plain). Shown as "Stock box ×3". */
  stack?: number
}

export interface CanvasZone {
  id: string
  label: string
  x: number
  y: number
  w: number
  h: number
  selected: boolean
}

export interface CanvasGhost {
  x: number
  y: number
  w: number
  h: number
  valid: boolean
}

interface Props {
  grid: { w: number; h: number }
  cell: number
  boardRef?: RefObject<HTMLDivElement | null>
  items: CanvasItem[]
  zones: CanvasZone[]
  ghost: CanvasGhost | null
  readOnly?: boolean
  onItemPointerDown?: (e: ReactPointerEvent<HTMLDivElement>, id: string) => void
  onZonePointerDown?: (e: ReactPointerEvent<HTMLDivElement>, id: string) => void
  onBoardPointerDown?: () => void
}

export function LayoutCanvas({ grid, cell, boardRef, items, zones, ghost, readOnly, onItemPointerDown, onZonePointerDown, onBoardPointerDown }: Props) {
  const width = grid.w * cell
  const height = grid.h * cell

  return (
    <div
      ref={boardRef as RefObject<HTMLDivElement>}
      onPointerDown={() => onBoardPointerDown?.()}
      className="relative select-none rounded-md border-2 border-[#0A0A0A] bg-white"
      style={{
        width,
        height,
        backgroundImage:
          'linear-gradient(to right, rgba(10,10,10,0.07) 1px, transparent 1px), linear-gradient(to bottom, rgba(10,10,10,0.07) 1px, transparent 1px)',
        backgroundSize: `${cell}px ${cell}px`,
        touchAction: 'none',
      }}
      data-testid="layout-board"
      data-grid={`${grid.w}x${grid.h}`}
    >
      {zones.map((z) => (
        <div
          key={z.id}
          onPointerDown={(e) => { if (!readOnly) { e.stopPropagation(); onZonePointerDown?.(e, z.id) } }}
          className={cn(
            'absolute flex items-start justify-start overflow-hidden rounded-sm border border-dashed px-1 pt-0.5 text-[10px] font-semibold uppercase tracking-wide text-gray-700',
            z.selected ? 'border-[#B45309] bg-amber-100/60' : 'border-gray-400 bg-gray-100/60',
            !readOnly && 'cursor-move',
          )}
          style={{ left: z.x * cell, top: z.y * cell, width: z.w * cell, height: z.h * cell, touchAction: 'none' }}
        >
          <span className="truncate">{z.label}</span>
        </div>
      ))}

      {items.map((it) => {
        const left = it.x * cell
        const top = it.y * cell
        const w = it.w * cell
        const h = it.h * cell
        const compact = Math.min(w, h) < 44
        return (
          <div
            key={it.id}
            onPointerDown={(e) => { if (!readOnly) { e.stopPropagation(); onItemPointerDown?.(e, it.id) } }}
            className={cn(
              'absolute overflow-hidden rounded-md border-2 text-[#0A0A0A] shadow-sm',
              it.selected ? 'border-[#B45309] ring-2 ring-[#FFD700]' : 'border-[#0A0A0A]/70',
              !readOnly && 'cursor-move',
            )}
            style={{
              left,
              top,
              width: w,
              height: h,
              touchAction: 'none',
              background: it.color ? `${it.color}` : '#F3F4F6',
            }}
            data-item={it.id}
          >
            {it.photo_url && !compact && (
              // Plain img: photos come from Supabase storage and are tiny thumbnails.
              // eslint-disable-next-line @next/next/no-img-element
              <img src={it.photo_url} alt="" className="absolute inset-0 h-full w-full object-cover opacity-40" draggable={false} />
            )}
            <div className="relative flex h-full flex-col justify-between p-1 leading-tight">
              <p className={cn('font-bold', compact ? 'text-[9px]' : 'text-[11px]')}>
                <span className="line-clamp-2 break-words">{stackedName(it.name, it.stack ?? 1)}</span>
              </p>
              {!compact && (
                <p className="text-[9px] font-medium text-gray-800">
                  {it.colours > 0 ? `${it.colours} colour${it.colours === 1 ? '' : 's'} · ${it.pairs} pairs` : 'No colours yet'}
                  {it.patches ? ' · patches' : ''}
                </p>
              )}
            </div>
          </div>
        )
      })}

      {ghost && (
        <div
          className={cn(
            'pointer-events-none absolute rounded-md border-2 border-dashed',
            ghost.valid ? 'border-emerald-600 bg-emerald-500/25' : 'border-red-600 bg-red-500/25',
          )}
          style={{ left: ghost.x * cell, top: ghost.y * cell, width: ghost.w * cell, height: ghost.h * cell }}
          data-ghost={ghost.valid ? 'valid' : 'invalid'}
        />
      )}
    </div>
  )
}

/** Canvas items and zones for a saved layout (history and share views). Read-only data, no drag state. */
export function canvasDataFor(
  content: LayoutContent,
  defs: Map<string, { id: string; name: string; width: number; depth: number; unit: 'm' | 'ft' | 'cm' | 'cells'; display_capacity: number; recipe?: RecipeLine[]; color: string | null; photo_url: string | null; style?: FixtureStyle; no_stock?: boolean }>,
  selectedId: string | null = null,
  hookPairs: HookPairs = DEFAULT_HOOK_PAIRS,
  categoryOf: (pid: string) => string = () => 'other',
): { grid: { w: number; h: number }; items: CanvasItem[]; zones: CanvasZone[] } {
  const grid = gridSize(content)
  const items: CanvasItem[] = []
  for (const it of content.items) {
    const def = defs.get(it.fixture_id)
    if (!def) continue
    const r = rectOf(it, def, content.cell)
    const pairs = Object.values(planPairsFor(it, def, layoutHooks(content), hookPairs, categoryOf)).reduce((s, n) => s + n, 0)
    items.push({ id: it.id, x: r.x, y: r.y, w: r.w, h: r.h, name: def.name, color: def.color, photo_url: def.photo_url, pairs, colours: it.product_ids.length, patches: it.patches, selected: it.id === selectedId, stack: stackOf(it, def) })
  }
  const zones: CanvasZone[] = content.zones.map((z) => ({ id: z.id, label: z.label, x: z.x, y: z.y, w: z.w, h: z.h, selected: z.id === selectedId }))
  return { grid, items, zones }
}
