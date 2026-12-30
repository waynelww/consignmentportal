'use client'

// Restock count: the PT on shift counts a delivery straight into BACK stock.
// 1 Where from (past event / Office / Other), 2 Count (scan or tap, type the pairs),
// 3 Check and confirm, then the success screen with the WhatsApp message.
// Blind like the rest of the till: the screen never shows a stock or expected figure,
// only what the PT typed. Online only (no queue): a failed save keeps everything typed.
// "From Office / an event" is a label: Office and event stock are never touched.
import { useKiosk } from './kiosk'
import { useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { ScanLine, Trash2, Plus } from 'lucide-react'
import { cn } from '@/lib/utils'
import type { PtZone } from '@/lib/cm/client-types'
import { cmCall } from '@/lib/cm/client-api'
import { newId } from '@/lib/cm/sync'
import { cmBusinessDay } from '@/lib/cm/day'
import { whatsappUrl } from '@/lib/cm/share'
import {
  INCOMING_SOURCES, notSoldAt, buildRestockMessage, sourceLabel, incomingProblem, lineName, mergeLines, resolveIncomingScan,
  totalPairs, type IncomingPick, type IncomingSource,
} from '@/lib/cm/incoming'
import { PhotoCapture } from '@/components/photos/PhotoCapture'
import BarcodeScanner, { primeScannerAudio } from '@/components/scanner/BarcodeScanner'
import { SkuPicker } from './SkuPicker'
import { Banner, FullScreen, TilePhoto, splitName } from './ui'

interface EventOption { id: string; name: string; start_date: string }
interface Line { product_id: string; sku: string; name: string; image_url: string | null; qty: number | null }
type Step = 'source' | 'count' | 'confirm' | 'done'

export function Restock({ zones, shiftId, staffId, staffName, test, online, onBack }: {
  zones: PtZone[]
  shiftId: string
  staffId: string
  staffName: string
  test: boolean
  online: boolean
  onBack: () => void
}) {
  const kiosk = useKiosk()
  // This kiosk's list only: anything else is "not sold at <kiosk>".
  const listed = useMemo<IncomingPick[]>(() => zones.filter((z) => z.active).map((z) => ({
    product_id: z.product_id, sku: z.sku, name: z.name, barcode: z.barcode, image_url: z.image_url, category: z.category,
  })), [zones])

  const [step, setStep] = useState<Step>('source')
  // One id per delivery: a double tap or a retry after a lost answer never adds twice.
  const [clientId] = useState(newId)
  const [source, setSource] = useState<IncomingSource | null>(null)
  // With source 'event': undefined = not chosen yet, null = "Not sure", else the event id.
  const [eventId, setEventId] = useState<string | null | undefined>(undefined)
  const [note, setNote] = useState('')
  const [events, setEvents] = useState<EventOption[] | null>(null)
  const [eventsError, setEventsError] = useState<string | null>(null)
  const [lines, setLines] = useState<Line[]>([])
  const [photo, setPhoto] = useState<string | null>(null)
  const [picking, setPicking] = useState(false)
  const [scanning, setScanning] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState<{ total: number; businessDay: string } | null>(null)
  const lastAdded = useRef<string | null>(null)

  useEffect(() => {
    let alive = true
    void cmCall<{ events: EventOption[] }>('/api/cm/incoming/events').then((r) => {
      if (!alive) return
      if (r.ok) setEvents(r.data.events)
      else setEventsError(r.error)
    })
    return () => { alive = false }
  }, [])

  const eventName = source === 'event' && eventId ? events?.find((e) => e.id === eventId)?.name ?? null : null
  const sent = lines.map((l) => ({ ...l, qty: l.qty ?? 0 }))
  const merged = mergeLines(sent)
  const total = totalPairs(merged)
  const problem = incomingProblem({ source, note, lines: sent })
  const sourceProblem = !source ? 'Pick where the socks came from'
    : source === 'event' && eventId === undefined ? 'Pick the event, or Not sure'
    : source === 'other' && !note.trim() ? 'Write a short note for Other' : null

  function addLine(item: IncomingPick, bump: boolean) {
    lastAdded.current = item.product_id
    setLines((prev) => {
      const at = prev.findIndex((l) => l.product_id === item.product_id)
      if (at >= 0) {
        if (!bump) return prev
        return prev.map((l, i) => (i === at ? { ...l, qty: (l.qty ?? 0) + 1 } : l))
      }
      return [...prev, { product_id: item.product_id, sku: item.sku, name: item.name, image_url: item.image_url, qty: bump ? 1 : null }]
    })
  }

  function leave() {
    if (step !== 'done' && lines.length > 0 && !confirm('Leave the restock count? What you typed is lost.')) return
    onBack()
  }

  async function save() {
    if (busy || problem || sourceProblem || !source) return
    setBusy(true)
    setError(null)
    const r = await cmCall<{ incoming_id: string; total_pairs: number; business_day: string | null }>('/api/cm/incoming', {
      method: 'POST',
      timeoutMs: 30000,
      body: {
        client_id: clientId, shift_id: shiftId, staff_id: staffId, source,
        event_id: source === 'event' ? eventId ?? null : null,
        note: note.trim() || null,
        photo,
        items: merged.map((l) => ({ product_id: l.product_id, qty: l.qty })),
      },
    })
    setBusy(false)
    if (!r.ok) {
      setError(r.network
        ? 'Not saved: no connection. Nothing was added. Check the internet and tap Confirm again.'
        : `Not saved: ${r.error}`)
      return
    }
    setDone({ total: r.data.total_pairs, businessDay: r.data.business_day ?? cmBusinessDay() })
    setStep('done')
  }

  // ── Step 4: saved ──────────────────────────────────────────────────────
  if (step === 'done' && done && source) {
    const text = buildRestockMessage({
      businessDay: done.businessDay, source, eventName, note: note.trim() || null, lines: merged, ptName: staffName, kioskName: kiosk.name, test,
    })
    return (
      <FullScreen title="Restock count" onBack={onBack}>
        <div className="p-3 space-y-4 pb-10">
          <div className="rounded-2xl bg-emerald-50 border-2 border-emerald-300 p-5 text-center">
            <p className="text-sm font-semibold text-emerald-700">Saved</p>
            <p className="text-2xl font-bold text-gray-900 mt-1">Added to back stock: {done.total} pair{done.total === 1 ? '' : 's'}</p>
          </div>
          <section className="bg-white rounded-xl border border-gray-200 p-3">
            <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-2">Message</p>
            <pre className="whitespace-pre-wrap text-sm text-gray-900 font-sans">{text}</pre>
          </section>
          <div className="grid grid-cols-2 gap-2">
            <button type="button"
              onClick={() => {
                navigator.clipboard.writeText(text)
                  .then(() => toast.success('Restock message copied'))
                  .catch(() => toast.error('Could not copy. Select the text and copy it.'))
              }}
              className="h-12 rounded-xl bg-gray-900 active:bg-black text-white font-semibold text-sm">
              Copy
            </button>
            <a href={whatsappUrl(text)} target="_blank" rel="noopener noreferrer"
              className="flex items-center justify-center h-12 rounded-xl bg-[#25D366] active:bg-[#1ebe5a] text-white font-semibold text-sm">
              Send on WhatsApp
            </a>
          </div>
          <button onClick={onBack} className="w-full h-12 rounded-xl border-2 border-gray-200 bg-white font-semibold text-gray-800">Done</button>
        </div>
      </FullScreen>
    )
  }

  // ── Step 3: check and confirm ──────────────────────────────────────────
  if (step === 'confirm') {
    return (
      <FullScreen title="Check and confirm" onBack={() => { setError(null); setStep('count') }}>
        <div className="p-3 space-y-4 pb-40">
          {!online && <Banner tone="warn">Offline. Confirm needs a connection. What you typed stays here.</Banner>}
          {error && <Banner tone="bad">{error}</Banner>}
          <section className="bg-white rounded-xl border border-gray-200 p-3 text-sm">
            <p><span className="font-semibold">From:</span> {source ? sourceLabel(source, eventName, note) : '—'}</p>
            <p className="text-xs text-gray-500 mt-0.5">Goes to back stock (not the display).</p>
          </section>
          <section className="bg-white rounded-xl border border-gray-200 divide-y divide-gray-100">
            {merged.map((l) => (
              <div key={l.product_id} className="flex items-center justify-between gap-3 px-3 py-2.5">
                <span className="min-w-0">
                  <span className="block text-sm font-semibold text-gray-900">{lineName(l.name)}</span>
                  <span className="block text-[11px] text-gray-400 font-mono">{l.sku}</span>
                </span>
                <span className="text-base font-bold tabular-nums shrink-0">{l.qty} pair{l.qty === 1 ? '' : 's'}</span>
              </div>
            ))}
            <div className="flex items-center justify-between px-3 py-3 bg-gray-50 rounded-b-xl">
              <span className="text-sm font-semibold text-gray-700">{merged.length} SKU{merged.length === 1 ? '' : 's'} · Total</span>
              <span className="text-lg font-bold tabular-nums">{total} pair{total === 1 ? '' : 's'}</span>
            </div>
          </section>
          {photo && (
            <section className="bg-white rounded-xl border border-gray-200 p-2">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={photo} alt="Box" className="w-full max-h-48 object-contain" />
            </section>
          )}
        </div>
        <div className="fixed bottom-0 inset-x-0 z-40 p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] bg-white border-t border-gray-200 grid grid-cols-3 gap-2">
          <button onClick={() => { setError(null); setStep('count') }} disabled={busy}
            className="h-14 rounded-xl border-2 border-gray-200 bg-white font-semibold text-gray-800 disabled:opacity-40">Edit</button>
          <button onClick={save} disabled={busy || Boolean(problem || sourceProblem)}
            className="col-span-2 h-14 rounded-xl bg-[#008060] active:bg-[#006e52] text-white font-semibold text-base disabled:opacity-40">
            {busy ? 'Saving…' : `Confirm ${total} pair${total === 1 ? '' : 's'}`}
          </button>
        </div>
      </FullScreen>
    )
  }

  // ── Step 2: count ──────────────────────────────────────────────────────
  if (step === 'count') {
    const countProblem = lines.length === 0 ? 'Add the socks that arrived'
      : lines.some((l) => !l.qty || l.qty <= 0) ? 'Type how many pairs for every sock' : null
    return (
      <FullScreen title="Count the socks" onBack={() => setStep('source')}>
        <div className="p-3 space-y-4 pb-40">
          <Banner tone="info">Scan a tag or tap Add sock, then type how many pairs of each arrived. Everything goes to back stock.</Banner>
          <div className="grid grid-cols-2 gap-2">
            <button type="button" onClick={() => { primeScannerAudio(); setScanning(true) }}
              className="h-14 rounded-xl bg-gray-900 active:bg-black text-white font-semibold flex items-center justify-center gap-2">
              <ScanLine className="w-5 h-5" /> Scan
            </button>
            <button type="button" onClick={() => setPicking(true)}
              className="h-14 rounded-xl border-2 border-gray-200 bg-white font-semibold text-gray-800 flex items-center justify-center gap-2">
              <Plus className="w-5 h-5" /> Add sock
            </button>
          </div>

          {lines.length === 0 ? (
            <p className="text-center text-sm text-gray-400 py-8">No socks added yet</p>
          ) : (
            <section className="space-y-2">
              {lines.map((l) => (
                <div key={l.product_id} className="flex items-center gap-3 rounded-xl bg-white border border-gray-200 p-2.5">
                  <TilePhoto url={l.image_url} className="w-12 h-12 rounded-lg shrink-0" />
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-semibold text-gray-900 leading-tight">{lineName(l.name)}</span>
                    <span className="block text-[11px] text-gray-400 font-mono">{l.sku}</span>
                  </span>
                  <input
                    aria-label={`Pairs of ${splitName(l.name).title}`}
                    inputMode="numeric" pattern="[0-9]*" placeholder="Pairs"
                    autoFocus={lastAdded.current === l.product_id && l.qty === null}
                    value={l.qty ?? ''}
                    onChange={(e) => {
                      const digits = e.target.value.replace(/\D/g, '').slice(0, 5)
                      const qty = digits === '' ? null : Number(digits)
                      setLines((prev) => prev.map((x) => (x.product_id === l.product_id ? { ...x, qty } : x)))
                    }}
                    className={cn('w-20 h-12 rounded-lg border-2 text-center text-lg font-bold tabular-nums focus:outline-none focus:border-[#008060]',
                      l.qty ? 'border-gray-200' : 'border-amber-300 bg-amber-50')} />
                  <button type="button" aria-label="Remove" onClick={() => setLines((prev) => prev.filter((x) => x.product_id !== l.product_id))}
                    className="w-10 h-12 flex items-center justify-center text-gray-400 active:text-red-600">
                    <Trash2 className="w-5 h-5" />
                  </button>
                </div>
              ))}
              <p className="text-right text-sm text-gray-600 pr-1">Total typed: <span className="font-bold tabular-nums">{totalPairs(sent)}</span> pairs</p>
            </section>
          )}

          <PhotoCapture label="Add photo of the box (optional)" optional value={photo} onChange={setPhoto} />
        </div>

        <div className="fixed bottom-0 inset-x-0 z-40 p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] bg-white border-t border-gray-200">
          <button onClick={() => setStep('confirm')} disabled={Boolean(countProblem)}
            className="w-full h-14 rounded-xl bg-[#008060] active:bg-[#006e52] text-white font-semibold text-base disabled:opacity-40">
            {countProblem ?? 'Check and confirm'}
          </button>
        </div>

        <BarcodeScanner
          open={scanning}
          mode="continuous"
          title="Scan to count"
          hint="Point at the barcode on the tag. Each scan adds one pair."
          onClose={() => setScanning(false)}
          onDetect={(code) => {
            const r = resolveIncomingScan(listed, code)
            if (r.state === 'not_listed') return { tone: 'error', title: notSoldAt(kiosk.name), detail: r.code, imageUrl: null }
            addLine(r.item, true)
            return { tone: 'ok', title: lineName(r.item.name), detail: '+1 pair', imageUrl: r.item.image_url }
          }}
        />
        {picking && (
          <SkuPicker title="Add a sock" items={listed} exclude={new Set(lines.map((l) => l.product_id))}
            onPick={(i) => { const it = listed.find((x) => x.product_id === i.product_id); if (it) addLine(it, false); setPicking(false) }}
            onClose={() => setPicking(false)} />
        )}
      </FullScreen>
    )
  }

  // ── Step 1: where from ─────────────────────────────────────────────────
  return (
    <FullScreen title="Restock count" onBack={leave}>
      <div className="p-3 space-y-4 pb-40">
        <Banner tone="info">Count the socks that just arrived. They go to back stock.</Banner>
        {!online && <Banner tone="warn">Offline. You can count now, but Confirm needs a connection.</Banner>}

        <section>
          <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-1.5">Where did the socks come from?</p>
          <div className="grid grid-cols-3 gap-2">
            {INCOMING_SOURCES.map((s) => (
              <button key={s.key} type="button" onClick={() => { setSource(s.key); if (s.key !== 'event') setEventId(undefined) }}
                className={cn('h-14 px-2 rounded-xl border-2 text-sm font-semibold', source === s.key ? 'border-[#008060] bg-green-50 text-[#008060]' : 'border-gray-200 bg-white text-gray-700')}>
                {s.label}
              </button>
            ))}
          </div>
        </section>

        {source === 'event' && (
          <section>
            <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-1.5">Which event?</p>
            {eventsError && <Banner tone="warn">{eventsError} You can pick &quot;Not sure&quot;.</Banner>}
            {!events && !eventsError && <p className="text-sm text-gray-400">Loading events…</p>}
            <div className="space-y-2">
              {(events ?? []).map((e) => (
                <button key={e.id} type="button" onClick={() => setEventId(e.id)}
                  className={cn('w-full min-h-12 px-3 py-2 rounded-xl border-2 text-left', eventId === e.id ? 'border-[#008060] bg-green-50' : 'border-gray-200 bg-white')}>
                  <span className="block text-sm font-semibold text-gray-900">{e.name}</span>
                  <span className="block text-[11px] text-gray-500">{fmtDate(e.start_date)}</span>
                </button>
              ))}
              <button type="button" onClick={() => setEventId(null)}
                className={cn('w-full h-12 px-3 rounded-xl border-2 text-left text-sm font-semibold', eventId === null ? 'border-[#008060] bg-green-50 text-[#008060]' : 'border-gray-200 bg-white text-gray-700')}>
                Not sure
              </button>
            </div>
          </section>
        )}

        {source === 'other' && (
          <section>
            <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-1.5">Short note <span className="text-red-600">*</span></p>
            <input value={note} onChange={(e) => setNote(e.target.value.slice(0, 200))} placeholder="Where did they come from?"
              className="w-full h-12 rounded-xl border border-gray-200 bg-white px-3 text-[16px] focus:outline-none focus:ring-2 focus:ring-[#008060]" />
          </section>
        )}
      </div>

      <div className="fixed bottom-0 inset-x-0 z-40 p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] bg-white border-t border-gray-200">
        <button onClick={() => setStep('count')} disabled={Boolean(sourceProblem)}
          className="w-full h-14 rounded-xl bg-[#008060] active:bg-[#006e52] text-white font-semibold text-base disabled:opacity-40">
          {sourceProblem ?? 'Next: count the socks'}
        </button>
      </div>
    </FullScreen>
  )
}

function fmtDate(ymd: string): string {
  const d = new Date(`${ymd}T00:00:00`)
  return Number.isNaN(d.getTime()) ? ymd : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
}
