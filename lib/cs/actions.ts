// What a person can do on a conversation (/admin/cs/<id>). Every action is a cs_events row.
// Approve → the reply becomes a Gmail draft in the thread (never sent from here); a
// change_address action runs FIRST and the confirmation is saved only on success.
import { getOrderStatus } from '@/lib/orders/status'
import { fmtDay, fmtTime, mytDow } from '@/lib/orders/time'
import { runChecker } from './checker'
import {
  conversationText, currentDraft, label, loadConversation, logEvent, putGmailDraft, updateConversation,
  type CsDeps, type Loaded,
} from './core'
import { gdexAttachments, gdexCheckExtras } from '@/lib/gdex/draft-facts'
import { gmailThreadLink } from './gmail'
import type { MailAttachment } from './mime'
import { quotedOrders } from './link'
import { allowedFactsFor, customerOrdersIn, processConversation, runAddressStep, saveDraft } from './process'
import { firmUpdateTime, nextBatches } from './time'
import { SIGN_OFF, type CsDraft, type CsSop } from './types'

export type CsAction =
  | { action: 'approve'; body?: string; override?: boolean }
  | { action: 'edit'; body: string }
  | { action: 'redraft'; note?: string }
  | { action: 'reject'; reason: string }
  | { action: 'hand_to_person'; note?: string }
  | { action: 'done' }
  | { action: 'not_cs' }
  | { action: 'back_to_cs' }
  | { action: 'tick'; key: string; done: boolean }
  | { action: 'write_myself' }
  | { action: 'retry' }
  | { action: 'pick_order'; orderName: string }

export interface ActionResult {
  ok: boolean
  message: string
  error?: string
  /** The checker's reasons when an edit/approve is blocked (UI offers "Approve anyway"). */
  reasons?: string[]
  gmailLink?: string
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const dayTime = (d: Date) => `${WEEKDAYS[mytDow(d)]} ${fmtDay(d)}, ${fmtTime(d)}`
const fail = (error: string, extra: Partial<ActionResult> = {}): ActionResult => ({ ok: false, message: error, error, ...extra })

/** Re-run the checker on a body a person wrote or changed. */
export async function recheck(deps: CsDeps, L: Loaded, draft: CsDraft, body: string) {
  const { data: sopRow } = await deps.db.from('cs_sops').select('*').eq('key', draft.sop_key ?? L.conv.topic ?? 'other').maybeSingle()
  const sop = sopRow as CsSop | null
  const status = L.conv.shopify_order_name
    ? (await getOrderStatus({ orderName: L.conv.shopify_order_name }, { db: deps.db, now: deps.now, targets: deps.targets })).orders[0] ?? null
    : null
  const firm = firmUpdateTime(deps.now, deps.settings.firstReplyHours)
  const batches = nextBatches(deps.now, deps.targets.dispatchBatches, 3)
  const instants = [
    ...batches, firm,
    ...[L.conv.promised_update_at, status?.expected_ship_batch, status?.expected_delivery_day, status?.delivered_at, status?.sent_at, status?.next_update_at]
      .filter(Boolean).map((s) => new Date(s!)),
  ]
  const inbound = L.messages.filter((m) => m.direction === 'in')
  const inboundText = inbound.map((m) => m.body_text ?? '').join('\n')
  if (status?.placed_at ?? status?.paid_at) instants.push(new Date((status.placed_at ?? status.paid_at)!))
  const convo = conversationText(L.messages).map((m) => `[${m.direction === 'in' ? 'CUSTOMER' : 'XOCKS'} ${m.at}]\n${m.text}`).join('\n\n')
  const firstSubject = inbound[0]?.subject ?? L.conv.subject ?? ''
  const openActions = draft.actions.some((x) => !x.done)
  // A GDEX return pickup reply: GDEX's name, the CN and the pickup date are facts here.
  const gdex = await gdexCheckExtras(deps.db, draft.facts)
  const promisedLater = !!L.conv.promised_update_at && Date.parse(L.conv.promised_update_at) > deps.now.getTime()
  return runChecker(
    deps.ai,
    {
      body, language: L.conv.language, topic: draft.topic ?? L.conv.topic ?? 'other', orderName: L.conv.shopify_order_name,
      customerOrders: customerOrdersIn(firstSubject, inboundText, await quotedOrders(deps.db, L.conv.id)),
      issueOpen: draft.kind !== 'reply' || L.conv.status === 'needs_person' || openActions || promisedLater,
      carrier: gdex ? gdex.carrier : status?.tracking_no ? status.courier : null,
      allowedFacts: [
        ...allowedFactsFor({
          firm: dayTime(firm), batches: batches.map(dayTime), status, sopSteps: sop?.steps ?? '',
          promised: L.conv.promised_update_at ? dayTime(new Date(L.conv.promised_update_at)) : null,
        }),
        ...(gdex?.facts ?? []),
      ],
      allowedPromises: [...(sop?.allowed_promises ?? []), ...(gdex?.promises ?? [])], allowedInstants: instants,
      allowedText: `${sop?.steps ?? ''}\n${inboundText}\n${draft.body}\n${gdex?.text ?? ''}`,
      customerEmail: L.conv.customer_email, customerPhone: status?.customer.phone ?? null, trackingNo: gdex ? gdex.trackingNo : status?.tracking_no ?? null,
      settings: deps.settings, now: deps.now,
    },
    convo,
    instants.map(dayTime),
  )
}

export async function runAction(deps: CsDeps, id: string, a: CsAction, actor: string): Promise<ActionResult> {
  const L = await loadConversation(deps.db, id)
  if (!L) return fail('Conversation not found')
  const { conv } = L
  const draft = currentDraft(L.drafts)
  const log = (kind: string, body: string) => logEvent(deps.db, id, kind, body, actor)

  switch (a.action) {
    case 'edit': {
      if (!draft) return fail('No draft to edit: press Redraft or Write it myself')
      const body = a.body.trim()
      if (!body) return fail('The reply is empty')
      const check = await recheck(deps, L, draft, body)
      await deps.db.from('cs_drafts').update({
        body, edited: true, checker_ok: check.ok, checker_reasons: check.reasons, status: check.ok ? 'ready' : 'blocked', check_overridden: false,
      }).eq('id', draft.id)
      await log('edited', `v${draft.version} edited: ${check.ok ? 'checker passed' : `blocked (${check.reasons.length})`}`)
      if (check.ok && conv.status === 'needs_person' && (conv.needs_reason === 'The checker blocked the draft' || draft.kind === 'manual') && !conv.flexship_pending) {
        const c = await updateConversation(deps.db, id, { status: 'draft_ready', needs_reason: null, last_error: null })
        await label(deps, c, 'draftReady')
      }
      return check.ok ? { ok: true, message: 'Saved: checker passed' } : { ok: true, message: 'Saved, but the checker blocks it', reasons: check.reasons }
    }

    case 'approve': {
      if (!draft) return fail('No draft to approve')
      if (!deps.gmail) return fail('Gmail is not connected: Customer service → Settings → Connect Gmail, then Approve again')
      let d = draft
      if (a.body !== undefined && a.body.trim() !== draft.body.trim()) {
        const r = await runAction(deps, id, { action: 'edit', body: a.body }, actor)
        if (!r.ok) return r
        d = currentDraft((await loadConversation(deps.db, id))!.drafts) ?? draft
      }
      if (d.status === 'blocked' && !a.override) {
        return fail('The checker blocked this reply: fix it, or press "Approve anyway"', { reasons: d.checker_reasons })
      }
      if (d.status === 'blocked') {
        await deps.db.from('cs_drafts').update({ check_overridden: true }).eq('id', d.id)
        await log('approve_anyway', `v${d.version}: approved over the checker (${d.checker_reasons.slice(0, 3).join('; ')})`)
      }
      // The address change first; the confirmation is saved only on success.
      if (d.actions.some((x) => x.key === 'change_address' && x.address && !x.done)) {
        let r
        try {
          r = await runAddressStep(deps, id, d, actor)
        } catch (e) {
          await log('address_error', (e as Error).message.slice(0, 200))
          return fail(`Address not changed: ${(e as Error).message}`)
        }
        if (!r.deliver) return { ok: false, message: r.message, error: r.message }
        d = r.deliver
      }
      const fresh = (await loadConversation(deps.db, id))!
      // A GDEX pickup reply carries the consignment note PDF.
      let attachments: MailAttachment[]
      try {
        attachments = await gdexAttachments(deps.db, d.facts)
      } catch (e) {
        return fail(`Not approved: ${(e as Error).message}`)
      }
      let gmailId: string
      try {
        gmailId = await putGmailDraft(deps.gmail, fresh.conv, fresh.messages, d.body, d.gmail_draft_id, attachments)
      } catch (e) {
        const msg = `Gmail draft not saved: ${(e as Error).message.slice(0, 160)}`
        await log('gmail_error', msg)
        return fail(`${msg}. Try Approve again; if Gmail is disconnected, reconnect in Settings.`)
      }
      const { data: saved, error: saveErr } = await deps.db.from('cs_drafts').update({
        status: 'approved', gmail_draft_id: gmailId, approved_by: actor, approved_at: deps.now.toISOString(), body: d.body,
      }).eq('id', d.id).select('id')
      if (saveErr || !saved?.length) {
        const msg = `The Gmail draft was made but XCMS could not record it: ${saveErr?.message ?? 'no row'}`
        await log('gmail_error', msg.slice(0, 200))
        return fail(`${msg}. Open Gmail to check the draft, then reload.`)
      }
      const holding = conv.status === 'needs_person' && (d.kind === 'holding' || conv.flexship_pending)
      const c = await updateConversation(deps.db, id, {
        status: holding ? 'needs_person' : 'approved_draft_in_gmail', draft_missing_since: null, last_error: null,
      })
      await log('approved', `v${d.version}${d.edited ? ' (edited)' : ''} → Gmail draft in the thread${attachments.length ? ` with ${attachments.map((x) => x.filename).join(', ')}` : ''}${holding ? '; still needs a person' : ''}`)
      await label(deps, c, holding ? 'needsPerson' : 'draftReady')
      return { ok: true, message: 'Draft is in Gmail: open it and press Send', gmailLink: gmailThreadLink(conv.gmail_thread_id) }
    }

    case 'redraft': {
      const r = await processConversation(deps, id, { actor, note: a.note?.trim() || null, noAuto: true })
      await log('redraft', a.note?.trim() ? 'Redraft with a note' : 'Redraft')
      return r.error ? fail(r.error) : { ok: true, message: 'New draft ready' }
    }

    case 'reject': {
      const reason = a.reason?.trim()
      if (!reason) return fail('Give a reason to reject')
      if (draft) await deps.db.from('cs_drafts').update({ status: 'rejected', reject_reason: reason.slice(0, 500) }).eq('id', draft.id)
      const c = await updateConversation(deps.db, id, { status: 'needs_person', needs_reason: `Draft rejected: ${reason.slice(0, 200)}` })
      await log('rejected', `${draft ? `v${draft.version} ` : ''}rejected: ${reason.slice(0, 300)}`)
      await label(deps, c, 'needsPerson')
      return { ok: true, message: 'Rejected: moved to Needs person. Redraft or write it yourself.' }
    }

    case 'hand_to_person': {
      const c = await updateConversation(deps.db, id, { status: 'needs_person', needs_reason: `Handed to a person${a.note?.trim() ? `: ${a.note.trim().slice(0, 200)}` : ''}` })
      await log('handed', a.note?.trim() ? `Handed to a person: ${a.note.trim().slice(0, 300)}` : 'Handed to a person')
      await label(deps, c, 'needsPerson')
      return { ok: true, message: 'Moved to Needs person' }
    }

    case 'done': {
      const open = (draft?.actions ?? []).filter((x) => x.key === 'flexship_updated' && !x.done)
      if (open.length) return fail('Tick "Flexship updated" first (the Flexship address change is still open)')
      if (draft) await deps.db.from('cs_drafts').update({ status: 'superseded' }).eq('id', draft.id)
      const c = await updateConversation(deps.db, id, { status: 'done', needs_reason: null })
      await log('done', 'Marked done')
      await label(deps, c, 'done')
      return { ok: true, message: 'Marked done' }
    }

    case 'not_cs': {
      const c = await updateConversation(deps.db, id, { status: 'not_cs', not_cs_reason: 'Marked Not CS by a person' })
      await log('not_cs', 'Marked Not CS')
      await label(deps, c, 'notCs')
      return { ok: true, message: 'Moved to Not CS' }
    }

    case 'back_to_cs': {
      const c = await updateConversation(deps.db, id, { status: 'new', not_cs_reason: null, sender_kind: conv.sender_kind === 'self' ? 'person' : conv.sender_kind })
      await log('back_to_cs', 'Moved back to CS')
      await label(deps, c, 'new')
      const r = await processConversation(deps, id, { actor, noAuto: true })
      return r.error ? { ok: true, message: `Moved back to CS. ${r.error}` } : { ok: true, message: 'Moved back to CS and drafted' }
    }

    case 'tick': {
      const target = draft ?? [...L.drafts].reverse().find((d) => d.actions.some((x) => x.key === a.key))
      if (!target) return fail('No checklist to tick')
      const idx = target.actions.findIndex((x) => x.key === a.key)
      if (idx < 0) return fail('That checklist item is gone: reload')
      if (a.key === 'change_address' && a.done) return fail('The address change runs on Approve (it is ticked automatically when it worked)')
      const actions = target.actions.map((x, i) => (i === idx ? { ...x, done: a.done, done_by: a.done ? actor : undefined, done_at: a.done ? deps.now.toISOString() : undefined } : x))
      await deps.db.from('cs_drafts').update({ actions }).eq('id', target.id)
      await log('tick', `${a.done ? 'Ticked' : 'Unticked'}: ${target.actions[idx].label.split(':')[0].slice(0, 120)}`)
      if (a.key === 'flexship_updated') {
        await updateConversation(deps.db, id, { flexship_pending: !a.done })
        await log(a.done ? 'flexship_updated' : 'flexship_reopened', a.done ? 'Flexship address change confirmed by a person' : 'Flexship address change reopened')
      }
      return { ok: true, message: a.done ? 'Ticked' : 'Unticked' }
    }

    case 'write_myself': {
      await saveDraft(deps, L, {
        kind: 'manual', body: `\n\n${SIGN_OFF}`, topic: conv.topic, sop_key: draft?.sop_key ?? conv.topic ?? 'other',
        facts: draft?.facts ?? [], actions: draft?.actions ?? [], checker_ok: false,
        checker_reasons: ['Written by a person: type the reply and press Save (it is checked on save)'], status: 'blocked', edited: true,
      })
      const c = await updateConversation(deps.db, id, { status: 'needs_person', needs_reason: conv.needs_reason ?? 'A person is writing the reply' })
      await log('write_myself', 'A person is writing the reply')
      await label(deps, c, 'needsPerson')
      return { ok: true, message: 'Blank reply ready: type it, then Save and Approve' }
    }

    case 'retry': {
      const r = await processConversation(deps, id, { actor, noAuto: true })
      await log('retry', r.error ? `Retry failed: ${r.error}` : 'Retry: drafted')
      return r.error ? fail(r.error) : { ok: true, message: 'Drafted' }
    }

    case 'pick_order': {
      const name = a.orderName.trim().replace(/^#?/, '#')
      if (!/^#\d{3,7}$/.test(name)) return fail('Pick an order number like #28123')
      const { data } = await deps.db.from('order_tracking').select('id').eq('order_name', name).maybeSingle()
      // "Use this order": the team picked it. The next draft may use it (normal facts + sender check).
      await updateConversation(deps.db, id, { shopify_order_name: name, order_tracking_id: (data?.id as string) ?? null, order_candidates: [] })
      await log('order_picked', `Order set to ${name}`)
      await log('order_linked', `person_picked: ${name}`)
      const r = await processConversation(deps, id, { actor, noAuto: true })
      return r.error ? fail(r.error) : { ok: true, message: `Order ${name} linked and redrafted` }
    }
  }
  return fail('Unknown action')
}
