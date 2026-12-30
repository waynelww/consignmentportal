'use client'

// Hand over (the outgoing PT, on the till that owns the open shift):
//   1. Count: DISPLAY (blank boxes; the par shows only as a grey hint), cash by note and
//      coin, card total, and whether you stay on as a helper or log out after the handover.
//   2. Share: a one-time QR and a 6-character code appear. The incoming PT opens the QR on
//      their own phone (or types the code) and counts a few SKUs blind. Sales pause until
//      the handover completes, is cancelled, or the code expires.
//   3. Recount together: only after a mismatch. Both PTs count the same SKUs (and cash, if
//      it differed) again, separately. Both must agree before the handover completes.
//   4. Done: the closing result opens. You are logged out after it if you chose to.
// Start, status, recount and cancel are online only and never queued.
import { useKiosk } from './kiosk'
import { useEffect, useMemo, useRef, useState } from 'react'
import QRCode from 'react-qr-code'
import { toast } from 'sonner'
import type { CmState, EndResponse, PtZone } from '@/lib/cm/client-types'
import type { OutgoingStatus } from '@/lib/cm/handover-view'
import { cancelHandover, handoverStatus, recountSubmit, startHandover, type StartedHandover } from '@/lib/cm/handover-client'
import type { FlushResult } from '@/lib/cm/sync'
import { breakdownSen, emptyBreakdown, type CashBreakdown } from '@/lib/cm/cash-count'
import { fromSen } from '@/lib/cm/money'
import { cn } from '@/lib/utils'
import { Banner, FullScreen, QtyGroup, QtyRow, categoryLabel, groupByCategory, parseCount, parseMoney, rm, timeLabel } from './ui'
import { CashCount } from './CashCount'

type Shift = NonNullable<CmState['open_shift']>
type Stage = 'count' | 'share' | 'recount' | 'finished'

/** The handover this phone started. Kept by CmApp so it survives leaving the screen. */
export type LocalHandover = StartedHandover & { keep_helper: boolean }

const POLL_MS = 3000

export function Handover({ state, shift, zones, online, started, onStarted, onBack, onDone, onSync, onOpenQueue }: {
  state: CmState
  shift: Shift
  zones: PtZone[]
  online: boolean
  started: LocalHandover | null
  onStarted: (h: LocalHandover | null) => void
  onBack: () => void
  /** Full sync (flush the Sync list, refresh state and stock). Used before, after and on expiry. */
  onSync: () => Promise<{ result: FlushResult; waiting: number; attention: number }>
  onOpenQueue: () => void
  /** Called once the handover completes. `logoutStaffId` is set when the outgoing PT chose to log out. */
  onDone: (res: EndResponse | null, logoutStaffId: string | null) => Promise<void>
}) {
  const kiosk = useKiosk()
  const [stage, setStage] = useState<Stage>(started ? 'share' : 'count')
  const [display, setDisplay] = useState<Record<string, string>>({})
  const [cash, setCash] = useState<CashBreakdown>(() => emptyBreakdown())
  const [cashTouched, setCashTouched] = useState(false)
  const [cardText, setCardText] = useState('')
  const [keepHelper, setKeepHelper] = useState<boolean | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // Set when the Sync list still has items: the handover does not start until it is empty.
  const [blocked, setBlocked] = useState<number | null>(null)
  const [status, setStatus] = useState<OutgoingStatus | null>(null)
  const [recountCounts, setRecountCounts] = useState<Record<string, string>>({})
  const [recountCash, setRecountCash] = useState<CashBreakdown>(() => emptyBreakdown())
  const [recountCashTouched, setRecountCashTouched] = useState(false)
  const finishing = useRef(false)
  const groups = useMemo(() => groupByCategory(zones), [zones])

  // Blind count: DISPLAY starts empty. The par is only a grey hint, never a value.
  const displayOf = (z: PtZone) => display[z.product_id] ?? ''
  const cashCounted = fromSen(breakdownSen(cash))
  const card = parseMoney(cardText)
  const countsReady = zones.length > 0 && zones.every((z) => parseCount(displayOf(z)) !== null)
    && cashTouched && card !== null && keepHelper !== null

  const recount = status?.recount ?? null
  const recountReady = recount !== null
    && recount.lines.every((l) => parseCount(recountCounts[l.product_id] ?? '') !== null)
    && (!recount.cash_required || recountCashTouched)

  // A new round starts from blank fields.
  useEffect(() => {
    setRecountCounts({})
    setRecountCash(emptyBreakdown())
    setRecountCashTouched(false)
  }, [status?.round])

  async function handOver() {
    if (busy || !countsReady || !online || card === null || keepHelper === null) return
    setBusy(true)
    setError(null)
    setBlocked(null)
    // Flush first: the handover must not close the shift with sales still on this phone.
    const sync = await onSync()
    if (sync.result === 'network' || sync.result === 'signin') {
      setBusy(false)
      setError('Handover needs a connection. Try again when online.')
      return
    }
    if (sync.waiting + sync.attention > 0) {
      setBusy(false)
      setBlocked(sync.waiting + sync.attention)
      return
    }
    const r = await startHandover({
      shift_id: shift.id,
      outgoing_staff_id: shift.staff_id,
      display: zones.map((z) => ({ product_id: z.product_id, counted: parseCount(displayOf(z)) ?? 0 })),
      cash_counted: cashCounted,
      cash_breakdown: cash,
      card_terminal_total: card,
      keep_helper: keepHelper,
    })
    setBusy(false)
    if (!r.ok) { setError(r.error); return }
    setStatus(null)
    onStarted({ ...r.data, keep_helper: keepHelper })
    setStage('share')
  }

  async function cancel() {
    if (!started || busy) return
    if (!window.confirm('Cancel this handover? The code stops working and sales open again.')) return
    setBusy(true)
    const r = await cancelHandover(started.handover_id, shift.staff_id)
    setBusy(false)
    if (!r.ok) { toast.error(r.error); return }
    onStarted(null)
    setStatus(null)
    setStage('count')
    toast.success('Handover cancelled. Sales are open again.')
    await onSync()
  }

  async function finish(s: OutgoingStatus) {
    if (finishing.current) return
    finishing.current = true
    setStage('finished')
    onStarted(null)
    await onDone(s.result, started?.keep_helper === false ? shift.staff_id : null)
  }

  async function sendRecount() {
    if (!started || !status || busy || !recountReady) return
    setBusy(true)
    setError(null)
    const r = await recountSubmit({
      handover_id: started.handover_id,
      outgoing_staff_id: shift.staff_id,
      round: status.round,
      counts: (recount?.lines ?? []).map((l) => ({ product_id: l.product_id, counted: parseCount(recountCounts[l.product_id] ?? '') ?? 0 })),
      cash_breakdown: recount?.cash_required ? recountCash : undefined,
    })
    setBusy(false)
    if (!r.ok) { setError(r.error); return }
    setStatus(r.data)
    if (r.data.state === 'done') await finish(r.data)
  }

  // While the code is out, or a recount is open, ask the server where the handover stands.
  useEffect(() => {
    if (!started || (stage !== 'share' && stage !== 'recount')) return
    let alive = true
    const tick = async () => {
      const r = await handoverStatus(started.handover_id)
      if (!alive || !r.ok) return
      const s = r.data
      setStatus(s)
      if (s.state === 'done') { await finish(s); return }
      if (s.state === 'cancelled' || s.state === 'expired') {
        onStarted(null)
        setStatus(null)
        setStage('count')
        toast.error(s.state === 'expired' ? 'The handover code expired. Start a new handover.' : 'The handover was cancelled.')
        void onSync()
        return
      }
      if (s.state === 'recount' && stage !== 'recount') setStage('recount')
    }
    void tick()
    const t = setInterval(() => { void tick() }, POLL_MS)
    return () => { alive = false; clearInterval(t) }
    // finish/onStarted are stable for the life of one handover; the effect keys on the handover and stage.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [started?.handover_id, stage])

  const qrLink = started
    ? (typeof window === 'undefined' ? started.token_path : `${window.location.origin}${started.token_path}`)
    : ''

  const back = () => {
    if (stage === 'share' || stage === 'recount') {
      toast('Cancel the handover to leave this screen.')
      return
    }
    onBack()
  }

  const title = stage === 'share' ? 'Hand over: show the code' : stage === 'recount' ? 'Recount together' : stage === 'finished' ? 'Handed over' : 'Hand over'

  return (
    <FullScreen title={title} onBack={back}>
      {stage === 'count' && (
        <div className="p-3 space-y-3 pb-40">
          {!online && <Banner tone="warn">Handover needs a connection. Try again when online.</Banner>}
          {error && <Banner tone="bad">{error}</Banner>}
          {blocked !== null && (
            <Banner tone="bad">
              {blocked} sales are still waiting to sync. Connect and try again, or open the Sync list.{' '}
              <button type="button" onClick={onOpenQueue} className="font-semibold underline">Open Sync list</button>
            </Banner>
          )}
          <Banner tone="info">{shift.staff_name} counts. Type the real count in every DISPLAY box. The grey "target" is a hint only.</Banner>
          {zones.length === 0 && <Banner tone="warn">No SKUs on the {kiosk.name} list. Ask an admin.</Banner>}

          {groups.map(([cat, list]) => (
            <QtyGroup key={cat || 'none'} title={categoryLabel(cat)}>
              {list.map((z) => (
                <QtyRow key={z.product_id} item={z} value={displayOf(z)} hint={`target ${z.par}`}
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

          <section className="rounded-xl bg-white border border-gray-200 p-4 space-y-2">
            <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide">{shift.staff_name} after the handover</p>
            <button type="button" aria-pressed={keepHelper === true} onClick={() => setKeepHelper(true)}
              className={cn('w-full min-h-14 rounded-xl border-2 px-4 py-3 text-left', keepHelper === true ? 'border-[#008060] bg-green-50' : 'border-gray-200')}>
              <span className="block text-base font-semibold text-gray-900">Stay as helper</span>
              <span className="block text-xs text-gray-500">On the new shift with no count duties.</span>
            </button>
            <button type="button" aria-pressed={keepHelper === false} onClick={() => setKeepHelper(false)}
              className={cn('w-full min-h-14 rounded-xl border-2 px-4 py-3 text-left', keepHelper === false ? 'border-[#008060] bg-green-50' : 'border-gray-200')}>
              <span className="block text-base font-semibold text-gray-900">Log out</span>
              <span className="block text-xs text-gray-500">Leaves the device after you see the closing result.</span>
            </button>
          </section>
        </div>
      )}

      {stage === 'share' && started && (
        <div className="p-3 space-y-3 pb-40">
          {!online && <Banner tone="warn">Connection lost. The code still works; the screen updates when you are back online.</Banner>}
          <Banner tone="info">Ask the incoming PT to scan this QR code with their phone, or to type the short code on the {kiosk.name} sign-in screen.</Banner>
          <section className="rounded-xl bg-white border border-gray-200 p-4 flex flex-col items-center gap-3">
            <div className="bg-white p-3 rounded-lg">
              <QRCode value={qrLink} size={220} />
            </div>
            <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide">Short code</p>
            <p className="font-mono text-4xl font-bold tracking-[0.2em] tabular-nums text-gray-900">{started.short_code}</p>
            <p className="text-xs text-gray-500">Single use. Expires at {timeLabel(started.expires_at)}.</p>
          </section>
          <section className="rounded-xl bg-white border border-gray-200 p-4 text-sm text-gray-700">
            {status?.incoming_name
              ? `${status.incoming_name} has opened the handover and is counting a few SKUs.`
              : 'Waiting for the incoming PT…'}
          </section>
          <p className="text-xs text-gray-500 text-center">Sales are paused until the handover is finished or cancelled.</p>
        </div>
      )}

      {stage === 'recount' && recount && (
        <div className="p-3 space-y-3 pb-40">
          {recount.you_submitted ? (
            <Banner tone="info">Your count is in. Waiting for {status?.incoming_name ?? 'the incoming PT'} to count too.</Banner>
          ) : (
            <Banner tone="info">The counts did not match. Count these SKUs{recount.cash_required ? ' and the cash' : ''} again, separately from {status?.incoming_name ?? 'the incoming PT'}. Fields are blank.</Banner>
          )}
          {error && <Banner tone="bad">{error}</Banner>}
          {!recount.you_submitted && (
            <>
              {groupByCategory(recount.lines).map(([cat, list]) => (
                <QtyGroup key={cat || 'none'} title={categoryLabel(cat)}>
                  {list.map((l) => (
                    <QtyRow key={l.product_id} item={l} value={recountCounts[l.product_id] ?? ''}
                      onChange={(v) => setRecountCounts((m) => ({ ...m, [l.product_id]: v }))} />
                  ))}
                </QtyGroup>
              ))}
              {recount.cash_required && (
                <section className="rounded-xl bg-white border border-gray-200 p-4 space-y-2">
                  <h3 className="text-sm font-bold text-gray-900">Cash, by note and coin</h3>
                  <CashCount value={recountCash} onChange={(next) => { setRecountCash(next); setRecountCashTouched(true) }} />
                </section>
              )}
            </>
          )}
        </div>
      )}

      {stage === 'finished' && (
        <div className="p-6 text-center text-sm text-gray-500">Handover complete.</div>
      )}

      <div className="fixed bottom-0 inset-x-0 z-40 p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] bg-white border-t border-gray-200 space-y-2">
        {stage === 'count' && (
          <button onClick={handOver} disabled={busy || !countsReady || !online}
            className="w-full h-14 rounded-xl bg-[#008060] active:bg-[#006e52] text-white font-semibold text-base disabled:opacity-40">
            {busy ? 'Starting…' : !online ? 'Handover needs a connection' : !countsReady ? 'Count DISPLAY, cash, card and choose stay or log out' : 'Hand over: show the code'}
          </button>
        )}
        {stage === 'share' && (
          <button onClick={cancel} disabled={busy}
            className="w-full h-12 rounded-xl border border-red-300 text-red-700 font-semibold disabled:opacity-40">Cancel handover</button>
        )}
        {stage === 'recount' && recount && !recount.you_submitted && (
          <button onClick={sendRecount} disabled={busy || !recountReady || !online}
            className="w-full h-14 rounded-xl bg-[#008060] active:bg-[#006e52] text-white font-semibold text-base disabled:opacity-40">
            {busy ? 'Sending…' : recountReady ? 'Send my recount' : 'Count every SKU to continue'}
          </button>
        )}
      </div>
    </FullScreen>
  )
}
