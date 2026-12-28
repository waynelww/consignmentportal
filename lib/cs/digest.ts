// The customer service part of the 9 am daily digest (lib/orders/reports.ts): conversations that
// need a person or are overdue, and replies sent automatically in the last 24 h.
// Order number + topic + time only: no names, emails, addresses or phones.
import type { SupabaseClient } from '@supabase/supabase-js'
import { fmtDayTime } from '@/lib/orders/time'
import { livePromise, overdueReason } from './escalate'
import { promiseSetTimes } from './promise'
import { loadCsSettings } from './settings'
import type { CsConversation } from './types'

const APP_URL = () => (process.env.NEXT_PUBLIC_APP_URL || 'https://consignmentportal.vercel.app').replace(/\/+$/, '')
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
const topic = (t: string | null) => (t ?? 'other').replace(/_/g, ' ')

/** '' when there is nothing to say (or the CS tables are not there yet). */
export async function csDigestSection(db: SupabaseClient, now: Date): Promise<string> {
  const { data, error } = await db.from('cs_conversations').select('*').in('status', ['new', 'draft_ready', 'needs_person', 'approved_draft_in_gmail']).limit(500)
  if (error) return ''
  const s = await loadCsSettings(db)
  const convs = (data ?? []) as CsConversation[]
  const person = convs.filter((c) => c.status === 'needs_person' || c.status === 'new')
  const setAt = await promiseSetTimes(db, convs)
  const why = (c: CsConversation) => overdueReason(c, now, s, setAt.get(c.id) ?? null)
  const overdue = convs.filter((c) => why(c))
  const since = new Date(now.getTime() - 24 * 3600_000).toISOString()
  const { data: sent } = await db.from('cs_events').select('conversation_id, at').eq('kind', 'auto_sent').gte('at', since).order('at')
  const sentIds = [...new Set((sent ?? []).map((r) => r.conversation_id as string))]
  const sentConvs = new Map<string, CsConversation>()
  if (sentIds.length) {
    const { data: sc } = await db.from('cs_conversations').select('*').in('id', sentIds)
    for (const c of (sc ?? []) as CsConversation[]) sentConvs.set(c.id, c)
  }
  if (!person.length && !overdue.length && !(sent ?? []).length) return ''
  const row = (c: CsConversation, right: string, red = false) => `
      <tr>
        <td style="padding:6px 0;border-top:1px solid #eee;font-size:14px;"><a href="${APP_URL()}/admin/cs/${c.id}" style="color:#111;font-weight:600;">${esc(c.shopify_order_name ?? 'No order')}</a> <span style="color:#888;">${esc(topic(c.topic))}</span></td>
        <td style="padding:6px 0;border-top:1px solid #eee;font-size:14px;color:${red ? '#b91c1c' : '#666'};text-align:right;">${esc(right)}</td>
      </tr>`
  const table = (rows: string) => `<table cellpadding="0" cellspacing="0" style="width:100%;border-collapse:collapse;">${rows}</table>`
  const parts: string[] = [`<h2 style="margin:28px 0 8px;font-size:20px;color:#111;">Customer service (email)</h2>`]
  if (overdue.length) {
    parts.push(`<h3 style="margin:12px 0 6px;font-size:16px;color:#b91c1c;">Overdue (${overdue.length})</h3>`)
    parts.push(table(overdue.map((c) => row(c, why(c) ?? '', true)).join('')))
  }
  const personOnly = person.filter((c) => !overdue.includes(c))
  if (personOnly.length) {
    parts.push(`<h3 style="margin:16px 0 6px;font-size:16px;color:#111;">Needs a person (${personOnly.length})</h3>`)
    parts.push(table(personOnly.map((c) => row(c, livePromise(c, setAt.get(c.id)) !== null ? `update due ${fmtDayTime(c.promised_update_at!)}` : 'waiting')).join('')))
  }
  if ((sent ?? []).length) {
    parts.push(`<h3 style="margin:16px 0 6px;font-size:16px;color:#111;">Sent automatically, last 24 h (${(sent ?? []).length})</h3>`)
    parts.push(table((sent ?? []).map((r) => {
      const c = sentConvs.get(r.conversation_id as string)
      return c ? row(c, `sent ${fmtDayTime(r.at as string)}`) : ''
    }).join('')))
  }
  parts.push(`<a href="${APP_URL()}/admin/cs" style="display:inline-block;margin-top:16px;padding:12px 28px;background:#000;color:#D4AC3A;font-size:14px;font-weight:bold;text-decoration:none;border-radius:4px;">Open Customer service</a>`)
  return parts.join('\n')
}
