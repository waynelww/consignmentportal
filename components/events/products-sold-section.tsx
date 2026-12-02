'use client'

// Event page → "Products sold" (admin / ops manager only — data comes from the
// admin pos-sales API). Shopify-analytics style table by product TYPE; tap a
// type to see its colours. Follows the Sales section's day chip.

import { Fragment, useMemo, useState } from 'react'
import { ChevronDown, ChevronRight } from 'lucide-react'
import { cn } from '@/lib/utils'
import { ALL_DAYS, eventDayLabel } from '@/lib/pos/sales-summary'
import { summariseDiscounts, summariseProductsSold, type SoldSale, type TypeKey, type TypeRow } from '@/lib/pos/products-sold'

const rm = (n: number) => `RM${n.toLocaleString('en-MY', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
const pct = (n: number) => `${n.toLocaleString('en-MY', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`

// Under the type name: colours (cuts), products (Design / Other), patches given (FREE rows).
function subLabel(t: TypeRow): string | null {
  const n = t.colours.length
  if (t.key === 'free6' || t.key === 'free10') return `${t.patches} patches given`
  if (t.key === 'patches') return null
  if (t.key === 'other' || t.key === 'design') return `${n} product${n === 1 ? '' : 's'}`
  return `${n} colour${n === 1 ? '' : 's'}`
}

function Thumb({ src, size = 'md' }: { src: string | null; size?: 'md' | 'sm' }) {
  const box = size === 'md' ? 'w-8 h-8 sm:w-9 sm:h-9' : 'w-6 h-6 sm:w-7 sm:h-7'
  return (
    <span className={cn(box, 'shrink-0 rounded-md bg-gray-100 border border-gray-100 overflow-hidden inline-flex items-center justify-center text-xs')}>
      {src ? <img src={src} alt="" loading="lazy" className="w-full h-full object-cover" /> : '🧦'}
    </span>
  )
}

export function ProductsSoldSection({ sales, day, days, onDay }: { sales: SoldSale[]; day: string; days: string[]; onDay: (d: string) => void }) {
  const [open, setOpen] = useState<Set<TypeKey>>(new Set())
  const data = useMemo(() => summariseProductsSold(sales, day), [sales, day])
  const disc = useMemo(() => summariseDiscounts(sales, day), [sales, day])
  const toggle = (k: TypeKey) => setOpen((prev) => {
    const next = new Set(prev)
    if (next.has(k)) next.delete(k)
    else next.add(k)
    return next
  })

  return (
    <div className="bg-white rounded-xl shadow-sm border border-gray-100 p-4 sm:p-5 space-y-4">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <h3 className="text-sm font-semibold text-gray-900">Products sold</h3>
        <span className="text-[11px] text-gray-500">{day === ALL_DAYS ? 'All days' : eventDayLabel(day)} · by type</span>
      </div>

      {/* Same day filter as the Sales section (shared state). */}
      <div className="flex items-center gap-2 flex-wrap" role="tablist" aria-label="Products sold day">
        {[ALL_DAYS, ...days].map((d) => (
          <button key={d} role="tab" aria-selected={day === d} onClick={() => onDay(d)}
            className={cn('px-3 py-1.5 rounded-full text-xs font-semibold border transition-colors whitespace-nowrap',
              day === d ? 'bg-[#0A0A0A] text-white border-[#0A0A0A]' : 'bg-white text-gray-700 border-gray-200 hover:bg-gray-50')}>
            {d === ALL_DAYS ? 'All days' : eventDayLabel(d)}
          </button>
        ))}
      </div>

      {data.types.length === 0 ? <p className="text-sm text-gray-400">No products sold for this filter.</p> : (
        <>
          <div className="overflow-x-auto -mx-1">
            <table className="w-full text-sm">
              <thead><tr className="text-xs text-gray-500 border-b border-gray-100">
                <th className="text-left py-2 px-1.5 sm:px-2 font-medium">Type</th>
                <th className="text-right py-2 px-1.5 sm:px-2 font-medium whitespace-nowrap"><span className="sm:hidden">Items</span><span className="hidden sm:inline">Items sold</span></th>
                <th className="text-right py-2 px-1.5 sm:px-2 font-medium whitespace-nowrap"><span className="sm:hidden">Gross</span><span className="hidden sm:inline">Gross sales</span></th>
                <th className="text-right py-2 px-1.5 sm:px-2 font-medium whitespace-nowrap">Share</th>
              </tr></thead>
              <tbody>
                <tr className="bg-gray-50 font-semibold border-b border-gray-100">
                  <td className="py-2 px-1.5 sm:px-2">Summary</td>
                  <td className="py-2 px-1.5 sm:px-2 text-right tabular-nums">{data.qty}</td>
                  <td className="py-2 px-1.5 sm:px-2 text-right tabular-nums whitespace-nowrap">{rm(data.gross)}</td>
                  <td className="py-2 px-1.5 sm:px-2 text-right tabular-nums">100%</td>
                </tr>
                {data.types.map((t) => {
                  const isOpen = open.has(t.key)
                  return (
                    <Fragment key={t.key}>
                      <tr className="border-b border-gray-50 cursor-pointer hover:bg-gray-50" onClick={() => toggle(t.key)} aria-expanded={isOpen}>
                        <td className="py-2 px-1.5 sm:px-2">
                          <span className="flex items-center gap-1.5 sm:gap-2 min-w-0">
                            {isOpen ? <ChevronDown size={14} className="text-gray-400 shrink-0" /> : <ChevronRight size={14} className="text-gray-400 shrink-0" />}
                            <Thumb src={t.image_url} />
                            <span className="min-w-0">
                              <span className="block font-medium text-gray-900 leading-tight">{t.label}</span>
                              {subLabel(t) && <span className="block text-[10px] text-gray-400 whitespace-nowrap">{subLabel(t)}</span>}
                            </span>
                          </span>
                        </td>
                        <td className="py-2 px-1.5 sm:px-2 text-right tabular-nums font-semibold">{t.qty}</td>
                        <td className="py-2 px-1.5 sm:px-2 text-right tabular-nums whitespace-nowrap">{rm(t.gross)}</td>
                        <td className="py-2 px-1.5 sm:px-2 text-right tabular-nums">
                          <span className="inline-flex flex-col items-end gap-1">
                            {pct(t.share)}
                            <span className="hidden sm:block w-16 h-1 rounded bg-gray-100 overflow-hidden"><span className="block h-full bg-[#1F4BD8]" style={{ width: `${Math.min(100, t.share)}%` }} /></span>
                          </span>
                        </td>
                      </tr>
                      {isOpen && t.colours.map((c) => (
                        <tr key={`${t.key}:${c.key}`} className="border-b border-gray-50 bg-gray-50/50 text-xs">
                          <td className="py-1.5 px-1.5 sm:px-2 pl-6 sm:pl-9">
                            <span className="flex items-center gap-1.5 sm:gap-2 min-w-0">
                              <Thumb src={c.image_url} size="sm" />
                              <span className="min-w-0">
                                {t.key !== 'other' && t.key !== 'design' && <span className="font-mono text-gray-500 mr-1">{c.sku}</span>}
                                <span className="text-gray-800">{c.colour}</span>
                              </span>
                            </span>
                          </td>
                          <td className="py-1.5 px-1.5 sm:px-2 text-right tabular-nums">{c.qty}</td>
                          <td className="py-1.5 px-1.5 sm:px-2 text-right tabular-nums whitespace-nowrap">{rm(c.gross)}</td>
                          <td className="py-1.5 px-1.5 sm:px-2 text-right tabular-nums text-gray-400">{pct(data.qty ? (c.qty / data.qty) * 100 : 0)}</td>
                        </tr>
                      ))}
                    </Fragment>
                  )
                })}
              </tbody>
            </table>
          </div>
          <p className="text-[11px] text-gray-500">
            Gross is before discounts — total discounts for this filter: <b className="text-gray-800">{rm(data.discounts)}</b>
            <span className="text-gray-400"> (gross − discounts = {rm(Math.round(data.gross * 100 - data.discounts * 100) / 100)})</span>
          </p>

          {/* Combos & discounts used — same filter; its total equals the note above. */}
          <div className="pt-1">
            <h4 className="text-xs font-semibold text-gray-900 mb-1.5">Combos &amp; discounts used</h4>
            <div className="overflow-x-auto -mx-1">
              <table className="w-full text-sm">
                <thead><tr className="text-xs text-gray-500 border-b border-gray-100">
                  <th className="text-left py-2 px-1.5 sm:px-2 font-medium">Combo / discount</th>
                  <th className="text-right py-2 px-1.5 sm:px-2 font-medium whitespace-nowrap"><span className="sm:hidden">Used</span><span className="hidden sm:inline">Times used</span></th>
                  <th className="text-right py-2 px-1.5 sm:px-2 font-medium whitespace-nowrap"><span className="sm:hidden">Discount</span><span className="hidden sm:inline">Total discount</span></th>
                </tr></thead>
                <tbody>
                  {disc.rows.map((r) => (
                    <tr key={r.label} className="border-b border-gray-50">
                      <td className={cn('py-2 px-1.5 sm:px-2', r.none ? 'text-gray-500 italic' : 'font-medium text-gray-900')}>{r.label}</td>
                      <td className="py-2 px-1.5 sm:px-2 text-right tabular-nums">{r.times}</td>
                      <td className="py-2 px-1.5 sm:px-2 text-right tabular-nums whitespace-nowrap">{r.none ? '—' : rm(r.amount)}</td>
                    </tr>
                  ))}
                  <tr className="font-semibold">
                    <td className="py-2 px-1.5 sm:px-2">Total</td>
                    <td className="py-2 px-1.5 sm:px-2 text-right tabular-nums">{disc.times} sale{disc.times === 1 ? '' : 's'}</td>
                    <td className="py-2 px-1.5 sm:px-2 text-right tabular-nums whitespace-nowrap">{rm(disc.amount)}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </div>
  )
}
