'use client'

// Taking over a shift (the incoming PT, on their own phone). Opened by the QR link
// (/cm/handover/<token>) or by typing the 6-character code on the sign-in screen.
//   1. Pick your name and sign in with your own PIN.
//   2. Count the few SKUs shown, blind: names and photos only, no quantities. Enter the cash.
//   3. Wait for the outgoing PT. On a match the shift changes hands. On a mismatch you both
//      count the same SKUs (and cash) again, separately, until you agree.
// Nothing here shows stock, the expected count or which SKU was picked for a reason.
import { useKiosk } from './kiosk'
import { useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { cn } from '@/lib/utils'
import type { CmStaff } from '@/lib/cm/client-types'
import type { IncomingView } from '@/lib/cm/handover-view'
import { checkSubmit, incomingStatus, joinHandover } from '@/lib/cm/handover-client'
import { normalizeShortCode, rmTextToSen } from '@/lib/cm/handover-rules'
import { emptyBreakdown, breakdownSen, type CashBreakdown } from '@/lib/cm/cash-count'
import { Banner, Centered, FullScreen, PinKeypad, QtyGroup, QtyRow, categoryLabel, groupByCategory, parseCount } from './ui'
import { CashCount } from './CashCount'

export interface PendingJoin { token?: string; shortCode?: string }

const POLL_MS = 3000

/** Typed code: six characters, no 0/1/O/I. Refused on the phone before any call is made. */
export function HandoverCodeEntry({ onBack, onContinue }: { onBack: () => void; onContinue: (code: string) => void }) {
  const [text, setText] = useState('')
  const code = normalizeShortCode(text)
  return (
    <FullScreen title="Taking over a shift" onBack={onBack}>
      <div className="p-4 space-y-4">
        <p className="text-sm text-gray-600">Ask the outgoing PT for the 6-character code on their till. You can also scan their QR code with your phone camera.</p>
        <input autoFocus value={text} maxLength={9} autoCapitalize="characters" autoCorrect="off" spellCheck={false}
          onChange={(e) => setText(e.target.value.toUpperCase())}
          placeholder="ABC234"
          className="w-full h-16 rounded-xl border border-gray-300 px-3 text-center font-mono text-3xl font-bold tracking-[0.2em] focus:outline-none focus:ring-2 focus:ring-[#008060]" />
        {text.length > 0 && !code && <Banner tone="warn">A code is 6 letters or numbers. Check it and try again.</Banner>}
        <button onClick={() => code && onContinue(code)} disabled={!code}
          className="w-full h-14 rounded-xl bg-[#008060] text-white font-semibold text-base disabled:opacity-40">Continue</button>
      </div>
    </FullScreen>
  )
}

export function HandoverIn({ pending, staffList, onSignIn, onDone, onCancel, onSync }: {
  pending: PendingJoin
  staffList: CmStaff[]
  onSignIn: (staffId: string, pin: string) => Promise<string | null>
  /** The shift is yours now (or you chose to leave). */
  onDone: () => Promise<void>
  onCancel: () => void
  /** Full sync: refreshes the stock figures and the Sync list. */
  onSync: () => Promise<unknown>
}) {
  const kiosk = useKiosk()
  const [picked, setPicked] = useState<CmStaff | null>(null)
  const [who, setWho] = useState<CmStaff | null>(null)
  const [view, setView] = useState<IncomingView | null>(null)
  const [joining, setJoining] = useState(false)
  const [joinError, setJoinError] = useState<string | null>(null)

  // Sign in with your own PIN, then join the handover as that PT.
  async function signInAndJoin(staff: CmStaff, pin: string): Promise<string | null> {
    const err = await onSignIn(staff.id, pin)
    if (err) return err
    setWho(staff)
    setJoinError(null)
    setJoining(true)
    const r = await joinHandover({ incoming_staff_id: staff.id, token: pending.token, short_code: pending.shortCode })
    setJoining(false)
    if (r.ok) setView(r.data)
    else setJoinError(r.error)
    return null
  }

  if (view && who) return <Counting view={view} who={who} onView={setView} onDone={onDone} onCancel={onCancel} onSync={onSync} />

  if (joining) return <Centered><p className="text-sm text-gray-500">Joining the handover…</p></Centered>

  if (joinError) {
    return (
      <Centered>
        <p className="text-lg font-semibold text-gray-900 text-center">{joinError}</p>
        <button onClick={() => { setJoinError(null); setPicked(null) }} className="mt-6 h-12 px-6 rounded-xl bg-gray-900 text-white font-semibold">Back</button>
      </Centered>
    )
  }

  if (picked) {
    return (
      <PinKeypad name={picked.name} subtitle={`${picked.name}: sign in to take over the shift`}
        onBack={() => setPicked(null)} onComplete={(pin) => signInAndJoin(picked, pin)} />
    )
  }

  return (
    <FullScreen title="Taking over a shift" onBack={onCancel}>
      <div className="p-4 space-y-4">
        <p className="text-sm text-gray-600">
          {pending.token ? 'You opened a handover QR code.' : `Code ${pending.shortCode}.`} Pick your name and sign in with your own PIN.
        </p>
        {staffList.length === 0 ? (
          <Banner tone="warn">No {kiosk.name} part-timers on this phone yet. Connect to the internet once, then try again.</Banner>
        ) : (
          <div className="grid grid-cols-2 gap-3">
            {staffList.map((s) => (
              <button key={s.id} onClick={() => setPicked(s)}
                className="rounded-2xl border border-gray-200 bg-gray-50 active:bg-gray-100 py-6 px-3 flex flex-col items-center gap-2">
                <span className="w-12 h-12 rounded-full bg-[#008060] text-white text-lg font-bold flex items-center justify-center">{s.name.slice(0, 1).toUpperCase()}</span>
                <span className="text-sm font-semibold text-gray-900 text-center leading-tight">{s.name}</span>
              </button>
            ))}
          </div>
        )}
      </div>
    </FullScreen>
  )
}

function Counting({ view, who, onView, onDone, onCancel, onSync }: {
  view: IncomingView
  who: CmStaff
  onView: (v: IncomingView) => void
  onDone: () => Promise<void>
  onCancel: () => void
  onSync: () => Promise<unknown>
}) {
  const [counts, setCounts] = useState<Record<string, string>>({})
  const [cashBreakdown, setCashBreakdown] = useState<CashBreakdown>(() => emptyBreakdown())
  const [cashTotalText, setCashTotalText] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const groups = useMemo(() => groupByCategory(view.lines), [view.lines])

  // A new round (after a mismatch) starts blank.
  useEffect(() => {
    setCounts({})
    setCashBreakdown(emptyBreakdown())
    setCashTotalText('')
    setError(null)
  }, [view.round])

  // The handover ended without you (cancelled or expired): refresh the stock figures and the Sync list once.
  const ended = view.state === 'cancelled' || view.state === 'expired'
  useEffect(() => {
    if (ended) void onSync()
  }, [ended, onSync])

  // Once you have sent your count, wait for the outgoing PT. Their side decides the round.
  useEffect(() => {
    if (!view.you_submitted || view.state === 'done' || view.state === 'cancelled' || view.state === 'expired') return
    let alive = true
    const t = setInterval(async () => {
      const r = await incomingStatus(view.handover_id, who.id)
      if (alive && r.ok) onView(r.data)
    }, POLL_MS)
    return () => { alive = false; clearInterval(t) }
  }, [view.you_submitted, view.state, view.handover_id, who.id, onView])

  // Done (the shift is yours now, or the handover was decided in your favour).
  if (view.state === 'done') {
    return (
      <Centered>
        <p className="text-lg font-semibold text-gray-900 text-center">Handover complete</p>
        <p className="text-sm text-gray-500 mt-1 text-center">You have the shift now.</p>
        <button onClick={() => { void onDone() }} className="mt-6 h-12 px-6 rounded-xl bg-[#008060] text-white font-semibold">Go to the till</button>
      </Centered>
    )
  }
  if (view.state === 'cancelled' || view.state === 'expired') {
    return (
      <Centered>
        <p className="text-lg font-semibold text-gray-900 text-center">
          {view.state === 'expired' ? 'This code has expired.' : 'This handover was cancelled.'}
        </p>
        <p className="text-sm text-gray-500 mt-1 text-center">Ask the outgoing PT for a new code.</p>
        <button onClick={onCancel} className="mt-6 h-12 px-6 rounded-xl bg-gray-900 text-white font-semibold">Back</button>
      </Centered>
    )
  }

  const cashCounted = view.cash_mode === 'total'
    ? rmTextToSen(cashTotalText)
    : breakdownSen(cashBreakdown)
  const cashReady = !view.cash_required || (view.cash_mode === 'total' ? cashCounted !== null : cashTouched(cashBreakdown))
  const countsReady = view.lines.every((l) => parseCount(counts[l.product_id] ?? '') !== null)
  const ready = countsReady && cashReady && !view.you_submitted

  async function send() {
    if (busy || !ready) return
    setBusy(true)
    setError(null)
    const cash = view.cash_required
      ? (view.cash_mode === 'total' ? { total_sen: cashCounted as number } : { breakdown: cashBreakdown })
      : { total_sen: 0 }
    const r = await checkSubmit({
      handover_id: view.handover_id,
      incoming_staff_id: who.id,
      round: view.round,
      counts: view.lines.map((l) => ({ product_id: l.product_id, counted: parseCount(counts[l.product_id] ?? '') ?? 0 })),
      cash,
    })
    setBusy(false)
    if (!r.ok) {
      setError(r.error)
      if (r.status === 409) {
        const fresh = await incomingStatus(view.handover_id, who.id)
        if (fresh.ok) onView(fresh.data)
      }
      return
    }
    onView(r.data)
    if (r.data.state === 'done') toast.success('Handover complete')
  }

  return (
    <FullScreen title={view.round > 1 ? 'Recount together' : 'Check the handover'} onBack={onCancel}>
      <div className="p-3 space-y-3 pb-40">
        {view.you_submitted ? (
          <Banner tone="info">Your count is in. Waiting for {view.outgoing_name} to count too.</Banner>
        ) : view.round > 1 ? (
          <Banner tone="info">The counts did not match. Count these SKUs{view.cash_required ? ' and the cash' : ''} again, separately from {view.outgoing_name}. Fields are blank.</Banner>
        ) : (
          <Banner tone="info">Count the SKUs below and enter the cash in the drawer. Fields are blank: there are no numbers to match.</Banner>
        )}
        {error && <Banner tone="bad">{error}</Banner>}

        {!view.you_submitted && (
          <>
            {groups.map(([cat, list]) => (
              <QtyGroup key={cat || 'none'} title={categoryLabel(cat)}>
                {list.map((l) => (
                  <QtyRow key={l.product_id} item={l} value={counts[l.product_id] ?? ''}
                    onChange={(v) => setCounts((m) => ({ ...m, [l.product_id]: v }))} />
                ))}
              </QtyGroup>
            ))}

            {view.cash_required && (
              <section className="rounded-xl bg-white border border-gray-200 p-4 space-y-3">
                <h3 className="text-sm font-bold text-gray-900">Cash in the drawer</h3>
                {view.cash_mode === 'total' ? (
                  <label className="block">
                    <span className="text-xs font-medium text-gray-500">Total cash (RM)</span>
                    <input inputMode="decimal" value={cashTotalText} onChange={(e) => setCashTotalText(e.target.value.replace(/[^\d.]/g, ''))} placeholder="0.00"
                      className="mt-1 w-full h-14 rounded-lg border border-gray-300 px-3 text-2xl font-semibold text-[16px] tabular-nums focus:outline-none focus:ring-2 focus:ring-[#008060]" />
                  </label>
                ) : (
                  <CashCount value={cashBreakdown} onChange={setCashBreakdown} />
                )}
              </section>
            )}
          </>
        )}
      </div>

      {!view.you_submitted && (
        <div className="fixed bottom-0 inset-x-0 z-40 p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] bg-white border-t border-gray-200">
          <button onClick={send} disabled={!ready || busy}
            className={cn('w-full h-14 rounded-xl text-white font-semibold text-base disabled:opacity-40', 'bg-[#008060] active:bg-[#006e52]')}>
            {busy ? 'Sending…' : ready ? 'Send my count' : 'Count every SKU and the cash to continue'}
          </button>
        </div>
      )}
    </FullScreen>
  )
}

function cashTouched(b: CashBreakdown): boolean {
  return Object.values(b).some((n) => n > 0)
}
