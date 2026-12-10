'use client'

// Cash counted by denomination: one row per note and coin, a number box with big − and +
// buttons, the line amount ("RM 50 × 12 = RM600") and a live total at the bottom. The total
// is the cash counted that is sent to the server, exact to the sen. Blind: no expected cash.
import { cn } from '@/lib/utils'
import {
  DENOMINATIONS, breakdownSen, cashTotalLabel, formatAmount, type CashBreakdown, type CashKey,
} from '@/lib/cm/cash-count'

const MAX_EACH = 9999

export function CashCount({ value, onChange }: {
  value: CashBreakdown
  onChange: (next: CashBreakdown) => void
}) {
  const totalSen = breakdownSen(value)
  const notes = DENOMINATIONS.filter((d) => d.kind === 'note')
  const coins = DENOMINATIONS.filter((d) => d.kind === 'coin')

  function set(key: CashKey, qty: number) {
    onChange({ ...value, [key]: Math.max(0, Math.min(MAX_EACH, qty)) })
  }

  const row = (d: (typeof DENOMINATIONS)[number]) => {
    const qty = value[d.key]
    return (
      <div key={d.key} className="flex items-center gap-2 py-2">
        <p className="flex-1 min-w-0 text-[15px] text-gray-800 tabular-nums">
          <b className="font-semibold text-gray-900">{d.label}</b>
          <span className="text-gray-500"> × {qty} = </span>
          <span className="font-semibold">{formatAmount(qty * d.sen)}</span>
        </p>
        <div className="flex items-center gap-1.5 shrink-0">
          <button type="button" onClick={() => set(d.key, qty - 1)} disabled={qty <= 0}
            aria-label={`Less ${d.label}`}
            className="w-12 h-12 rounded-full border border-gray-300 bg-white text-2xl font-semibold active:bg-gray-100 disabled:opacity-40">−</button>
          <input type="text" inputMode="numeric" pattern="[0-9]*" value={String(qty)} aria-label={`Count of ${d.label}`}
            onFocus={(e) => e.target.select()}
            onChange={(e) => {
              const digits = e.target.value.replace(/\D/g, '').slice(0, 4)
              set(d.key, digits === '' ? 0 : Number(digits))
            }}
            className="w-16 h-12 rounded-lg border border-gray-300 text-center text-[18px] font-bold tabular-nums text-[16px] focus:outline-none focus:ring-2 focus:ring-[#008060]" />
          <button type="button" onClick={() => set(d.key, qty + 1)} disabled={qty >= MAX_EACH}
            aria-label={`More ${d.label}`}
            className="w-12 h-12 rounded-full border border-gray-300 bg-white text-2xl font-semibold active:bg-gray-100 disabled:opacity-40">+</button>
        </div>
      </div>
    )
  }

  return (
    <div className="space-y-2">
      <h4 className="text-xs font-semibold uppercase tracking-wide text-gray-500">Notes</h4>
      <div className="divide-y divide-gray-100">{notes.map(row)}</div>
      <h4 className="text-xs font-semibold uppercase tracking-wide text-gray-500 pt-2">Coins</h4>
      <div className="divide-y divide-gray-100">{coins.map(row)}</div>
      <div className={cn('flex justify-between items-baseline rounded-lg px-3 py-3 mt-2 bg-gray-50')}>
        <span className="text-sm font-semibold text-gray-700">Cash counted</span>
        <span className="text-2xl font-bold tabular-nums" aria-live="polite">{cashTotalLabel(totalSen)}</span>
      </div>
    </div>
  )
}
