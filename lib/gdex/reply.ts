// "Make reply with consignment note": a normal CS draft for the thread (draft-first: Approve puts it
// in Gmail as a draft with the PDF attached, a person presses Send). The text is written by code,
// not the AI, and still goes through the CS checker (recheck) like any other draft.
import { recheck } from '@/lib/cs/actions'
import { label, loadConversation, logEvent, updateConversation, type CsDeps } from '@/lib/cs/core'
import { pickGreetingName, greetingLine } from '@/lib/cs/greeting'
import { saveDraft } from '@/lib/cs/process'
import { ALWAYS_HERE_LINE } from '@/lib/cs/prompts'
import { SIGN_OFF, type CsDraft, type CsLanguage } from '@/lib/cs/types'
import { GDEX_CN_FACT, GDEX_DATE_FACT, pickupDayText } from './draft-facts'
import { fetchPdf, loadPickup, type GdexDeps } from './pickups'

/** The customer-facing text (en / ms / zh). Only the CN, order number and pickup day vary. */
export function gdexReplyBody(p: { language: CsLanguage; greetingName: string | null; orderNo: string; cn: string; pickupDay: string }): string {
  const hi = greetingLine(p.greetingName, p.language)
  const here = ALWAYS_HERE_LINE[p.language] ?? ALWAYS_HERE_LINE.en
  if (p.language === 'ms') {
    return [
      hi, '',
      `Pickup GDEX untuk pemulangan pesanan ${p.orderNo} telah ditempah pada ${p.pickupDay}. Rider GDEX akan datang ke alamat anda untuk mengambil bungkusan.`, '',
      `Nota konsainan: ${p.cn} (dilampirkan dalam emel ini).`, '',
      'Sebelum rider datang:',
      '1. Sila bungkus stokin yang belum dipakai dalam pembungkusan asal.',
      '2. Cetak nota konsainan yang dilampirkan dan tampal pada bungkusan, atau serahkan kepada rider GDEX.', '',
      here, '', SIGN_OFF,
    ].join('\n')
  }
  if (p.language === 'zh') {
    return [
      hi, '',
      `您的订单 ${p.orderNo} 的 GDEX 退货上门取件已预约在 ${p.pickupDay}。GDEX rider 会到您的地址取件。`, '',
      `托运单号：${p.cn}（已附在此邮件中）。`, '',
      'rider 到达之前：',
      '1. 请将未使用的袜子放回原包装。',
      '2. 打印附件中的托运单并贴在包裹上，或交给 GDEX rider。', '',
      here, '', SIGN_OFF,
    ].join('\n')
  }
  return [
    hi, '',
    `Your GDEX return pickup for order ${p.orderNo} is booked for ${p.pickupDay}. The GDEX rider will come to your address to collect the parcel.`, '',
    `Consignment note: ${p.cn} (attached to this email).`, '',
    'Before the rider comes:',
    '1. Please pack the socks unused, in the original packaging.',
    '2. Print the attached consignment note and stick it on the parcel, or hand it to the GDEX rider.', '',
    here, '', SIGN_OFF,
  ].join('\n')
}

export type ReplyResult = { ok: true; message: string; checkerOk: boolean; reasons: string[] } | { ok: false; error: string }

export async function makeGdexReply(cs: CsDeps, gdex: GdexDeps, conversationId: string, pickupId: string, actor: string): Promise<ReplyResult> {
  const L = await loadConversation(cs.db, conversationId)
  if (!L) return { ok: false, error: 'Conversation not found' }
  let p = await loadPickup(cs.db, pickupId)
  if (!p || p.cs_conversation_id !== conversationId) return { ok: false, error: 'Pickup not found for this conversation' }
  if (!p.consignment_no || !['booked', 'picked_up', 'in_transit'].includes(p.status)) return { ok: false, error: 'Book the pickup first' }
  if (!p.pickup_date) return { ok: false, error: 'The pickup has no date' }
  if (!p.cn_pdf_path) {
    const r = await fetchPdf(gdex, pickupId, actor)
    if (!r.ok) return { ok: false, error: r.error }
    p = r.pickup ?? p
  }
  const { conv, messages } = L
  if (conv.shopify_order_name && conv.shopify_order_name !== p.order_no) {
    return { ok: false, error: `This conversation is about ${conv.shopify_order_name} but the pickup is for ${p.order_no}` }
  }
  const inbound = messages.filter((m) => m.direction === 'in')
  const latestFrom = inbound[inbound.length - 1]?.from_name ?? conv.customer_name
  const greet = pickGreetingName({ inboundBodies: inbound.map((m) => m.body_text ?? ''), fromName: latestFrom, orderCustomerName: p.sender_name })
  const body = gdexReplyBody({ language: conv.language, greetingName: greet.name, orderNo: p.order_no, cn: p.consignment_no!, pickupDay: pickupDayText(p.pickup_date!) })
  const facts = [
    { label: GDEX_CN_FACT, value: p.consignment_no! },
    { label: GDEX_DATE_FACT, value: pickupDayText(p.pickup_date!) },
  ]
  const topic = conv.topic ?? 'other'
  const probe = { kind: 'manual', topic, sop_key: topic, facts, actions: [], body } as unknown as CsDraft
  const check = await recheck(cs, L, probe, body)
  const d = await saveDraft(cs, L, {
    kind: 'manual', body, topic, sop_key: topic, facts, actions: [],
    checker_ok: check.ok, checker_reasons: check.reasons, status: check.ok ? 'ready' : 'blocked',
  })
  const c = await updateConversation(cs.db, conversationId, check.ok
    ? { status: 'draft_ready', needs_reason: null, last_error: null }
    : { status: 'needs_person', needs_reason: 'The checker blocked the draft' })
  await logEvent(cs.db, conversationId, 'gdex_reply', `v${d.version}: reply with GDEX consignment note ${p.consignment_no} (${check.ok ? 'checker passed' : `blocked (${check.reasons.length})`})`, actor)
  await label(cs, c, check.ok ? 'draftReady' : 'needsPerson')
  return check.ok
    ? { ok: true, message: 'Reply ready with the consignment note: check it, then Approve', checkerOk: true, reasons: [] }
    : { ok: true, message: 'Reply made, but the checker blocks it: see the reasons', checkerOk: false, reasons: check.reasons }
}
