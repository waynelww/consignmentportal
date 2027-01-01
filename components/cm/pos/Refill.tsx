'use client'

// Refill: the PT moves pairs from BACK to DISPLAY for the SKUs below par. The screen
// shows only the par (the top-up target) and the PT's own entry. No stock on hand,
// no maximum, no "refill all". The server checks BACK and refuses with its own message.
import { useMemo, useState } from 'react'
import { toast } from 'sonner'
import type { PtBelowPar } from '@/lib/cm/client-types'
import type { Outcome } from './useCmSession'
import { Banner, FullScreen, QtyRow, parseCount } from './ui'

export function Refill({ belowPar, online, onBack, onSubmit }: {
  belowPar: PtBelowPar[]
  online: boolean
  onBack: () => void
  onSubmit: (items: { product_id: string; qty: number }[]) => Promise<Outcome>
}) {
  const [values, setValues] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const rows = useMemo(() => [...belowPar].sort((a, b) => a.sku.localeCompare(b.sku)), [belowPar])

  const items = rows
    .map((r) => ({ product_id: r.product_id, qty: parseCount(values[r.product_id] ?? '') ?? 0 }))
    .filter((i) => i.qty > 0)
  const pairs = items.reduce((s, i) => s + i.qty, 0)

  async function send() {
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
        {!online && <Banner tone="info">Offline. The refill is saved on this phone and sent when you are online.</Banner>}
        {error && <Banner tone="bad">{error}</Banner>}

        {rows.length === 0 ? (
          <p className="text-center text-sm text-gray-400 py-16">Nothing to refill: every colour with back stock is at par. A colour that isn't here yet comes in through Restock count first.</p>
        ) : (
          <>
            <p className="text-sm text-gray-600 px-1">Enter how many pairs you moved from BACK to DISPLAY.</p>
            <section className="rounded-xl bg-white border border-gray-200 divide-y divide-gray-100 overflow-hidden">
              {rows.map((r) => (
                <QtyRow key={r.product_id}
                  item={{ product_id: r.product_id, sku: r.sku, name: r.name, image_url: r.image_url, category: '' }}
                  value={values[r.product_id] ?? ''}
                  onChange={(v) => setValues((m) => ({ ...m, [r.product_id]: v }))}
                  subline={<>Top up to <b className="tabular-nums">{r.par}</b> on the hanger</>} />
              ))}
            </section>
          </>
        )}
      </div>

      {rows.length > 0 && (
        <div className="fixed bottom-0 inset-x-0 z-40 p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] bg-white border-t border-gray-200">
          <button onClick={send} disabled={busy || items.length === 0}
            className="w-full h-14 rounded-xl bg-[#008060] active:bg-[#006e52] text-white font-semibold text-base disabled:opacity-40">
            {busy ? 'Saving…' : items.length === 0 ? 'Enter the pairs moved' : `Send refill · ${pairs} pair${pairs === 1 ? '' : 's'} · ${items.length} SKU${items.length === 1 ? '' : 's'}`}
          </button>
        </div>
      )}
    </FullScreen>
  )
}
