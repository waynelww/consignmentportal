// Team alerts for the order tracker: in-app (/admin/notifications) and email.
// Only the team is alerted in this step: nothing here ever writes to a customer or to Flexship.
// Every alert about a case writes a case_event 'alert_sent', so the case history shows it.
import type { SupabaseClient } from '@supabase/supabase-js'
import { sendTeamEmail } from '@/lib/email/send-email'
import { loadTeamEmails } from '@/lib/orders/targets'

export type SendEmail = (p: { to: string[]; subject: string; bodyHtml: string }) => Promise<{ ok: boolean; error?: string }>

/** The roles that see order tracker alerts (admin and ops). */
export const ALERT_ROLES = ['super_admin', 'ops_manager'] as const

export async function recordAlert(db: SupabaseClient, caseIds: string[], body: string, at = new Date()) {
  if (!caseIds.length) return
  const rows = caseIds.map((case_id) => ({ case_id, at: at.toISOString(), actor: 'system', kind: 'alert_sent', body }))
  const { error } = await db.from('case_events').insert(rows)
  if (error) console.error('[notify] case_event alert_sent failed:', error.message)
}

/** In-app notification to admin + ops for one case. One row per role (the bell filters by role). */
export async function notifyCaseInApp(
  db: SupabaseClient,
  c: { id: string; case_no: string; order_name: string | null; title: string; message: string },
  at = new Date(),
): Promise<boolean> {
  const { error } = await db.from('notifications').insert(
    ALERT_ROLES.map((role) => ({
      recipient_role: role,
      recipient_store_id: null,
      type: 'order_case',
      title: c.title,
      message: c.message,
      reference_id: c.id,
      reference_type: 'case',
      is_read: false,
    })),
  )
  if (error) {
    console.error('[notify] in-app notification failed:', error.message)
    return false
  }
  await recordAlert(db, [c.id], `In-app alert to admin and ops: ${c.title}`, at)
  return true
}

/**
 * An in-app alert to admin and ops that is not about one case (e.g. "Flexship chase ready").
 * reference_type names what it points at ('flexship_chase', 'case').
 */
export async function notifyTeamInApp(
  db: SupabaseClient,
  n: { title: string; message: string; reference_id: string | null; reference_type: string },
): Promise<boolean> {
  const { error } = await db.from('notifications').insert(
    ALERT_ROLES.map((role) => ({
      recipient_role: role,
      recipient_store_id: null,
      type: 'order_case',
      title: n.title,
      message: n.message,
      reference_id: n.reference_id,
      reference_type: n.reference_type,
      is_read: false,
    })),
  )
  if (error) console.error('[notify] in-app notification failed:', error.message)
  return !error
}

/** Email to the order_tracker_emails list. Records alert_sent on each case it is about. */
export async function emailTeam(
  db: SupabaseClient,
  p: { subject: string; bodyHtml: string; caseIds: string[] },
  send: SendEmail = sendTeamEmail,
  at = new Date(),
): Promise<{ ok: boolean; sentTo: number; error?: string }> {
  const to = await loadTeamEmails(db)
  if (!to.length) return { ok: false, sentTo: 0, error: 'no recipients (set order_tracker_emails on /admin/orders)' }
  const res = await send({ to, subject: p.subject, bodyHtml: p.bodyHtml })
  if (res.ok) await recordAlert(db, p.caseIds, `Email to ${to.length} team address${to.length === 1 ? '' : 'es'}: ${p.subject}`, at)
  return { ok: res.ok, sentTo: res.ok ? to.length : 0, error: res.error }
}
