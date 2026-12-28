// The customer service pipeline for one conversation:
//   classify → link the order → order facts (customer_line only) → needs a person? →
//   draft (reply / holding / too_late / address_update) → checker → save a new draft version →
//   status + Gmail label → escalate (needs person) → auto-send (only when switched on).
// An AI error never leaves a conversation stuck in 'new': it goes to Needs person with
// "AI couldn't draft this: <reason>" and Retry / Write it myself.
import type { SupabaseClient } from '@supabase/supabase-js'
import { SHOPIFY_SKUS_PREFIX } from '@/lib/orders/shopify'
import { getOrderStatus, type OrderStatus } from '@/lib/orders/status'
import { fmtDay, fmtTime, mytDow } from '@/lib/orders/time'
import { ACK_CLOSED_EVENT, ACK_CLOSED_TEXT, ACK_PENDING_EVENT, ACK_PENDING_TEXT, isAcknowledgement, type AckInput, type AckResult } from './ack'
import { AiError, type ClassifyResult, type DraftResult } from './ai'
import { fmtAddress, missingParts, runAddressChange, type AddressOutcome } from './address'
import { runChecker } from './checker'
import {
  conversationText, currentDraft, label, loadConversation, loadSops, logEvent, sendReply, STATUS_LABEL, updateConversation,
  type CsDeps, type Loaded,
} from './core'
import { escalate } from './escalate'
import { applyReplyPromise, draftPromise, promiseFact } from './promise'
import { ensureGreeting, namesToAvoid, pickGreetingName, stripReplyWait } from './greeting'
import { confirmationSubjectOrder, linkOrder, linkSource, orderNumbersIn, quotedOrders, searchNames } from './link'
import { draftPrompt, type DraftPromptInput, type OrderFactsForAi } from './prompts'
import { bankBlock, BANK_PLACEHOLDER } from './settings'
import { firmUpdateTime, nextBatches } from './time'
import { CS_MAILBOX, ORDER_TOPICS, PROMISE_FACT, SIGN_OFF, type CsConversation, type CsDraft, type CsLanguage, type CsSop, type DraftAction, type DraftKind, type NewAddress } from './types'

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const dayTime = (d: Date) => `${WEEKDAYS[mytDow(d)]} ${fmtDay(d)}, ${fmtTime(d)}`
const dayOnly = (d: Date) => `${WEEKDAYS[mytDow(d)]} ${fmtDay(d)}`
const GREETING_SOURCE_TEXT = { sign_off: 'their sign-off', from_name: 'the email name', order_name: 'the order name', none: 'none (Hi there)' } as const
const DISPATCHED = new Set(['picked_up', 'in_transit', 'out_for_delivery', 'delivered', 'check_in_due', 'done'])
const digits = (s: string | null | undefined) => (s ?? '').replace(/\D/g, '').replace(/^60/, '0')

// ── The linked order, named once ──────────────────────────────────────────────────────────

const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
/** The phrases a reply uses for the order, by language: "your order" becomes "your order #X"; the rest get "(order #X)". */
const ORDER_PHRASES: Record<CsLanguage, { re: RegExp; order: RegExp; tag: (n: string) => string; lead: (n: string) => string }> = {
  en: { re: /\byour (order|parcel|package|return|refund|socks|delivery)\b/i, order: /^order$/i, tag: (n) => ` (order ${n})`, lead: (n) => `About your order ${n}: ` },
  ms: { re: /\b(pesanan|bungkusan|parcel|order|stokin|pemulangan|bayaran balik) (anda|awak)\b/i, order: /^(pesanan|order)$/i, tag: (n) => ` (pesanan ${n})`, lead: (n) => `Berkenaan pesanan anda ${n}: ` },
  zh: { re: /(您|你)的(订单|包裹|退货|退款|袜子)/, order: /^订单$/, tag: (n) => `（订单 ${n}）`, lead: (n) => `关于您的订单 ${n}：` },
}

/** Make sure a reply names the linked order once: insert it in the first sentence about the order (EN / BM / ZH). */
/**
 * The AI only ever gets the linked order's facts, so any other order number in its draft is a slip
 * (#28148 follow-up, 24 Dec 2026). Numbers the customer gave us stay; every other "#N" becomes the
 * linked order. Returns the numbers it replaced.
 */
export function fixOrderNumbers(body: string, linked: string, customerOrders: string[]): { body: string; replaced: string[] } {
  const want = linked.replace(/^#?/, '#')
  const keep = new Set([want, ...customerOrders.map((o) => o.replace(/^#?/, '#'))])
  const replaced: string[] = []
  const out = body.replace(/#\s?(\d{4,6})\b/g, (m, n: string) => {
    if (keep.has(`#${n}`)) return m
    replaced.push(`#${n}`)
    return want
  })
  return { body: out, replaced: [...new Set(replaced)] }
}

export function ensureOrderNamed(body: string, orderName: string, language: CsLanguage): string {
  const n = orderName.replace(/^#?/, '#')
  if (new RegExp(`(^|\\D)${esc(n.slice(1))}(\\D|$)`).test(body)) return body
  const P = ORDER_PHRASES[language] ?? ORDER_PHRASES.en
  // Skip the greeting line ("Hi Aina,") and look in the rest.
  const nl = body.indexOf('\n')
  const start = nl >= 0 && nl < 80 && /^(hi|hello|dear|hai|salam|您好|你好)|^[^\n]{0,20}(您好|你好)/i.test(body.trim()) ? nl : 0
  const rest = body.slice(start)
  const m = P.re.exec(rest)
  if (m && m.index !== undefined) {
    const end = start + m.index + m[0].length
    const word = language === 'zh' ? m[2] : m[1]
    const insert = P.order.test(word) ? ` ${n}` : P.tag(n)
    return `${body.slice(0, end)}${insert}${body.slice(end)}`
  }
  // No sentence about the order: lead the first paragraph after the greeting with it.
  const para = body.slice(start).search(/\S/)
  if (para < 0) return body
  const at = start + para
  return `${body.slice(0, at)}${P.lead(n)}${body.slice(at)}`
}

/** Does the sender match the order by email, or by a phone written in their messages? */
export function senderMatchesOrder(s: Pick<OrderStatus, 'customer'>, senderEmail: string | null, senderText: string): { emailOk: boolean; phoneOk: boolean } {
  const emailOk = !!s.customer.email && !!senderEmail && s.customer.email.toLowerCase() === senderEmail.toLowerCase()
  const ph = digits(s.customer.phone)
  const phoneOk = ph.length >= 9 && senderText.replace(/\D/g, '').includes(ph.replace(/^0/, ''))
  return { emailOk, phoneOk }
}

// ── The customer only acknowledged ("thanks", "ok noted", 👍) ─────────────────────────────
// Checked when a new customer message arrives on an existing conversation, BEFORE it is classified
// or drafted (lib/cs/poll.ts ingest calls handleAcknowledgement). The message is always stored.
//   settled (nothing open) → 'done', no draft, no escalation, no overdue alert;
//   something still pending → status unchanged, no new draft, no alert; the event says what is pending.
// A later real message reopens the conversation as normal.

/** What is still open on a conversation (empty = settled). Plain words, no customer data. */
export async function pendingWork(db: SupabaseClient, conv: CsConversation, now: Date): Promise<string[]> {
  const out: string[] = []
  if (conv.status === 'new') out.push('a customer message waiting for a draft')
  if (conv.status === 'draft_ready') out.push('a reply waiting for approval')
  if (conv.status === 'needs_person') out.push(`needs a person${conv.needs_reason ? ` (${conv.needs_reason.slice(0, 120)})` : ''}`)
  if (conv.status === 'approved_draft_in_gmail') out.push('the approved reply is still a draft in Gmail (not sent)')
  if (conv.flexship_pending) out.push('address change waiting for Flexship')
  if (conv.promised_update_at && Date.parse(conv.promised_update_at) > now.getTime()) out.push(`an update promised by ${dayTime(new Date(conv.promised_update_at))}`)
  // Open checklist items (refund, reship, pickup, address change…) on the newest live or approved draft.
  const { data } = await db.from('cs_drafts').select('actions, status').eq('conversation_id', conv.id).in('status', ['ready', 'blocked', 'approved']).order('version', { ascending: false }).limit(1)
  const open = ((data?.[0]?.actions ?? []) as DraftAction[]).filter((a) => !a.done)
  for (const a of open.slice(0, 3)) out.push(`open: ${a.label.split(':')[0].slice(0, 80)}`)
  return out
}

export interface AckOutcome { ack: boolean; closed: boolean; pending: string[]; how: AckResult['how'] }

/**
 * A new customer message (already stored) on an existing conversation: if it ONLY acknowledges,
 * close or keep the conversation without a draft. Returns ack:false when it needs normal handling.
 */
export async function handleAcknowledgement(deps: CsDeps, conv: CsConversation, msg: AckInput & { sentAt?: string }): Promise<AckOutcome> {
  const r = await isAcknowledgement(msg, deps.ai)
  if (!r.ack) return { ack: false, closed: false, pending: [], how: null }
  const pending = await pendingWork(deps.db, conv, deps.now)
  const via = r.how === 'reaction' ? ' (emoji reaction)' : r.how === 'ai' ? ' (AI check)' : ''
  if (!pending.length) {
    // Settled: done. escalated_at / overdue_alerted_at are moved on so nothing alerts for this message.
    const nowIso = deps.now.toISOString()
    const c = await updateConversation(deps.db, conv.id, {
      status: 'done', needs_reason: null, draft_missing_since: null, escalated_at: nowIso, overdue_alerted_at: nowIso,
    })
    await logEvent(deps.db, conv.id, ACK_CLOSED_EVENT, `${ACK_CLOSED_TEXT}${via}`)
    await label(deps, c, 'done')
    return { ack: true, closed: true, pending, how: r.how }
  }
  // Still pending: keep the status as it is, no draft, no alert for this message.
  await logEvent(deps.db, conv.id, ACK_PENDING_EVENT, `${ACK_PENDING_TEXT} ${pending.join('; ')}${via}`.slice(0, 400))
  return { ack: true, closed: false, pending, how: r.how }
}

export interface ProcessOptions {
  actor?: string
  /** A person's note for a redraft (Redraft button). */
  note?: string | null
  forceTopic?: string
  forceMode?: DraftPromptInput['mode']
  extra?: string | null
  extraReasons?: string[]
  flexshipPending?: boolean
  /** Skip auto-send (a draft made inside an Approve). */
  noAuto?: boolean
}

export interface ProcessResult {
  status: CsConversation['status']
  draftId: string | null
  error?: string
  autoSent?: boolean
}

function safeIso(s: string | null | undefined, now: Date): string | null {
  if (!s) return null
  const t = Date.parse(s)
  return Number.isFinite(t) && t > now.getTime() ? new Date(t).toISOString() : null
}

/** The order's Shopify SKUs ("KB-8B ×1, …"), from the Shopify 'placed' event, or null. */
function itemsOf(s: OrderStatus): string | null {
  const ev = s.timeline.find((e) => e.raw_label?.startsWith(SHOPIFY_SKUS_PREFIX))
  return ev?.raw_label ? ev.raw_label.slice(SHOPIFY_SKUS_PREFIX.length).trim() || null : null
}
const orderDay = (s: OrderStatus) => (s.placed_at ?? s.paid_at) ? dayOnly(new Date((s.placed_at ?? s.paid_at)!)) : null

function factsFor(s: OrderStatus): OrderFactsForAi {
  return {
    order_name: s.order_name,
    channel: s.channel,
    customer_line: s.customer_line,
    tracking_no: s.tracking_no,
    tracking_link: s.tracking_link,
    carrier: s.tracking_no ? s.courier : null,
    expected_ship: s.expected_ship_batch ? dayTime(new Date(s.expected_ship_batch)) : null,
    expected_delivery: s.expected_delivery_day ? dayOnly(new Date(s.expected_delivery_day)) : null,
    delivered_on: s.delivered_at ? dayOnly(new Date(s.delivered_at)) : null,
    delivery_late: s.delivery_late,
    can_change_address: s.can_change_address,
    ship_state: s.customer.ship_state,
  }
}

/** Facts the AI check must accept: the firm update time, batches, tracking + carrier, the SOP's own facts. Never new promises. */
export function allowedFactsFor(p: { firm: string; batches: string[]; status: Pick<OrderStatus, 'tracking_no' | 'tracking_link' | 'courier'> | null; sopSteps: string; promised?: string | null }): string[] {
  const out = [`Firm update time (when we update the customer): ${p.firm}`]
  if (p.promised) out.push(`Update time already promised: ${p.promised}`)
  if (p.batches.length) out.push(`Dispatch batches (2pm / 6pm working days): ${p.batches.join(' | ')}`)
  if (p.status?.tracking_no) out.push(`Tracking number: ${p.status.tracking_no}${p.status.tracking_link ? ` (${p.status.tracking_link})` : ''}`)
  if (p.status?.tracking_no && p.status.courier) out.push(`Carrier (may be named with the tracking): ${p.status.courier}`)
  out.push(`SOP facts (store hours, dispatch batches, sizes, lead times; may be stated as they are):\n${p.sopSteps.slice(0, 3000)}`)
  return out
}

/** Order numbers the customer gave us: typed in their messages / the first subject, or our confirmation they replied to. */
export function customerOrdersIn(subject: string | null, inboundText: string, quoted: string[]): string[] {
  const { hashed, bare } = orderNumbersIn(`${subject ?? ''}\n${inboundText}`)
  const conf = confirmationSubjectOrder(subject)
  return [...new Set([...(conf ? [conf] : []), ...quoted, ...hashed, ...bare])]
}

/** Mark a conversation as an AI failure (never stuck in 'new'). */
/** Did a person move this conversation back to CS (then the classifier never sends it to Not CS again)? */
async function movedBackToCs(db: SupabaseClient, convId: string): Promise<boolean> {
  const { data } = await db.from('cs_events').select('id').eq('conversation_id', convId).in('kind', ['back_to_cs', 'imported_anyway']).limit(1)
  return !!data?.length
}

async function aiFailed(deps: CsDeps, conv: CsConversation, e: unknown): Promise<ProcessResult> {
  const reason = e instanceof Error ? e.message : String(e)
  const msg = `AI couldn't draft this: ${reason}`.slice(0, 300)
  const c = await updateConversation(deps.db, conv.id, { status: 'needs_person', last_error: msg, needs_reason: msg })
  await logEvent(deps.db, conv.id, 'ai_error', msg)
  await label(deps, c, 'needsPerson')
  await escalate(deps, c, { summary: '', tried: 'Classify/draft failed after one retry', reason: msg }).catch(() => {})
  return { status: 'needs_person', draftId: null, error: msg }
}

export async function processConversation(deps: CsDeps, id: string, opts: ProcessOptions = {}): Promise<ProcessResult> {
  const L = await loadConversation(deps.db, id)
  if (!L) throw new Error('conversation not found')
  const { conv, messages } = L
  if (conv.status === 'not_cs') return { status: 'not_cs', draftId: null }
  const inbound = messages.filter((m) => m.direction === 'in')
  if (!inbound.length) return { status: conv.status, draftId: null }
  const sops = await loadSops(deps.db)
  if (!sops.length) return aiFailed(deps, conv, new AiError('no SOPs found (cs_sops is empty)'))
  const convo = conversationText(messages)
  const convoStr = convo.map((m) => `[${m.direction === 'in' ? 'CUSTOMER' : 'XOCKS'} ${m.at}]\n${m.text}`).join('\n\n')

  // 1. Classify.
  let cls: ClassifyResult
  try {
    cls = await deps.ai.classify({
      topics: sops.map((s) => ({ key: s.key, title: s.title, when_to_use: s.when_to_use })),
      subject: conv.subject ?? '',
      conversation: convoStr,
    })
  } catch (e) {
    return aiFailed(deps, conv, e)
  }
  const reasons: string[] = [...(opts.extraReasons ?? [])]
  let topic = opts.forceTopic ?? (cls.confidence === 'low' ? 'other' : cls.topic)
  let sop: CsSop | undefined = sops.find((s) => s.key === topic)
  if (!sop) {
    topic = 'other'
    sop = sops.find((s) => s.key === 'other') ?? sops[sops.length - 1]
  }
  if (cls.confidence === 'low' && !opts.forceTopic) reasons.push("AI isn't sure what this is about")
  else if (topic === 'other') reasons.push("Doesn't fit an SOP")
  if (sop.needs_person) reasons.push(`${sop.title}: always needs a person (SOP)`)
  if (cls.asks_for_human) reasons.push('Customer asked for a person')

  // Not from a customer (an automated report, internal or business mail): Not CS instead of a
  // holding reply. A backup to the email gate; never when a person moved it back to CS.
  if (cls.not_customer && !opts.noAuto && !opts.forceTopic && !opts.forceMode && !(await movedBackToCs(deps.db, conv.id))) {
    const c = await updateConversation(deps.db, conv.id, {
      status: 'not_cs', not_cs_reason: 'Not from a customer (AI: automated report / internal / business mail)', needs_reason: null, last_error: null,
    })
    await logEvent(deps.db, conv.id, 'not_cs', 'Classifier: not from a customer (automated / internal / business mail) — no draft')
    await label(deps, c, 'notCs')
    return { status: 'not_cs', draftId: null }
  }
  const names = searchNames(cls.customer_full_name, conv.customer_name)

  // 2. Link the order — only one the customer gave us (confirmation reply or a typed number), or
  //    one a person picked. Email / name matches are team-only suggestions, never in the reply.
  const inboundText = inbound.map((m) => m.body_text ?? '').join('\n')
  const firstSubject = inbound[0]?.subject ?? conv.subject ?? ''
  const quoted = await quotedOrders(deps.db, conv.id)
  let orderName = conv.shopify_order_name
  let orderTrackingId = conv.order_tracking_id
  let suggestions = conv.order_candidates ?? []
  const latest = inbound[inbound.length - 1]
  const latestNames = orderNumbersIn(`${latest.subject ?? ''}\n${latest.body_text ?? ''}`)
  const namesOther = [...latestNames.hashed, ...latestNames.bare].some((n) => n !== orderName)
  const source = await linkSource(deps.db, conv.id)
  // Kept: an order the customer gave, or a person's pick, until a new message names another order.
  // An older link made by email / name (source null) is not the customer's: it is looked at again.
  if (!orderName || namesOther || source === null || source === 'none') {
    const link = await linkOrder(
      deps.db,
      { subjects: [firstSubject], text: inboundText, quotedOrders: quoted, email: conv.customer_email, names, now: deps.now },
      { byEmail: deps.shopifyByEmail ?? null, byName: deps.shopifyByName ?? null },
    )
    const keepPick = !link.orderName && source === 'person_picked' && !!orderName
    if (!keepPick) {
      const sugg = link.suggestions.filter((n) => n !== link.orderName)
      const changed = link.orderName !== conv.shopify_order_name || sugg.join() !== (conv.order_candidates ?? []).join() || source === null
      orderName = link.orderName
      orderTrackingId = link.orderTrackingId
      suggestions = sugg
      // How it was linked (order numbers only, never names): the page and later runs read it.
      if (changed) {
        await logEvent(deps.db, conv.id, 'order_linked', link.orderName ? `${link.how}: ${link.orderName}` : sugg.length ? `none (team suggestions ${sugg.join(', ')})` : 'none')
      }
    }
  }

  // 3. Order facts (customer_line only; never team_line).
  let status: OrderStatus | null = null
  if (orderName) {
    const r = await getOrderStatus({ orderName }, { db: deps.db, now: deps.now, targets: deps.targets })
    status = r.orders[0] ?? null
  }
  let senderMatches = true
  if (status) {
    const { emailOk, phoneOk } = senderMatchesOrder(status, conv.customer_email, inboundText)
    senderMatches = emailOk || phoneOk || !status.customer.email
    if (!senderMatches) {
      reasons.push(`Order ${status.order_name} is under a different email/phone: check it's the same customer`)
      status = null // facts withheld from the reply
    }
  }
  if (status && ['where_is_my_order', 'not_shipped'].includes(topic)) {
    const stuck = status.stage === 'refused' || /insufficient/i.test(status.flexship_status ?? '') ||
      status.open_cases.some((c) => ['refused_by_flexship', 'insufficient_stock', 'fulfilled_not_shipped', 'flexship_link_down'].includes(c.type))
    if (stuck) reasons.push('Order is stuck (refused / stock / not in the dispatch list): a person sorts it')
  }

  // 4. Mode.
  let mode: DraftPromptInput['mode'] = opts.forceMode ?? (reasons.length ? 'holding' : 'reply')
  const extra = opts.extra ?? null
  if (topic === 'change_address' && !opts.forceMode && status && !status.can_change_address) {
    mode = 'too_late'
    if (DISPATCHED.has(status.stage)) reasons.push('Address change asked after dispatch')
  }
  if (topic === 'change_address' && mode === 'reply' && !status && orderName) reasons.push('Order not in the tracker yet')

  // 5. Draft.
  const firm = firmUpdateTime(deps.now, deps.settings.firstReplyHours)
  const batches = nextBatches(deps.now, deps.targets.dispatchBatches, 3)
  const statusInstants = status
    ? [status.expected_ship_batch, status.expected_delivery_day, status.delivered_at, status.sent_at, status.next_update_at, status.placed_at ?? status.paid_at].filter(Boolean).map((s) => new Date(s!))
    : []
  const allowedInstants = [...batches, firm, ...statusInstants]
  const allowedDates = [...new Set([...batches.map(dayTime), dayTime(firm), ...(status ? [factsFor(status).expected_ship, factsFor(status).expected_delivery, factsFor(status).delivered_on, orderDay(status)].filter(Boolean) as string[] : [])])]
  const openBefore = mode !== 'reply' || reasons.length > 0
  // Who we greet: the name they sign with, else a person-like From name, else the order's first name,
  // else "Hi there". Their other names (order / email) are never used in the reply.
  const latestFrom = latest.from_name ?? conv.customer_name
  const greet = pickGreetingName({ inboundBodies: inbound.map((m) => m.body_text ?? ''), fromName: latestFrom, orderCustomerName: status?.customer.name ?? null })
  const avoidNames = namesToAvoid(greet.name, [latestFrom, conv.customer_name, status?.customer.name, cls.customer_full_name])
  const promptBase: DraftPromptInput = {
    mode,
    language: cls.language,
    sop: { key: sop.key, title: sop.title, steps: sop.steps, allowed_promises: sop.allowed_promises },
    conversation: convo,
    greetingName: greet.name,
    stockFacts: null, // no live stock check exists yet
    order: status ? factsFor(status) : null,
    allowedDates,
    firmUpdate: dayTime(firm),
    note: opts.note ?? null,
    extra,
    issueOpen: openBefore,
  }
  let d: DraftResult
  try {
    d = await deps.ai.draft(draftPrompt(promptBase))
  } catch (e) {
    return aiFailed(deps, conv, e)
  }
  const checkOrder = status?.order_name ?? (orderName && senderMatches ? orderName : null)
  const customerOrders = customerOrdersIn(firstSubject, inboundText, quoted)
  const orderFixes = new Set<string>()
  const shape = (raw: string) => {
    let b = raw.replace(BANK_PLACEHOLDER, bankBlock(deps.settings)).trim()
    // Never "We'll check your reply by <time>" (promised_update_at is still kept internally).
    b = stripReplyWait(b)
    b = ensureGreeting(b, greet.name, cls.language)
    if (checkOrder) {
      // A wrong order number becomes the linked order; with no linked order the checker blocks it.
      const f = fixOrderNumbers(b, checkOrder, customerOrders)
      for (const r of f.replaced) orderFixes.add(r)
      b = ensureOrderNamed(f.body, checkOrder, cls.language)
    }
    return b
  }
  const allowedFacts = allowedFactsFor({ firm: dayTime(firm), batches: batches.map(dayTime), status, sopSteps: sop.steps })
  const checkFor = (draft: DraftResult, b: string) => runChecker(
    deps.ai,
    {
      body: b, language: cls.language, topic, orderName: checkOrder, customerOrders,
      issueOpen: openBefore || draft.needs_person || draft.actions.length > 0,
      carrier: status?.tracking_no ? status.courier : null, allowedFacts,
      allowedPromises: sop.allowed_promises, allowedInstants,
      allowedText: `${sop.steps}\n${inboundText}`,
      customerEmail: conv.customer_email, customerPhone: status?.customer.phone ?? null, trackingNo: status?.tracking_no ?? null,
      settings: deps.settings, now: deps.now,
      greetingName: greet.name, avoidNames, stockChecked: false,
    },
    convoStr,
    allowedDates,
  )

  // 6. Check; blocked → one rewrite with the checker's reasons ("fix only these"), checked again.
  let body = shape(d.body)
  let check = await checkFor(d, body)
  let rewrite: 'none' | 'fixed' | 'still_blocked' | 'ai_error' = 'none'
  if (!check.ok) {
    const first = { d, body, check }
    try {
      const d2 = await deps.ai.draft(draftPrompt({ ...promptBase, rewrite: { body, reasons: check.reasons } }))
      const body2 = shape(d2.body)
      const check2 = await checkFor(d2, body2)
      if (check2.ok) {
        d = d2; body = body2; check = check2; rewrite = 'fixed'
      } else {
        // Still blocked: the rewrite is shown, with both reason lists.
        d = d2; body = body2; rewrite = 'still_blocked'
        check = { ok: false, reasons: [...new Set([...check2.reasons, ...first.check.reasons.map((r) => `First draft: ${r}`)])] }
      }
    } catch {
      // AI error on the rewrite: keep the first blocked draft.
      rewrite = 'ai_error'
    }
  }
  // The update time this draft means to give stays ON THE DRAFT (rule 1, #28148): it becomes the
  // conversation's promise only when the draft is really sent and the sent text names it.
  const promised = mode !== 'reply' ? firm.toISOString() : safeIso(d.promised_update_at, deps.now)
  const facts = [...d.facts.filter((f) => f.label !== PROMISE_FACT), ...promiseFact(promised)]
  const actions: DraftAction[] = d.actions.map((a) => ({ key: a.key, label: a.label, done: false }))
  if (topic === 'change_address' && mode === 'reply' && d.address) {
    const missing = missingParts(d.address)
    if (!missing.length && status) {
      const addr: NewAddress = { ...d.address, name: d.address.name || conv.customer_name || '', phone: d.address.phone || '' }
      actions.unshift({ key: 'change_address', label: `Change the address (Shopify, then Flexship if packed there): ${fmtAddress(addr)}`, done: false, address: addr })
    }
  }
  if (d.needs_person && d.needs_person_reason) reasons.push(`AI: ${d.needs_person_reason}`)
  else if (d.needs_person) reasons.push('AI says a person must decide')

  // 7. Save a new version; older live drafts are superseded.
  const kind: DraftKind = mode === 'reply' ? 'reply' : mode
  const saved = await saveDraft(deps, L, {
    kind, body, topic, sop_key: sop.key, facts, actions, checker_ok: check.ok, checker_reasons: check.reasons,
    status: check.ok ? 'ready' : 'blocked',
  })
  const needsPerson = reasons.length > 0 || !check.ok
  const needsReason = [...new Set(reasons)].join(' · ') || (!check.ok ? 'The checker blocked the draft' : null)
  const nextStatus = needsPerson ? 'needs_person' : 'draft_ready'
  let c = await updateConversation(deps.db, conv.id, {
    topic, language: cls.language, is_angry: cls.is_angry, asks_for_human: cls.asks_for_human,
    status: nextStatus, needs_reason: needsReason, last_error: null,
    shopify_order_name: status?.order_name ?? orderName, order_tracking_id: status ? orderTrackingId : senderMatches ? orderTrackingId : null,
    order_candidates: status ? [] : suggestions,
    ...(opts.flexshipPending !== undefined ? { flexship_pending: opts.flexshipPending } : {}),
  })
  await logEvent(deps.db, conv.id, 'classified', `${topic} (${cls.confidence}), ${cls.language.toUpperCase()}${cls.is_angry ? ', angry' : ''}${cls.asks_for_human ? ', asks for a person' : ''}: ${cls.summary.slice(0, 200)}`)
  const rewriteNote = rewrite === 'fixed' ? ', after one rewrite' : rewrite === 'still_blocked' ? ', still blocked after one rewrite' : rewrite === 'ai_error' ? ', rewrite failed (AI error): first draft kept' : ''
  await logEvent(deps.db, conv.id, 'drafted', `v${saved.version} ${kind}: ${check.ok ? 'checker passed' : `blocked (${check.reasons.length})`}${rewriteNote}, greeting from ${GREETING_SOURCE_TEXT[greet.source]} → ${nextStatus}${opts.note ? ' (redraft with a note)' : ''}`, opts.actor ?? 'system')
  if (orderFixes.size && checkOrder) await logEvent(deps.db, conv.id, 'order_fixed', `Draft named ${[...orderFixes].join(', ')}: changed to the linked order ${checkOrder}`)
  await label(deps, c, STATUS_LABEL[nextStatus])
  if (needsPerson) {
    await escalate(deps, c, {
      summary: cls.summary,
      tried: `Drafted a ${kind === 'reply' ? 'reply' : `${kind.replace('_', ' ')} reply`} (${check.ok ? 'passed the checker' : `blocked: ${check.reasons.slice(0, 3).join('; ')}`})`,
      reason: needsReason ?? 'Needs a person',
      draftUpdateAt: promised,
    }).catch((e) => logEvent(deps.db, conv.id, 'escalate_error', (e as Error).message.slice(0, 160)))
    c = (await loadConversation(deps.db, conv.id))!.conv
  }

  // 8. Auto (only when switched on for this topic).
  let autoSent = false
  if (!opts.noAuto) autoSent = await maybeAutoSend(deps, c, saved, sop, needsPerson)
  const after = autoSent ? (await loadConversation(deps.db, conv.id))!.conv.status : c.status
  return { status: after, draftId: saved.id, autoSent }
}

export async function saveDraft(
  deps: CsDeps,
  L: Loaded,
  d: Pick<CsDraft, 'kind' | 'body' | 'topic' | 'sop_key' | 'facts' | 'actions' | 'checker_ok' | 'checker_reasons' | 'status'> & { edited?: boolean; gmail_draft_id?: string | null },
): Promise<CsDraft> {
  const { data: last } = await deps.db.from('cs_drafts').select('version, gmail_draft_id').eq('conversation_id', L.conv.id).order('version', { ascending: false }).limit(1)
  const version = ((last?.[0]?.version as number) ?? 0) + 1
  await deps.db.from('cs_drafts').update({ status: 'superseded' }).eq('conversation_id', L.conv.id).in('status', ['ready', 'blocked'])
  // Keep using XCMS's Gmail draft in this thread (updated on the next Approve).
  const { data: prev } = await deps.db.from('cs_drafts').select('gmail_draft_id').eq('conversation_id', L.conv.id).not('gmail_draft_id', 'is', null).order('version', { ascending: false }).limit(1)
  const { data, error } = await deps.db.from('cs_drafts').insert({
    conversation_id: L.conv.id, version, kind: d.kind, body: d.body, topic: d.topic, sop_key: d.sop_key, facts: d.facts, actions: d.actions,
    checker_ok: d.checker_ok, checker_reasons: d.checker_reasons, status: d.status, edited: d.edited ?? false,
    gmail_draft_id: d.gmail_draft_id ?? (prev?.[0]?.gmail_draft_id as string | undefined) ?? null,
  }).select('*')
  if (error || !data?.length) throw new Error(`draft not saved: ${error?.message ?? 'no row'}`)
  return data[0] as CsDraft
}

// ── Auto-send ─────────────────────────────────────────────────────────────────────────────

export async function autoSafety(deps: CsDeps, conv: CsConversation): Promise<string | null> {
  if (conv.sender_kind !== 'person') return `Never auto-reply to ${conv.sender_kind.replace('_', '-')} senders`
  const since10 = new Date(deps.now.getTime() - 10 * 60_000).toISOString()
  const since24 = new Date(deps.now.getTime() - 24 * 3600_000).toISOString()
  const { data } = await deps.db.from('cs_events').select('at').eq('conversation_id', conv.id).eq('kind', 'auto_sent').gte('at', since24)
  const at = (data ?? []).map((r) => r.at as string)
  if (at.some((t) => t >= since10)) return 'Auto-reply limit: 1 per thread per 10 minutes'
  if (at.length >= 3) return 'Auto-reply limit: 3 per thread per day'
  return null
}

async function maybeAutoSend(deps: CsDeps, conv: CsConversation, draft: CsDraft, sop: CsSop, needsPerson: boolean): Promise<boolean> {
  const s = deps.settings
  if (s.sendMode !== 'send' || s.paused || !sop.auto_send || !deps.gmail) return false
  if (draft.status !== 'ready') return false
  // A topic on auto that needs a person gets an automatic HOLDING reply only.
  if (needsPerson && draft.kind !== 'holding') return false
  const unsafe = await autoSafety(deps, conv)
  if (unsafe) {
    await updateConversation(deps.db, conv.id, { status: 'needs_person', needs_reason: unsafe })
    await logEvent(deps.db, conv.id, 'auto_skipped', unsafe)
    await label(deps, conv, 'needsPerson')
    return false
  }
  // change_address on auto: do the change first; the confirmation goes only on success.
  const addr = draft.actions.find((a) => a.key === 'change_address' && a.address && !a.done)
  if (addr) {
    let r: AddressStepResult
    try {
      r = await runAddressStep(deps, conv.id, draft, 'auto')
    } catch (e) {
      const msg = `Auto address change not run: ${(e as Error).message.slice(0, 160)}`
      const c = await updateConversation(deps.db, conv.id, { status: 'needs_person', needs_reason: msg })
      await logEvent(deps.db, conv.id, 'address_error', msg, 'auto')
      await label(deps, c, 'needsPerson')
      return false
    }
    if (!r.deliver) return false
    draft = r.deliver
  }
  return sendNow(deps, conv.id, draft, 'auto', needsPerson)
}

/** Send a checked draft in the thread (auto). Failure: retry once, then Needs person. */
export async function sendNow(deps: CsDeps, convId: string, draft: CsDraft, actor: string, stillNeedsPerson: boolean): Promise<boolean> {
  const L = (await loadConversation(deps.db, convId))!
  try {
    const sent = await sendReply(deps.gmail!, L.conv, L.messages, draft.body)
    await deps.db.from('cs_messages').upsert({
      conversation_id: convId, gmail_message_id: sent.id, direction: 'out', from_email: CS_MAILBOX, from_name: 'Xocks',
      sent_at: deps.now.toISOString(), subject: L.conv.subject, body_text: draft.body,
    }, { onConflict: 'gmail_message_id', ignoreDuplicates: true })
    await deps.db.from('cs_drafts').update({ status: 'approved', approved_at: deps.now.toISOString() }).eq('id', draft.id)
    const c = await updateConversation(deps.db, convId, {
      status: stillNeedsPerson ? 'needs_person' : 'replied', last_reply_at: deps.now.toISOString(), draft_missing_since: null,
    })
    await logEvent(deps.db, convId, 'auto_sent', `v${draft.version} ${draft.kind} sent automatically`, actor)
    // The promise counts now that the customer has it, and only if the sent text names it.
    await applyReplyPromise(deps.db, c, { body: draft.body, sentAt: deps.now.toISOString(), intended: draftPromise(draft.facts), via: 'reply sent automatically' })
    await label(deps, c, stillNeedsPerson ? 'needsPerson' : 'done')
    return true
  } catch (e) {
    const msg = `Auto send failed: ${(e as Error).message.slice(0, 160)}`
    const c = await updateConversation(deps.db, convId, { status: 'needs_person', needs_reason: msg })
    await logEvent(deps.db, convId, 'auto_send_failed', msg, actor)
    await label(deps, c, 'needsPerson')
    await escalate(deps, c, { summary: '', tried: 'Sent automatically, retried once', reason: msg }).catch(() => {})
    return false
  }
}

// ── Address step (Approve while testing; auto for change_address) ────────────────────────

export interface AddressStepResult { deliver: CsDraft | null; outcome: AddressOutcome | null; message: string }

export async function runAddressStep(deps: CsDeps, convId: string, draft: CsDraft, actor: string): Promise<AddressStepResult> {
  const L = (await loadConversation(deps.db, convId))!
  const idx = draft.actions.findIndex((a) => a.key === 'change_address' && a.address && !a.done)
  if (idx < 0) return { deliver: draft, outcome: null, message: '' }
  if (!deps.address) throw new Error('Address changes are not set up on this server')
  if (!L.conv.shopify_order_name) throw new Error('No order linked: pick the order first')
  const address = draft.actions[idx].address!
  const outcome = await runAddressChange(deps.db, deps.address, {
    conversationId: convId, orderName: L.conv.shopify_order_name, address, senderEmail: L.conv.customer_email,
    senderText: L.messages.filter((m) => m.direction === 'in').map((m) => m.body_text ?? '').join('\n'), actor,
  })
  const shopifyDone = outcome.kind === 'ok' || outcome.kind === 'partial'
  const actions = draft.actions.map((a, i) => (i === idx && shopifyDone ? { ...a, done: true, done_by: actor, done_at: deps.now.toISOString() } : a))
  if (outcome.kind === 'partial') {
    actions.push({ key: 'flexship_updated', label: `Flexship updated (message Flexship: ${L.conv.shopify_order_name}, DO ${outcome.doId ?? '?'}, new address)`, done: false, address })
  }
  await deps.db.from('cs_drafts').update({ actions }).eq('id', draft.id)
  const full = fmtAddress(address)
  switch (outcome.kind) {
    case 'ok':
      await updateConversation(deps.db, convId, { flexship_pending: false })
      return { deliver: { ...draft, actions }, outcome, message: outcome.flexship === 'updated' ? 'Address changed in Shopify and Flexship' : 'Address changed in Shopify (not in Flexship yet)' }
    case 'partial': {
      await deps.db.from('cs_drafts').update({ status: 'superseded' }).eq('id', draft.id)
      await processConversation(deps, convId, {
        actor, forceTopic: 'change_address', forceMode: 'address_update', noAuto: true, flexshipPending: true,
        extra: `The new address (confirm it in full): ${full}`,
        extraReasons: [`Flexship address not updated (${outcome.reason}): message Flexship, then tick "Flexship updated"`],
      })
      await carryActions(deps, convId, actions)
      return { deliver: null, outcome, message: 'Shopify changed; Flexship NOT updated. A new reply is ready and the Message Flexship card is open.' }
    }
    case 'mismatch':
      await deps.db.from('cs_drafts').update({ status: 'superseded' }).eq('id', draft.id)
      await processConversation(deps, convId, { actor, forceTopic: 'change_address', forceMode: 'holding', noAuto: true, extraReasons: [`Address not changed: ${outcome.reason}`] })
      return { deliver: null, outcome, message: `Address NOT changed: ${outcome.reason}. A holding reply is ready.` }
    case 'too_late':
    case 'failed':
      await deps.db.from('cs_drafts').update({ status: 'superseded' }).eq('id', draft.id)
      await processConversation(deps, convId, {
        actor, forceTopic: 'change_address', forceMode: 'too_late', noAuto: actor !== 'auto',
        extraReasons: outcome.kind === 'failed' ? [`Address change failed: ${outcome.reason}`] : outcome.dispatched ? ['Address change asked after dispatch'] : [],
      })
      return { deliver: null, outcome, message: `Address NOT changed (${outcome.reason}). The confirmation was not sent; a "can't change now" reply is ready.` }
  }
}

async function carryActions(deps: CsDeps, convId: string, actions: DraftAction[]) {
  const L = (await loadConversation(deps.db, convId))!
  const d = currentDraft(L.drafts)
  if (!d) return
  const keep = actions.filter((a) => a.key === 'change_address' || a.key === 'flexship_updated')
  await deps.db.from('cs_drafts').update({ actions: [...keep, ...d.actions.filter((a) => a.key !== 'change_address')] }).eq('id', d.id)
}
