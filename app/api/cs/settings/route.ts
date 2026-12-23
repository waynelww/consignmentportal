import { json, requireOrdersAdmin } from '@/lib/orders/admin'
import { disconnectGmail, gmailStatus, httpGmail, GmailDisconnected } from '@/lib/cs/gmail'
import { header } from '@/lib/cs/mime'
import { loadCsSettings, saveCsSetting } from '@/lib/cs/settings'
import { ACK_CLOSED_EVENT } from '@/lib/cs/ack'
import { loadTopicStats } from '@/lib/cs/stats'
import { CS_SETTING_KEYS, type CsSop } from '@/lib/cs/types'
import { parseEmails } from '@/lib/orders/targets'
import { mytDayStart } from '@/lib/orders/time'
import type { SupabaseClient } from '@supabase/supabase-js'

/** Today (MYT): conversations imported (Not CS left out), emails the gate skipped by reason, and closed as thanks-only. */
async function todayCounts(db: SupabaseClient) {
  const since = new Date(mytDayStart(new Date())).toISOString()
  const n = async (q: PromiseLike<{ count: number | null }>) => (await q).count ?? 0
  const skipped = (reason: string) => n(db.from('cs_skipped').select('id', { count: 'exact', head: true }).gte('created_at', since).eq('reason', reason))
  const [imported, sender, already_replied, not_cs, closedThanks] = await Promise.all([
    n(db.from('cs_conversations').select('id', { count: 'exact', head: true }).gte('created_at', since).neq('status', 'not_cs')),
    skipped('sender'), skipped('already_replied'), skipped('not_cs'),
    // Conversations closed today because the customer only said thanks (lib/cs/ack.ts).
    n(db.from('cs_events').select('id', { count: 'exact', head: true }).gte('at', since).eq('kind', ACK_CLOSED_EVENT)),
  ])
  return { imported, skipped: sender + already_replied + not_cs, sender, already_replied, not_cs, closedThanks }
}

/** GET /api/cs/settings — Gmail connection, send mode, per-topic Auto toggles with stats. */
export async function GET() {
  const auth = await requireOrdersAdmin()
  if ('error' in auth) return auth.error
  const [gmail, s, stats, { data: sops }, today] = await Promise.all([
    gmailStatus(auth.db),
    loadCsSettings(auth.db),
    loadTopicStats(auth.db),
    auth.db.from('cs_sops').select('key, title, auto_send, needs_person, sort').order('sort'),
    todayCounts(auth.db),
  ])
  return json({
    gmail,
    settings: {
      enabled: s.enabled, sendMode: s.sendMode, paused: s.paused, escalationEmails: s.escalationEmails.join(', '),
      model: s.model, firstReplyHours: s.firstReplyHours,
      bankSet: !!(s.bank.bankName && s.bank.accountNo),
    },
    anthropicKey: !!process.env.ANTHROPIC_API_KEY,
    today,
    topics: ((sops ?? []) as Pick<CsSop, 'key' | 'title' | 'auto_send' | 'needs_person'>[]).map((t) => ({
      ...t, stats: stats.find((x) => x.topic === t.key) ?? null,
    })),
  })
}

type Body =
  | { action: 'save'; key: string; value: string }
  | { action: 'auto'; key: string; on: boolean; override?: boolean }
  | { action: 'test' }
  | { action: 'disconnect' }

/** POST /api/cs/settings — save a setting, switch a topic's Auto, test or disconnect Gmail. */
export async function POST(request: Request) {
  const auth = await requireOrdersAdmin()
  if ('error' in auth) return auth.error
  const body = (await request.json().catch(() => null)) as Body | null
  if (!body) return json({ error: 'Bad request' }, 400)
  const log = (kind: string, text: string) => auth.db.from('cs_events').insert({ conversation_id: null, kind, actor: auth.name, body: text })

  if (body.action === 'save') {
    const allowed = Object.values(CS_SETTING_KEYS) as string[]
    if (!allowed.includes(body.key)) return json({ error: 'Unknown setting' }, 400)
    let value = String(body.value ?? '').trim()
    if (body.key === CS_SETTING_KEYS.sendMode && !['gmail_draft', 'send'].includes(value)) return json({ error: 'Send mode is Testing or Auto' }, 400)
    if ((body.key === CS_SETTING_KEYS.paused || body.key === CS_SETTING_KEYS.enabled) && !['true', 'false'].includes(value)) return json({ error: 'true or false' }, 400)
    if (body.key === CS_SETTING_KEYS.firstReplyHours) {
      const n = Number(value)
      if (!Number.isInteger(n) || n < 1 || n > 72) return json({ error: 'First reply hours: a whole number from 1 to 72' }, 400)
    }
    if (body.key === CS_SETTING_KEYS.escalationEmails) {
      const bad = value.split(/[,;\s]+/).filter(Boolean).filter((e) => !parseEmails(e).length)
      if (bad.length) return json({ error: `Not an email: ${bad.join(', ')}` }, 400)
      value = parseEmails(value).join(', ')
    }
    if (body.key === CS_SETTING_KEYS.model && !/^claude-[a-z0-9.-]+$/.test(value)) return json({ error: 'Model id looks wrong (e.g. claude-sonnet-5-5)' }, 400)
    try {
      await saveCsSetting(auth.db, body.key, value)
    } catch (e) {
      return json({ error: (e as Error).message }, 500)
    }
    // Email lists are logged as a count only.
    await log('setting', `${body.key} = ${body.key === CS_SETTING_KEYS.escalationEmails ? `${parseEmails(value).length} email(s)` : value}`)
    return json({ ok: true })
  }

  if (body.action === 'auto') {
    const { data: sop } = await auth.db.from('cs_sops').select('key, needs_person').eq('key', body.key).maybeSingle()
    if (!sop) return json({ error: 'Unknown topic' }, 400)
    if (body.on) {
      const stats = (await loadTopicStats(auth.db)).find((x) => x.topic === body.key)
      if (!stats?.readyForAuto && !body.override) {
        return json({ error: `Not ready for auto (${stats?.whyNot ?? 'no drafts yet'}). Confirm to switch it on anyway.`, needsOverride: true }, 409)
      }
    }
    const { data, error } = await auth.db.from('cs_sops').update({ auto_send: body.on, updated_by: auth.user.id, updated_at: new Date().toISOString() }).eq('key', body.key).select('key')
    if (error || !data?.length) return json({ error: error?.message ?? 'Not saved' }, 500)
    await log('auto_toggle', `${body.key} Auto ${body.on ? 'ON' : 'OFF'}${body.on && body.override ? ' (override: not ready for auto)' : ''}`)
    return json({ ok: true })
  }

  if (body.action === 'test') {
    const st = await gmailStatus(auth.db)
    if (!st.connected) return json({ error: 'Gmail is not connected' }, 400)
    try {
      const g = httpGmail(auth.db)
      const list = await g.listMessages('in:inbox')
      const subjects: string[] = []
      for (const m of list.messages.slice(0, 3)) subjects.push(header((await g.getMessage(m.id)).payload, 'Subject') || '(no subject)')
      return json({ ok: true, subjects })
    } catch (e) {
      if (e instanceof GmailDisconnected) return json({ error: 'Disconnected — reconnect' }, 400)
      return json({ error: (e as Error).message.slice(0, 200) }, 502)
    }
  }

  if (body.action === 'disconnect') {
    await disconnectGmail(auth.db)
    await log('gmail_disconnected', 'Disconnected by a person')
    return json({ ok: true })
  }
  return json({ error: 'Unknown action' }, 400)
}
