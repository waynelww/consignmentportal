'use client'

// Online exchange: an online customer swaps socks at CM (arranged by customer service).
// No money, no Shopify lookup, no order number. Returned pairs are recorded only (never
// back into stock); given pairs come off the chosen zone. Pairs given = pairs returned,
// and the same SKU cannot be both (a swap is for a different colour or length).
// Works offline through the queue (photo included). No stock figures on screen.
import { useMemo, useState } from 'react'
import { toast } from 'sonner'
import { Plus, Trash2 } from 'lucide-react'
import { cn } from '@/lib/utils'
import type { ExchangePayload, PtReturnable, PtZone } from '@/lib/cm/client-types'
import { exchangeProblem, isCmSock } from '@/lib/cm/writeoffs'
import { PhotoCapture } from '@/components/photos/PhotoCapture'
import type { Outcome } from './useCmSession'
import { SkuPicker, type PickItem } from './SkuPicker'
import { ReturnedPicker } from './ReturnedPicker'
import { Banner, FullScreen, Stepper, TilePhoto, splitName } from './ui'

type Input = Omit<ExchangePayload, 'client_id' | 'shift_id' | 'staff_id' | 'offline'>
interface Line { item: PickItem; qty: number; zone: 'display' | 'back' }

export function Exchange({ zones, returnable, online, onBack, onSubmit }: {
  zones: PtZone[]
  returnable: PtReturnable[]
  online: boolean
  onBack: () => void
  onSubmit: (input: Input) => Promise<Outcome>
}) {
  const givable = useMemo(() => zones.filter((z) => z.active && isCmSock(z.name, z.sku)), [zones])
  // A cached catalogue from before this feature has no `returnable`: fall back to the CM list.
  const returnList = useMemo(() => (returnable.length > 0 ? returnable : givable), [returnable, givable])

  const [returned, setReturned] = useState<Line[]>([])
  const [given, setGiven] = useState<Line[]>([])
  const [picking, setPicking] = useState<'returned' | 'given' | null>(null)
  const [name, setName] = useState('')
  const [phone, setPhone] = useState('')
  const [note, setNote] = useState('')
  const [photo, setPhoto] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const retPairs = returned.reduce((s, l) => s + l.qty, 0)
  const givPairs = given.reduce((s, l) => s + l.qty, 0)
  const rule = exchangeProblem(
    returned.map((l) => ({ product_id: l.item.product_id, qty: l.qty })),
    given.map((l) => ({ product_id: l.item.product_id, qty: l.qty })),
  )
  const missing = rule ?? (!name.trim() ? "Enter the customer's first name" : !photo ? 'Take a photo of the returned pair(s)' : null)

  function addLine(side: 'returned' | 'given', item: PickItem) {
    const set = side === 'returned' ? setReturned : setGiven
    set((ls) => ls.some((l) => l.item.product_id === item.product_id)
      ? ls.map((l) => (l.item.product_id === item.product_id ? { ...l, qty: l.qty + 1 } : l))
      : [...ls, { item, qty: 1, zone: 'display' }])
    setPicking(null)
  }

  async function send() {
    if (busy || missing || !photo) return
    setBusy(true)
    setError(null)
    const out = await onSubmit({
      customer_name: name.trim(),
      customer_phone: phone.trim() || null,
      note: note.trim() || null,
      returned: returned.map((l) => ({ product_id: l.item.product_id, qty: l.qty })),
      given: given.map((l) => ({ product_id: l.item.product_id, qty: l.qty, zone: l.zone })),
      photo,
    })
    setBusy(false)
    if (out.state === 'refused') { setError(out.message); return }
    toast.success(out.state === 'queued' ? 'Exchange saved on this phone. It sends when online.' : 'Exchange recorded')
    onBack()
  }

  return (
    <FullScreen title="Online exchange" onBack={onBack}>
      <div className="p-3 space-y-4 pb-40">
        <Banner tone="info">Only for swaps customer service arranged. No money and no order number. Same number of pairs back and out, different colour or length.</Banner>
        {!online && <Banner tone="info">Offline. The exchange (with the photo) is saved on this phone and sent when you are online.</Banner>}
        {error && <Banner tone="bad">{error}</Banner>}

        <LineSection title={`Returned by the customer · ${retPairs} pair${retPairs === 1 ? '' : 's'}`} hint="Not put back into stock."
          lines={returned} setLines={setReturned} onAdd={() => setPicking('returned')} showZone={false} />

        <LineSection title={`Given to the customer · ${givPairs} pair${givPairs === 1 ? '' : 's'}`} hint="Taken from the zone you pick."
          lines={given} setLines={setGiven} onAdd={() => setPicking('given')} showZone />

        <section className="rounded-xl bg-white border border-gray-200 p-3 space-y-2">
          <label className="block">
            <span className="text-xs font-semibold text-gray-500 uppercase tracking-wide">Customer first name <span className="text-red-600">*</span></span>
            <input value={name} onChange={(e) => setName(e.target.value.slice(0, 80))} autoComplete="off"
              className="mt-1 w-full h-11 rounded-lg border border-gray-300 px-3 text-[16px] focus:outline-none focus:ring-2 focus:ring-[#008060]" />
          </label>
          <label className="block">
            <span className="text-xs font-semibold text-gray-500 uppercase tracking-wide">Phone (optional)</span>
            <input value={phone} onChange={(e) => setPhone(e.target.value.slice(0, 40))} inputMode="tel" autoComplete="off" placeholder="01x-xxx xxxx"
              className="mt-1 w-full h-11 rounded-lg border border-gray-300 px-3 text-[16px] focus:outline-none focus:ring-2 focus:ring-[#008060]" />
          </label>
          <label className="block">
            <span className="text-xs font-semibold text-gray-500 uppercase tracking-wide">Note (optional)</span>
            <textarea value={note} onChange={(e) => setNote(e.target.value.slice(0, 500))} rows={2}
              className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2 text-[16px] focus:outline-none focus:ring-2 focus:ring-[#008060]" />
          </label>
        </section>

        <PhotoCapture label="Photo of the returned pair(s)" value={photo} onChange={setPhoto} />
      </div>

      <div className="fixed bottom-0 inset-x-0 z-40 p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] bg-white border-t border-gray-200">
        <button onClick={send} disabled={busy || Boolean(missing)}
          className="w-full h-14 rounded-xl bg-[#008060] active:bg-[#006e52] text-white font-semibold text-base disabled:opacity-40 px-3 leading-tight">
          {busy ? 'Saving…' : missing ?? `Record exchange · ${givPairs} pair${givPairs === 1 ? '' : 's'}`}
        </button>
      </div>

      {picking === 'returned' && (
        <ReturnedPicker
          title="What did the customer bring back?"
          items={returnList}
          exclude={new Set(given.map((l) => l.item.product_id))}
          onPick={(i) => addLine('returned', i)}
          onClose={() => setPicking(null)} />
      )}
      {picking === 'given' && (
        <SkuPicker
          title="What are you giving?"
          items={givable}
          exclude={new Set(returned.map((l) => l.item.product_id))}
          onPick={(i) => addLine('given', i)}
          onClose={() => setPicking(null)} />
      )}
    </FullScreen>
  )
}

function LineSection({ title, hint, lines, setLines, onAdd, showZone }: {
  title: string
  hint: string
  lines: Line[]
  setLines: (fn: (ls: Line[]) => Line[]) => void
  onAdd: () => void
  showZone: boolean
}) {
  return (
    <section>
      <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide">{title}</p>
      <p className="text-[11px] text-gray-400 mb-1.5">{hint}</p>
      <div className="rounded-xl bg-white border border-gray-200 divide-y divide-gray-100 overflow-hidden">
        {lines.map((l) => (
          <div key={l.item.product_id} className="p-2.5">
            <div className="flex items-center gap-3">
              <TilePhoto url={l.item.image_url} className="w-12 h-12 rounded-lg shrink-0" />
              <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold text-gray-900 truncate">{splitName(l.item.name).title}</p>
                <p className="text-xs text-gray-400 font-mono">{l.item.sku}</p>
              </div>
              <button type="button" onClick={() => setLines((ls) => ls.filter((x) => x.item.product_id !== l.item.product_id))}
                className="p-2 text-gray-400" aria-label={`Remove ${l.item.sku}`}><Trash2 className="w-4 h-4" /></button>
            </div>
            <div className="flex items-center justify-between mt-2 gap-2">
              {showZone ? (
                <div className="flex gap-1.5">
                  {(['display', 'back'] as const).map((z) => (
                    <button key={z} type="button"
                      onClick={() => setLines((ls) => ls.map((x) => (x.item.product_id === l.item.product_id ? { ...x, zone: z } : x)))}
                      className={cn('h-9 px-3 rounded-lg border text-xs font-semibold', l.zone === z ? 'border-[#008060] bg-green-50 text-[#008060]' : 'border-gray-200 text-gray-600')}>
                      {z === 'display' ? 'Display' : 'Back'}
                    </button>
                  ))}
                </div>
              ) : <span />}
              <Stepper value={l.qty}
                onChange={(n) => setLines((ls) => ls.map((x) => (x.item.product_id === l.item.product_id ? { ...x, qty: Math.max(1, n) } : x)))} />
            </div>
          </div>
        ))}
        <button type="button" onClick={onAdd} className="w-full h-12 flex items-center justify-center gap-1.5 text-sm font-semibold text-[#008060]">
          <Plus className="w-4 h-4" /> Add sock
        </button>
      </div>
    </section>
  )
}
