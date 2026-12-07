'use client'

// Damaged sock: the PT takes a failed-patch or damaged sock off sale. Not a sale (no money).
// SKU by photo tile, qty (default 1), zone (DISPLAY default, BACK option), reason, a required
// photo. Works offline through the queue (photo included). The screen never shows stock: a
// short zone is refused by the server with "Not enough on display / back".
import { useMemo, useState } from 'react'
import { toast } from 'sonner'
import { cn } from '@/lib/utils'
import type { PtZone, WriteoffPayload } from '@/lib/cm/client-types'
import { WRITEOFF_REASONS, isCmSock, type WriteoffReason } from '@/lib/cm/writeoffs'
import { PhotoCapture } from '@/components/photos/PhotoCapture'
import type { Outcome } from './useCmSession'
import { SkuPicker, type PickItem } from './SkuPicker'
import { Banner, FullScreen, Stepper, TilePhoto, splitName } from './ui'

type Input = Omit<WriteoffPayload, 'client_id' | 'shift_id' | 'staff_id' | 'offline'> & { sku: string }

export function Writeoff({ zones, online, onBack, onSubmit }: {
  zones: PtZone[]
  online: boolean
  onBack: () => void
  onSubmit: (input: Input) => Promise<Outcome>
}) {
  const socks = useMemo(() => zones.filter((z) => z.active && isCmSock(z.name, z.sku)), [zones])
  const [item, setItem] = useState<PickItem | null>(null)
  const [picking, setPicking] = useState(false)
  const [qty, setQty] = useState(1)
  const [zone, setZone] = useState<'display' | 'back'>('display')
  const [reason, setReason] = useState<WriteoffReason | null>(null)
  const [note, setNote] = useState('')
  const [photo, setPhoto] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const missing = !item ? 'Pick the sock' : qty < 1 ? 'Quantity must be 1 or more' : !reason ? 'Pick a reason'
    : reason === 'other' && !note.trim() ? 'Write a note for Other' : !photo ? 'Take a photo of the damaged sock' : null

  async function send() {
    if (busy || missing || !item || !reason || !photo) return
    setBusy(true)
    setError(null)
    const out = await onSubmit({
      product_id: item.product_id, sku: item.sku, qty, zone, reason,
      note: note.trim() || null, photo,
    })
    setBusy(false)
    if (out.state === 'refused') { setError(out.message); return }
    toast.success(out.state === 'queued' ? 'Write-off saved on this phone. It sends when online.' : 'Write-off recorded')
    onBack()
  }

  return (
    <FullScreen title="Damaged sock" onBack={onBack}>
      <div className="p-3 space-y-4 pb-40">
        <Banner tone="info">For a failed patch or a damaged sock. Not a sale: no money is taken. Patches are not written off.</Banner>
        {!online && <Banner tone="info">Offline. The write-off (with the photo) is saved on this phone and sent when you are online.</Banner>}
        {error && <Banner tone="bad">{error}</Banner>}

        <section>
          <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-1.5">Sock</p>
          {item ? (
            <button type="button" onClick={() => setPicking(true)} className="w-full flex items-center gap-3 rounded-xl bg-white border border-gray-200 p-2.5 text-left">
              <TilePhoto url={item.image_url} className="w-16 h-16 rounded-lg shrink-0" />
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-semibold text-gray-900 truncate">{splitName(item.name).title}</span>
                <span className="block text-xs text-gray-400 font-mono">{item.sku}</span>
              </span>
              <span className="text-sm text-[#008060] font-medium px-2">Change</span>
            </button>
          ) : (
            <button type="button" onClick={() => setPicking(true)} className="w-full h-16 rounded-xl border-2 border-dashed border-gray-300 bg-white text-sm font-semibold text-gray-700">
              Pick the sock
            </button>
          )}
        </section>

        <section className="flex items-center justify-between rounded-xl bg-white border border-gray-200 p-3">
          <span className="text-sm font-semibold text-gray-900">Pairs</span>
          <Stepper value={qty} onChange={(n) => setQty(Math.max(1, n))} />
        </section>

        <section>
          <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-1.5">Taken from</p>
          <div className="grid grid-cols-2 gap-2">
            {(['display', 'back'] as const).map((z) => (
              <button key={z} type="button" onClick={() => setZone(z)}
                className={cn('h-12 rounded-xl border-2 font-semibold', zone === z ? 'border-[#008060] bg-green-50 text-[#008060]' : 'border-gray-200 bg-white text-gray-700')}>
                {z === 'display' ? 'Display (hanger)' : 'Back'}
              </button>
            ))}
          </div>
        </section>

        <section>
          <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-1.5">Reason</p>
          <div className="grid grid-cols-3 gap-2">
            {WRITEOFF_REASONS.map((r) => (
              <button key={r.key} type="button" onClick={() => setReason(r.key)}
                className={cn('min-h-12 px-2 rounded-xl border-2 text-sm font-semibold leading-tight', reason === r.key ? 'border-[#008060] bg-green-50 text-[#008060]' : 'border-gray-200 bg-white text-gray-700')}>
                {r.label}
              </button>
            ))}
          </div>
          <textarea value={note} onChange={(e) => setNote(e.target.value.slice(0, 500))} rows={2}
            placeholder={reason === 'other' ? 'What happened? (required)' : 'Note (optional)'}
            className="mt-2 w-full rounded-xl border border-gray-200 bg-white px-3 py-2 text-[16px] focus:outline-none focus:ring-2 focus:ring-[#008060]" />
        </section>

        <PhotoCapture label="Photo of the damaged sock" value={photo} onChange={setPhoto} />
      </div>

      <div className="fixed bottom-0 inset-x-0 z-40 p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] bg-white border-t border-gray-200">
        <button onClick={send} disabled={busy || Boolean(missing)}
          className="w-full h-14 rounded-xl bg-rose-600 active:bg-rose-700 text-white font-semibold text-base disabled:opacity-40">
          {busy ? 'Saving…' : missing ?? `Write off ${qty} pair${qty === 1 ? '' : 's'}`}
        </button>
      </div>

      {picking && (
        <SkuPicker title="Pick the damaged sock" items={socks}
          onPick={(i) => { setItem(i); setPicking(false) }} onClose={() => setPicking(false)} />
      )}
    </FullScreen>
  )
}
