'use client'

// /admin/orders/[orderName] — one order: summary line, timeline, cases with history, links.
// Links open Shopify / Flexship / J&T pages to look at. "Message customer" and "Message Flexship"
// fill in a WhatsApp message for a person to read, edit and send themselves (nothing is sent from
// XCMS).

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { toast } from 'sonner'
import { ArrowLeft, CheckCircle2, Copy, ExternalLink, Loader2, MessageCircle } from 'lucide-react'
import { cn } from '@/lib/utils'
import { fmtDay, fmtDayTime, fmtTime } from '@/lib/orders/time'
import { customerMessage, waMeMessageLink, type MessageFacts, type MessageLang } from '@/lib/orders/customer-message'
import { flexshipOrderMessage, waMeLink, type ChaseItem } from '@/lib/orders/flexship-message'
import { CaseActionDialog, StagePill } from './orders-dashboard'

interface Status {
  order_name: string
  stage: string
  stage_label: string
  placed_at: string | null
  paid_at: string | null
  region: 'peninsula' | 'east' | null
  is_test: boolean
  customer: { name: string | null; email: string | null; phone: string | null; ship_state: string | null }
  timeline: { at: string; source: string; kind: string; place: string | null; raw_label: string | null }[]
  late: { what: string; due_at: string; late_text: string }[]
  tracking_no: string | null
  courier: string | null
  sent_by_hand: boolean
  hand_label: string | null
  tracking_link: string | null
  flexship_link: string | null
  flexship_status: string | null
  expected_ship_batch: string | null
  expected_delivery_day: string | null
  due_at: string | null
  can_change_address: boolean
  team_line: string
  customer_line: string
  delivered_at: string | null
  sent_at: string | null
  customer_place: string | null
  delivery_late: boolean
  next_update_at: string | null
}

interface CaseItem {
  id: string
  case_no: string
  type: string
  type_label: string
  status: 'open' | 'acknowledged' | 'resolved' | 'auto_resolved'
  summary: string
  opened_at: string
  resolved_at: string | null
  promised_update_at: string | null
  history: { at: string; kind: string; body: string | null; actor: string }[]
}

interface Detail {
  status: Status
  shopify_link: string | null
  checked_in_at: string | null
  cases: CaseItem[]
  /** Set when the order is stuck at Flexship (lib/orders/chase.ts loadFlexshipCard). */
  flexship: { item: ChaseItem; whatsapp: string; shipToError: string | null; chaseLine: string } | null
}

const KIND_LABELS: Record<string, string> = {
  placed: 'Order placed', paid: 'Paid', fulfilled_in_shopify: 'Fulfilled in Shopify', imported: 'In Flexship',
  refused: 'Refused by Flexship', insufficient_stock: 'Insufficient stock', label: 'Label made', picked_up: 'Picked up by J&T',
  departed: 'Departed', arrived: 'Arrived', out_for_delivery: 'Out for delivery', delivered: 'Delivered', problem: 'Problem scan',
  cancelled: 'Cancelled / refunded',
}
/** Same text as lib/orders/facts.ts COURIER_READ_MARKER (kept here: a client file). */
const COURIER_READ_MARKER = 'Courier page read (no scans yet)'
const SOURCE_LABELS: Record<string, string> = { shopify: 'Shopify', flexship: 'Flexship', courier: 'J&T' }
const btn = 'inline-flex items-center justify-center gap-2 min-h-10 px-3 py-2 rounded-lg text-sm font-medium transition-colors disabled:opacity-50'
const btnDark = `${btn} bg-[#0A0A0A] text-[#FFD700] hover:bg-black`
const btnLight = `${btn} border border-gray-200 bg-white text-gray-700 hover:bg-gray-50`

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-[11px] uppercase tracking-wide text-gray-400">{label}</dt>
      <dd className="text-sm text-gray-800 break-words">{children}</dd>
    </div>
  )
}

function ExtLink({ href, children, testId }: { href: string; children: React.ReactNode; testId: string }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-sm font-medium text-blue-700 hover:underline min-h-10" data-testid={testId}>
      {children} <ExternalLink size={14} />
    </a>
  )
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    // Older browsers / no permission: select a hidden textarea and copy.
    const ta = document.createElement('textarea')
    ta.value = text
    ta.setAttribute('readonly', '')
    ta.style.position = 'fixed'
    ta.style.opacity = '0'
    document.body.appendChild(ta)
    ta.select()
    const ok = document.execCommand('copy')
    document.body.removeChild(ta)
    return ok
  }
}

/** "Message customer": the filled-in message, editable, in EN or BM. Nothing is sent from here. */
function MessageCustomer({ status }: { status: MessageFacts }) {
  const [lang, setLang] = useState<MessageLang>('en')
  // Edits are kept per language; switching back shows that language's edited text again.
  const [edits, setEdits] = useState<Partial<Record<MessageLang, string>>>({})
  const base = customerMessage(status, lang)
  if (base === null) return null
  const text = edits[lang] ?? base
  const setText = (v: string) => setEdits((e) => ({ ...e, [lang]: v }))
  const phone = status.customer.phone
  const wa = phone ? waMeMessageLink(phone, text) : null
  const tab = (l: MessageLang, label: string) => (
    <button
      type="button"
      onClick={() => setLang(l)}
      aria-pressed={lang === l}
      className={cn('min-h-10 min-w-12 px-3 text-sm font-medium', lang === l ? 'bg-[#0A0A0A] text-[#FFD700]' : 'bg-white text-gray-700 hover:bg-gray-50')}
      data-testid={`msg-lang-${l}`}
    >
      {label}
    </button>
  )
  return (
    <section aria-label="Message customer" className="rounded-lg border border-gray-200 p-3 space-y-2" data-testid="message-customer">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-[#0A0A0A]">Message customer</h2>
        <div className="inline-flex overflow-hidden rounded-lg border border-gray-200" role="group" aria-label="Language">
          {tab('en', 'EN')}
          {tab('bm', 'BM')}
        </div>
      </div>
      <textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        rows={Math.min(12, Math.max(5, text.split('\n').length + 1))}
        className="block w-full min-w-0 max-lg:min-h-[18rem] rounded-lg border border-gray-200 bg-gray-50 px-3 py-2 text-sm text-gray-800 focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#FFD700]"
        aria-label="Message preview (editable)"
        data-testid="msg-text"
      />
      <div className="flex flex-wrap gap-2">
        {wa && (
          <a href={wa} target="_blank" rel="noopener noreferrer" className={cn(btn, 'bg-green-600 text-white hover:bg-green-700')} data-testid="msg-open-wa">
            <MessageCircle size={16} /> Open in WhatsApp
          </a>
        )}
        <button
          type="button"
          className={btnLight}
          onClick={async () => { if (await copyText(text)) toast.success('Copied'); else toast.error('Could not copy') }}
          data-testid="msg-copy"
        >
          <Copy size={16} /> Copy message
        </button>
      </div>
      <p className="text-xs text-gray-500">Nothing is sent until you press send in WhatsApp.</p>
    </section>
  )
}

/**
 * "Message Flexship": this ONE order's message in Aisyah's group format (tags, ask, the order's
 * block, thank you), editable. For the Flexship WhatsApp group: copy and paste it there.
 */
function MessageFlexship({ card }: { card: NonNullable<Detail['flexship']> }) {
  const [text, setText] = useState(() => flexshipOrderMessage(card.item))
  const wa = waMeLink(card.whatsapp, text)
  return (
    <section aria-label="Message Flexship" className="rounded-lg border border-gray-200 p-3 space-y-2" data-testid="message-flexship">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-[#0A0A0A]">Message Flexship</h2>
        <span className="text-xs text-gray-500" data-testid="fx-stuck-at">{card.item.stuckAt}</span>
      </div>
      {card.shipToError && (
        <p className="text-xs text-amber-800" data-testid="fx-shipto-error">Could not read the address from Shopify ({card.shipToError}). Fill in Name, Phone and Address before sending.</p>
      )}
      <textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        rows={Math.min(14, Math.max(6, text.split('\n').length + 1))}
        className="block w-full min-w-0 max-lg:min-h-[18rem] rounded-lg border border-gray-200 bg-gray-50 px-3 py-2 text-sm text-gray-800 focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#FFD700]"
        aria-label="Flexship message preview (editable)"
        data-testid="fx-text"
      />
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className={btnDark}
          onClick={async () => { if (await copyText(text)) toast.success('Copied: paste it in the Flexship group'); else toast.error('Could not copy') }}
          data-testid="fx-copy"
        >
          <Copy size={16} /> Copy message
        </button>
        <a href={wa} target="_blank" rel="noopener noreferrer" className={cn(btn, 'bg-green-600 text-white hover:bg-green-700')} data-testid="fx-open-wa">
          <MessageCircle size={16} /> Open in WhatsApp
        </a>
      </div>
      <p className="text-xs text-gray-500" data-testid="fx-chase-line">{card.chaseLine}</p>
      <p className="text-xs text-gray-500">For the Flexship group: copy and paste it there. Open in WhatsApp goes to Flexship&apos;s number ({card.whatsapp}). Nothing is sent from XCMS.</p>
    </section>
  )
}

export function OrderDetail({ orderName }: { orderName: string }) {
  const [data, setData] = useState<Detail | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [dialog, setDialog] = useState<null | { action: 'acknowledge' | 'resolve' | 'note'; id: string; caseNo: string }>(null)
  const [checking, setChecking] = useState(false)

  const load = useCallback(async () => {
    const res = await fetch(`/api/admin/orders/${encodeURIComponent(orderName)}`, { cache: 'no-store' })
    const body = await res.json().catch(() => null)
    if (!res.ok || !body) setError(body?.error ?? `Could not load the order (HTTP ${res.status})`)
    else { setError(null); setData(body) }
  }, [orderName])

  useEffect(() => { load() }, [load])

  async function checkIn() {
    setChecking(true)
    const res = await fetch(`/api/admin/orders/${encodeURIComponent(orderName)}/check-in`, { method: 'POST' })
    const body = await res.json().catch(() => ({}))
    setChecking(false)
    if (!res.ok) toast.error(body.error ?? 'Could not save')
    else { toast.success('Check-in marked done'); load() }
  }

  if (error) {
    return (
      <div className="space-y-3 max-w-3xl">
        <Link href="/admin/orders" className="inline-flex items-center gap-1 text-sm text-gray-600 hover:text-black min-h-10" data-testid="back-to-orders"><ArrowLeft size={16} /> Orders</Link>
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800" data-testid="order-error">{error}</div>
      </div>
    )
  }
  if (!data) return <div className="flex items-center gap-2 text-sm text-gray-500"><Loader2 size={16} className="animate-spin" /> Loading…</div>

  const s = data.status
  const open = data.cases.filter((c) => c.status === 'open' || c.status === 'acknowledged')
  const closed = data.cases.filter((c) => c.status === 'resolved' || c.status === 'auto_resolved')

  const caseCard = (c: CaseItem) => (
    <li key={c.id} className="bg-white rounded-xl shadow-sm p-3 sm:p-4" data-testid="case-card">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-semibold text-[#0A0A0A]">{c.type_label}</span>
            <span className="text-xs text-gray-400">{c.case_no}</span>
            <span className={cn('text-xs px-1.5 py-0.5 rounded', c.status === 'open' ? 'bg-yellow-100 text-yellow-900' : c.status === 'acknowledged' ? 'bg-gray-100 text-gray-700' : 'bg-green-50 text-green-700')} data-testid="case-status">
              {c.status === 'auto_resolved' ? 'Auto-resolved' : c.status[0].toUpperCase() + c.status.slice(1)}
            </span>
          </div>
          <p className="text-sm text-gray-600 mt-1 break-words">{c.summary}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {c.status === 'open' && <button type="button" className={btnLight} onClick={() => setDialog({ action: 'acknowledge', id: c.id, caseNo: c.case_no })} data-testid="detail-ack">Acknowledge</button>}
          {(c.status === 'open' || c.status === 'acknowledged') && <button type="button" className={btnDark} onClick={() => setDialog({ action: 'resolve', id: c.id, caseNo: c.case_no })} data-testid="detail-resolve">Resolve</button>}
          <button type="button" className={btnLight} onClick={() => setDialog({ action: 'note', id: c.id, caseNo: c.case_no })} data-testid="detail-note">Add note</button>
        </div>
      </div>
      <ol className="mt-2 border-t border-gray-50 pt-2 space-y-1" data-testid="case-history">
        {c.history.map((h, i) => (
          <li key={i} className="text-xs text-gray-600 break-words">
            <span className="text-gray-400">{fmtDayTime(h.at)}</span> · {h.actor} · {h.body ?? h.kind}
          </li>
        ))}
      </ol>
    </li>
  )

  return (
    <div className="space-y-5 max-w-3xl">
      <Link href="/admin/orders" className="inline-flex items-center gap-1 text-sm text-gray-600 hover:text-black min-h-10" data-testid="back-to-orders"><ArrowLeft size={16} /> Orders</Link>

      <div className="bg-white rounded-xl shadow-sm p-4 space-y-3">
        <div className="flex flex-wrap items-center gap-2" data-testid="order-head">
          <h1 className="text-2xl font-bold text-[#0A0A0A]">{s.order_name}</h1>
          <StagePill stage={s.stage} label={s.stage_label} />
          {s.is_test && <span className="text-xs text-gray-400">(Shopify test order)</span>}
          {s.sent_by_hand && <span className="rounded-full bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-800" data-testid="sent-by-hand">{s.hand_label ?? 'Sent by hand (Office)'}</span>}
        </div>
        <p className="text-sm text-gray-800" data-testid="team-line">{s.team_line}</p>
        <div className="rounded-lg bg-gray-50 px-3 py-2">
          <div className="text-[11px] uppercase tracking-wide text-gray-400">What the customer would be told</div>
          <p className="text-sm text-gray-700" data-testid="customer-line">{s.customer_line}</p>
        </div>
        {s.late.length > 0 && (
          <ul className="space-y-1" data-testid="late-list">
            {s.late.map((l) => <li key={l.what} className="text-sm text-red-700"><strong>{l.what}</strong> was due {fmtDayTime(l.due_at)}: {l.late_text} late</li>)}
          </ul>
        )}
        <dl className="grid grid-cols-2 sm:grid-cols-3 gap-x-4 gap-y-2">
          <Fact label="Paid">{s.paid_at ? fmtDayTime(s.paid_at) : '–'}</Fact>
          <Fact label="Ship to">{s.customer.ship_state ?? '–'}{s.region === 'east' ? ' (East)' : ''}</Fact>
          <Fact label="Flexship status">{s.sent_by_hand ? `Not shipped by Flexship${s.flexship_status ? ` (${s.flexship_status})` : ''}` : s.flexship_status ?? '–'}</Fact>
          <Fact label="Tracking no">{s.tracking_no ? `${s.tracking_no}${s.courier ? ` · ${s.courier}` : ''}` : '–'}</Fact>
          <Fact label="Expected ship">{s.expected_ship_batch ? `${fmtDay(s.expected_ship_batch)}, ${fmtTime(s.expected_ship_batch)}` : '–'}</Fact>
          <Fact label="Expected delivery">{s.expected_delivery_day ? `by ${fmtDay(s.expected_delivery_day)}` : '–'}</Fact>
          <Fact label="Address change">{s.can_change_address ? 'Still possible' : 'Too late'}</Fact>
          <Fact label="Customer">{s.customer.name ?? '–'}</Fact>
          <Fact label="Contact">{[s.customer.phone ? `+${s.customer.phone}` : null, s.customer.email].filter(Boolean).join(' · ') || '–'}</Fact>
        </dl>
        <div className="flex flex-wrap gap-x-4 gap-y-1">
          {data.shopify_link && <ExtLink href={data.shopify_link} testId="link-shopify">Shopify order</ExtLink>}
          {s.flexship_link && <ExtLink href={s.flexship_link} testId="link-flexship">Flexship parcel</ExtLink>}
          {s.tracking_link && <ExtLink href={s.tracking_link} testId="link-jt">J&T tracking</ExtLink>}
        </div>
        {/* Remount (drop edits) when the facts behind the message change, e.g. after a reload. */}
        <MessageCustomer key={`${customerMessage(s, 'en')}|${customerMessage(s, 'bm')}`} status={s} />
        {data.flexship && <MessageFlexship key={flexshipOrderMessage(data.flexship.item)} card={data.flexship} />}
        {(s.stage === 'delivered' || s.stage === 'check_in_due') && !data.checked_in_at && (
          <button type="button" onClick={checkIn} disabled={checking} className={btnDark} data-testid="check-in-done">
            {checking ? <Loader2 size={16} className="animate-spin" /> : <CheckCircle2 size={16} />} Check-in done
          </button>
        )}
        {data.checked_in_at && <p className="text-sm text-green-700">Checked in {fmtDayTime(data.checked_in_at)}</p>}
      </div>

      <section aria-label="Timeline">
        <h2 className="text-lg font-bold text-[#0A0A0A] mb-2">Timeline</h2>
        <ol className="bg-white rounded-xl shadow-sm p-4 space-y-2" data-testid="timeline">
          {s.timeline.length === 0 && <li className="text-sm text-gray-500">No events yet.</li>}
          {s.timeline.map((e, i) => (
            <li key={i} className="flex gap-3 text-sm">
              <span className="text-gray-400 whitespace-nowrap w-28 shrink-0">{fmtDayTime(e.at)}</span>
              <span className="min-w-0 break-words">
                {e.source === 'courier' && e.raw_label === COURIER_READ_MARKER ? (
                  // Not a scan: the courier page was read and had none yet.
                  <span className="text-gray-500" data-testid="courier-read-marker">{e.raw_label} · {s.courier === 'GDEX' ? 'GDEX' : 'J&T'}</span>
                ) : (<>
                <span className={cn('font-medium', e.kind === 'problem' || e.kind === 'refused' || e.kind === 'insufficient_stock' ? 'text-red-700' : 'text-gray-900')}>{KIND_LABELS[e.kind] ?? e.kind}</span>
                <span className="text-gray-500"> · {e.source === 'courier' && s.courier === 'GDEX' ? 'GDEX' : SOURCE_LABELS[e.source] ?? e.source}{e.place ? ` · ${e.place}` : ''}{e.raw_label && e.source !== 'courier' ? ` · ${e.raw_label}` : ''}</span>
                </>)}
              </span>
            </li>
          ))}
        </ol>
      </section>

      <section aria-label="Cases" className="space-y-2">
        <h2 className="text-lg font-bold text-[#0A0A0A]">Open cases <span className="text-gray-400 font-normal">({open.length})</span></h2>
        {open.length === 0 ? <p className="text-sm text-gray-500">None.</p> : <ul className="space-y-2" data-testid="open-cases">{open.map(caseCard)}</ul>}
        {closed.length > 0 && (
          <>
            <h2 className="text-lg font-bold text-[#0A0A0A] pt-2">Closed cases <span className="text-gray-400 font-normal">({closed.length})</span></h2>
            <ul className="space-y-2" data-testid="closed-cases">{closed.map(caseCard)}</ul>
          </>
        )}
      </section>

      {dialog && <CaseActionDialog caseId={dialog.id} caseNo={dialog.caseNo} action={dialog.action} onClose={() => setDialog(null)} onDone={() => { setDialog(null); load() }} />}
    </div>
  )
}
