'use client'

// "Message Flexship" on /admin/orders (a dialog opened from Needs action): the latest chase
// messages (drafts in test mode) with "Copy message" and "Open in WhatsApp" (wa.me, a person
// presses send), and the orders stuck at Flexship, grouped by where they are stuck (oldest
// first), each with its chase history and state. Reads /api/admin/orders/chase; writes nothing.

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { toast } from 'sonner'
import { Copy, MessageCircle, X } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Modal } from '@/components/shared/mobile'
import { fmtDayTime } from '@/lib/orders/time'
import type { ChaseView } from '@/lib/orders/chase'

const btn = 'inline-flex items-center justify-center gap-2 min-h-11! px-3 py-2 rounded-lg text-sm font-medium transition-colors disabled:opacity-50'
const btnDark = `${btn} bg-[#0A0A0A] text-[#FFD700] hover:bg-black`
const btnLight = `${btn} border border-gray-200 bg-white text-gray-700 hover:bg-gray-50`

const STATE_STYLE: Record<string, string> = {
  waiting: 'bg-gray-100 text-gray-600',
  chased: 'bg-blue-50 text-blue-800',
  'followed up': 'bg-amber-50 text-amber-800',
  'raised to team': 'bg-red-50 text-red-800',
}
const KIND_LABEL: Record<string, string> = { chase: 'Chase', follow_up: 'Follow-up', reminder: 'Reminder', raised: 'Raised to team' }
const orderHref = (name: string) => `/admin/orders/${encodeURIComponent(name.replace(/^#/, ''))}`

/** The chase view, reloaded when reloadKey changes (the last sync time). */
export function useChaseView(reloadKey: string): { view: ChaseView | null; error: string | null } {
  const [view, setView] = useState<ChaseView | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    fetch('/api/admin/orders/chase', { cache: 'no-store' })
      .then(async (r) => {
        const body = await r.json().catch(() => ({}))
        if (!live) return
        if (!r.ok) setError(body.error ?? 'Could not load the Flexship chase')
        else { setView(body as ChaseView); setError(null) }
      })
      .catch(() => live && setError('Could not load the Flexship chase'))
    return () => { live = false }
  }, [reloadKey])
  return { view, error }
}

/** Orders in chase messages that are ready to send (not sent, not superseded). */
export function readyChaseOrders(view: ChaseView | null): string[] {
  const names = new Set<string>()
  for (const d of view?.drafts ?? []) if (d.status !== 'sent' && !d.superseded) d.order_names.forEach((n) => names.add(n))
  return [...names]
}

/** The chase card in a dialog. */
export function FlexshipChaseDialog({ view, error, onClose }: { view: ChaseView | null; error: string | null; onClose: () => void }) {
  return (
    <Modal label="Message Flexship" className="max-w-2xl p-4 sm:p-5 max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain" onBackdrop={onClose}>
      <div className="flex items-start justify-between gap-3 mb-2">
        <h2 className="text-lg font-bold text-[#0A0A0A]">Message Flexship</h2>
        <button type="button" aria-label="Close" onClick={onClose} className="inline-flex items-center justify-center min-h-11! min-w-11 -m-2 text-gray-400 hover:text-gray-700"><X size={18} /></button>
      </div>
      <FlexshipChase view={view} error={error} />
    </Modal>
  )
}

function FlexshipChase({ view, error }: { view: ChaseView | null; error: string | null }) {

  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text)
      toast.success('Message copied')
    } catch {
      toast.error('Could not copy: select the text and copy it by hand')
    }
  }

  const count = view?.groups.reduce((n, g) => n + g.orders.length, 0) ?? 0
  return (
    <section aria-label="Flexship chase" className="space-y-3" data-testid="flexship-chase">
      {view && (
        <p className="text-xs text-gray-500" data-testid="chase-mode">
          {!view.settings.enabled ? 'Chasing is off.' : view.settings.send
            ? `Sending is ON: chases go to ${view.settings.whatsapp} on WhatsApp.`
            : `TEST MODE: nothing is sent. Messages are saved as drafts below for ${view.settings.whatsapp}.`}
          {' '}Orders stuck at Flexship are chased {view.settings.afterHours} h after they were placed, Mon–Sat {view.settings.hours} MYT, all due orders in one message.
        </p>
      )}
      {error && <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">{error}</div>}
      {view && !view.groups.length && (
        <div className="rounded-xl border border-gray-200 p-4 text-sm text-gray-500" data-testid="chase-empty">Nothing stuck at Flexship.</div>
      )}
      {!!view?.drafts.length && (
        <div className="space-y-2">
          <h3 className="text-sm font-semibold text-gray-700">Latest messages</h3>
          {view.drafts.map((d) => (
            <div key={d.id} className="rounded-xl border border-gray-200 p-3 sm:p-4" data-testid="chase-draft">
              <div className="flex flex-wrap items-center gap-2 text-xs text-gray-500 mb-2">
                <span className="font-semibold text-gray-700">{KIND_LABEL[d.kind]}</span>
                <span>{fmtDayTime(d.created_at)}</span>
                {d.superseded ? (
                  <span className="px-1.5 py-0.5 rounded bg-amber-50 text-amber-800" data-testid="chase-superseded">superseded (do not send)</span>
                ) : (
                  <span className={cn('px-1.5 py-0.5 rounded', d.status === 'sent' ? 'bg-green-50 text-green-800' : d.status === 'failed' ? 'bg-red-50 text-red-800' : 'bg-gray-100 text-gray-700')}>
                    {d.status === 'draft' ? 'draft (not sent)' : d.status === 'failed' ? 'NOT sent, kept as draft' : 'sent'}
                  </span>
                )}
                <span>{d.order_names.length} order{d.order_names.length === 1 ? '' : 's'}</span>
                {d.replied_at && <span className="text-green-700">Flexship replied {fmtDayTime(d.replied_at)}</span>}
                {d.followUpDueAt && !d.replied_at && <span data-testid="followup-due">follow-up due at {fmtDayTime(d.followUpDueAt)}</span>}
              </div>
              {d.error && <p className={cn('text-xs mb-2', d.superseded ? 'text-amber-800' : 'text-red-700')}>{d.error}</p>}
              <pre className={cn('whitespace-pre-wrap break-words text-sm text-gray-800 bg-gray-50 rounded-lg p-3 max-h-64 overflow-y-auto font-sans', d.superseded && 'opacity-60')} data-testid="chase-text">{d.message}</pre>
              {d.status !== 'sent' && !d.superseded && (
                <div className="flex flex-wrap gap-2 mt-2">
                  <button type="button" className={btnLight} onClick={() => copy(d.message)} data-testid="chase-copy"><Copy size={16} /> Copy message</button>
                  <a href={d.waLink} target="_blank" rel="noopener noreferrer" className={btnDark} data-testid="chase-wa"><MessageCircle size={16} /> Open in WhatsApp</a>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
      {!!view?.groups.length && <h3 className="text-sm font-semibold text-gray-700 pt-1">Orders waiting on Flexship ({count})</h3>}
      {view?.groups.map((g) => (
        <div key={g.stuckAt} className="rounded-xl border border-gray-200 p-3 sm:p-4" data-testid="chase-group">
          <h3 className="font-semibold text-[#0A0A0A]">{g.stuckAt} <span className="text-gray-400 font-normal">({g.orders.length})</span></h3>
          <p className="text-xs text-gray-500 mb-2">{g.ask}</p>
          <ul className="divide-y divide-gray-100">
            {g.orders.map((o) => (
              <li key={o.orderId} className="py-2" data-testid="chase-order">
                <div className="flex flex-wrap items-center gap-2">
                  <Link href={orderHref(o.orderName)} className="font-semibold underline-offset-2 hover:underline">{o.orderName}</Link>
                  <span className="text-xs text-gray-400">{o.caseNo}</span>
                  <span className={cn('text-xs px-1.5 py-0.5 rounded', STATE_STYLE[o.state])} data-testid="chase-state">{o.state}</span>
                  {o.dueAt && <span className="text-xs text-gray-500">chase due {fmtDayTime(o.dueAt)}</span>}
                </div>
                <p className="text-sm text-gray-600 break-words mt-0.5">{o.line}</p>
                {o.history.length > 0 && (
                  <p className="text-xs text-gray-500 mt-0.5">
                    {o.history.map((h, i) => <span key={i}>{i > 0 && ' · '}{KIND_LABEL[h.kind] ?? h.kind} {h.status !== 'raised' ? `(${h.status}) ` : ''}{fmtDayTime(h.at)}</span>)}
                  </p>
                )}
              </li>
            ))}
          </ul>
        </div>
      ))}
    </section>
  )
}
