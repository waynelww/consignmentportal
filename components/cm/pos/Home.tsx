'use client'

// Home: shift status, today's totals and the big buttons. Shift actions that need an
// open shift are disabled (with the reason) rather than hidden, so the PT can see them.
import type { ReactNode } from 'react'
import { Lock, ShoppingBag, RefreshCw, Trash2, PlayCircle, StopCircle, Share2, Receipt } from 'lucide-react'
import { cn } from '@/lib/utils'
import type { CmScreen, CmState, LastResult } from '@/lib/cm/client-types'
import { Banner, rm, timeLabel } from './ui'
import { OnlineBadge } from './OnlineBadge'

interface TodayFigures { sales_count: number; total: number; cash: number; card: number; qr: number; voided_count: number }

export function Home({ name, state, today, online, waiting, attention, needSignIn, lastResult, onGo, onOpenQueue, onSignOut, onOpenResult, onDismissResult }: {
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
}) {
  const shift = state?.open_shift ?? null
  const needsOnline = (label: string) => (online ? label : `${label} (needs internet)`)

  return (
    <div className="min-h-[100dvh] bg-gray-100 pb-8">
      <header className="sticky top-0 z-20 bg-white border-b border-gray-200 px-3 py-2.5 flex items-center justify-between gap-2">
        <button onClick={onSignOut} className="flex items-center gap-2 min-w-0 active:opacity-60" aria-label="Switch person">
          <span className="w-9 h-9 rounded-full bg-[#008060] text-white text-sm font-bold flex items-center justify-center shrink-0">{name.slice(0, 1).toUpperCase()}</span>
          <span className="min-w-0 text-left">
            <span className="block text-sm font-semibold text-gray-900 truncate">{name}</span>
            <span className="block text-[11px] text-gray-400 truncate">Central Market · tap to switch</span>
          </span>
        </button>
        <div className="flex items-center gap-2 shrink-0">
          <OnlineBadge online={online} />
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
          <Banner tone="warn">Central Market is not live yet. The go-live opening count has not been confirmed.</Banner>
        )}
        {needSignIn && <Banner tone="warn">Sign in again to send the items waiting on this phone.</Banner>}
        {!online && <Banner tone="info">Offline. Sales, refills and shift ends are saved on this phone and sent when you are back online.</Banner>}
        {!state && <Banner tone="warn">Connect once to load the shift.</Banner>}

        <section className="bg-white rounded-xl border border-gray-200 p-4">
          {shift ? (
            <>
              <p className="text-xs font-semibold text-emerald-700 uppercase tracking-wide">Shift open</p>
              <p className="text-lg font-bold text-gray-900 mt-0.5">
                {shift.mine ? 'Your shift' : `${shift.staff_name}'s shift`}
              </p>
              <p className="text-sm text-gray-500">Started {timeLabel(shift.started_at)} · float {rm(shift.opening_float)}</p>
            </>
          ) : (
            <>
              <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide">No shift open</p>
              <p className="text-sm text-gray-600 mt-0.5">
                {state?.first_of_day ? 'First shift of the day: enter the opening float.' : 'Start a shift to sell.'}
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
          <BigButton disabled={!shift} onClick={() => onGo('sell')} icon={<ShoppingBag className="w-7 h-7" />} label="Sell" hint={shift ? undefined : 'Start a shift first'} primary />
          <BigButton disabled={!shift} onClick={() => onGo('refill')} icon={<RefreshCw className="w-7 h-7" />} label="Refill" hint={shift ? undefined : 'Needs an open shift'} />
          <BigButton disabled={!shift} onClick={() => onGo('void')} icon={<Trash2 className="w-7 h-7" />} label="Void" hint={shift ? undefined : 'Needs an open shift'} />
          <BigButton disabled={!lastResult} onClick={onOpenResult} icon={<Share2 className="w-7 h-7" />} label="Share" hint={lastResult ? 'Result + WhatsApp' : 'No result yet'} />
          {shift ? (
            <BigButton onClick={() => onGo('end')} icon={<StopCircle className="w-7 h-7" />} label="End shift" hint="Blind count and cash" tone="danger" />
          ) : (
            <BigButton onClick={() => onGo('start')} icon={<PlayCircle className="w-7 h-7" />} label="Start shift" hint={online ? 'Opening count' : 'Needs internet'} tone="go" />
          )}
          <BigButton onClick={onOpenQueue} icon={<Receipt className="w-7 h-7" />} label="Sync list" hint={`${waiting} waiting · ${attention} attention`} />
        </div>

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
          <Lock className="w-4 h-4" /> Switch person
        </button>
      </div>
    </div>
  )
}

function BigButton({ label, hint, icon, onClick, disabled, primary, tone }: {
  label: string; hint?: string; icon: ReactNode; onClick: () => void; disabled?: boolean; primary?: boolean; tone?: 'danger' | 'go'
}) {
  return (
    <button onClick={onClick} disabled={disabled}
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
