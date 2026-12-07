'use client'

// Event POS: "Damaged sock" write-off. Socks only (no patches, no add-ons), photo
// required, needs a connection (events have no offline queue). Never shows stock
// numbers: a short refusal reads "Not enough stock". Not a sale — no money anywhere.
import { useMemo, useState } from 'react'
import Image from 'next/image'
import { ChevronLeft, Minus, Plus, Search, Check } from 'lucide-react'
import { cn } from '@/lib/utils'
import { PhotoCapture } from '@/components/photos/PhotoCapture'
import { POS_WRITEOFF_REASONS, writeoffChoices, type PosWriteoffReason } from '@/lib/pos/writeoffs'
import type { PosProduct } from '@/lib/pos/catalog'

const newId = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto
  ? crypto.randomUUID()
  : 'xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx'.replace(/x/g, () => Math.floor(Math.random() * 16).toString(16)))

export function WriteoffScreen({ base, products, onBack, onDone }: {
  base: string
  products: PosProduct[]
  onBack: () => void
  onDone: () => void
}) {
  const choices = useMemo(() => writeoffChoices(products), [products])
  const [clientId, setClientId] = useState(newId)
  const [query, setQuery] = useState('')
  const [picked, setPicked] = useState<PosProduct | null>(null)
  const [qty, setQty] = useState(1)
  const [reason, setReason] = useState<PosWriteoffReason | null>(null)
  const [note, setNote] = useState('')
  const [photo, setPhoto] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState(false)

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase()
    return (q ? choices.filter((p) => p.name.toLowerCase().includes(q) || p.sku.toLowerCase().includes(q)) : choices).slice(0, 120)
  }, [choices, query])

  const blocked = !picked ? 'Pick the sock'
    : !reason ? 'Pick a reason'
      : reason === 'other' && !note.trim() ? 'Write a note for "Other"'
        : !photo ? 'Take a photo of the sock'
          : null

  async function submit() {
    if (blocked || !picked || !reason || !photo) return
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setError('No connection — a write-off needs the internet. Try again when you are back online.')
      return
    }
    setBusy(true)
    setError(null)
    try {
      const res = await fetch(`${base}/writeoff`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        cache: 'no-store',
        body: JSON.stringify({ client_id: clientId, product_id: picked.product_id, qty, reason, note: note.trim() || null, photo }),
      })
      const body = await res.json().catch(() => ({ error: `Server error (${res.status}) — try again` }))
      if (!res.ok) { setError(body.error ?? 'Could not save — try again'); return }
      setDone(true)
    } catch {
      setError('No connection — a write-off needs the internet. Nothing was saved; try again.')
    } finally {
      setBusy(false)
    }
  }

  function another() {
    setClientId(newId()); setPicked(null); setQty(1); setReason(null); setNote(''); setPhoto(null); setError(null); setDone(false)
  }

  return (
    <div className="fixed inset-0 z-40 bg-gray-100 overflow-y-auto">
      <div className="sticky top-0 z-10 bg-white border-b border-gray-200 h-14 flex items-center justify-between px-2">
        <button onClick={done ? onDone : onBack} className="flex items-center gap-0.5 text-[#008060] font-medium px-2 h-10"><ChevronLeft className="w-5 h-5" /> Back</button>
        <h2 className="text-base font-semibold text-gray-900">⚠️ Damaged sock</h2>
        <div className="min-w-[64px]" />
      </div>

      {done ? (
        <div className="p-6 text-center space-y-4">
          <div className="mx-auto w-14 h-14 rounded-full bg-[#008060] text-white flex items-center justify-center"><Check className="w-7 h-7" /></div>
          <p className="text-lg font-semibold">Write-off saved</p>
          <p className="text-sm text-gray-500">{qty} × {picked?.name}. This is not a sale — no money is recorded.</p>
          <div className="flex gap-2 justify-center">
            <button onClick={another} className="h-11 px-4 rounded-xl bg-white border border-gray-200 font-medium">Another one</button>
            <button onClick={onDone} className="h-11 px-4 rounded-xl bg-[#008060] text-white font-semibold">Done</button>
          </div>
        </div>
      ) : (
        <div className="p-3 space-y-4 pb-32">
          <p className="text-xs text-gray-500">For a damaged sock or a failed patch. Patches themselves are not written off. Not a sale — no money.</p>

          <section className="space-y-2">
            <h3 className="text-sm font-semibold text-gray-700">1. Which sock?</h3>
            {picked ? (
              <div className="flex items-center gap-3 bg-white rounded-xl p-2 border border-[#008060]">
                <div className="relative w-14 h-14 rounded-lg bg-gray-100 overflow-hidden shrink-0">
                  {picked.image_url && <Image src={picked.image_url} alt="" fill sizes="56px" className="object-cover" />}
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium truncate">{picked.name}</p>
                  <p className="text-xs text-gray-400">{picked.sku}</p>
                </div>
                <button onClick={() => setPicked(null)} className="text-sm text-[#008060] px-2">Change</button>
              </div>
            ) : (
              <>
                <div className="relative">
                  <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
                  <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search name or SKU"
                    className="w-full h-10 rounded-lg bg-white pl-9 pr-3 text-[16px] border border-gray-200 focus:outline-none focus:ring-2 focus:ring-[#008060]" />
                </div>
                <div className="grid grid-cols-3 gap-2">
                  {shown.map((p) => (
                    <button key={p.id} onClick={() => setPicked(p)} className="bg-white rounded-xl overflow-hidden text-left border border-gray-200 active:scale-[0.98]">
                      <div className="relative aspect-square bg-gray-100">
                        {p.image_url && <Image src={p.image_url} alt="" fill sizes="33vw" className="object-cover" />}
                      </div>
                      <p className="px-1.5 py-1 text-[11px] leading-tight line-clamp-2">{p.name}</p>
                    </button>
                  ))}
                  {shown.length === 0 && <p className="col-span-3 text-sm text-gray-400 text-center py-6">No socks match</p>}
                </div>
              </>
            )}
          </section>

          <section className="space-y-2">
            <h3 className="text-sm font-semibold text-gray-700">2. How many pairs?</h3>
            <div className="flex items-center gap-3">
              <button onClick={() => setQty((q) => Math.max(1, q - 1))} className="w-11 h-11 rounded-xl bg-white border border-gray-200 flex items-center justify-center"><Minus className="w-4 h-4" /></button>
              <span className="text-xl font-semibold w-8 text-center">{qty}</span>
              <button onClick={() => setQty((q) => Math.min(50, q + 1))} className="w-11 h-11 rounded-xl bg-white border border-gray-200 flex items-center justify-center"><Plus className="w-4 h-4" /></button>
            </div>
          </section>

          <section className="space-y-2">
            <h3 className="text-sm font-semibold text-gray-700">3. Reason</h3>
            <div className="flex flex-wrap gap-2">
              {POS_WRITEOFF_REASONS.map((r) => (
                <button key={r.key} onClick={() => setReason(r.key)}
                  className={cn('h-10 px-3 rounded-full border text-sm font-medium', reason === r.key ? 'bg-[#008060] text-white border-[#008060]' : 'bg-white border-gray-200')}>
                  {r.label}
                </button>
              ))}
            </div>
            <textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} rows={2}
              placeholder={reason === 'other' ? 'What happened? (required)' : 'Note (optional)'}
              className="w-full rounded-lg bg-white border border-gray-200 p-2 text-[16px] focus:outline-none focus:ring-2 focus:ring-[#008060]" />
          </section>

          <section className="space-y-2">
            <h3 className="text-sm font-semibold text-gray-700">4. Photo of the sock</h3>
            <PhotoCapture label="Take photo" value={photo} onChange={setPhoto} />
          </section>

          {error && <p className="text-sm text-red-600 bg-red-50 rounded-lg p-2">{error}</p>}
        </div>
      )}

      {!done && (
        <div className="fixed bottom-0 inset-x-0 p-3 bg-white border-t border-gray-200 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
          <button onClick={submit} disabled={Boolean(blocked) || busy}
            className="w-full h-12 rounded-xl bg-[#008060] disabled:bg-gray-300 text-white font-semibold">
            {busy ? 'Saving…' : blocked ?? `Write off ${qty} pair${qty === 1 ? '' : 's'}`}
          </button>
        </div>
      )}
    </div>
  )
}
