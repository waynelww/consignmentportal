import { json, requireOrdersAdmin } from '@/lib/orders/admin'
import { overdueReason } from '@/lib/cs/escalate'
import { promiseSetTimes } from '@/lib/cs/promise'
import { gmailStatus } from '@/lib/cs/gmail'
import { loadCsSettings } from '@/lib/cs/settings'
import { CS_TABS, type CsConversation, type CsTab } from '@/lib/cs/types'

/** GET /api/cs/conversations?tab=ready|person|waiting|done|notcs&q= — the inbox list. */
export async function GET(request: Request) {
  const auth = await requireOrdersAdmin()
  if ('error' in auth) return auth.error
  const url = new URL(request.url)
  const tab = (url.searchParams.get('tab') ?? 'ready') as CsTab
  if (!(tab in CS_TABS)) return json({ error: 'Unknown tab' }, 400)
  const q = (url.searchParams.get('q') ?? '').trim().slice(0, 80)
  const now = new Date()
  const settings = await loadCsSettings(auth.db)

  let query = auth.db.from('cs_conversations').select('*').in('status', CS_TABS[tab].statuses).order('updated_at', { ascending: false }).limit(200)
  if (q) {
    const like = `%${q.replace(/[%_\\,()]/g, ' ')}%`
    query = query.or(`subject.ilike.${like},customer_email.ilike.${like},customer_name.ilike.${like},shopify_order_name.ilike.${like}`)
  }
  const [{ data, error }, counts, gmail] = await Promise.all([
    query,
    Promise.all((Object.keys(CS_TABS) as CsTab[]).map(async (t) => {
      const { count } = await auth.db.from('cs_conversations').select('id', { count: 'exact', head: true }).in('status', CS_TABS[t].statuses)
      return [t, count ?? 0] as const
    })),
    gmailStatus(auth.db),
  ])
  const { count: skipped } = await auth.db.from('cs_skipped').select('id', { count: 'exact', head: true })
  if (error) return json({ error: error.message }, 500)
  const convs = (data ?? []) as CsConversation[]
  const ids = convs.map((c) => c.id)
  const blocked = new Set<string>()
  if (ids.length) {
    const { data: b } = await auth.db.from('cs_drafts').select('conversation_id').in('conversation_id', ids).eq('status', 'blocked')
    for (const r of b ?? []) blocked.add(r.conversation_id as string)
  }
  const setAt = await promiseSetTimes(auth.db, convs)
  const rows = convs.map((c) => {
    const overdue = overdueReason(c, now, settings, setAt.get(c.id) ?? null)
    const badges: string[] = []
    if (overdue) badges.push('Overdue')
    if (c.last_error) badges.push('Error')
    if (blocked.has(c.id)) badges.push('Blocked')
    if (c.flexship_pending) badges.push('Flexship')
    return {
      id: c.id, customer: c.customer_name || c.customer_email || '—', email: c.customer_email, subject: c.subject,
      order: c.shopify_order_name, topic: c.topic, language: c.language, status: c.status, needsReason: c.needs_reason,
      notCsReason: c.not_cs_reason, since: c.last_customer_at ?? c.created_at, badges, overdue,
    }
  })
  return json({
    rows, counts: { ...Object.fromEntries(counts), skipped: skipped ?? 0 },
    banner: {
      noEscalationEmails: settings.escalationEmails.length === 0,
      gmail: gmail.status, gmailMissingEnv: gmail.missingEnv, lastPollAt: gmail.lastPollAt, backfillLeft: gmail.backfillLeft,
      sendMode: settings.sendMode, paused: settings.paused, enabled: settings.enabled,
    },
  })
}
