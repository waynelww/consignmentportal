'use client'

// End of day (no incoming PT). Count of DISPLAY and BACK, cash and card. Every count box
// starts blank (blind count); the par shows only as a grey hint. No expected figure
// and no stock number is shown. This screen can be queued offline. The handover with an
// incoming PT is a separate screen.
import { useKiosk } from './kiosk'
import { useMemo, useState } from 'react'
import { categoryLabel, categorySortKey, Banner, FullScreen, QtyGroup, QtyRow, parseCount, parseMoney, rm } from './ui'
import { CashCount } from './CashCount'
import type { EndResponse, PtZone } from '@/lib/cm/client-types'
import { breakdownSen, emptyBreakdown, type CashBreakdown } from '@/lib/cm/cash-count'
import { fromSen } from '@/lib/cm/money'
import type { Outcome } from './useCmSession'

export function EndShift({ zones, qrToday, online, onBack, onSubmit, onResult, onQueued }: {
  zones: PtZone[]
  qrToday: number
  online: boolean
  onBack: () => void
  onSubmit: (args: {
    display: { product_id: string; counted: number }[]
    back: { product_id: string; counted: number }[]
    cashCounted: number
    cashBreakdown: CashBreakdown
    cardTotal: number
  }) => Promise<Outcome>
  onResult: (res: EndResponse) => void
  onQueued: () => void
}) {
  const kiosk = useKiosk()
  const [display, setDisplay] = useState<Record<string, string>>({})
  const [back, setBack] = useState<Record<string, string>>({})
  const [cash, setCash] = useState<CashBreakdown>(emptyBreakdown)
  // The cash total must be entered by the PT (no silent zero): the button waits for a first tap.
  const [cashTouched, setCashTouched] = useState(false)
  const [cardText, setCardText] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const groups = useMemo(() => {
    const m = new Map<string, PtZone[]>()
    for (const z of zones) m.set(z.category, [...(m.get(z.category) ?? []), z])
    return [...m.entries()]
      .sort(([a], [b]) => categorySortKey(a).localeCompare(categorySortKey(b)))
      .map(([cat, list]) => [cat, [...list].sort((a, b) => a.sku.localeCompare(b.sku))] as const)
  }, [zones])

  // Blind count: DISPLAY starts empty. The par is only a grey hint, never a value.
  const displayOf = (z: PtZone) => display[z.product_id] ?? ''
  const displayDone = zones.filter((z) => parseCount(displayOf(z)) !== null).length
  const backDone = zones.filter((z) => parseCount(back[z.product_id] ?? '') !== null).length
  // Cash counted is the breakdown's total, exact to the sen (never rounded).
  const cashSen = breakdownSen(cash)
  const cashCounted = fromSen(cashSen)
  const card = parseMoney(cardText)
  const countsDone = displayDone === zones.length && backDone === zones.length
  const ready = countsDone && cashTouched && card !== null && zones.length > 0

  async function submit() {
    if (busy || !ready || card === null) return
    setBusy(true)
    setError(null)
    const out = await onSubmit({
      display: zones.map((z) => ({ product_id: z.product_id, counted: parseCount(displayOf(z)) ?? 0 })),
      back: zones.map((z) => ({ product_id: z.product_id, counted: parseCount(back[z.product_id] ?? '') ?? 0 })),
      cashCounted,
      cashBreakdown: cash,
      cardTotal: card,
    })
    setBusy(false)
    if (out.state === 'refused') { setError(out.message); return }
    if (out.state === 'done') { onResult(out.data as unknown as EndResponse); return }
    onQueued()
  }

  return (
    <FullScreen title="End of day" onBack={onBack}>
      <div className="sticky top-14 z-10 bg-gray-100 px-3 py-2 border-b border-gray-200 text-sm flex items-center justify-between">
        <span className="text-gray-700">DISPLAY counted: <b className="tabular-nums">{displayDone}</b> / {zones.length}</span>
        <span className="text-gray-700">BACK counted: <b className="tabular-nums">{backDone}</b> / {zones.length}</span>
      </div>

      <div className="p-3 space-y-3 pb-52">
        {!online && <Banner tone="info">Offline. The count is saved on this phone and sent when you are online.</Banner>}
        {error && <Banner tone="bad">{error}</Banner>}
        {zones.length === 0 && <Banner tone="warn">No SKUs on the {kiosk.name} list. Ask an admin.</Banner>}

        <p className="text-xs text-gray-500 px-1">Count what is actually there. Type the real count in every box. The grey "target" is a hint only.</p>

        <h3 className="text-sm font-bold text-gray-900 px-1 pt-1">DISPLAY</h3>
        {groups.map(([cat, list]) => (
          <QtyGroup key={`d-${cat}`} title={categoryLabel(cat)}>
            {list.map((z) => (
              <QtyRow key={z.product_id} item={z}
                value={displayOf(z)} hint={`target ${z.par}`}
                onChange={(v) => setDisplay((m) => ({ ...m, [z.product_id]: v }))} />
            ))}
          </QtyGroup>
        ))}

        <h3 className="text-sm font-bold text-gray-900 px-1 pt-2">BACK</h3>
        {groups.map(([cat, list]) => (
          <QtyGroup key={`b-${cat}`} title={categoryLabel(cat)}>
            {list.map((z) => (
              <QtyRow key={z.product_id} item={z}
                value={back[z.product_id] ?? ''}
                onChange={(v) => setBack((m) => ({ ...m, [z.product_id]: v }))} />
            ))}
          </QtyGroup>
        ))}

        <section className="rounded-xl bg-white border border-gray-200 p-4 space-y-4 mt-4">
          <h3 className="text-sm font-bold text-gray-900">Cash and card</h3>
          <div>
            <p className="text-xs font-medium text-gray-500 mb-1">Cash counted in the drawer, by denomination</p>
            <CashCount value={cash} onChange={(next) => { setCash(next); setCashTouched(true) }} />
          </div>
          <label className="block">
            <span className="text-xs font-medium text-gray-500">Card terminal settlement total (RM)</span>
            <input inputMode="decimal" value={cardText} onChange={(e) => setCardText(e.target.value.replace(/[^\d.]/g, ''))} placeholder="0.00"
              className="mt-1 w-full h-14 rounded-lg border border-gray-300 px-3 text-2xl font-semibold text-[16px] tabular-nums focus:outline-none focus:ring-2 focus:ring-[#008060]" />
          </label>
          <div className="flex justify-between items-baseline bg-gray-50 rounded-lg px-3 py-3">
            <span className="text-sm text-gray-600">QR, whole day total (all shifts, for information)</span>
            <span className="text-lg font-bold tabular-nums">{rm(qrToday)}</span>
          </div>
        </section>
      </div>

      <div className="fixed bottom-0 inset-x-0 z-40 p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] bg-white border-t border-gray-200">
        <button onClick={submit} disabled={!ready || busy}
          className="w-full h-14 rounded-xl bg-[#008060] active:bg-[#006e52] text-white font-semibold text-base disabled:opacity-40">
          {busy ? 'Sending…' : !countsDone ? 'Count every SKU to finish' : !cashTouched ? 'Count the cash to finish' : card === null ? 'Enter the card total' : 'Submit and close the day'}
        </button>
      </div>
    </FullScreen>
  )
}
