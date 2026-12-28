'use client'

// /admin/orders/[orderName] — one order, for the CS / office team: the status and one plain line,
// a Paid → Packed → Shipped → Delivered progress line, the key facts and links, then "Message
// customer" / "Message Flexship" (closed until tapped) and, with an open problem, "Mark as handled"
// / "Seen". Everything else (customer line, timeline, problem history…) is under "Details".
// Links open Shopify / Flexship / courier pages to look at. The messages are filled in for a person
// to read, edit and send themselves (nothing is sent from XCMS). Labels say "problem" and
// "status"; the code keeps "case" and "stage".

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { toast } from 'sonner'
import { ArrowLeft, Check, ChevronDown, Copy, ExternalLink, Loader2, MessageCircle } from 'lucide-react'
import { cn } from '@/lib/utils'
import { fmtDay, fmtDayTime, fmtTime } from '@/lib/orders/time'
import { orderProgress, STEP_LABELS } from '@/lib/orders/progress'
import { customerMessage, waMeMessageLink, type MessageFacts, type MessageLang } from '@/lib/orders/customer-message'
import { flexshipOrderMessage, waMeLink, type ChaseItem } from '@/lib/orders/flexship-message'
import { CaseActionDialog, ChannelTag, StagePill } from './orders-dashboard'

interface Status {
  order_name: string
  channel: string
  marketplace_order_id: string | null
  ship_by_at: string | null
  stage: string
  stage_label: string
  placed_at: string | null
  paid_at: string | null
  region: 'peninsula' | 'east' | null
  is_test: boolean
  customer: { name: string | null; email: string | null; phone: string | null; ship_state: string | null }
  timeline: { at: string; source: string; kind: string; place: string | null; raw_label: string | null }[]
  late: { what: string; step: 'packed' | 'shipped' | 'delivered' | null; due_at: string; late_text: string }[]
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
  label_at: string | null
  picked_up_at: string | null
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
  /** "Open in TikTok Seller Center" / "Open in Shopee Seller Centre" (TikTok / Shopee orders). */
  seller_link: { label: string; url: string } | null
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
/** Same text as lib/orders/facts.ts PLATFORM_READ_MARKER. */
const PLATFORM_READ_MARKER = 'Platform status read'
const SOURCE_LABELS: Record<string, string> = { shopify: 'Shopify', flexship: 'Flexship', courier: 'J&T', tiktok: 'TikTok', shopee: 'Shopee' }

/** TikTok / Shopee buyers are only ever contacted in the platform chat (handbook). */
export function marketplaceChatNote(channel: string): string {
  const where = channel === 'shopee' ? 'Shopee' : 'TikTok'
  return `Reply in the ${where} chat — never type a phone number there; send the CS number picture (or the OEM number picture for custom/bulk/corporate).`
}
const btn = 'inline-flex items-center justify-center gap-2 min-h-11! px-3 py-2 rounded-lg text-sm font-medium transition-colors disabled:opacity-50'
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
    <a href={href} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-xs text-gray-500 hover:text-black hover:underline min-h-11!" data-testid={testId}>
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
      className={cn('min-h-11! min-w-12 px-3 text-sm font-medium', lang === l ? 'bg-[#0A0A0A] text-[#FFD700]' : 'bg-white text-gray-700 hover:bg-gray-50')}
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

function Progress({ s }: { s: Status }) {
  const { steps, current } = orderProgress(s)
  return (
    <ol className="grid grid-cols-4 gap-1" aria-label="Progress" data-testid="progress">
      {steps.map((st, i) => {
        const isNow = st.key === current
        const red = isNow && !!st.due_at
        return (
          <li key={st.key} className="min-w-0" data-testid={`step-${st.key}`} data-state={st.done ? 'done' : isNow ? (red ? 'late' : 'current') : 'todo'}>
            <div className="flex items-center">
              <span className={cn('flex h-6 w-6 shrink-0 items-center justify-center rounded-full border-2 text-[11px] font-bold',
                st.done ? 'border-[#0A0A0A] bg-[#0A0A0A] text-[#FFD700]' : red ? 'border-red-600 bg-red-50 text-red-700' : isNow ? 'border-[#FFD700] bg-[#FFD700] text-[#0A0A0A]' : 'border-gray-200 bg-white text-gray-400')}>
                {st.done ? <Check size={14} strokeWidth={3} /> : i + 1}
              </span>
              {i < steps.length - 1 && <span className={cn('h-0.5 flex-1', steps[i + 1].done ? 'bg-[#0A0A0A]' : 'bg-gray-200')} />}
            </div>
            <div className={cn('mt-1 text-xs font-semibold', red ? 'text-red-700' : st.done || isNow ? 'text-[#0A0A0A]' : 'text-gray-400')}>{STEP_LABELS[st.key]}</div>
            {st.done && st.at && <div className="text-[11px] leading-tight text-gray-500">{fmtDayTime(st.at)}</div>}
            {red && <div className="text-[11px] leading-tight text-red-700" data-testid="step-due">due {fmtDayTime(st.due_at!)}</div>}
          </li>
        )
      })}
    </ol>
  )
}

/** A closed-by-default card toggle (Message customer / Message Flexship). */
function Toggle({ open, onClick, testId, children }: { open: boolean; onClick: () => void; testId: string; children: React.ReactNode }) {
  return (
    <button type="button" aria-expanded={open} onClick={onClick} className={cn(open ? btnDark : btnLight)} data-testid={testId}>
      <MessageCircle size={16} /> {children}
    </button>
  )
}

const CASE_STATUS: Record<string, string> = { open: 'Open', acknowledged: 'Seen', resolved: 'Handled', auto_resolved: 'Closed automatically' }

export function OrderDetail({ orderName }: { orderName: string }) {
  const [data, setData] = useState<Detail | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [dialog, setDialog] = useState<null | { action: 'acknowledge' | 'resolve' | 'note'; id: string; caseNo: string }>(null)
  const [msg, setMsg] = useState<null | 'customer' | 'flexship'>(null)
  const [details, setDetails] = useState(false)

  const load = useCallback(async () => {
    const res = await fetch(`/api/admin/orders/${encodeURIComponent(orderName)}`, { cache: 'no-store' })
    const body = await res.json().catch(() => null)
    if (!res.ok || !body) setError(body?.error ?? `Could not load the order (HTTP ${res.status})`)
    else { setError(null); setData(body) }
  }, [orderName])

  useEffect(() => { load() }, [load])

  if (error) {
    return (
      <div className="space-y-3 max-w-3xl">
        <Link href="/admin/orders" className="inline-flex items-center gap-1 text-sm text-gray-600 hover:text-black min-h-11!" data-testid="back-to-orders"><ArrowLeft size={16} /> Orders</Link>
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800" data-testid="order-error">{error}</div>
      </div>
    )
  }
  if (!data) return <div className="flex items-center gap-2 text-sm text-gray-500"><Loader2 size={16} className="animate-spin" /> Loading…</div>

  const s = data.status
  const open = data.cases.filter((c) => c.status === 'open' || c.status === 'acknowledged')
  const closed = data.cases.filter((c) => c.status === 'resolved' || c.status === 'auto_resolved')
  const market = s.channel === 'tiktok' || s.channel === 'shopee'
  const canMessage = s.stage !== 'cancelled' && !market

  const caseCard = (c: CaseItem) => (
    <li key={c.id} className="rounded-lg border border-gray-200 p-3" data-testid="case-card">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-semibold text-[#0A0A0A]">{c.type_label}</span>
            <span className="text-xs text-gray-400">{c.case_no}</span>
            <span className={cn('text-xs px-1.5 py-0.5 rounded', c.status === 'open' ? 'bg-yellow-100 text-yellow-900' : c.status === 'acknowledged' ? 'bg-gray-100 text-gray-700' : 'bg-green-50 text-green-700')} data-testid="case-status">
              {CASE_STATUS[c.status] ?? c.status}
            </span>
          </div>
          <p className="text-sm text-gray-600 mt-1 break-words">{c.summary}</p>
        </div>
        <button type="button" className={btnLight} onClick={() => setDialog({ action: 'note', id: c.id, caseNo: c.case_no })} data-testid="detail-note">Add note</button>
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
    <div className="space-y-4 max-w-3xl">
      <Link href="/admin/orders" className="inline-flex items-center gap-1 text-sm text-gray-600 hover:text-black min-h-11!" data-testid="back-to-orders"><ArrowLeft size={16} /> Orders</Link>

      {/* Top card: order no, status, one plain line, progress */}
      <div className="bg-white rounded-xl shadow-sm p-4 space-y-3">
        <div className="flex flex-wrap items-center gap-2" data-testid="order-head">
          <h1 className="text-3xl font-bold text-[#0A0A0A] break-all">{s.order_name}</h1>
          <ChannelTag channel={s.channel} />
          <StagePill stage={s.stage} label={s.stage_label} />
          {s.is_test && <span className="text-xs text-gray-400">(Shopify test order)</span>}
          {s.sent_by_hand && <span className="rounded-full bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-800" data-testid="sent-by-hand">{s.hand_label ?? 'Sent by hand (Office)'}</span>}
        </div>
        <p className="text-sm text-gray-800" data-testid="team-line">{s.team_line}</p>
        {s.stage !== 'cancelled' && <Progress s={s} />}
      </div>

      {/* Key facts */}
      <div className="bg-white rounded-xl shadow-sm p-4 space-y-2">
        <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-3" data-testid="key-facts">
          <Fact label="Customer">{s.customer.name ?? '–'}</Fact>
          <Fact label="Contact">
            {s.customer.phone || s.customer.email ? (
              <span className="flex flex-col">
                {s.customer.phone && <a href={`tel:+${s.customer.phone}`} className="inline-flex items-center min-h-11! sm:min-h-0 text-[#0A0A0A] underline-offset-2 hover:underline" data-testid="contact-phone">+{s.customer.phone}</a>}
                {s.customer.email && <a href={`mailto:${s.customer.email}`} className="inline-flex items-center min-h-11! sm:min-h-0 break-all text-[#0A0A0A] underline-offset-2 hover:underline" data-testid="contact-email">{s.customer.email}</a>}
              </span>
            ) : '–'}
          </Fact>
          <Fact label="Tracking no">
            {s.tracking_no ? (
              <span>
                {s.tracking_link
                  ? <a href={s.tracking_link} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 min-h-11! sm:min-h-0 font-medium text-blue-700 hover:underline" data-testid="link-jt">{s.tracking_no}<ExternalLink size={12} /></a>
                  : <span data-testid="tracking-no">{s.tracking_no}</span>}
                {s.courier ? ` · ${s.courier}` : ''}
              </span>
            ) : '–'}
          </Fact>
          <Fact label="Expected delivery">{s.expected_delivery_day ? `by ${fmtDay(s.expected_delivery_day)}` : '–'}</Fact>
          {market && <Fact label={`${s.channel === 'shopee' ? 'Shopee' : 'TikTok'} ship-by`}><span data-testid="ship-by">{s.ship_by_at ? fmtDayTime(s.ship_by_at) : '–'}</span></Fact>}
        </dl>
        {(data.shopify_link || data.seller_link || s.flexship_link) && (
          <div className="flex flex-wrap gap-x-4 border-t border-gray-50 pt-1">
            {data.shopify_link && !market && <ExtLink href={data.shopify_link} testId="link-shopify">Shopify order</ExtLink>}
            {data.seller_link && <ExtLink href={data.seller_link.url} testId="link-seller">{data.seller_link.label}</ExtLink>}
            {s.flexship_link && <ExtLink href={s.flexship_link} testId="link-flexship">Flexship parcel</ExtLink>}
          </div>
        )}
      </div>

      {/* Actions */}
      {(canMessage || market || open.length > 0) && (
        <div className="space-y-3" data-testid="actions">
          {market && (
            <p className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900" data-testid="marketplace-chat-note">
              <MessageCircle size={14} className="inline -mt-0.5 mr-1" />{marketplaceChatNote(s.channel)}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            {canMessage && <Toggle open={msg === 'customer'} onClick={() => setMsg(msg === 'customer' ? null : 'customer')} testId="open-message-customer">Message customer</Toggle>}
            {data.flexship && <Toggle open={msg === 'flexship'} onClick={() => setMsg(msg === 'flexship' ? null : 'flexship')} testId="open-message-flexship">Message Flexship</Toggle>}
          </div>
          {/* Remount (drop edits) when the facts behind the message change, e.g. after a reload. */}
          {msg === 'customer' && canMessage && <div className="bg-white rounded-xl shadow-sm"><MessageCustomer key={`${customerMessage(s, 'en')}|${customerMessage(s, 'bm')}`} status={s} /></div>}
          {msg === 'flexship' && data.flexship && <div className="bg-white rounded-xl shadow-sm"><MessageFlexship key={flexshipOrderMessage(data.flexship.item)} card={data.flexship} /></div>}
          {open.length > 0 && (
            <ul className="space-y-2" data-testid="open-problems">
              {open.map((c) => (
                <li key={c.id} className="rounded-xl border border-red-100 bg-red-50/60 p-3" data-testid="open-problem">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-[#0A0A0A]">{c.type_label}</span>
                    {c.status === 'acknowledged' && <span className="text-xs px-1.5 py-0.5 rounded bg-gray-100 text-gray-700">Seen</span>}
                  </div>
                  <p className="text-sm text-gray-700 mt-0.5 break-words">{c.summary.split(' · Stuck at: ')[0]}</p>
                  <div className="flex flex-wrap items-center gap-2 mt-2">
                    <button type="button" className={btnDark} onClick={() => setDialog({ action: 'resolve', id: c.id, caseNo: c.case_no })} data-testid="detail-resolve">Mark as handled</button>
                    {c.status === 'open' && <button type="button" className={cn(btn, 'text-gray-600 hover:text-black px-2')} onClick={() => setDialog({ action: 'acknowledge', id: c.id, caseNo: c.case_no })} data-testid="detail-ack">Seen</button>}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {/* Details: closed by default */}
      <section aria-label="Details" className="bg-white rounded-xl shadow-sm">
        <button type="button" aria-expanded={details} onClick={() => setDetails((v) => !v)} className="flex w-full items-center justify-between min-h-11! px-4 py-3 text-left font-semibold text-[#0A0A0A]" data-testid="details-toggle">
          Details
          <ChevronDown size={18} className={cn('text-gray-400 transition-transform', details && 'rotate-180')} />
        </button>
        {details && (
          <div className="space-y-4 border-t border-gray-100 px-4 pb-4 pt-3" data-testid="details">
            <div className="rounded-lg bg-gray-50 px-3 py-2">
              <div className="text-[11px] uppercase tracking-wide text-gray-400">What the customer would be told</div>
              <p className="text-sm text-gray-700" data-testid="customer-line">{s.customer_line}</p>
            </div>
            {s.late.length > 0 && (
              <ul className="space-y-1" data-testid="late-list">
                {s.late.map((l) => <li key={`${l.what}-${l.step}`} className="text-sm text-red-700"><strong>{l.what}</strong> was due {fmtDayTime(l.due_at)}: {l.late_text} late</li>)}
              </ul>
            )}
            <dl className="grid grid-cols-2 sm:grid-cols-3 gap-x-4 gap-y-2">
              <Fact label="Paid">{s.paid_at ? fmtDayTime(s.paid_at) : '–'}</Fact>
              <Fact label="Ship to">{s.customer.ship_state ?? '–'}{s.region === 'east' ? ' (East)' : ''}</Fact>
              <Fact label="Flexship status">{s.sent_by_hand ? `Not shipped by Flexship${s.flexship_status ? ` (${s.flexship_status})` : ''}` : s.flexship_status ?? '–'}</Fact>
              <Fact label="Expected ship">{s.expected_ship_batch ? `${fmtDay(s.expected_ship_batch)}, ${fmtTime(s.expected_ship_batch)}` : '–'}</Fact>
              <Fact label="Address change">{s.can_change_address ? 'Still possible' : 'Too late'}</Fact>
              {data.checked_in_at && <Fact label="Checked in">{fmtDayTime(data.checked_in_at)}</Fact>}
            </dl>

            <div>
              <h2 className="text-sm font-semibold text-gray-700 mb-1">Timeline</h2>
              <ol className="space-y-2" data-testid="timeline">
                {s.timeline.length === 0 && <li className="text-sm text-gray-500">No events yet.</li>}
                {s.timeline.map((e, i) => (
                  <li key={i} className="flex gap-3 text-sm">
                    <span className="text-gray-400 whitespace-nowrap w-28 shrink-0">{fmtDayTime(e.at)}</span>
                    <span className="min-w-0 break-words">
                      {(e.source === 'tiktok' || e.source === 'shopee') && e.raw_label === PLATFORM_READ_MARKER ? (
                        // Not a scan: the tracker read the order's status / tracking on the platform.
                        <span className="text-gray-500" data-testid="platform-read-marker">{e.source === 'tiktok' ? 'TikTok' : 'Shopee'} status read (first time)</span>
                      ) : e.source === 'courier' && e.raw_label === COURIER_READ_MARKER ? (
                        // Not a scan: the courier page was read and had none yet.
                        <span className="text-gray-500" data-testid="courier-read-marker">{e.raw_label} · {market ? (s.courier ?? 'Courier') : s.courier === 'GDEX' ? 'GDEX' : 'J&T'}</span>
                      ) : (<>
                      <span className={cn('font-medium', e.kind === 'problem' || e.kind === 'refused' || e.kind === 'insufficient_stock' ? 'text-red-700' : 'text-gray-900')}>{market && e.kind === 'picked_up' ? 'Picked up by courier' : KIND_LABELS[e.kind] ?? e.kind}</span>
                      <span className="text-gray-500"> · {e.source === 'courier' && s.courier === 'GDEX' ? 'GDEX' : SOURCE_LABELS[e.source] ?? e.source}{e.place ? ` · ${e.place}` : ''}{e.raw_label && e.source !== 'courier' ? ` · ${e.raw_label}` : ''}</span>
                      </>)}
                    </span>
                  </li>
                ))}
              </ol>
            </div>

            <div className="space-y-2">
              <h2 className="text-sm font-semibold text-gray-700">Open problems <span className="text-gray-400 font-normal">({open.length})</span></h2>
              {open.length === 0 ? <p className="text-sm text-gray-500">None.</p> : <ul className="space-y-2" data-testid="open-cases">{open.map(caseCard)}</ul>}
              {closed.length > 0 && (
                <>
                  <h2 className="text-sm font-semibold text-gray-700 pt-1">Closed problems <span className="text-gray-400 font-normal">({closed.length})</span></h2>
                  <ul className="space-y-2" data-testid="closed-cases">{closed.map(caseCard)}</ul>
                </>
              )}
            </div>
          </div>
        )}
      </section>

      {dialog && <CaseActionDialog caseId={dialog.id} caseNo={dialog.caseNo} action={dialog.action} onClose={() => setDialog(null)} onDone={() => { setDialog(null); load() }} />}
    </div>
  )
}
