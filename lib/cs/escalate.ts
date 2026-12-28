// Escalation (a conversation needs a person) and overdue alerts. In-app alert to admins/ops
// plus an email to cs_escalation_emails. Order no + topic + summary + what the AI tried +
// deadline only: no addresses, phones or email text.
import { notifyTeamInApp } from '@/lib/notify'
import { fmtDayTime } from '@/lib/orders/time'
import { logEvent, updateConversation, type CsDeps } from './core'
import { promiseSetTimes } from './promise'
import { addWorkingHours } from './time'
import type { CsConversation, CsSettings } from './types'

const APP_URL = () => (process.env.NEXT_PUBLIC_APP_URL || 'https://consignmentportal.vercel.app').replace(/\/+$/, '')
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)

const topicName = (t: string | null) => (t ?? 'other').replace(/_/g, ' ')

export async function escalate(
  deps: CsDeps,
  conv: CsConversation,
  p: { summary: string; tried: string; reason: string; draftUpdateAt?: string | null },
): Promise<void> {
  // Once per customer message: a new customer message can escalate again.
  if (conv.escalated_at && (!conv.last_customer_at || conv.escalated_at >= conv.last_customer_at)) return
  const order = conv.shopify_order_name ?? 'no order'
  // Only a time the customer was really told counts as promised (lib/cs/promise.ts); a draft's time
  // is shown as such until it is sent.
  const deadline = conv.promised_update_at ? fmtDayTime(conv.promised_update_at)
    : p.draftUpdateAt ? `${fmtDayTime(p.draftUpdateAt)} (in the draft, not sent yet)` : 'not set'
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

/**
 * The promise that counts (#28148 fix, 28 Dec 2026): promised_update_at only when a sent reply set it
 * (`promiseSetAt` = when, from the promise_set event; null = a draft-time promise → ignored) and no
 * reply was sent after it was set.
 */
export function livePromise(c: Pick<CsConversation, 'promised_update_at' | 'last_reply_at'>, promiseSetAt: string | null | undefined): number | null {
  const p = ms(c.promised_update_at)
  const set = ms(promiseSetAt)
  if (p === null || set === null) return null
  const reply = ms(c.last_reply_at)
  // A reply sent after the promise was made answers it (the poll also clears it then).
  if (reply !== null && reply > set + 60_000) return null
  return p
}

/** True while a promised update time is still ahead: the conversation is not overdue then. */
export function promiseInFuture(c: Pick<CsConversation, 'promised_update_at' | 'last_reply_at'>, now: Date, promiseSetAt: string | null | undefined): boolean {
  const p = livePromise(c, promiseSetAt)
  return p !== null && p > now.getTime()
}

/**
 * Start of the current overdue episode: the latest of last_customer_at and a live promise that is
 * already past (never a future time). One alert per episode.
 */
export function overdueEpisodeStart(c: Pick<CsConversation, 'promised_update_at' | 'last_customer_at' | 'last_reply_at'>, now: Date, promiseSetAt: string | null | undefined): number | null {
  const times = [ms(c.last_customer_at), livePromise(c, promiseSetAt)].filter((t): t is number => t !== null && t <= now.getTime())
  return times.length ? Math.max(...times) : null
}

/**
 * Past a live promised update time (set by a reply we sent, nothing sent since), or the customer has
 * had no reply within cs_first_reply_hours (counted from their newest message). Never overdue while
 * a live promise is still in the future.
 */
export function overdueReason(
  c: Pick<CsConversation, 'status' | 'promised_update_at' | 'last_customer_at' | 'last_reply_at'>,
  now: Date, s: Pick<CsSettings, 'firstReplyHours'>, promiseSetAt: string | null | undefined,
): string | null {
  if (!OPEN.has(c.status)) return null
  const p = livePromise(c, promiseSetAt)
  if (p !== null && p > now.getTime()) return null
  if (p !== null && now.getTime() > p) return `Promised an update by ${fmtDayTime(p)}`
  const waiting = c.last_customer_at && (!c.last_reply_at || ms(c.last_reply_at)! < ms(c.last_customer_at)!)
  if (waiting && now.getTime() > addWorkingHours(new Date(c.last_customer_at!), s.firstReplyHours).getTime()) {
    return `No reply within ${s.firstReplyHours} working hours`
  }
  return null
}

/** One alert per overdue episode (see overdueEpisodeStart), at most once per OVERDUE_MIN_GAP_HOURS. Returns how many were alerted. */
export async function alertOverdue(deps: CsDeps): Promise<number> {
  const { data } = await deps.db.from('cs_conversations').select('*').in('status', [...OPEN]).limit(500)
  const convs = (data ?? []) as CsConversation[]
  const setAt = await promiseSetTimes(deps.db, convs)
  const due = convs.map((c) => ({ c, why: overdueReason(c, deps.now, deps.settings, setAt.get(c.id) ?? null) })).filter((x) => x.why)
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
    const since = overdueEpisodeStart(c, deps.now, setAt.get(c.id) ?? null)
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
