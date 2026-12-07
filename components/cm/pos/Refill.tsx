'use client'

// Refill: moves stock BACK → DISPLAY for every SKU below par. Not a blind count, so
// display and back are shown here. Quantities are capped by BACK: a row that asks for
// more than BACK is flagged and the batch can't be sent until it is fixed.
import { useMemo, useState } from 'react'
import { toast } from 'sonner'
import { cn } from '@/lib/utils'
import type { CmZone } from '@/lib/cm/client-types'
import type { Outcome } from './useCmSession'
import { Banner, FullScreen, Stepper, TilePhoto, categoryBar, categoryLabel, categorySortKey, splitName } from './ui'

export function Refill({ zones, online, onBack, onSubmit }: {
  zones: CmZone[]
  online: boolean
  onBack: () => void
  onSubmit: (items: { product_id: string; qty: number }[]) => Promise<Outcome>
}) {
  const [edits, setEdits] = useState<Record<string, number>>({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const rows = useMemo(() => zones
    .filter((z) => z.par > 0 && z.display < z.par)
    .map((z) => ({ z, need: z.par - z.display, allowed: Math.min(z.par - z.display, z.back) }))
    .sort((a, b) => categorySortKey(a.z.category).localeCompare(categorySortKey(b.z.category)) || a.z.sku.localeCompare(b.z.sku)),
  [zones])

  const qtyOf = (productId: string, fallback: number) => edits[productId] ?? fallback
  const groups = useMemo(() => {
    const m = new Map<string, typeof rows>()
    for (const r of rows) m.set(r.z.category, [...(m.get(r.z.category) ?? []), r])
    return [...m.entries()]
  }, [rows])

  const chosen = rows.map((r) => ({ product_id: r.z.product_id, qty: qtyOf(r.z.product_id, r.allowed), back: r.z.back }))
    .filter((c) => c.qty > 0)
  const short = chosen.filter((c) => c.qty > c.back)
  const allToPar = rows.map((r) => ({ product_id: r.z.product_id, qty: r.allowed })).filter((i) => i.qty > 0)

  async function send(items: { product_id: string; qty: number }[]) {
    if (busy || items.length === 0) return
    setBusy(true)
    setError(null)
    const out = await onSubmit(items)
    setBusy(false)
    if (out.state === 'refused') { setError(out.message); return }
    toast.success(out.state === 'queued' ? 'Refill saved on this phone. It sends when online.' : 'Refill recorded')
    onBack()
  }

  return (
    <FullScreen title="Refill" onBack={onBack}>
      <div className="p-3 space-y-3 pb-40">
        {!online && <Banner tone="info">Offline. The refill is saved on this phone and sent when you are online. BACK is checked on sync.</Banner>}
        {error && <Banner tone="bad">{error}</Banner>}

        {rows.length === 0 ? (
          <p className="text-center text-sm text-gray-400 py-16">Everything is at par. Nothing to refill.</p>
        ) : (
          <>
            <p className="text-sm text-gray-600">{rows.length} SKU{rows.length === 1 ? '' : 's'} below par.</p>
            {groups.map(([cat, list]) => (
              <section key={cat || 'none'} className="bg-white rounded-xl overflow-hidden border border-gray-200">
                <h3 className="px-3 py-2 text-xs font-bold uppercase tracking-wide text-gray-500 bg-gray-50 border-b border-gray-200">{categoryLabel(cat)}</h3>
                <div className="divide-y divide-gray-100">
                  {list.map(({ z, need, allowed }) => {
                    const qty = qtyOf(z.product_id, allowed)
                    const isShort = qty > z.back
                    const n = splitName(z.name)
                    return (
                      <div key={z.product_id} className={cn('flex items-center gap-3 px-3 py-2.5 border-l-4', categoryBar(cat).replace('bg-', 'border-'), isShort && 'bg-red-50')}>
                        <TilePhoto url={z.image_url} className="w-14 h-14 rounded-lg shrink-0" />
                        <div className="flex-1 min-w-0">
                          <p className="text-sm font-semibold text-gray-900 truncate">{n.title}</p>
                          <p className="text-xs text-gray-400 font-mono truncate">{z.sku}</p>
                          <p className="text-xs text-gray-600 mt-0.5">
                            Display <b className="tabular-nums">{z.display}</b> / par <b className="tabular-nums">{z.par}</b> · need {need} · BACK <b className="tabular-nums">{z.back}</b>
                          </p>
                          {isShort && <p className="text-xs font-semibold text-red-700 mt-0.5">Only {z.back} in BACK</p>}
                        </div>
                        <Stepper value={qty} onChange={(v) => setEdits((e) => ({ ...e, [z.product_id]: v }))} />
                      </div>
                    )
                  })}
                </div>
              </section>
            ))}
          </>
        )}
      </div>

      {rows.length > 0 && (
        <div className="fixed bottom-0 inset-x-0 z-40 p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] bg-white border-t border-gray-200 space-y-2">
          <button onClick={() => send(allToPar)} disabled={busy || allToPar.length === 0}
            className="w-full h-14 rounded-xl bg-[#008060] active:bg-[#006e52] text-white font-semibold text-base disabled:opacity-40">
            {busy ? 'Saving…' : `Refill all to par · ${allToPar.reduce((s, i) => s + i.qty, 0)} units`}
          </button>
          <button onClick={() => send(chosen.map(({ product_id, qty }) => ({ product_id, qty })))}
            disabled={busy || chosen.length === 0 || short.length > 0}
            className="w-full h-11 rounded-xl bg-white border border-gray-300 text-gray-800 font-semibold text-sm disabled:opacity-40">
            {short.length > 0 ? `Fix ${short.length} SKU${short.length === 1 ? '' : 's'} over BACK first` : `Refill the amounts shown`}
          </button>
        </div>
      )}
    </FullScreen>
  )
}
