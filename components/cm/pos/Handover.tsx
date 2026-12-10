'use client'

// Handover: one sitting that closes the open shift and opens the next one.
//   1. People: the outgoing PT (owner of the open shift) and the incoming PT sign in with
//      their PINs if they are not on the device yet.
//   2. Outgoing counts: DISPLAY per SKU (pre-filled with par, editable), cash, card total.
//      QR is shown for information only (the whole day's total).
//   3. Incoming agrees or flags each SKU against the count the outgoing just entered.
//   4. Each flagged SKU is recounted blind: incoming first, then outgoing, on separate steps.
//   5. Outgoing chooses: stay as helper, or log out. Then Confirm.
// The whole handover is one online request. It is never queued. On success the Result
// screen opens; a logged-out outgoing PT is signed out after it.
import { useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { cn } from '@/lib/utils'
import { newId } from '@/lib/cm/sync'
import type { CmStaff, CmState, EndResponse, PtZone } from '@/lib/cm/client-types'
import type { Outcome } from './useCmSession'
import { Banner, Centered, FullScreen, PinKeypad, QtyGroup, QtyRow, TilePhoto, categoryLabel, groupByCategory, parseCount, parseMoney, rm, splitName } from './ui'
import { CashCount } from './CashCount'
import { breakdownSen, emptyBreakdown, type CashBreakdown } from '@/lib/cm/cash-count'
import { fromSen } from '@/lib/cm/money'

export interface HandoverArgs {
  clientId: string
  incomingStaffId: string
  display: { product_id: string; counted: number }[]
  cashCounted: number
  cashBreakdown: CashBreakdown
  cardTotal: number
  flags: string[]
  recounts: { product_id: string; count_a: number; count_b: number }[]
  keepHelper: boolean
}

type Shift = NonNullable<CmState['open_shift']>
type Step = 'people' | 'count' | 'check' | 'recount_in' | 'recount_out' | 'confirm'
type Decision = 'agree' | 'flag'

const PREV: Record<Step, Step | null> = {
  people: null, count: 'people', check: 'count', recount_in: 'check', recount_out: 'recount_in', confirm: 'check',
}


export function Handover({ state, shift, zones, staffList, online, onBack, onSignIn, onSubmit, onLogout, onResult }: {
  state: CmState
  shift: Shift
  zones: PtZone[]
  staffList: CmStaff[]
  online: boolean
  onBack: () => void
  onSignIn: (staffId: string, pin: string) => Promise<string | null>
  onSubmit: (args: HandoverArgs) => Promise<Outcome>
  onLogout: (staffId: string) => Promise<string | null>
  onResult: (res: EndResponse) => void
}) {
  const clientId = useRef(newId())
  const [step, setStep] = useState<Step>('people')
  const [incomingId, setIncomingId] = useState<string | null>(null)
  const [pin, setPin] = useState<{ staff: CmStaff; role: 'outgoing' | 'incoming' } | null>(null)
  const [display, setDisplay] = useState<Record<string, string>>({})
  const [cash, setCash] = useState<CashBreakdown>(emptyBreakdown)
  const [cashTouched, setCashTouched] = useState(false)
  const [cardText, setCardText] = useState('')
  const [decisions, setDecisions] = useState<Record<string, Decision>>({})
  const [countA, setCountA] = useState<Record<string, string>>({})
  const [countB, setCountB] = useState<Record<string, string>>({})
  const [keepHelper, setKeepHelper] = useState<boolean | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const onDevice = (id: string) => state.device_pts.some((p) => p.id === id)
  const outgoingReady = onDevice(shift.staff_id)
  const incomingReady = incomingId !== null && onDevice(incomingId) && incomingId !== shift.staff_id
  const incoming = staffList.find((s) => s.id === incomingId) ?? null
  const candidates = useMemo(() => staffList.filter((s) => s.id !== shift.staff_id), [staffList, shift.staff_id])
  const groups = useMemo(() => groupByCategory(zones), [zones])

  const displayOf = (z: PtZone) => display[z.product_id] ?? String(z.par)
  const cashCounted = fromSen(breakdownSen(cash))
  const card = parseMoney(cardText)
  const countsReady = zones.length > 0 && zones.every((z) => parseCount(displayOf(z)) !== null)
    && cashTouched && card !== null

  const decided = zones.filter((z) => decisions[z.product_id]).length
  const agreed = zones.filter((z) => decisions[z.product_id] === 'agree').length
  const flagged = useMemo(() => zones.filter((z) => decisions[z.product_id] === 'flag'), [zones, decisions])
  const recountInDone = flagged.every((z) => parseCount(countA[z.product_id] ?? '') !== null)
  const recountOutDone = flagged.every((z) => parseCount(countB[z.product_id] ?? '') !== null)

  const flagGroups = useMemo(() => groupByCategory(flagged), [flagged])

  function goNext() {
    if (step === 'people') setStep('count')
    else if (step === 'count') setStep('check')
    else if (step === 'check') setStep(flagged.length ? 'recount_in' : 'confirm')
    else if (step === 'recount_in') setStep('recount_out')
    else if (step === 'recount_out') setStep('confirm')
  }

  async function confirm() {
    if (busy || keepHelper === null || !countsReady || card === null || !incomingReady || !online) return
    setBusy(true)
    setError(null)
    const out = await onSubmit({
      clientId: clientId.current,
      incomingStaffId: incomingId as string,
      display: zones.map((z) => ({ product_id: z.product_id, counted: parseCount(displayOf(z)) ?? 0 })),
      cashCounted,
      cashBreakdown: cash,
      cardTotal: card,
      flags: flagged.map((z) => z.product_id),
      recounts: flagged.map((z) => ({
        product_id: z.product_id,
        count_a: parseCount(countA[z.product_id] ?? '') ?? 0,
        count_b: parseCount(countB[z.product_id] ?? '') ?? 0,
      })),
      keepHelper,
    })
    if (out.state === 'done') {
      if (!keepHelper) {
        const err = await onLogout(shift.staff_id)
        if (err) toast.error(`Could not log ${shift.staff_name} out: ${err} Log out from Home when online.`)
      }
      onResult(out.data as unknown as EndResponse)
      return
    }
    setBusy(false)
    if (out.state === 'refused' && /match/i.test(out.message)) {
      // A mismatch: both PTs recount the flagged SKUs from blank.
      setCountA({})
      setCountB({})
      setStep('recount_in')
    }
    setError(out.state === 'refused' ? out.message : 'Handover needs a connection. Try again when online.')
  }

  if (pin) {
    return (
      <div className="fixed inset-0 z-[60] bg-white overflow-y-auto">
        <PinKeypad
          name={pin.staff.name}
          subtitle={pin.role === 'outgoing' ? `${pin.staff.name}: sign in as the outgoing PT` : `${pin.staff.name}: sign in as the incoming PT`}
          onBack={() => setPin(null)}
          onComplete={async (code) => {
            const err = await onSignIn(pin.staff.id, code)
            if (err) return err
            if (pin.role === 'incoming') setIncomingId(pin.staff.id)
            setPin(null)
            return null
          }}
        />
      </div>
    )
  }

  const outgoingName = shift.staff_name
  const incomingName = incoming?.name ?? 'Incoming PT'
  const back = () => {
    const prev = step === 'confirm' && flagged.length ? 'recount_out' : PREV[step]
    if (prev) setStep(prev)
    else onBack()
  }

  return (
    <FullScreen title={stepTitle(step)} onBack={back}>
      {step === 'people' && (
        <div className="p-3 space-y-3 pb-40">
          {!online && <Banner tone="warn">Handover needs a connection. Try again when online.</Banner>}

          <section className="rounded-xl bg-white border border-gray-200 p-4 space-y-2">
            <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide">Outgoing (owns the open shift)</p>
            <div className="flex items-center justify-between gap-2">
              <span className="text-base font-semibold text-gray-900">{outgoingName}</span>
              {outgoingReady ? (
                <span className="text-sm text-emerald-700 font-semibold">Signed in</span>
              ) : (
                <button onClick={() => setPin({ staff: { id: shift.staff_id, name: outgoingName }, role: 'outgoing' })}
                  className="h-11 px-4 rounded-lg bg-gray-900 text-white text-sm font-semibold">Sign in with PIN</button>
              )}
            </div>
          </section>

          <section className="rounded-xl bg-white border border-gray-200 p-4 space-y-2">
            <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide">Incoming (takes the next shift)</p>
            {candidates.length === 0 && <p className="text-sm text-gray-500">No other part-timer is set up.</p>}
            <div className="grid grid-cols-2 gap-2">
              {candidates.map((s) => {
                const isOn = onDevice(s.id)
                const selected = incomingId === s.id
                return (
                  <button key={s.id}
                    onClick={() => (isOn ? setIncomingId(s.id) : setPin({ staff: s, role: 'incoming' }))}
                    className={cn('min-h-14 rounded-xl border px-3 py-2 text-left',
                      selected ? 'border-[#008060] bg-green-50' : 'border-gray-200 bg-gray-50 active:bg-gray-100')}>
                    <span className="block text-sm font-semibold text-gray-900">{s.name}</span>
                    <span className="block text-xs text-gray-500">{selected ? 'Selected' : isOn ? 'Signed in' : 'Needs PIN'}</span>
                  </button>
                )
              })}
            </div>
          </section>

          <button onClick={goNext} disabled={!outgoingReady || !incomingReady}
            className="w-full h-14 rounded-xl bg-[#008060] text-white font-semibold text-base disabled:opacity-40">
            {!outgoingReady ? `Sign in ${outgoingName} first` : !incomingReady ? 'Choose the incoming PT' : 'Continue to the count'}
          </button>
        </div>
      )}

      {step === 'count' && (
        <div className="p-3 space-y-3 pb-40">
          {!online && <Banner tone="warn">Handover needs a connection. Try again when online.</Banner>}
          <Banner tone="info">{outgoingName} counts. DISPLAY starts at the par on each hanger; change it to the real count.</Banner>
          {zones.length === 0 && <Banner tone="warn">No SKUs on the Central Market list. Ask an admin.</Banner>}

          {groups.map(([cat, list]) => (
            <QtyGroup key={cat || 'none'} title={categoryLabel(cat)}>
              {list.map((z) => (
                <QtyRow key={z.product_id} item={z} value={displayOf(z)}
                  onChange={(v) => setDisplay((m) => ({ ...m, [z.product_id]: v }))} />
              ))}
            </QtyGroup>
          ))}

          <section className="rounded-xl bg-white border border-gray-200 p-4 space-y-4">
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
              <span className="text-lg font-bold tabular-nums">{rm(state.today.qr)}</span>
            </div>
          </section>
        </div>
      )}

      {step === 'check' && (
        <div className="p-3 space-y-3 pb-40">
          <Banner tone="info">{incomingName}: agree or flag each SKU against the count {outgoingName} just entered.</Banner>
          <div className="sticky top-14 z-10 bg-gray-100 py-2 text-sm flex gap-4 text-gray-700">
            <span>Agreed <b className="tabular-nums">{agreed}</b></span>
            <span>Flagged <b className="tabular-nums">{flagged.length}</b></span>
            <span>To decide <b className="tabular-nums">{zones.length - decided}</b></span>
          </div>

          {groups.map(([cat, list]) => (
            <QtyGroup key={cat || 'none'} title={categoryLabel(cat)}>
              {list.map((z) => {
                const d = decisions[z.product_id]
                const n = splitName(z.name)
                return (
                  <div key={z.product_id} className={cn('flex items-center gap-2 px-3 py-2.5', d === 'flag' && 'bg-red-50')}>
                    <TilePhoto url={z.image_url} className="w-12 h-12 rounded-lg shrink-0" />
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-semibold text-gray-900 truncate">{n.title}</p>
                      <p className="text-xs text-gray-400 font-mono truncate">{z.sku}</p>
                    </div>
                    <span className="text-lg font-bold tabular-nums w-10 text-center">{parseCount(displayOf(z)) ?? '—'}</span>
                    <button type="button" aria-pressed={d === 'agree'}
                      onClick={() => setDecisions((m) => ({ ...m, [z.product_id]: 'agree' }))}
                      className={cn('h-11 w-20 rounded-lg text-sm font-semibold', d === 'agree' ? 'bg-emerald-600 text-white' : 'bg-gray-100 text-gray-700 active:bg-gray-200')}>Agree</button>
                    <button type="button" aria-pressed={d === 'flag'}
                      onClick={() => setDecisions((m) => ({ ...m, [z.product_id]: 'flag' }))}
                      className={cn('h-11 w-20 rounded-lg text-sm font-semibold', d === 'flag' ? 'bg-red-600 text-white' : 'bg-gray-100 text-gray-700 active:bg-gray-200')}>Flag</button>
                  </div>
                )
              })}
            </QtyGroup>
          ))}
        </div>
      )}

      {step === 'recount_in' && (
        <div className="p-3 space-y-3 pb-40">
          <Banner tone="info">{incomingName}: count the flagged SKUs now. Fields are blank. {outgoingName} counts them next, separately.</Banner>
          {flagGroups.map(([cat, list]) => (
            <QtyGroup key={cat || 'none'} title={categoryLabel(cat)}>
              {list.map((z) => (
                <QtyRow key={z.product_id} item={z} value={countA[z.product_id] ?? ''}
                  onChange={(v) => setCountA((m) => ({ ...m, [z.product_id]: v }))} />
              ))}
            </QtyGroup>
          ))}
        </div>
      )}

      {step === 'recount_out' && (
        <div className="p-3 space-y-3 pb-40">
          <Banner tone="info">{outgoingName}: count the flagged SKUs now. Fields are blank.</Banner>
          {flagGroups.map(([cat, list]) => (
            <QtyGroup key={cat || 'none'} title={categoryLabel(cat)}>
              {list.map((z) => (
                <QtyRow key={z.product_id} item={z} value={countB[z.product_id] ?? ''}
                  onChange={(v) => setCountB((m) => ({ ...m, [z.product_id]: v }))} />
              ))}
            </QtyGroup>
          ))}
        </div>
      )}

      {step === 'confirm' && (
        <div className="p-3 space-y-3 pb-40">
          {!online && <Banner tone="warn">Handover needs a connection. Try again when online.</Banner>}
          {error && <Banner tone="bad">{error}</Banner>}
          <section className="rounded-xl bg-white border border-gray-200 p-4 space-y-2 text-sm">
            <p><b>Incoming:</b> {incomingName}</p>
            <p><b>Outgoing:</b> {outgoingName}</p>
            <p><b>DISPLAY counted:</b> {zones.length} SKUs</p>
            <p><b>Flagged and recounted:</b> {flagged.length} SKU{flagged.length === 1 ? '' : 's'}</p>
            <p><b>Cash and card:</b> entered</p>
          </section>
          <section className="rounded-xl bg-white border border-gray-200 p-4 space-y-2">
            <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide">{outgoingName} after the handover</p>
            <button type="button" aria-pressed={keepHelper === true} onClick={() => setKeepHelper(true)}
              className={cn('w-full min-h-14 rounded-xl border-2 px-4 py-3 text-left', keepHelper === true ? 'border-[#008060] bg-green-50' : 'border-gray-200')}>
              <span className="block text-base font-semibold text-gray-900">Stay as helper</span>
              <span className="block text-xs text-gray-500">On the new shift with no count duties.</span>
            </button>
            <button type="button" aria-pressed={keepHelper === false} onClick={() => setKeepHelper(false)}
              className={cn('w-full min-h-14 rounded-xl border-2 px-4 py-3 text-left', keepHelper === false ? 'border-[#008060] bg-green-50' : 'border-gray-200')}>
              <span className="block text-base font-semibold text-gray-900">Log out</span>
              <span className="block text-xs text-gray-500">Leaves the device after the handover.</span>
            </button>
          </section>
        </div>
      )}

      <div className="fixed bottom-0 inset-x-0 z-40 p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] bg-white border-t border-gray-200">
        {step === 'confirm' ? (
          <button onClick={confirm} disabled={busy || !online || keepHelper === null || !countsReady || !incomingReady}
            className="w-full h-14 rounded-xl bg-[#008060] active:bg-[#006e52] text-white font-semibold text-base disabled:opacity-40">
            {busy ? 'Sending…' : !online ? 'Handover needs a connection' : keepHelper === null ? 'Choose stay or log out' : 'Confirm handover'}
          </button>
        ) : step !== 'people' ? (
          <button onClick={goNext} disabled={nextDisabled(step, { zones, decided, recountInDone, recountOutDone, countsReady })}
            className="w-full h-14 rounded-xl bg-[#008060] active:bg-[#006e52] text-white font-semibold text-base disabled:opacity-40">
            {nextLabel(step, { zones, decided, flagged, recountInDone, recountOutDone, countsReady, outgoingName, incomingName })}
          </button>
        ) : null}
      </div>
    </FullScreen>
  )
}

function stepTitle(step: Step): string {
  switch (step) {
    case 'people': return 'Handover'
    case 'count': return 'Outgoing count'
    case 'check': return 'Incoming check'
    case 'recount_in': return 'Recount (incoming)'
    case 'recount_out': return 'Recount (outgoing)'
    case 'confirm': return 'Confirm handover'
  }
}

function nextDisabled(step: Step, s: { zones: PtZone[]; decided: number; recountInDone: boolean; recountOutDone: boolean; countsReady: boolean }): boolean {
  if (step === 'count') return !s.countsReady
  if (step === 'check') return s.decided < s.zones.length
  if (step === 'recount_in') return !s.recountInDone
  if (step === 'recount_out') return !s.recountOutDone
  return false
}

function nextLabel(step: Step, s: { zones: PtZone[]; decided: number; flagged: PtZone[]; recountInDone: boolean; recountOutDone: boolean; countsReady: boolean; outgoingName: string; incomingName: string }): string {
  if (step === 'count') return s.countsReady ? 'Next: incoming checks' : 'Count DISPLAY, cash and card to continue'
  if (step === 'check') {
    if (s.decided < s.zones.length) return `Decide every SKU (${s.zones.length - s.decided} to go)`
    return s.flagged.length ? `Next: recount ${s.flagged.length} flagged` : 'Next: confirm'
  }
  if (step === 'recount_in') return s.recountInDone ? `Next: ${s.outgoingName} recounts` : 'Count every flagged SKU'
  if (step === 'recount_out') return s.recountOutDone ? 'Next: confirm' : 'Count every flagged SKU'
  return ''
}
