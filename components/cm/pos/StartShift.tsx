'use client'

// Start shift. Needs a connection (the server must see the handover and the PINs).
//  - First shift of the day: the opening float (prefilled with the default).
//  - Otherwise: the incoming PT agrees with the previous handover count, or flags SKUs.
//    Each flagged SKU is counted by the incoming PT, then by a SECOND PT who signs in
//    with their PIN. The server refuses a mismatch and both PTs count again.
import { useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { cn } from '@/lib/utils'
import { newId } from '@/lib/cm/sync'
import type { CmState, CmStaff, CmZone } from '@/lib/cm/client-types'
import { Banner, FullScreen, PinKeypad, TilePhoto, categoryLabel, parseCount, parseMoney, rm, splitName } from './ui'

export function StartShift({ state, zones, staffList, meId, online, onBack, onStart }: {
  state: CmState
  zones: CmZone[]
  staffList: CmStaff[]
  meId: string
  online: boolean
  onBack: () => void
  onStart: (body: {
    client_id: string; opening_float?: number; flags: string[]; second_staff_id: string | null; second_pin: string | null
    recounts: { product_id: string; count_a: number; count_b: number }[]
  }) => Promise<{ ok: true } | { ok: false; message: string }>
}) {
  const clientId = useRef(newId())
  const handover = state.handover?.display ?? []
  const zoneById = useMemo(() => new Map(zones.map((z) => [z.product_id, z])), [zones])
  const [floatText, setFloatText] = useState(String(state.default_float))
  const [agree, setAgree] = useState(false)
  const [flags, setFlags] = useState<Record<string, boolean>>({})
  const [countA, setCountA] = useState<Record<string, string>>({})
  const [second, setSecond] = useState<CmStaff | null>(null)
  const [secondPin, setSecondPin] = useState<string | null>(null)
  const [pinFor, setPinFor] = useState<CmStaff | null>(null)
  const [countB, setCountB] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const flagged = useMemo(() => handover.filter((r) => flags[r.product_id]), [handover, flags])
  const flaggedCount = flagged.length
  const floatValue = parseMoney(floatText)
  const otherStaff = staffList.filter((s) => s.id !== meId)

  const valid = state.first_of_day
    ? floatValue !== null && online
    : online && (agree || flaggedCount > 0) && flagged.every((r) => parseCount(countA[r.product_id] ?? '') !== null)
      && (flaggedCount === 0 || (second !== null && secondPin !== null && flagged.every((r) => parseCount(countB[r.product_id] ?? '') !== null)))

  async function submit() {
    if (busy || !valid) return
    setBusy(true)
    setError(null)
    const body = state.first_of_day
      ? { client_id: clientId.current, opening_float: floatValue ?? 0, flags: [], second_staff_id: null, second_pin: null, recounts: [] }
      : {
          client_id: clientId.current,
          flags: flagged.map((r) => r.product_id),
          second_staff_id: flaggedCount ? second?.id ?? null : null,
          second_pin: flaggedCount ? secondPin : null,
          recounts: flagged.map((r) => ({
            product_id: r.product_id,
            count_a: parseCount(countA[r.product_id] ?? '') ?? 0,
            count_b: parseCount(countB[r.product_id] ?? '') ?? 0,
          })),
        }
    const out = await onStart(body)
    setBusy(false)
    if (out.ok) {
      toast.success('Shift started')
      onBack()
      return
    }
    setError(out.message)
    if (/match/i.test(out.message)) {
      setCountA({})
      setCountB({})
    }
    if (/pin/i.test(out.message)) setSecondPin(null)
  }

  if (pinFor) {
    return (
      <div className="fixed inset-0 z-[60] bg-white overflow-y-auto">
        <PinKeypad
          name={pinFor.name}
          subtitle="Second PT: enter your PIN to recount"
          onBack={() => setPinFor(null)}
          onComplete={async (pin) => {
            setSecond(pinFor)
            setSecondPin(pin)
            setPinFor(null)
            return null
          }}
        />
      </div>
    )
  }

  return (
    <FullScreen title={state.first_of_day ? 'Opening shift' : 'Start shift'} onBack={onBack}>
      <div className="p-3 space-y-3 pb-40">
        {!online && <Banner tone="warn">Starting a shift needs a connection. Get online, then try again.</Banner>}
        {error && <Banner tone="bad">{error}</Banner>}

        {state.first_of_day ? (
          <section className="rounded-xl bg-white border border-gray-200 p-4 space-y-3">
            <p className="text-sm text-gray-700">First shift of the day. Count the opening cash float.</p>
            <label className="block">
              <span className="text-xs font-medium text-gray-500">Opening float (RM)</span>
              <input inputMode="decimal" value={floatText} onChange={(e) => setFloatText(e.target.value.replace(/[^\d.]/g, ''))}
                className="mt-1 w-full h-14 rounded-lg border border-gray-300 px-3 text-2xl font-semibold text-[16px] tabular-nums focus:outline-none focus:ring-2 focus:ring-[#008060]" />
            </label>
          </section>
        ) : (
          <>
            <p className="text-sm text-gray-600 px-1">
              Previous count from {state.handover ? 'the last handover' : 'the last shift (none found)'}. Tap <b>Flag</b> on any SKU that does not match the shelf.
            </p>

            {handover.length === 0 && <Banner tone="warn">No previous handover count was found. Ask an admin.</Banner>}

            <section className="rounded-xl bg-white border border-gray-200 divide-y divide-gray-100 overflow-hidden">
              {handover.map((r) => {
                const isFlag = Boolean(flags[r.product_id])
                const n = splitName(r.name)
                return (
                  <div key={r.product_id} className={cn('flex items-center gap-3 px-3 py-2.5', isFlag && 'bg-red-50')}>
                    <TilePhoto url={zoneById.get(r.product_id)?.image_url ?? null} className="w-12 h-12 rounded-lg shrink-0" />
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-semibold text-gray-900 truncate">{n.title}</p>
                      <p className="text-xs text-gray-400 font-mono truncate">{r.sku} · {categoryLabel(zoneById.get(r.product_id)?.category ?? '')}</p>
                    </div>
                    <span className="text-lg font-bold tabular-nums w-10 text-center">{r.counted}</span>
                    <button type="button" onClick={() => setFlags((f) => ({ ...f, [r.product_id]: !f[r.product_id] }))}
                      className={cn('h-11 px-3 rounded-lg text-sm font-semibold', isFlag ? 'bg-red-600 text-white' : 'bg-gray-100 text-gray-700 active:bg-gray-200')}>
                      {isFlag ? 'Flagged' : 'Flag'}
                    </button>
                  </div>
                )
              })}
            </section>

            {flaggedCount === 0 && (
              <label className="flex items-center gap-3 rounded-xl bg-white border border-gray-200 p-4">
                <input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} className="w-6 h-6 accent-[#008060]" />
                <span className="text-base font-semibold text-gray-900">I agree this matches the shelf</span>
              </label>
            )}

            {flaggedCount > 0 && (
              <section className="rounded-xl bg-white border border-gray-200 p-4 space-y-3">
                <h3 className="text-sm font-bold text-gray-900">1. Your count of the flagged SKUs</h3>
                {flagged.map((r) => (
                  <label key={r.product_id} className="flex items-center gap-3">
                    <span className="flex-1 min-w-0 text-sm font-semibold truncate">{r.sku}</span>
                    <input inputMode="numeric" value={countA[r.product_id] ?? ''} placeholder="—"
                      onChange={(e) => setCountA((c) => ({ ...c, [r.product_id]: e.target.value.replace(/\D/g, '').slice(0, 5) }))}
                      className="w-24 h-12 rounded-lg border border-gray-300 text-center text-xl font-bold tabular-nums focus:outline-none focus:ring-2 focus:ring-[#008060]" />
                  </label>
                ))}

                <h3 className="text-sm font-bold text-gray-900 pt-2">2. Second PT recounts the same SKUs</h3>
                {!second || !secondPin ? (
                  <div className="grid grid-cols-2 gap-2">
                    {otherStaff.length === 0 && <p className="col-span-2 text-sm text-gray-500">No other part-timer is available to recount.</p>}
                    {otherStaff.map((s) => (
                      <button key={s.id} onClick={() => setPinFor(s)} className="h-14 rounded-xl border border-gray-200 bg-gray-50 text-sm font-semibold active:bg-gray-100">
                        {s.name}
                      </button>
                    ))}
                  </div>
                ) : (
                  <div className="flex items-center justify-between rounded-lg bg-emerald-50 px-3 py-2 text-sm">
                    <span>{second.name} · PIN entered</span>
                    <button onClick={() => { setSecond(null); setSecondPin(null); setCountB({}) }} className="text-gray-500 underline">Change</button>
                  </div>
                )}
                {second && secondPin && flagged.map((r) => (
                  <label key={`b-${r.product_id}`} className="flex items-center gap-3">
                    <span className="flex-1 min-w-0 text-sm font-semibold truncate">{r.sku}</span>
                    <input inputMode="numeric" value={countB[r.product_id] ?? ''} placeholder="—"
                      onChange={(e) => setCountB((c) => ({ ...c, [r.product_id]: e.target.value.replace(/\D/g, '').slice(0, 5) }))}
                      className="w-24 h-12 rounded-lg border border-gray-300 text-center text-xl font-bold tabular-nums focus:outline-none focus:ring-2 focus:ring-[#008060]" />
                  </label>
                ))}
              </section>
            )}
          </>
        )}
      </div>

      <div className="fixed bottom-0 inset-x-0 z-40 p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] bg-white border-t border-gray-200">
        <button onClick={submit} disabled={!valid || busy}
          className="w-full h-14 rounded-xl bg-[#008060] active:bg-[#006e52] text-white font-semibold text-base disabled:opacity-40">
          {busy ? 'Starting…' : state.first_of_day ? `Start shift · float ${floatValue !== null ? rm(floatValue) : '—'}` : 'Start shift'}
        </button>
      </div>
    </FullScreen>
  )
}

