'use client'

// End shift = the handover. A BLIND count: the PT never sees the expected figure.
// DISPLAY defaults to par (the PT taps ✓ to accept it, or types the real number).
// BACK is only counted when this is the last shift of the day, and starts blank.
// The variance is shown only after the server has accepted the submission.
import { useMemo, useState } from 'react'
import { Check } from 'lucide-react'
import { cn } from '@/lib/utils'
import type { CmZone, EndResponse, CmHandoverRow } from '@/lib/cm/client-types'
import type { Outcome } from './useCmSession'
import { Banner, FullScreen, TilePhoto, categoryBar, categoryLabel, categorySortKey, parseCount, parseMoney, rm, splitName } from './ui'

interface Entry { v: string; ok: boolean }

export function EndShift({ zones, qrToday, online, onBack, onSubmit, onResult, onQueued }: {
  zones: CmZone[]
  qrToday: number
  online: boolean
  onBack: () => void
  onSubmit: (args: {
    display: { product_id: string; counted: number }[]
    back: { product_id: string; counted: number }[] | null
    closing: boolean; cashCounted: number; cardTotal: number; rows: CmHandoverRow[]
  }) => Promise<Outcome>
  onResult: (res: EndResponse) => void
  onQueued: () => void
}) {
  const [display, setDisplay] = useState<Record<string, Entry>>({})
  const [back, setBack] = useState<Record<string, Entry>>({})
  const [closing, setClosing] = useState(false)
  const [cashText, setCashText] = useState('')
  const [cardText, setCardText] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const groups = useMemo(() => {
    const m = new Map<string, CmZone[]>()
    for (const z of zones) m.set(z.category, [...(m.get(z.category) ?? []), z])
    return [...m.entries()]
      .sort(([a], [b]) => categorySortKey(a).localeCompare(categorySortKey(b)))
      .map(([cat, list]) => [cat, [...list].sort((a, b) => a.sku.localeCompare(b.sku))] as const)
  }, [zones])

  const dispEntry = (z: CmZone): Entry => display[z.product_id] ?? { v: String(z.par), ok: false }
  const backEntry = (z: CmZone): Entry => back[z.product_id] ?? { v: '', ok: false }
  const dispDone = zones.filter((z) => dispEntry(z).ok).length
  const backDone = zones.filter((z) => backEntry(z).ok).length
  const cash = parseMoney(cashText)
  const card = parseMoney(cardText)
  const countsDone = dispDone === zones.length && (!closing || backDone === zones.length)
  const ready = countsDone && cash !== null && card !== null && zones.length > 0

  function setEntry(kind: 'display' | 'back', z: CmZone, next: Entry) {
    const set = kind === 'display' ? setDisplay : setBack
    set((m) => ({ ...m, [z.product_id]: next }))
  }

  async function submit() {
    if (busy || !ready || cash === null || card === null) return
    setBusy(true)
    setError(null)
    const rows: CmHandoverRow[] = zones.map((z) => ({
      product_id: z.product_id, sku: z.sku, name: z.name, counted: parseCount(dispEntry(z).v) ?? 0,
    }))
    const out = await onSubmit({
      display: zones.map((z) => ({ product_id: z.product_id, counted: parseCount(dispEntry(z).v) ?? 0 })),
      back: closing ? zones.map((z) => ({ product_id: z.product_id, counted: parseCount(backEntry(z).v) ?? 0 })) : null,
      closing,
      cashCounted: cash,
      cardTotal: card,
      rows,
    })
    setBusy(false)
    if (out.state === 'refused') { setError(out.message); return }
    if (out.state === 'done') { onResult(out.data as unknown as EndResponse); return }
    onQueued()
  }

  return (
    <FullScreen title="End shift" onBack={onBack}>
      <div className="sticky top-14 z-10 bg-gray-100 px-3 py-2 border-b border-gray-200 text-sm flex items-center justify-between">
        <span className="text-gray-700">Count DISPLAY: <b className="tabular-nums">{dispDone}</b> / {zones.length}</span>
        {closing && <span className="text-gray-700">Count BACK: <b className="tabular-nums">{backDone}</b> / {zones.length}</span>}
      </div>

      <div className="p-3 space-y-3 pb-52">
        {!online && <Banner tone="info">Offline. The count is saved on this phone and sent when you are online. The variance shows after it syncs.</Banner>}
        {error && <Banner tone="bad">{error}</Banner>}
        {zones.length === 0 && <Banner tone="warn">No SKUs on the Central Market list. Ask an admin.</Banner>}

        <p className="text-xs text-gray-500 px-1">Count what is actually on the shelf. Tap ✓ to accept the number shown, or type the real count.</p>

        <h3 className="text-sm font-bold text-gray-900 px-1 pt-1">Display</h3>
        {groups.map(([cat, list]) => (
          <CountGroup key={`d-${cat}`} title={categoryLabel(cat)}>
            {list.map((z) => (
              <CountRow key={z.product_id} z={z} cat={cat} entry={dispEntry(z)}
                onChange={(next) => setEntry('display', z, next)} />
            ))}
          </CountGroup>
        ))}

        <label className="flex items-center gap-3 rounded-xl bg-white border border-gray-200 p-4 mt-4">
          <input type="checkbox" checked={closing} onChange={(e) => setClosing(e.target.checked)} className="w-6 h-6 accent-[#008060]" />
          <span>
            <span className="block text-base font-semibold text-gray-900">This is the last shift of the day</span>
            <span className="block text-xs text-gray-500">Also count BACK (the stock in the back room).</span>
          </span>
        </label>

        {closing && (
          <>
            <h3 className="text-sm font-bold text-gray-900 px-1 pt-2">BACK</h3>
            {groups.map(([cat, list]) => (
              <CountGroup key={`b-${cat}`} title={categoryLabel(cat)}>
                {list.map((z) => (
                  <CountRow key={z.product_id} z={z} cat={cat} entry={backEntry(z)} blankStart
                    onChange={(next) => setEntry('back', z, next)} />
                ))}
              </CountGroup>
            ))}
          </>
        )}

        <section className="rounded-xl bg-white border border-gray-200 p-4 space-y-4 mt-4">
          <h3 className="text-sm font-bold text-gray-900">Cash and card</h3>
          <label className="block">
            <span className="text-xs font-medium text-gray-500">Cash counted in the drawer (RM)</span>
            <input inputMode="decimal" value={cashText} onChange={(e) => setCashText(e.target.value.replace(/[^\d.]/g, ''))} placeholder="0.00"
              className="mt-1 w-full h-14 rounded-lg border border-gray-300 px-3 text-2xl font-semibold text-[16px] tabular-nums focus:outline-none focus:ring-2 focus:ring-[#008060]" />
          </label>
          <label className="block">
            <span className="text-xs font-medium text-gray-500">Card terminal settlement total (RM)</span>
            <input inputMode="decimal" value={cardText} onChange={(e) => setCardText(e.target.value.replace(/[^\d.]/g, ''))} placeholder="0.00"
              className="mt-1 w-full h-14 rounded-lg border border-gray-300 px-3 text-2xl font-semibold text-[16px] tabular-nums focus:outline-none focus:ring-2 focus:ring-[#008060]" />
          </label>
          <div className="flex justify-between items-baseline bg-gray-50 rounded-lg px-3 py-3">
            <span className="text-sm text-gray-600">QR today (all shifts, read only)</span>
            <span className="text-lg font-bold tabular-nums">{rm(qrToday)}</span>
          </div>
        </section>
      </div>

      <div className="fixed bottom-0 inset-x-0 z-40 p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] bg-white border-t border-gray-200">
        <button onClick={submit} disabled={!ready || busy}
          className="w-full h-14 rounded-xl bg-[#008060] active:bg-[#006e52] text-white font-semibold text-base disabled:opacity-40">
          {busy ? 'Sending…' : !countsDone ? 'Count every SKU to finish' : cash === null || card === null ? 'Enter cash and card totals' : 'Submit and end shift'}
        </button>
      </div>
    </FullScreen>
  )
}

function CountGroup({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="rounded-xl bg-white border border-gray-200 overflow-hidden">
      <h4 className="px-3 py-2 text-xs font-bold uppercase tracking-wide text-gray-500 bg-gray-50 border-b border-gray-200">{title}</h4>
      <div className="divide-y divide-gray-100">{children}</div>
    </section>
  )
}

function CountRow({ z, cat, entry, onChange, blankStart }: {
  z: CmZone; cat: string; entry: Entry; onChange: (e: Entry) => void; blankStart?: boolean
}) {
  const n = splitName(z.name)
  const value = parseCount(entry.v)
  return (
    <div className={cn('flex items-center gap-3 px-3 py-2.5 border-l-4', categoryBar(cat).replace('bg-', 'border-'), entry.ok ? 'bg-green-50' : 'bg-white')}>
      <TilePhoto url={z.image_url} className="w-14 h-14 rounded-lg shrink-0" />
      <div className="flex-1 min-w-0">
        <p className="text-sm font-semibold text-gray-900 truncate">{n.title}</p>
        <p className="text-xs text-gray-400 font-mono truncate">{z.sku}</p>
      </div>
      <div className="flex items-center gap-1.5 shrink-0">
        <button type="button" onClick={() => onChange({ v: String(Math.max(0, (value ?? 0) - 1)), ok: true })}
          className="w-11 h-11 rounded-full border border-gray-300 bg-white text-xl font-semibold active:bg-gray-100" aria-label={`Less ${z.sku}`}>−</button>
        <input inputMode="numeric" value={entry.v} placeholder={blankStart ? '—' : '0'}
          onFocus={(e) => e.currentTarget.select()}
          onChange={(e) => onChange({ v: e.target.value.replace(/\D/g, '').slice(0, 5), ok: e.target.value !== '' })}
          aria-label={`Count ${z.sku}`}
          className="w-16 h-11 rounded-lg border border-gray-300 text-center text-xl font-bold tabular-nums focus:outline-none focus:ring-2 focus:ring-[#008060]" />
        <button type="button" onClick={() => onChange({ v: String((value ?? 0) + 1), ok: true })}
          className="w-11 h-11 rounded-full border border-gray-300 bg-white text-xl font-semibold active:bg-gray-100" aria-label={`More ${z.sku}`}>+</button>
        <button type="button" disabled={value === null}
          onClick={() => onChange({ v: entry.v, ok: true })}
          className={cn('w-12 h-11 rounded-lg flex items-center justify-center disabled:opacity-30',
            entry.ok ? 'bg-emerald-600 text-white' : 'bg-gray-100 text-gray-700 active:bg-gray-200')}
          aria-label={`Accept ${z.sku}`}>
          <Check className="w-6 h-6" strokeWidth={3} />
        </button>
      </div>
    </div>
  )
}
