// Reading the inbox (every 5 min via pg_cron → /api/cron/cs-poll, or "Check now").
//   • First run: backfill the last 7 days. Then the Gmail history API from the saved historyId
//     (a too-old historyId → a fresh 7-day backfill; dedupe on the Gmail message id makes it safe).
//   • One Gmail thread = one conversation. A new customer message re-drafts.
//   • Sent mail from info@xocks.co in a CS thread = the reply was sent (status replied).
//   • Not CS mail is kept (filterable, never lost, can move back).
//   • An approved Gmail draft deleted without sending for 24 h → back to Ready with a note.
//   • Run summaries hold counts only: never names, addresses, phones or email text.
import { getHrSecret, setHrSecret } from '@/lib/hr/secrets'
import { label, logEvent, updateConversation, STATUS_LABEL, type CsDeps } from './core'
import { alertOverdue } from './escalate'
import { GmailDisconnected, GMAIL_SECRET_KEYS, HistoryExpired } from './gmail'
import { parseGmailMessage, type ParsedMessage } from './mime'
import { notCsReason, senderKind } from './filter'
import { processConversation } from './process'
import { CS_MAILBOX, type CsConversation, type CsDraft } from './types'

export const BACKFILL_QUERY = 'newer_than:7d -in:spam -in:trash -in:drafts -in:chats'
const SKIP_LABELS = new Set(['DRAFT', 'SPAM', 'TRASH', 'CHAT'])
const MAX_FETCH = 400
const DRAFT_GONE_HOURS = 24

export interface PollSummary {
  ok: boolean
  stopped?: string
  mode?: 'backfill' | 'history'
  fetched: number
  newConversations: number
  notCs: number
  replies: number
  processed: number
  aiErrors: number
  backToReady: number
  overdue: number
  leftForNextRun: number
}

const empty = (): PollSummary => ({ ok: true, fetched: 0, newConversations: 0, notCs: 0, replies: 0, processed: 0, aiErrors: 0, backToReady: 0, overdue: 0, leftForNextRun: 0 })

export async function pollInbox(deps: CsDeps, opts: { budgetMs?: number; actor?: string } = {}): Promise<PollSummary> {
  const started = Date.now()
  const budget = opts.budgetMs ?? 240_000
  const s = empty()
  if (!deps.settings.enabled) return { ...s, ok: true, stopped: 'Customer service is switched off (cs_enabled)' }
  if (!deps.gmail) return { ...s, ok: false, stopped: 'Gmail is not connected' }
  const gmail = deps.gmail
  try {
    // 1. Which message ids are new.
    const ids: { id: string; threadId: string }[] = []
    let newHistoryId: string | null = null
    const saved = await getHrSecret(deps.db, GMAIL_SECRET_KEYS.historyId)
    const backfill = async () => {
      s.mode = 'backfill'
      newHistoryId = (await gmail.profile()).historyId // taken first: nothing between is missed
      let page: string | undefined
      do {
        const r = await gmail.listMessages(BACKFILL_QUERY, page)
        ids.push(...r.messages)
        page = r.nextPageToken
      } while (page && ids.length < MAX_FETCH)
    }
    if (!saved) await backfill()
    else {
      try {
        s.mode = 'history'
        let page: string | undefined
        do {
          const h = await gmail.history(saved, page)
          for (const e of h.history) for (const a of e.messagesAdded ?? []) ids.push({ id: a.message.id, threadId: a.message.threadId })
          newHistoryId = h.historyId
          page = h.nextPageToken
        } while (page && ids.length < MAX_FETCH)
      } catch (e) {
        if (!(e instanceof HistoryExpired)) throw e
        ids.length = 0
        await backfill()
      }
    }

    // 2. Dedupe on the Gmail message id.
    const unique = [...new Map(ids.map((m) => [m.id, m])).values()]
    const seen = new Set<string>()
    for (let i = 0; i < unique.length; i += 100) {
      const { data } = await deps.db.from('cs_messages').select('gmail_message_id').in('gmail_message_id', unique.slice(i, i + 100).map((m) => m.id))
      for (const r of data ?? []) seen.add(r.gmail_message_id as string)
    }
    const fresh = unique.filter((m) => !seen.has(m.id))

    // 3. Fetch + store, oldest first so a thread is created by its first message.
    const parsed: ParsedMessage[] = []
    for (const m of fresh) {
      if (Date.now() - started > budget * 0.5) {
        s.leftForNextRun += 1
        continue
      }
      const full = await gmail.getMessage(m.id)
      if ((full.labelIds ?? []).some((l) => SKIP_LABELS.has(l))) continue
      parsed.push(parseGmailMessage(full))
    }
    parsed.sort((a, b) => a.sentAt.localeCompare(b.sentAt))
    s.fetched = parsed.length
    for (const p of parsed) await ingest(deps, p, s)

    // Only move the history id on when every message was read (else the next run re-reads).
    if (newHistoryId && s.leftForNextRun === 0) await setHrSecret(deps.db, GMAIL_SECRET_KEYS.historyId, newHistoryId)

    // 4. Draft every conversation waiting in 'new' (within the time budget).
    const { data: waiting } = await deps.db.from('cs_conversations').select('id').eq('status', 'new').order('last_customer_at', { ascending: true }).limit(50)
    for (const w of waiting ?? []) {
      if (Date.now() - started > budget) {
        s.leftForNextRun += 1
        continue
      }
      const r = await processConversation(deps, w.id as string, { actor: opts.actor ?? 'system' })
      s.processed += 1
      if (r.error) s.aiErrors += 1
    }

    // 5. Approved drafts deleted in Gmail without sending.
    s.backToReady = await checkDeletedDrafts(deps)
    // 6. Overdue alerts (once each).
    s.overdue = await alertOverdue(deps)
  } catch (e) {
    if (e instanceof GmailDisconnected) {
      await logEvent(deps.db, null, 'poll', 'Stopped: Gmail disconnected (reconnect in Customer service → Settings)')
      return { ...s, ok: false, stopped: 'Gmail disconnected — reconnect in Customer service → Settings' }
    }
    const msg = (e as Error).message.slice(0, 200)
    await logEvent(deps.db, null, 'poll_error', msg)
    return { ...s, ok: false, stopped: msg }
  }
  await setHrSecret(deps.db, GMAIL_SECRET_KEYS.lastPollAt, deps.now.toISOString())
  await logEvent(
    deps.db, null, 'poll',
    `${s.mode}: ${s.fetched} new message(s), ${s.newConversations} new conversation(s), ${s.notCs} not CS, ${s.replies} reply(ies) seen, ${s.processed} drafted (${s.aiErrors} AI error), ${s.backToReady} back to Ready, ${s.overdue} overdue alert(s)${s.leftForNextRun ? `, ${s.leftForNextRun} left for the next run` : ''}`,
    opts.actor ?? 'system',
  )
  return s
}

async function ingest(deps: CsDeps, p: ParsedMessage, s: PollSummary): Promise<void> {
  const db = deps.db
  const outgoing = p.fromEmail === CS_MAILBOX || p.labelIds.includes('SENT')
  const { data: existing } = await db.from('cs_conversations').select('*').eq('gmail_thread_id', p.threadId).maybeSingle()
  let conv = existing as CsConversation | null

  if (!conv) {
    const reason = outgoing ? `From ${CS_MAILBOX}` : notCsReason({ fromEmail: p.fromEmail, subject: p.subject, body: p.body, bulk: p.bulk })
    const { data, error } = await db.from('cs_conversations').upsert({
      channel: 'email', gmail_thread_id: p.threadId, subject: p.subject.slice(0, 300),
      customer_email: outgoing ? null : p.fromEmail, customer_name: outgoing ? null : p.fromName.slice(0, 120) || null,
      status: reason ? 'not_cs' : 'new', not_cs_reason: reason, sender_kind: outgoing ? 'self' : senderKind({ fromEmail: p.fromEmail, bulk: p.bulk }),
      last_customer_at: outgoing ? null : p.sentAt, last_reply_at: outgoing ? p.sentAt : null,
    }, { onConflict: 'gmail_thread_id', ignoreDuplicates: false }).select('*')
    if (error || !data?.length) throw new Error(`conversation not saved: ${error?.message ?? 'no row'}`)
    conv = data[0] as CsConversation
    s.newConversations += 1
    if (reason) s.notCs += 1
    await logEvent(db, conv.id, 'received', reason ? `New thread, Not CS (${reason})` : 'New thread')
    await label(deps, conv, reason ? 'notCs' : 'new')
  }

  const { error: msgErr } = await db.from('cs_messages').upsert({
    conversation_id: conv.id, gmail_message_id: p.gmailId, rfc_message_id: p.rfcMessageId, direction: outgoing ? 'out' : 'in',
    from_email: p.fromEmail, from_name: p.fromName.slice(0, 120) || null, sent_at: p.sentAt, subject: p.subject.slice(0, 300),
    body_text: p.body.slice(0, 20000), has_attachments: p.hasAttachments, attachment_names: p.attachmentNames.slice(0, 10),
  }, { onConflict: 'gmail_message_id', ignoreDuplicates: true })
  if (msgErr) throw new Error(`message not saved: ${msgErr.message}`)
  if (existing === null) return // the first message of a new thread is all set above

  if (outgoing) {
    // Our reply went out (a person pressed Send in Gmail, or an auto send seen again).
    if (['new', 'draft_ready', 'needs_person', 'approved_draft_in_gmail'].includes(conv.status)) {
      await db.from('cs_drafts').update({ status: 'approved' }).eq('conversation_id', conv.id).not('gmail_draft_id', 'is', null).in('status', ['ready', 'approved'])
      const holdingOnly = conv.status === 'needs_person'
      const c = await updateConversation(db, conv.id, {
        status: holdingOnly ? 'needs_person' : 'replied', last_reply_at: p.sentAt, draft_missing_since: null,
      })
      await logEvent(db, conv.id, 'reply_seen', holdingOnly ? 'Reply sent from Gmail; still needs a person' : 'Reply sent from Gmail')
      await label(deps, c, STATUS_LABEL[c.status])
      s.replies += 1
    } else {
      await updateConversation(db, conv.id, { last_reply_at: p.sentAt })
    }
    return
  }

  // A new customer message.
  if (conv.status === 'not_cs') {
    await updateConversation(db, conv.id, { last_customer_at: p.sentAt })
    return
  }
  await updateConversation(db, conv.id, { status: 'new', last_customer_at: p.sentAt, draft_missing_since: null })
  await logEvent(db, conv.id, 'received', 'New customer message: re-drafting')
}

/** Approved Gmail drafts that vanished without a sent reply for 24 h → back to Ready. */
async function checkDeletedDrafts(deps: CsDeps): Promise<number> {
  const { data } = await deps.db.from('cs_conversations').select('*').eq('status', 'approved_draft_in_gmail').limit(100)
  let n = 0
  for (const conv of (data ?? []) as CsConversation[]) {
    const { data: d } = await deps.db.from('cs_drafts').select('*').eq('conversation_id', conv.id).eq('status', 'approved').not('gmail_draft_id', 'is', null).order('version', { ascending: false }).limit(1)
    const draft = d?.[0] as CsDraft | undefined
    if (!draft?.gmail_draft_id) continue
    const still = await deps.gmail!.getDraft(draft.gmail_draft_id)
    if (still) {
      if (conv.draft_missing_since) await updateConversation(deps.db, conv.id, { draft_missing_since: null })
      continue
    }
    if (!conv.draft_missing_since) {
      await updateConversation(deps.db, conv.id, { draft_missing_since: deps.now.toISOString() })
      await logEvent(deps.db, conv.id, 'draft_missing', 'The Gmail draft is gone and no reply was seen: waiting 24 h')
      continue
    }
    if (deps.now.getTime() - new Date(conv.draft_missing_since).getTime() < DRAFT_GONE_HOURS * 3600_000) continue
    const { data: last } = await deps.db.from('cs_drafts').select('version').eq('conversation_id', conv.id).order('version', { ascending: false }).limit(1)
    await deps.db.from('cs_drafts').insert({
      conversation_id: conv.id, version: ((last?.[0]?.version as number) ?? 0) + 1, kind: draft.kind, body: draft.body, topic: draft.topic,
      sop_key: draft.sop_key, facts: draft.facts, actions: draft.actions, checker_ok: draft.checker_ok, checker_reasons: draft.checker_reasons,
      status: draft.checker_ok ? 'ready' : 'blocked', gmail_draft_id: null,
    })
    const c = await updateConversation(deps.db, conv.id, {
      status: 'draft_ready', draft_missing_since: null,
      needs_reason: 'The Gmail draft was deleted without sending for 24 h: check it and approve again (or mark done)',
    })
    await logEvent(deps.db, conv.id, 'back_to_ready', 'Gmail draft deleted without sending for 24 h: back to Ready to approve')
    await label(deps, c, 'draftReady')
    n++
  }
  return n
}
