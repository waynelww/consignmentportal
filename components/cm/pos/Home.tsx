'use client'

// Home: the open shift (owner and helpers), today's totals and the big buttons. Buttons
// that need an open shift are disabled with the reason rather than hidden.
import { useKiosk } from './kiosk'
import type { ReactNode } from 'react'
import { Lock, ShoppingBag, RefreshCw, Trash2, PlayCircle, StopCircle, Share2, Receipt, ArrowLeftRight, AlertTriangle, Repeat, PackagePlus, ClipboardList } from 'lucide-react'
import { cn } from '@/lib/utils'
import type { CmScreen, CmState, LastResult } from '@/lib/cm/client-types'
import { Banner, rm, timeLabel } from './ui'
import { OnlineBadge } from './OnlineBadge'
import { HelpButton } from '@/components/cm/guide/Guide'
import { shiftRole } from '@/lib/cm/shift-role'

interface TodayFigures { sales_count: number; total: number; cash: number; card: number; qr: number; voided_count: number }

export function Home({ handoverPending = false, name, state, today, online, waiting, attention, needSignIn, lastResult, onGo, onOpenQueue, onSignOut, onOpenResult, onDismissResult }: {
  name: string
  state: CmState | null
  today: TodayFigures | null
  online: boolean
  waiting: number
  attention: number
  needSignIn: boolean
  lastResult: LastResult | null
  onGo: (s: CmScreen) => void
  onOpenQueue: () => void
  onSignOut: () => void
  onOpenResult: () => void
  onDismissResult: () => void
  /** This phone started a handover that is still open (the server refuses stock changes meanwhile). */
  handoverPending?: boolean
}) {
  const kiosk = useKiosk()
  const elsewhere = state?.open_elsewhere?.find((o) => o.staff_id === state.staff.id) ?? null
  const shift = state?.open_shift ?? null
  const me = state?.staff.id ?? null
  const role = shiftRole(shift, me)
  const iAmHelper = role === 'helper'
  const iAmOwner = role === 'owner'
  // Signed in, but not the owner or a helper (e.g. back after handing over): nothing can be recorded.
  const notOnShift = role === 'not_on_shift'
  const blocked = !shift || notOnShift
  const hint = (onShift: string | undefined, noShift: string) => (notOnShift ? 'Not on this shift' : shift ? onShift : noShift)
  const helperNames = shift?.helpers.map((h) => h.staff_name) ?? []
  // Go-live: a real PT counts the opening stock before the first shift ever (replaces Start shift).
  const needOpening = Boolean(state && !shift && (state.opening?.needed ?? !state.live))
  // Test mode: the same count as a practice, optional (never blocks test shifts).
  const practiceOpening = Boolean(state?.test_mode && !shift && state.opening && !state.opening.practice_done)

  return (
    <div className="min-h-[100dvh] bg-gray-100 pb-8">
      <header className="sticky top-0 z-20 bg-white border-b border-gray-200 px-3 py-2.5 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <span className="w-9 h-9 rounded-full bg-[#008060] text-white text-sm font-bold flex items-center justify-center shrink-0">{name.slice(0, 1).toUpperCase()}</span>
          <span className="min-w-0">
            <span className="block text-sm font-semibold text-gray-900 truncate">{name}</span>
            <span className="block text-[11px] text-gray-400 truncate">{kiosk.name}</span>
          </span>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <OnlineBadge online={online} />
          <HelpButton />
          {(waiting > 0 || attention > 0 || needSignIn) && (
            <button onClick={onOpenQueue} className={cn('h-7 px-2.5 rounded-full text-xs font-semibold',
              attention > 0 ? 'bg-red-100 text-red-700' : 'bg-amber-100 text-amber-800')}>
              {attention > 0 ? `${attention} need attention` : `${waiting} waiting`}
            </button>
          )}
        </div>
      </header>

      <div className="p-3 space-y-3">
        {state && !state.live && (
          <Banner tone="warn">
            <span data-testid="home-not-live">
              The till is not live yet. Do the opening count first
              {needOpening && state.opening && state.opening.total_skus > 0 ? ` (${state.opening.counted_skus} of ${state.opening.total_skus} counted)` : ''}.
            </span>
          </Banner>
        )}
        {needSignIn && <Banner tone="warn">Sign in again to send the items waiting on this phone.</Banner>}
        {!online && <Banner tone="info">Offline. Sales, refills, write-offs, exchanges and end of day are saved on this phone and sent when you are back online. A handover needs a connection.</Banner>}
        {!state && <Banner tone="warn">Connect once to load the shift.</Banner>}
        {elsewhere && (
          <Banner tone="warn">
            You are still on a shift at {elsewhere.kiosk_name}. Hand over or end that shift first. / Anda masih dalam syif di {elsewhere.kiosk_name}. Serahkan atau tamatkan syif itu dahulu.
          </Banner>
        )}
        {notOnShift && shift && (
          <Banner tone="warn">This is {shift.staff_name}&apos;s shift. You are not on it. Ask {shift.staff_name} to hand over to you, or log out.</Banner>
        )}
        {iAmHelper && <Banner tone="info">You are a helper on this shift. You have no count duties. Log out to leave the device.</Banner>}

        <section className="bg-white rounded-xl border border-gray-200 p-4">
          {shift ? (
            <>
              <p className="text-xs font-semibold text-emerald-700 uppercase tracking-wide">Shift open</p>
              <p className="text-lg font-bold text-gray-900 mt-0.5">
                {iAmOwner ? 'Your shift' : `${shift.staff_name}'s shift`}
              </p>
              <p className="text-sm text-gray-500">Started {timeLabel(shift.started_at)} · float {rm(shift.opening_float)}</p>
              <p className="text-sm text-gray-700 mt-2">
                <span className="font-semibold">Owner:</span> {shift.staff_name}{shift.mine ? '' : ' (not signed in on this device)'}
              </p>
              <p className="text-sm text-gray-700">
                <span className="font-semibold">Helpers:</span> {helperNames.length ? helperNames.join(', ') : 'none'}
              </p>
            </>
          ) : (
            <>
              <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide">No shift open</p>
              <p className="text-sm text-gray-600 mt-0.5">
                {needOpening ? 'First day on the XCMS till: do the opening count, then start the shift.'
                  : state?.first_of_day ? 'First shift of the day: start it with the opening float.' : 'Today\'s shifts are closed.'}
              </p>
            </>
          )}
        </section>

        {lastResult && (
          <section className="bg-white rounded-xl border border-gray-200 p-3 flex items-center gap-2">
            <button onClick={onOpenResult} className="flex-1 min-w-0 text-left">
              <p className="text-sm font-semibold text-gray-900">Last shift result is ready</p>
              <p className="text-xs text-gray-500 truncate">{lastResult.response.when_label} · {lastResult.response.pt_name}</p>
            </button>
            <button onClick={onDismissResult} className="text-xs text-gray-400 px-2 h-9">Dismiss</button>
          </section>
        )}

        <div className="grid grid-cols-2 gap-2.5">
          <BigButton disabled={blocked} onClick={() => onGo('sell')} icon={<ShoppingBag className="w-7 h-7" />} label="Sell" hint={hint(undefined, 'Start a shift first')} primary />
          <BigButton disabled={blocked} onClick={() => onGo('refill')} icon={<RefreshCw className="w-7 h-7" />} label="Refill" hint={hint('Below par', 'Needs an open shift')} />
          <BigButton disabled={blocked} onClick={() => onGo('void')} icon={<Trash2 className="w-7 h-7" />} label="Void" hint={hint(undefined, 'Needs an open shift')} />
          <BigButton disabled={blocked} onClick={() => onGo('writeoff')} icon={<AlertTriangle className="w-7 h-7" />} label="Damaged sock" hint={hint('Failed patch or defect', 'Needs an open shift')} />
          <BigButton disabled={blocked} onClick={() => onGo('exchange')} icon={<Repeat className="w-7 h-7" />} label="Online exchange" hint={hint('Swap arranged by CS', 'Needs an open shift')} />
          <BigButton disabled={blocked || handoverPending} onClick={() => onGo('restock')} icon={<PackagePlus className="w-7 h-7" />} label="Restock count"
            hint={handoverPending ? 'Handover in progress' : hint(online ? 'Socks arrived: count into back' : 'Needs internet', 'Needs an open shift')} />
          <BigButton disabled={blocked} onClick={() => onGo('handover')} icon={<ArrowLeftRight className="w-7 h-7" />} label="Handover" hint={hint('Hand the shift to the next PT', 'Needs an open shift')} tone="go" />
          {needOpening ? (
            <BigButton disabled={!online} onClick={() => onGo('opening')} icon={<ClipboardList className="w-7 h-7" />}
              label="Opening count" hint={online ? 'First day on the XCMS till' : 'Needs internet'} tone="go" testid="home-opening" />
          ) : shift ? (
            <BigButton disabled={notOnShift} onClick={() => onGo('end')} icon={<StopCircle className="w-7 h-7" />} label="End of day" hint={notOnShift ? 'Not on this shift' : 'Last shift: count and close'} tone="danger" />
          ) : (
            <BigButton disabled={!state?.first_of_day} onClick={() => onGo('start')} icon={<PlayCircle className="w-7 h-7" />}
              label="Start shift" hint={state?.first_of_day ? (online ? 'First shift of the day' : 'Needs internet') : 'Today\'s shifts are closed'} tone="go" />
          )}
          <BigButton disabled={!lastResult} onClick={onOpenResult} icon={<Share2 className="w-7 h-7" />} label="Share" hint={lastResult ? 'Result + WhatsApp' : 'No result yet'} />
          <BigButton onClick={onOpenQueue} icon={<Receipt className="w-7 h-7" />} label="Sync list" hint={`${waiting} waiting · ${attention} attention`} />
        </div>

        {practiceOpening && (
          <button data-testid="home-practice-opening" disabled={!online} onClick={() => onGo('opening')}
            className="w-full min-h-[56px] rounded-xl border-2 border-dashed border-orange-300 bg-white px-3 py-2 text-left disabled:opacity-40">
            <span className="block text-sm font-bold text-orange-700">Practise the opening count</span>
            <span className="block text-xs text-gray-500">Test mode only. The real one is done once, on the first day on the XCMS till.</span>
          </button>
        )}

        <section className="bg-white rounded-xl border border-gray-200 p-4">
          <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide">Today</p>
          {today ? (
            <>
              <div className="grid grid-cols-2 gap-2 mt-2">
                <Stat label="Sales" value={String(today.sales_count)} />
                <Stat label="Total" value={rm(today.total)} />
                <Stat label="Cash" value={rm(today.cash)} />
                <Stat label="Card" value={rm(today.card)} />
                <Stat label="QR" value={rm(today.qr)} />
                <Stat label="Voided" value={String(today.voided_count)} />
              </div>
              <p className="text-[11px] text-gray-400 mt-2">Includes sales still waiting on this phone.</p>
            </>
          ) : (
            <p className="text-sm text-gray-400 mt-2">Not loaded yet.</p>
          )}
        </section>

        <button onClick={onSignOut} className="w-full h-11 text-sm text-gray-500 flex items-center justify-center gap-1.5">
          <Lock className="w-4 h-4" /> Log out {name}
        </button>
        {iAmOwner && <p className="text-center text-xs text-gray-400">You own the open shift. Do the handover before logging out.</p>}
      </div>
    </div>
  )
}

function BigButton({ label, hint, icon, onClick, disabled, primary, tone, testid }: {
  label: string; hint?: string; icon: ReactNode; onClick: () => void; disabled?: boolean; primary?: boolean; tone?: 'danger' | 'go'; testid?: string
}) {
  return (
    <button onClick={onClick} disabled={disabled} data-testid={testid}
      className={cn('min-h-[104px] rounded-2xl p-3 text-left flex flex-col justify-between border-2 active:scale-[0.98] transition-transform disabled:opacity-40',
        primary ? 'bg-[#008060] border-[#008060] text-white'
          : tone === 'danger' ? 'bg-white border-rose-300 text-rose-700'
          : tone === 'go' ? 'bg-white border-emerald-400 text-emerald-700'
          : 'bg-white border-gray-200 text-gray-900')}>
      {icon}
      <span>
        <span className="block text-base font-bold leading-tight">{label}</span>
        {hint && <span className={cn('block text-[11px] leading-tight mt-0.5', primary ? 'text-white/80' : 'text-gray-500')}>{hint}</span>}
      </span>
    </button>
  )
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg bg-gray-50 px-3 py-2">
      <p className="text-[11px] text-gray-500">{label}</p>
      <p className="text-base font-bold text-gray-900 tabular-nums">{value}</p>
    </div>
  )
}
