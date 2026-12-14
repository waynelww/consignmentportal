'use client'

// Event Layout Builder — hooks per colour on a pegboard rack (inspector, Plan tab).
// The hooks are typed here (− / input / +), limited by the rack and by each board. Pairs are
// read-only: hooks × pairs per hook for the colour's type. The maths is in lib/layout/rack-hooks.ts.

import { itemHooks, pairsPerHook, type HookPairs } from '@/lib/layout/hooks'
import { autoSplitHooks, hookUsage, maxHooksFor, pegboardPanels, rackHooks, seatsOf, validBoard } from '@/lib/layout/rack-hooks'
import { pruneBoards, setBoard } from '@/lib/layout/boards'
import { HOOK_TYPE_LABELS, type FixtureDef, type HookType, type HooksPerBoard, type PlacedFixture } from '@/lib/layout/types'
import type { ColourMode } from '@/lib/layout/colour-mode'

interface Props {
  item: PlacedFixture
  def: FixtureDef
  /** The layout's hook defaults (the fixture's own override is applied inside). */
  layout: { perBoard: HooksPerBoard; type: HookType }
  hookPairs: HookPairs
  /** "SKU name" for a colour. */
  colourLabel: (pid: string) => string
  categoryOf: (pid: string) => string
  /** The saved layout had this rack's pairs typed by hand; they were converted to hooks. Shown until saved. */
  converted: boolean
  onChange: (next: PlacedFixture) => void
  /** Auto or Manual colours (lib/layout/colour-mode.ts), the reasons for Auto colours, and Back to auto. */
  auto?: { mode: ColourMode; final: boolean; reasons?: Record<string, string>; onBackToAuto: () => void }
}

export function RackHookEditor({ item, def, layout, hookPairs, colourLabel, categoryOf, converted, onChange, auto }: Props) {
  const panels = pegboardPanels(def)
  const eff = itemHooks(item, layout)
  const r = rackHooks(item, def, layout, hookPairs, categoryOf)
  const limits = r.limits
  const hooks = r.hooks
  const seats = seatsOf(item, panels).map((s) => ({ ...s, hooks: hooks[s.id] ?? 0 }))
  const usage = hookUsage(seats, hooks, limits)
  const rateOf = (pid: string) => pairsPerHook(eff.type, categoryOf(pid), hookPairs)
  const totalPairs = item.product_ids.reduce((s, pid) => s + (hooks[pid] ?? 0) * rateOf(pid), 0)
  const boardNumbers = Array.from({ length: panels }, (_, i) => i + 1)
  const anyPinned = item.product_ids.some((pid) => validBoard(item.boards?.[pid], panels))
  const rackFull = usage.used >= usage.total

  // Every change saves whole hooks for every colour, and drops the older pairs fields.
  const write = (nextHooks: Record<string, number>, boards: Record<string, number> | undefined) => {
    const next: PlacedFixture = { ...item, hooks: nextHooks, boards }
    delete next.pairs
    delete next.auto_pairs
    onChange(next)
  }

  const setHooks = (pid: string, value: number) => {
    const cap = maxHooksFor(seats, pid, hooks, limits).max
    const v = Math.max(0, Math.min(cap, Math.floor(Number.isFinite(value) ? value : 0)))
    write({ ...hooks, [pid]: v }, item.boards)
  }

  const moveBoard = (pid: string, value: string) => {
    const board = value === '' ? null : Number(value)
    const boards = pruneBoards(setBoard(item.boards, pid, board), item.product_ids)
    write(hooks, boards)
  }

  return (
    <div>
      <div className="flex items-center justify-between gap-2 mb-1.5">
        <p className="text-xs font-semibold text-gray-700">Hooks per colour</p>
        {auto && (
          <span className={auto.mode === 'auto' ? 'rounded-full bg-[#FFD700] px-2 py-0.5 text-[10px] font-bold text-[#0A0A0A]' : 'rounded-full bg-gray-200 px-2 py-0.5 text-[10px] font-bold text-gray-700'}>
            {auto.mode === 'auto' ? 'Auto' : 'Manual'}
          </span>
        )}
      </div>
      {auto && !auto.final && auto.mode === 'auto' && (
        <p className="mb-1.5 text-[11px] text-gray-600">Colours and hooks follow the latest sales. Change a colour, hook or board to make this rack Manual.</p>
      )}
      {auto && !auto.final && auto.mode === 'manual' && (
        <div className="mb-1.5 flex items-center gap-2 text-[11px]">
          <span className="text-gray-600">Manual: auto leaves this rack alone.</span>
          <button type="button" onClick={auto.onBackToAuto} className="font-semibold text-[#B45309] hover:underline">Back to auto</button>
        </div>
      )}
      {auto && auto.final && (
        <p className="mb-1.5 text-[11px] text-gray-600">Layout is Final: colours are frozen.</p>
      )}

      <p className="text-xs font-semibold text-gray-900 tabular-nums">
        Hooks used {usage.used} / {usage.total} · {totalPairs} pairs
      </p>
      <p className="text-[11px] text-gray-500">
        {panels} pegboard panel{panels === 1 ? '' : 's'} × {eff.perBoard} {HOOK_TYPE_LABELS[eff.type]} hooks = {usage.total} hooks.
      </p>
      {anyPinned && (
        <div className="mt-1 space-y-0.5">
          {boardNumbers.map((b) => (
            <p key={b} className="text-[11px] text-gray-700 tabular-nums">
              {`Board ${b}: ${usage.byBoard.get(b) ?? 0} / ${eff.perBoard} hooks`}
            </p>
          ))}
        </div>
      )}
      {converted && (
        <p className="mt-1.5 text-[11px] font-semibold text-amber-800">Converted from typed pairs; check hooks.</p>
      )}

      <div className="mt-2 flex gap-3 text-[11px] font-semibold">
        <button type="button" onClick={() => write(autoSplitHooks(seats, limits), item.boards)} className="text-[#B45309] hover:underline">
          Use automatic split
        </button>
      </div>
      <p className="mt-1 text-[11px] text-gray-500">The rack&apos;s hooks are shared evenly between the colours; leftover hooks go to the first colours.</p>

      <div className="mt-2 space-y-2">
        {item.product_ids.length === 0 && (
          <p className="text-[11px] text-gray-500">Pick colours above. A new colour takes 1 hook if the rack has a free one.</p>
        )}
        {item.product_ids.map((pid) => {
          const h = hooks[pid] ?? 0
          const { max, reason } = maxHooksFor(seats, pid, hooks, limits)
          const atMax = h >= max
          const board = validBoard(item.boards?.[pid], panels) ? (item.boards?.[pid] as number) : null
          const rate = rateOf(pid)
          return (
            <div key={pid} className="space-y-1">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="font-mono min-w-0 truncate flex items-center gap-1.5">
                  {colourLabel(pid)}
                  {auto && !auto.final && auto.mode === 'auto' && (
                    <details className="font-sans">
                      <summary className="cursor-pointer list-none rounded bg-[#FFD700] px-1.5 py-0.5 text-[10px] font-bold text-[#0A0A0A]">Auto</summary>
                      <p className="mt-1 text-[11px] font-normal text-gray-700">{auto.reasons?.[pid] ?? 'Picked from the latest sales.'}</p>
                    </details>
                  )}
                </span>
                <div className="flex items-center gap-1 shrink-0">
                  <button type="button" aria-label="Fewer hooks" disabled={h <= 0} onClick={() => setHooks(pid, h - 1)}
                    className="w-7 h-7 rounded-lg border border-gray-200 bg-white disabled:opacity-40">−</button>
                  <input type="number" min={0} max={max} step={1} value={h} aria-label="Hooks"
                    onChange={(e) => setHooks(pid, Number(e.target.value))}
                    className="w-14 px-1 py-1 border border-gray-200 rounded-lg text-right tabular-nums" />
                  <button type="button" aria-label="More hooks" disabled={atMax} title={atMax ? reason ?? 'No more hooks' : undefined} onClick={() => setHooks(pid, h + 1)}
                    className="w-7 h-7 rounded-lg border border-gray-200 bg-white disabled:opacity-40">+</button>
                </div>
              </div>
              <p className="text-[11px] text-gray-600 tabular-nums">= {h * rate} pairs · {rate} a hook</p>
              {atMax && reason && <p className="text-[11px] font-semibold text-amber-800">{reason}</p>}
              {h === 0 && rackFull && (
                <p className="text-[11px] font-semibold text-amber-800">No free hooks: take hooks from another colour</p>
              )}
              {panels > 0 && (
                <label className="flex items-center justify-between gap-2 text-[11px] text-gray-700">
                  <span>Board</span>
                  <select value={board ?? ''} onChange={(e) => moveBoard(pid, e.target.value)}
                    className="px-2 py-1 border border-gray-200 rounded-lg bg-white">
                    <option value="">Any board</option>
                    {boardNumbers.map((b) => {
                      const others = (usage.byBoard.get(b) ?? 0) - (board === b ? h : 0)
                      const free = eff.perBoard - others
                      const fits = h <= free
                      return (
                        <option key={b} value={b} disabled={!fits && board !== b}>
                          {`Board ${b}${b === 1 ? ' (top)' : ''} · ${Math.max(0, free)} free`}
                        </option>
                      )
                    })}
                  </select>
                </label>
              )}
            </div>
          )
        })}
      </div>
      <p className="mt-2 text-[11px] text-gray-500">Board 1 is the top board. Any-board colours use the hooks left over, from the top.</p>
    </div>
  )
}
