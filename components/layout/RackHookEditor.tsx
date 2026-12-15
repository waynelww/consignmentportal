'use client'

// Event Layout Builder — the colours of a pegboard rack in the inspector (Plan tab).
// Each colour has − / + for its hooks and × to remove it. The Auto pill (tap for one line per colour)
// or a Back to auto link sits above the list. The maths is in lib/layout/rack-panel.ts and rack-hooks.ts.

import { useState } from 'react'
import { X } from 'lucide-react'
import type { HookPairs } from '@/lib/layout/hooks'
import { maxHooksFor, rackHooks, rackPanels, seatsOf } from '@/lib/layout/rack-hooks'
import { colourName, stepRackHooks, toggleRackColour } from '@/lib/layout/rack-panel'
import type { ColourMode } from '@/lib/layout/colour-mode'
import type { ColourOption } from '@/lib/layout/view-types'
import type { FixtureDef, HookType, HooksPerBoard, PlacedFixture } from '@/lib/layout/types'

interface Props {
  item: PlacedFixture
  def: FixtureDef
  /** The layout's hook defaults (the fixture's own override is applied inside). */
  layout: { perBoard: HooksPerBoard; type: HookType }
  hookPairs: HookPairs
  colourOf: (pid: string) => ColourOption | undefined
  categoryOf: (pid: string) => string
  /** The saved layout had this rack's pairs typed by hand; they were converted to hooks. Shown until saved. */
  converted: boolean
  /** One-line warnings for colours another rack also has ("Aqua Blue is on 2 racks"). Not blocking. */
  clashes: string[]
  onChange: (next: PlacedFixture) => void
  /** Auto or Manual colours (lib/layout/colour-mode.ts), the reasons for Auto colours, and Back to auto. */
  auto: { mode: ColourMode; final: boolean; reasons?: Record<string, string>; onBackToAuto: () => void }
  /** The colour picker is open (the parent draws it below the list). */
  pickerOpen: boolean
  onTogglePicker: () => void
}

const STEP_BTN = 'flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-gray-200 bg-white text-base font-semibold hover:bg-gray-50 disabled:opacity-40'

export function RackHookEditor({ item, def, layout, hookPairs, colourOf, categoryOf, converted, clashes, onChange, auto, pickerOpen, onTogglePicker }: Props) {
  const [showReasons, setShowReasons] = useState(false)
  const panels = rackPanels(item, def)
  const r = rackHooks(item, def, layout, hookPairs, categoryOf)
  const seats = seatsOf(item, panels).map((s) => ({ ...s, hooks: r.hooks[s.id] ?? 0 }))
  const isAuto = auto.mode === 'auto'

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs font-semibold text-gray-700">Colours</p>
        {isAuto && (
          <button type="button" aria-expanded={showReasons} onClick={() => setShowReasons((v) => !v)}
            className="min-h-10 rounded-full bg-[#FFD700] px-3 text-[11px] font-bold text-[#0A0A0A]">
            Auto
          </button>
        )}
        {!isAuto && !auto.final && (
          <button type="button" onClick={auto.onBackToAuto} className="min-h-10 px-1 text-xs font-semibold text-[#B45309] hover:underline">
            Back to auto
          </button>
        )}
      </div>

      {isAuto && showReasons && !auto.final && (
        <div className="space-y-1 rounded-lg bg-gray-50 p-2">
          {item.product_ids.map((pid) => (
            <p key={pid} className="text-[11px] text-gray-700">
              <span className="font-mono font-semibold">{colourOf(pid)?.sku ?? '?'}</span> {auto.reasons?.[pid] ?? 'Picked from the latest sales.'}
            </p>
          ))}
        </div>
      )}

      {converted && <p className="text-[11px] font-semibold text-amber-800">Converted from typed pairs; check hooks.</p>}
      {clashes.map((c) => <p key={c} className="text-[11px] font-semibold text-amber-800">{c}</p>)}

      {item.product_ids.map((pid) => {
        const c = colourOf(pid)
        const sku = c?.sku ?? '?'
        const h = r.hooks[pid] ?? 0
        const { max, reason } = maxHooksFor(seats, pid, r.hooks, r.limits)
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
            <div className="flex shrink-0 items-center">
              <button type="button" aria-label={`Fewer hooks: ${sku}`} disabled={h <= 0}
                onClick={() => onChange(stepRackHooks(item, def, layout, hookPairs, categoryOf, pid, -1))} className={STEP_BTN}>−</button>
              <span className="w-8 text-center text-sm font-semibold tabular-nums" aria-label={`Hooks: ${sku}`}>{h}</span>
              <button type="button" aria-label={`More hooks: ${sku}`} disabled={h >= max} title={h >= max ? reason ?? undefined : undefined}
                onClick={() => onChange(stepRackHooks(item, def, layout, hookPairs, categoryOf, pid, 1))} className={STEP_BTN}>+</button>
            </div>
            <button type="button" aria-label={`Remove ${sku}`}
              onClick={() => onChange(toggleRackColour(item, pid, def, layout, hookPairs, categoryOf))}
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-gray-500 hover:bg-red-50 hover:text-red-600">
              <X size={16} />
            </button>
          </div>
        )
      })}

      <button type="button" onClick={onTogglePicker}
        className="min-h-10 w-full rounded-lg border border-dashed border-gray-300 px-3 text-xs font-semibold text-gray-800 hover:bg-gray-50">
        {pickerOpen ? 'Done' : '+ Add colour'}
      </button>
    </div>
  )
}
