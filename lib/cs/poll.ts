// Reading the inbox (every 5 min via pg_cron → /api/cron/cs-poll, or "Check now").
//   • First run: backfill the last 7 days. Then the Gmail history API from the saved historyId
//     (a too-old historyId → a fresh 7-day backfill; dedupe on the Gmail message id makes it safe).
//   • One Gmail thread = one conversation. A new customer message re-drafts.
//   • Sent mail from info@xocks.co in a CS thread = the reply was sent (status replied).
//   • Not CS mail is kept (filterable, never lost, can move back).
//   • An approved Gmail draft deleted without sending for 24 h → back to Ready with a note.
//   • Gmail quota: the client paces calls (~5/s) and retries a rate limit 3 times (lib/cs/gmail.ts).
//     Still limited → the run stops cleanly (ok, "continues next run") and keeps what it stored.
//     Messages are fetched in batches of 25 and stored straight away, at most 100 per run.
//   • A 7-day backfill keeps a checkpoint (hr_secrets cs_gmail_backfill: the start historyId and the
//     message ids not stored yet), so the next run continues it. Only when nothing is pending is the
//     historyId saved (history mode). A history run cut short keeps its startHistoryId.
//   • Run summaries hold counts only: never names, addresses, phones or email text.
import { deleteHrSecrets, getHrSecret, setHrSecret } from '@/lib/hr/secrets'
import { label, logEvent, updateConversation, STATUS_LABEL, type CsDeps } from './core'
import { alertOverdue } from './escalate'
import { getBackfill, GmailDisconnected, GmailError, GmailRateLimited, GMAIL_SECRET_KEYS, HistoryExpired, type BackfillCheckpoint, type LastPollResult } from './gmail'
import { parseGmailMessage, type ParsedMessage } from './mime'
import { notCsReason, senderKind } from './filter'
import { processConversation } from './process'
import { CS_MAILBOX, type CsConversation, type CsDraft } from './types'

export const BACKFILL_QUERY = 'newer_than:7d -in:spam -in:trash -in:drafts -in:chats'
const SKIP_LABELS = new Set(['DRAFT', 'SPAM', 'TRASH', 'CHAT'])
/** Most message ids listed for one 7-day backfill. */
const MAX_LIST = 400
/** Most messages fetched (messages.get) in one poll; the rest wait for the next run. */
export const MAX_FETCH_PER_RUN = 100
/** Messages fetched, then stored oldest first, per step. */
export const FETCH_BATCH = 25
const DRAFT_GONE_HOURS = 24
export const RATE_LIMIT_STOP = 'Gmail rate limit — continues next run'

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
  /** Gmail said "slow down": the run stopped early and keeps its progress. */
  rateLimited?: boolean
}

const empty = (): PollSummary => ({ ok: true, fetched: 0, newConversations: 0, notCs: 0, replies: 0, processed: 0, aiErrors: 0, backToReady: 0, overdue: 0, leftForNextRun: 0 })

async function storedIds(deps: CsDeps, ids: string[]): Promise<Set<string>> {
  const seen = new Set<string>()
  for (let i = 0; i < ids.length; i += 100) {
    const { data, error } = await deps.db.from('cs_messages').select('gmail_message_id').in('gmail_message_id', ids.slice(i, i + 100))
    if (error) throw new Error(`could not read stored messages: ${error.message}`)
    for (const r of data ?? []) seen.add(r.gmail_message_id as string)
  }
  return seen
}

const saveCheckpoint = (deps: CsDeps, c: BackfillCheckpoint) => setHrSecret(deps.db, GMAIL_SECRET_KEYS.backfill, JSON.stringify(c))

/**
 * Fetch and store `ids` (in order) in batches of FETCH_BATCH, oldest first inside each batch.
 * Each stored (or skipped) id is passed to onDone after its batch. Stops at the per-run cap or the
 * time budget (the rest stays pending). A rate limit stores what was already fetched, then rethrows.
 */
async function fetchAndStore(deps: CsDeps, ids: string[], s: PollSummary, ctr: { reads: number }, outOfTime: () => boolean, onDone: (done: string[]) => Promise<void>): Promise<void> {
  for (let i = 0; i < ids.length; i += FETCH_BATCH) {
    if (ctr.reads >= MAX_FETCH_PER_RUN || outOfTime()) break
    const batch = ids.slice(i, i + Math.min(FETCH_BATCH, MAX_FETCH_PER_RUN - ctr.reads))
    const parsed: ParsedMessage[] = []
    const done: string[] = []
    let limited: unknown = null
    for (const id of batch) {
      try {
        const full = await deps.gmail!.getMessage(id)
        ctr.reads += 1
        if ((full.labelIds ?? []).some((l) => SKIP_LABELS.has(l))) done.push(id)
        else { parsed.push(parseGmailMessage(full)); s.fetched += 1 }
      } catch (e) {
        if (e instanceof GmailRateLimited) { limited = e; break }
        if (e instanceof GmailError && e.status === 404) { done.push(id); continue } // deleted since it was listed
        throw e
      }
    }
    parsed.sort((a, b) => a.sentAt.localeCompare(b.sentAt))
    for (const p of parsed) {
      await ingest(deps, p, s)
      done.push(p.gmailId)
    }
    if (done.length) await onDone(done)
    if (limited) throw limited
  }
}

export async function pollInbox(deps: CsDeps, opts: { budgetMs?: number; actor?: string } = {}): Promise<PollSummary> {
  const started = Date.now()
  const budget = opts.budgetMs ?? 240_000
  const s = empty()
  if (!deps.settings.enabled) return { ...s, ok: true, stopped: 'Customer service is switched off (cs_enabled)' }
  if (!deps.gmail) return { ...s, ok: false, stopped: 'Gmail is not connected' }
  const gmail = deps.gmail
  const outOfTime = () => Date.now() - started > budget * 0.5
  const ctr = { reads: 0 }
  try {
    // 1–3. Read new mail: continue a 7-day backfill, or the history API from the saved historyId.
    try {
      let checkpoint = await getBackfill(deps.db)
      const saved = checkpoint ? null : await getHrSecret(deps.db, GMAIL_SECRET_KEYS.historyId)

      if (!checkpoint && saved) {
        // History mode. The saved historyId only moves on once every listed message is stored,
        // so a run cut short (rate limit, cap, time) re-reads from the same startHistoryId.
        s.mode = 'history'
        try {
          const listed: string[] = []
          let newHistoryId: string | null = null
          let page: string | undefined
          let pages = 0
          do {
            const h = await gmail.history(saved, page)
            for (const e of h.history) for (const a of e.messagesAdded ?? []) listed.push(a.message.id)
            newHistoryId = h.historyId
            page = h.nextPageToken
          } while (page && ++pages < 20)
          const unique = [...new Set(listed)]
          const seen = await storedIds(deps, unique)
          const fresh = unique.filter((id) => !seen.has(id))
          let stored = 0
          try {
            await fetchAndStore(deps, fresh, s, ctr, outOfTime, async (done) => { stored += done.length })
          } finally {
            s.leftForNextRun = fresh.length - stored
          }
          if (s.leftForNextRun === 0 && !page && newHistoryId) await setHrSecret(deps.db, GMAIL_SECRET_KEYS.historyId, newHistoryId)
        } catch (e) {
          if (!(e instanceof HistoryExpired)) throw e
          checkpoint = null // too old: start a fresh backfill below
          s.mode = undefined
        }
      }

      if (s.mode !== 'history') {
        s.mode = 'backfill'
        if (!checkpoint) {
          const historyId = (await gmail.profile()).historyId // taken first: nothing between is missed
          const listed: string[] = []
          let page: string | undefined
          do {
            const r = await gmail.listMessages(BACKFILL_QUERY, page)
            listed.push(...r.messages.map((m) => m.id))
            page = r.nextPageToken
          } while (page && listed.length < MAX_LIST)
          // Gmail lists newest first: read oldest first, so a thread is created by its first message.
          const unique = [...new Set(listed.slice(0, MAX_LIST))].reverse()
          checkpoint = { historyId, pending: unique, total: unique.length, startedAt: deps.now.toISOString() }
        }
        // Drop ids already stored (a run that stopped between storing and saving the checkpoint).
        const seen = await storedIds(deps, checkpoint.pending)
        const cp: BackfillCheckpoint = { ...checkpoint, pending: checkpoint.pending.filter((id) => !seen.has(id)) }
        await saveCheckpoint(deps, cp)
        try {
          await fetchAndStore(deps, cp.pending, s, ctr, outOfTime, async (done) => {
            const d = new Set(done)
            cp.pending = cp.pending.filter((id) => !d.has(id))
            await saveCheckpoint(deps, cp)
          })
        } finally {
          s.leftForNextRun = cp.pending.length
        }
        if (cp.pending.length === 0) {
          // Backfill finished: switch to history mode from the id taken at its start.
          await setHrSecret(deps.db, GMAIL_SECRET_KEYS.historyId, cp.historyId)
          await deleteHrSecrets(deps.db, [GMAIL_SECRET_KEYS.backfill])
        }
      }
    } catch (e) {
      if (!(e instanceof GmailRateLimited)) throw e
      s.rateLimited = true
      s.stopped = RATE_LIMIT_STOP
    }

    // 4. Draft every conversation waiting in 'new' (within the time budget), also after a rate limit.
    const { data: waiting } = await deps.db.from('cs_conversations').select('id').eq('status', 'new').order('last_customer_at', { ascending: true }).limit(50)
    for (const w of waiting ?? []) {
      if (Date.now() - started > budget) break
      const r = await processConversation(deps, w.id as string, { actor: opts.actor ?? 'system' })
      s.processed += 1
      if (r.error) s.aiErrors += 1
    }

    // 5. Approved drafts deleted in Gmail without sending.
    s.backToReady = await checkDeletedDrafts(deps)
    // 6. Overdue alerts (once each).
    s.overdue = await alertOverdue(deps)
  } catch (e) {
    if (e instanceof GmailRateLimited) {
      s.rateLimited = true
      s.stopped = RATE_LIMIT_STOP
    } else if (e instanceof GmailDisconnected) {
      await logEvent(deps.db, null, 'poll', 'Stopped: Gmail disconnected (reconnect in Customer service → Settings)')
      const out = { ...s, ok: false, stopped: 'Gmail disconnected — reconnect in Customer service → Settings' }
      await saveLastResult(deps, out)
      return out
    } else {
      const msg = (e as Error).message.slice(0, 200)
      await logEvent(deps.db, null, 'poll_error', msg)
      const out = { ...s, ok: false, stopped: msg }
      await saveLastResult(deps, out)
      return out
    }
  }
  await setHrSecret(deps.db, GMAIL_SECRET_KEYS.lastPollAt, deps.now.toISOString())
  await logEvent(
    deps.db, null, 'poll',
    `${s.mode ?? 'poll'}: ${s.fetched} message(s) read, ${s.newConversations} new conversation(s), ${s.notCs} not CS, ${s.replies} reply(ies) seen, ${s.processed} drafted (${s.aiErrors} AI error), ${s.backToReady} back to Ready, ${s.overdue} overdue alert(s)${s.leftForNextRun ? `, ${s.leftForNextRun} left for the next run` : ''}${s.rateLimited ? ` — ${RATE_LIMIT_STOP}` : ''}`,
    opts.actor ?? 'system',
  )
  await saveLastResult(deps, s)
  return s
}

/** The poll result in plain words (counts only), for the Settings page. */
export function pollResultText(s: PollSummary): string {
  if (!s.ok) return `Stopped: ${s.stopped ?? 'error'}`
  const parts = [s.fetched ? `Read ${s.fetched} email${s.fetched === 1 ? '' : 's'}` : 'No new email']
  if (s.newConversations) parts.push(`${s.newConversations} new conversation${s.newConversations === 1 ? '' : 's'}`)
  if (s.processed) parts.push(`${s.processed} drafted`)
  if (s.aiErrors) parts.push(`${s.aiErrors} AI error${s.aiErrors === 1 ? '' : 's'}`)
  if (s.leftForNextRun) parts.push(`${s.leftForNextRun} left for the next run`)
  return parts.join(', ') + (s.rateLimited ? ` — ${RATE_LIMIT_STOP}` : '')
}

async function saveLastResult(deps: CsDeps, s: PollSummary): Promise<void> {
  const r: LastPollResult = { at: deps.now.toISOString(), ok: s.ok, text: pollResultText(s), fetched: s.fetched, left: s.leftForNextRun }
  await setHrSecret(deps.db, GMAIL_SECRET_KEYS.lastPollResult, JSON.stringify(r)).catch(() => {})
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
  if (conv.status === 'not_cs' && conv.sender_kind === 'self') {
    // The thread was first seen through our own reply (read out of order): now it has the customer's
    // message, classify it as if it were new.
    const reason = notCsReason({ fromEmail: p.fromEmail, subject: p.subject, body: p.body, bulk: p.bulk })
    const c = await updateConversation(db, conv.id, {
      customer_email: p.fromEmail, customer_name: p.fromName.slice(0, 120) || null, sender_kind: senderKind({ fromEmail: p.fromEmail, bulk: p.bulk }),
      status: reason ? 'not_cs' : 'new', not_cs_reason: reason, last_customer_at: p.sentAt, draft_missing_since: null,
    })
    await logEvent(db, conv.id, 'received', reason ? `Customer message, Not CS (${reason})` : 'Customer message in a thread first seen from our reply')
    await label(deps, c, reason ? 'notCs' : 'new')
    if (!reason) s.newConversations += 1
    return
  }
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
