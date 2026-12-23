// Escalation (a conversation needs a person) and overdue alerts. In-app alert to admins/ops
// plus an email to cs_escalation_emails. Order no + topic + summary + what the AI tried +
// deadline only: no addresses, phones or email text.
import { notifyTeamInApp } from '@/lib/notify'
import { fmtDayTime } from '@/lib/orders/time'
import { logEvent, updateConversation, type CsDeps } from './core'
import { addWorkingHours } from './time'
import type { CsConversation, CsSettings } from './types'

const APP_URL = () => (process.env.NEXT_PUBLIC_APP_URL || 'https://consignmentportal.vercel.app').replace(/\/+$/, '')
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)

const topicName = (t: string | null) => (t ?? 'other').replace(/_/g, ' ')

export async function escalate(
  deps: CsDeps,
  conv: CsConversation,
  p: { summary: string; tried: string; reason: string },
): Promise<void> {
  // Once per customer message: a new customer message can escalate again.
  if (conv.escalated_at && (!conv.last_customer_at || conv.escalated_at >= conv.last_customer_at)) return
  const order = conv.shopify_order_name ?? 'no order'
  const deadline = conv.promised_update_at ? fmtDayTime(conv.promised_update_at) : 'not set'
  const link = `${APP_URL()}/admin/cs/${conv.id}`
  await notifyTeamInApp(deps.db, {
    title: `Customer service: ${order} · ${topicName(conv.topic)} needs a person`,
    message: `${p.reason}. Update due ${deadline}.`,
    reference_id: conv.id,
    reference_type: 'cs_conversation',
  })
  let emailNote = 'no escalation emails set'
  if (deps.settings.escalationEmails.length && deps.sendEmail) {
    const r = await deps.sendEmail({
      to: deps.settings.escalationEmails,
      subject: `[XCMS CS] ${order} · ${topicName(conv.topic)}`,
      bodyHtml: `<p><b>${esc(order)} · ${esc(topicName(conv.topic))}</b> needs a person.</p>
<p><b>Summary:</b> ${esc(p.summary || '—')}</p>
<p><b>Why:</b> ${esc(p.reason)}</p>
<p><b>What the AI tried:</b> ${esc(p.tried)}</p>
<p><b>Customer was promised an update by:</b> ${esc(deadline)}</p>
<p><a href="${link}">Open the conversation in XCMS</a></p>`,
    }).catch((e) => ({ ok: false, error: (e as Error).message }))
    emailNote = r.ok ? `emailed ${deps.settings.escalationEmails.length}` : `email failed: ${r.error}`
  }
  await updateConversation(deps.db, conv.id, { escalated_at: deps.now.toISOString() })
  await logEvent(deps.db, conv.id, 'escalated', `${p.reason} (in-app alert; ${emailNote})`)
}

const OPEN = new Set(['new', 'draft_ready', 'needs_person', 'approved_draft_in_gmail'])

/** Never alert the same conversation more than once in this many hours, whatever the data says. */
export const OVERDUE_MIN_GAP_HOURS = 4

const ms = (t: string | null | undefined): number | null => {
  if (!t) return null
  const v = new Date(t).getTime()
  return Number.isFinite(v) ? v : null
}

/** True while a promised update time is still ahead: the conversation is not overdue then. */
export function promiseInFuture(c: Pick<CsConversation, 'promised_update_at'>, now: Date): boolean {
  const p = ms(c.promised_update_at)
  return p !== null && p > now.getTime()
}

/**
 * Start of the current overdue episode: the latest of last_customer_at and a promised_update_at
 * that is already past (never a future time). One alert per episode.
 */
export function overdueEpisodeStart(c: Pick<CsConversation, 'promised_update_at' | 'last_customer_at'>, now: Date): number | null {
  const times = [ms(c.last_customer_at), ms(c.promised_update_at)].filter((t): t is number => t !== null && t <= now.getTime())
  return times.length ? Math.max(...times) : null
}

/**
 * Past the promised update time, or the customer has had no reply within cs_first_reply_hours.
 * Never overdue while a promised update time is still in the future.
 */
export function overdueReason(c: Pick<CsConversation, 'status' | 'promised_update_at' | 'last_customer_at' | 'last_reply_at'>, now: Date, s: Pick<CsSettings, 'firstReplyHours'>): string | null {
  if (!OPEN.has(c.status)) return null
  if (promiseInFuture(c, now)) return null
  if (c.promised_update_at && now.getTime() > new Date(c.promised_update_at).getTime() && (!c.last_reply_at || c.last_reply_at < c.promised_update_at)) {
    return `Promised an update by ${fmtDayTime(c.promised_update_at)}`
  }
  const waiting = c.last_customer_at && (!c.last_reply_at || c.last_reply_at < c.last_customer_at)
  if (waiting && now.getTime() > addWorkingHours(new Date(c.last_customer_at!), s.firstReplyHours).getTime()) {
    return `No reply within ${s.firstReplyHours} working hours`
  }
  return null
}

/** One alert per overdue episode (see overdueEpisodeStart), at most once per OVERDUE_MIN_GAP_HOURS. Returns how many were alerted. */
export async function alertOverdue(deps: CsDeps): Promise<number> {
  const { data } = await deps.db.from('cs_conversations').select('*').in('status', [...OPEN]).limit(500)
  const due = ((data ?? []) as CsConversation[]).map((c) => ({ c, why: overdueReason(c, deps.now, deps.settings) })).filter((x) => x.why)
  // Quiet imports (old mail first imported > 48 h after the customer wrote): no overdue alert until
  // the customer writes again (a 'quiet_import' event at or after their newest message).
  const quiet = new Map<string, string>()
  for (let i = 0; i < due.length; i += 100) {
    const { data: ev } = await deps.db.from('cs_events').select('conversation_id, at').eq('kind', 'quiet_import').in('conversation_id', due.slice(i, i + 100).map((x) => x.c.id))
    for (const e of ev ?? []) {
      const prev = quiet.get(e.conversation_id as string)
      if (!prev || (e.at as string) > prev) quiet.set(e.conversation_id as string, e.at as string)
    }
  }
  let n = 0
  for (const { c, why } of due) {
    if (!why) continue
    const q = quiet.get(c.id)
    if (q && (!c.last_customer_at || new Date(q).getTime() >= new Date(c.last_customer_at).getTime())) continue
    // One alert per episode, and never twice within OVERDUE_MIN_GAP_HOURS.
    const since = overdueEpisodeStart(c, deps.now)
    const alerted = ms(c.overdue_alerted_at)
    if (alerted !== null && since !== null && alerted >= since) continue
    if (alerted !== null && deps.now.getTime() - alerted < OVERDUE_MIN_GAP_HOURS * 3600_000) continue
    await notifyTeamInApp(deps.db, {
      title: `Customer service overdue: ${c.shopify_order_name ?? 'no order'} · ${topicName(c.topic)}`,
      message: `${why}. Open Customer service to reply.`,
      reference_id: c.id,
      reference_type: 'cs_conversation',
    })
    await updateConversation(deps.db, c.id, { overdue_alerted_at: deps.now.toISOString() })
    await logEvent(deps.db, c.id, 'overdue', why)
    n++
  }
  return n
}
