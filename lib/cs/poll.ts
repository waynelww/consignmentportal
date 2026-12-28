// Reading the inbox (every 5 min via pg_cron → /api/cron/cs-poll, or "Check now").
//   • First run: backfill the last 7 days. Then the Gmail history API from the saved historyId
//     (a too-old historyId → a fresh 7-day backfill; dedupe on the Gmail message id makes it safe).
//   • The email gate (lib/cs/gate.ts) judges each message of a thread XCMS doesn't have yet BEFORE
//     storing it: sender → already replied → cheap AI relevance. Only CS enquiries that still need
//     our reply are imported (the whole Gmail thread at once). A skipped message gets one cs_skipped
//     row (no body) and is never fetched or judged again; "Import anyway" on /admin/cs moves it in.
//   • First imported with the newest customer message older than 48 h (backfill of old mail):
//     lands quietly, with no escalation email and no overdue alert until the customer writes again.
//   • One Gmail thread = one conversation. A new customer message re-drafts.
//   • Sent mail from info@xocks.co in a CS thread = the reply was sent (status replied).
//   • Existing Not CS conversations (from before the gate) stay as they are (Not CS tab).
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
import { QUOTED_ORDER_EVENT } from './link'
import { alertOverdue } from './escalate'
import { applyReplyPromise, draftPromise, promiseCleanupOnce } from './promise'
import { getBackfill, GmailDisconnected, GmailError, GmailRateLimited, GMAIL_SECRET_KEYS, HistoryExpired, type BackfillCheckpoint, type LastPollResult } from './gmail'
import { parseGmailMessage, type GmailMessage, type ParsedMessage } from './mime'
import { notCsReason, senderKind } from './filter'
import { gateMessage, isOurs, newestIsOurs, type SkipReason } from './gate'
import { handleAcknowledgement, processConversation } from './process'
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
/** First imported with the newest customer message older than this: no escalation / overdue alert. */
export const QUIET_IMPORT_HOURS = 48
export const RATE_LIMIT_STOP = 'Gmail rate limit — continues next run'

export interface PollSummary {
  ok: boolean
  stopped?: string
  mode?: 'backfill' | 'history'
  fetched: number
  newConversations: number
  /** Messages the gate skipped, by reason (not stored; one cs_skipped row each). */
  skipped: Record<SkipReason, number>
  replies: number
  /** Customer messages that only acknowledged ("thanks", 👍): stored, no draft. */
  acknowledged: number
  processed: number
  aiErrors: number
  backToReady: number
  overdue: number
  leftForNextRun: number
  /** Gmail said "slow down": the run stopped early and keeps its progress. */
  rateLimited?: boolean
  /** Open drafts marked superseded because the team replied by hand in Gmail. */
  superseded?: number
  /** One-time clean-up (first poll after the 28 Dec 2026 fix): draft-time promises cleared. */
  promisesCleared?: number
}

const empty = (): PollSummary => ({ ok: true, fetched: 0, newConversations: 0, skipped: { sender: 0, already_replied: 0, not_cs: 0 }, replies: 0, acknowledged: 0, processed: 0, aiErrors: 0, backToReady: 0, overdue: 0, leftForNextRun: 0 })

/** Ids already stored (cs_messages) or already judged and skipped (cs_skipped): never fetched again. */
async function storedIds(deps: CsDeps, ids: string[], tables: ('cs_messages' | 'cs_skipped')[] = ['cs_messages', 'cs_skipped']): Promise<Set<string>> {
  const seen = new Set<string>()
  for (const table of tables) {
    for (let i = 0; i < ids.length; i += 100) {
      const { data, error } = await deps.db.from(table).select('gmail_message_id').in('gmail_message_id', ids.slice(i, i + 100))
      if (error) throw new Error(`could not read ${table}: ${error.message}`)
      for (const r of data ?? []) seen.add(r.gmail_message_id as string)
    }
  }
  return seen
}

/** Per run: thread metadata read once for the gate's "already replied" check. */
interface RunCtx { reads: number; threads: Map<string, { messages: GmailMessage[] }> }

const saveCheckpoint = (deps: CsDeps, c: BackfillCheckpoint) => setHrSecret(deps.db, GMAIL_SECRET_KEYS.backfill, JSON.stringify(c))

/**
 * Fetch and store `ids` (in order) in batches of FETCH_BATCH, oldest first inside each batch.
 * Each stored (or skipped) id is passed to onDone after its batch. Stops at the per-run cap or the
 * time budget (the rest stays pending). A rate limit stores what was already fetched, then rethrows.
 */
async function fetchAndStore(deps: CsDeps, ids: string[], s: PollSummary, ctr: RunCtx, outOfTime: () => boolean, onDone: (done: string[]) => Promise<void>): Promise<void> {
  for (let i = 0; i < ids.length; i += FETCH_BATCH) {
    if (ctr.reads >= MAX_FETCH_PER_RUN || outOfTime()) break
    const batch = ids.slice(i, i + Math.min(FETCH_BATCH, MAX_FETCH_PER_RUN - ctr.reads))
    const parsed: ParsedMessage[] = []
    // Stored or skipped since it was listed (e.g. imported with its thread earlier in this run).
    const already = await storedIds(deps, batch)
    const done: string[] = batch.filter((id) => already.has(id))
    let limited: unknown = null
    for (const id of batch) {
      if (already.has(id)) continue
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
    // Store / judge what was fetched, even after a rate limit (a new thread's gate may need one more
    // Gmail call; if that is refused too, the rest of this batch waits for the next run).
    for (const p of parsed) {
      try {
        await handleMessage(deps, p, s, ctr)
      } catch (e) {
        if (e instanceof GmailRateLimited) { limited ??= e; break }
        throw e
      }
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
  const ctr: RunCtx = { reads: 0, threads: new Map() }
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

    // 3b. Once: open drafts on conversations already answered by hand before this rule existed.
    s.superseded = (s.superseded ?? 0) + await supersedeBackfillOnce(deps)
    // 3c. Once: promises a draft wrote that the customer was never told (lib/cs/promise.ts).
    const pc = await promiseCleanupOnce(deps.db, deps.now)
    if (pc) s.promisesCleared = pc.cleared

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
    `${s.mode ?? 'poll'}: ${s.fetched} message(s) read, ${s.newConversations} imported, ${skippedTotal(s)} skipped (sender ${s.skipped.sender} / already replied ${s.skipped.already_replied} / not CS ${s.skipped.not_cs}), ${s.replies} reply(ies) seen, ${s.acknowledged} thanks-only, ${s.processed} drafted (${s.aiErrors} AI error), ${s.backToReady} back to Ready, ${s.overdue} overdue alert(s)${s.superseded ? `, ${s.superseded} draft(s) superseded by a hand reply` : ''}${s.promisesCleared !== undefined ? `, one-time clean-up: ${s.promisesCleared} unsent promise(s) cleared` : ''}${s.leftForNextRun ? `, ${s.leftForNextRun} left for the next run` : ''}${s.rateLimited ? ` — ${RATE_LIMIT_STOP}` : ''}`,
    opts.actor ?? 'system',
  )
  await saveLastResult(deps, s)
  return s
}

export const skippedTotal = (s: Pick<PollSummary, 'skipped'>) => s.skipped.sender + s.skipped.already_replied + s.skipped.not_cs

/** The poll result in plain words (counts only), for the Settings page. */
export function pollResultText(s: PollSummary): string {
  if (!s.ok) return `Stopped: ${s.stopped ?? 'error'}`
  const parts = [s.fetched ? `Read ${s.fetched} email${s.fetched === 1 ? '' : 's'}` : 'No new email']
  if (s.newConversations) parts.push(`${s.newConversations} imported`)
  if (skippedTotal(s)) parts.push(`${skippedTotal(s)} skipped`)
  if (s.processed) parts.push(`${s.processed} drafted`)
  if (s.aiErrors) parts.push(`${s.aiErrors} AI error${s.aiErrors === 1 ? '' : 's'}`)
  if (s.promisesCleared !== undefined) parts.push(`one-time clean-up: ${s.promisesCleared} unsent promise${s.promisesCleared === 1 ? '' : 's'} cleared`)
  if (s.leftForNextRun) parts.push(`${s.leftForNextRun} left for the next run`)
  return parts.join(', ') + (s.rateLimited ? ` — ${RATE_LIMIT_STOP}` : '')
}

async function saveLastResult(deps: CsDeps, s: PollSummary): Promise<void> {
  const r: LastPollResult = { at: deps.now.toISOString(), ok: s.ok, text: pollResultText(s), fetched: s.fetched, left: s.leftForNextRun }
  await setHrSecret(deps.db, GMAIL_SECRET_KEYS.lastPollResult, JSON.stringify(r)).catch(() => {})
}

/** One fetched message: a thread XCMS has → ingest; a new thread → the gate, then import or skip. */
async function handleMessage(deps: CsDeps, p: ParsedMessage, s: PollSummary, ctr: RunCtx): Promise<void> {
  const { data: existing } = await deps.db.from('cs_conversations').select('*').eq('gmail_thread_id', p.threadId).maybeSingle()
  if (existing) return ingest(deps, p, s, existing as CsConversation)
  const g = await gateMessage(p, {
    ai: deps.ai,
    threadNewestIsOurs: async () => newestIsOurs(await threadMeta(deps, p.threadId, ctr)),
  })
  if (!g.import) {
    await recordSkip(deps, p, g.reason, g.note)
    s.skipped[g.reason] += 1
    return
  }
  await importThread(deps, p.threadId, s, { known: [p], ctr, note: g.note })
}

async function threadMeta(deps: CsDeps, threadId: string, ctr?: RunCtx): Promise<{ messages: GmailMessage[] }> {
  const hit = ctr?.threads.get(threadId)
  if (hit) return hit
  const t = await deps.gmail!.getThread(threadId)
  ctr?.threads.set(threadId, t)
  return t
}

/** One cs_skipped row: who, subject (≤200), when, why. Never the body. */
async function recordSkip(deps: CsDeps, p: ParsedMessage, reason: SkipReason, note: string): Promise<void> {
  const { error } = await deps.db.from('cs_skipped').upsert({
    gmail_message_id: p.gmailId, gmail_thread_id: p.threadId, from_email: p.fromEmail.slice(0, 200) || null,
    from_name: p.fromName.slice(0, 120) || null, subject: p.subject.slice(0, 200) || null, received_at: p.sentAt,
    reason, ai_note: note.slice(0, 200) || null,
  }, { onConflict: 'gmail_message_id', ignoreDuplicates: true })
  if (error) throw new Error(`skipped message not recorded: ${error.message}`)
}

const isOutgoing = (p: Pick<ParsedMessage, 'fromEmail' | 'labelIds'>) => p.fromEmail === CS_MAILBOX || p.labelIds.includes('SENT')

async function storeMessage(deps: CsDeps, convId: string, p: ParsedMessage): Promise<void> {
  const { data, error } = await deps.db.from('cs_messages').upsert({
    conversation_id: convId, gmail_message_id: p.gmailId, rfc_message_id: p.rfcMessageId, direction: isOutgoing(p) ? 'out' : 'in',
    from_email: p.fromEmail, from_name: p.fromName.slice(0, 120) || null, sent_at: p.sentAt, subject: p.subject.slice(0, 300),
    body_text: p.body.slice(0, 20000), has_attachments: p.hasAttachments, attachment_names: p.attachmentNames.slice(0, 10),
  }, { onConflict: 'gmail_message_id', ignoreDuplicates: true }).select('id')
  if (error) throw new Error(`message not saved: ${error.message}`)
  // A reply quoting OUR order confirmation: keep only the order number (never the quoted text).
  if (data?.length && p.quotedOrder && !isOutgoing(p)) await logEvent(deps.db, convId, QUOTED_ORDER_EVENT, p.quotedOrder)
}

export type ImportResult = { ok: true; conversationId: string; added: number; created: boolean } | { ok: false; error: string }

/**
 * Import a whole Gmail thread as a CS conversation: every message not stored yet (drafts, spam and
 * trash left out), oldest first. A thread XCMS already has only gets its missing messages. The
 * thread's cs_skipped rows are removed. Used by the gate and by "Import anyway".
 */
export async function importThread(
  deps: CsDeps, threadId: string, s: PollSummary | null,
  opts: { known?: ParsedMessage[]; ctr?: RunCtx; note?: string | null; actor?: string; anyway?: boolean } = {},
): Promise<ImportResult> {
  const db = deps.db
  const known = new Map((opts.known ?? []).map((p) => [p.gmailId, p]))
  const meta = await threadMeta(deps, threadId, opts.ctr)
  let ids = (meta.messages ?? []).filter((m) => !(m.labelIds ?? []).some((l) => SKIP_LABELS.has(l))).map((m) => m.id)
  if (!opts.anyway) {
    // From the gate: bring in the thread's messages judged and skipped earlier (they are never
    // fetched again otherwise). Messages not seen yet come in through the normal fetch.
    const { data: sk } = await db.from('cs_skipped').select('gmail_message_id').eq('gmail_thread_id', threadId)
    const skippedIds = new Set((sk ?? []).map((r) => r.gmail_message_id as string))
    ids = ids.filter((id) => skippedIds.has(id) || known.has(id))
  }
  const have = await storedIds(deps, ids, ['cs_messages'])
  const msgs: ParsedMessage[] = []
  for (const id of ids) {
    if (have.has(id)) continue
    const k = known.get(id)
    if (k) { msgs.push(k); continue }
    try {
      const full = await deps.gmail!.getMessage(id)
      if (opts.ctr) opts.ctr.reads += 1
      if ((full.labelIds ?? []).some((l) => SKIP_LABELS.has(l))) continue
      msgs.push(parseGmailMessage(full))
    } catch (e) {
      if (e instanceof GmailError && e.status === 404) continue
      throw e
    }
  }
  for (const k of known.values()) if (!msgs.includes(k) && !have.has(k.gmailId)) msgs.push(k) // listed after the metadata was read
  msgs.sort((a, b) => a.sentAt.localeCompare(b.sentAt))

  const { data: existing } = await db.from('cs_conversations').select('*').eq('gmail_thread_id', threadId).maybeSingle()
  if (existing) {
    let added = 0
    for (const m of msgs) {
      const { data: cur } = await db.from('cs_conversations').select('*').eq('id', (existing as CsConversation).id).single()
      await ingest(deps, m, s ?? empty(), cur as CsConversation)
      added++
    }
    await db.from('cs_skipped').delete().eq('gmail_thread_id', threadId)
    if (opts.anyway) await logEvent(db, (existing as CsConversation).id, 'imported_anyway', `Import anyway: ${added} message(s) added`, opts.actor ?? 'system')
    return { ok: true, conversationId: (existing as CsConversation).id, added, created: false }
  }

  const incoming = msgs.filter((m) => !isOurs(m))
  if (!incoming.length) return { ok: false, error: 'Nothing to import: every message in this thread is from us' }
  const first = incoming[0]
  const newestIn = incoming[incoming.length - 1]
  const outs = msgs.filter((m) => isOutgoing(m))
  const lastReply = outs.length ? outs[outs.length - 1].sentAt : null
  const newestOverallOurs = isOurs(msgs[msgs.length - 1])
  const quiet = deps.now.getTime() - new Date(newestIn.sentAt).getTime() > QUIET_IMPORT_HOURS * 3600_000
  const nowIso = deps.now.toISOString()
  const { data, error } = await db.from('cs_conversations').upsert({
    channel: 'email', gmail_thread_id: threadId, subject: first.subject.slice(0, 300),
    customer_email: first.fromEmail, customer_name: first.fromName.slice(0, 120) || null,
    status: newestOverallOurs ? 'replied' : 'new', not_cs_reason: null, sender_kind: senderKind({ fromEmail: first.fromEmail, bulk: first.bulk }),
    last_customer_at: newestIn.sentAt, last_reply_at: lastReply,
    ...(quiet ? { escalated_at: nowIso, overdue_alerted_at: nowIso } : {}),
  }, { onConflict: 'gmail_thread_id', ignoreDuplicates: false }).select('*')
  if (error || !data?.length) throw new Error(`conversation not saved: ${error?.message ?? 'no row'}`)
  const conv = data[0] as CsConversation
  for (const m of msgs) await storeMessage(deps, conv.id, m)
  await db.from('cs_skipped').delete().eq('gmail_thread_id', threadId)
  if (s) s.newConversations += 1
  await logEvent(db, conv.id, opts.anyway ? 'imported_anyway' : 'received',
    opts.anyway ? `Import anyway: ${msgs.length} message(s)` : `New thread${opts.note ? ` (${opts.note})` : ''}`, opts.actor ?? 'system')
  if (quiet) await logEvent(db, conv.id, 'quiet_import', `Newest customer message older than ${QUIET_IMPORT_HOURS} h when imported: no escalation or overdue alert until the customer writes again`)
  await label(deps, conv, newestOverallOurs ? 'done' : 'new')
  return { ok: true, conversationId: conv.id, added: msgs.length, created: true }
}

/** A message in a thread XCMS already has (as before the gate). */
async function ingest(deps: CsDeps, p: ParsedMessage, s: PollSummary, conv: CsConversation): Promise<void> {
  const db = deps.db
  const outgoing = isOutgoing(p)
  const { data: had } = await db.from('cs_messages').select('id').eq('gmail_message_id', p.gmailId).maybeSingle()
  if (had) return
  await storeMessage(deps, conv.id, p)

  if (outgoing) {
    // A reply typed by hand in Gmail (not an approved XCMS draft): open drafts are out of date.
    const sup = await supersedeForHandReply(deps, conv, p)
    if (sup) s.superseded = (s.superseded ?? 0) + sup
    // Promise rules (lib/cs/promise.ts): this reply's own update time becomes the promise (an approved
    // draft's time only if the sent text names it); otherwise the old promise is cleared. A reply
    // older than our newest one (read out of order) changes nothing.
    if (!conv.last_reply_at || new Date(p.sentAt).getTime() >= new Date(conv.last_reply_at).getTime()) {
      const { data: appr } = await db.from('cs_drafts').select('body, status, facts, version').eq('conversation_id', conv.id).eq('status', 'approved')
      const from = sentDraftOf(p.body, (appr ?? []) as Pick<CsDraft, 'body' | 'status' | 'facts' | 'version'>[])
      const r = await applyReplyPromise(db, conv, {
        body: p.body, sentAt: p.sentAt, intended: from ? draftPromise(from.facts) : null,
        via: from ? 'XCMS reply sent from Gmail' : 'reply typed in Gmail',
      })
      conv = { ...conv, promised_update_at: r.promised_update_at }
    }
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
  // Only "thanks" / "ok noted" / 👍: no reply needed (closed if nothing is pending). Stored above.
  const ack = await handleAcknowledgement(deps, conv, { body: p.body, fromName: p.fromName, reaction: p.reaction ?? null, hasAttachments: p.hasAttachments })
  if (ack.ack) {
    s.acknowledged += 1
    return
  }
  await updateConversation(db, conv.id, { status: 'new', last_customer_at: p.sentAt, draft_missing_since: null })
  await logEvent(db, conv.id, 'received', 'New customer message: re-drafting')
}

// ── A reply typed by hand in Gmail supersedes open drafts ─────────────────────────────────
// (#28148, 23 Dec 2026: the team answered in Gmail and the XCMS draft stayed "ready".)

export const SUPERSEDED_EVENT = 'draft_superseded'
export const SUPERSEDED_TEXT = 'Replied by hand in Gmail: open draft superseded'
/** hr_secrets marker: the one-time sweep of existing rows has run (value = when). */
export const SUPERSEDE_BACKFILL_KEY = 'cs_hand_reply_backfill_done'

const squash = (t: string | null | undefined) => (t ?? '').replace(/\s+/g, ' ').trim().toLowerCase()

/** Did this sent message come from an approved XCMS draft (sent from the Gmail draft, or auto-sent)? */
export function sentFromDraft(sentBody: string, drafts: Pick<CsDraft, 'body' | 'status'>[]): boolean {
  return sentDraftOf(sentBody, drafts) !== null
}

/** The approved XCMS draft this sent message came from (newest first), or null (a hand reply). */
export function sentDraftOf<D extends Pick<CsDraft, 'body' | 'status'> & { version?: number }>(sentBody: string, drafts: D[]): D | null {
  const sent = squash(sentBody)
  if (!sent) return null
  return [...drafts].sort((a, b) => (b.version ?? 0) - (a.version ?? 0)).find((d) => {
    if (d.status !== 'approved') return false
    const want = squash(d.body)
    if (!want) return false
    // The person may add a word in Gmail: the draft's opening (after the greeting) is enough.
    const probe = want.slice(0, 160)
    return sent.includes(probe) || sent.includes(want.slice(Math.min(40, want.length >> 1), 200))
  }) ?? null
}

/**
 * A reply from the mailbox that is not an approved XCMS draft → every open draft (ready / blocked)
 * that answers a customer message older than the reply is superseded, with a cs_events row each.
 * A draft for a customer message that came AFTER the reply is kept.
 */
export async function supersedeForHandReply(deps: CsDeps, conv: CsConversation, p: Pick<ParsedMessage, 'body' | 'sentAt'>): Promise<number> {
  if (conv.last_customer_at && new Date(conv.last_customer_at).getTime() > new Date(p.sentAt).getTime()) return 0
  const { data } = await deps.db.from('cs_drafts').select('id, version, body, status').eq('conversation_id', conv.id).in('status', ['ready', 'blocked', 'approved'])
  const drafts = (data ?? []) as Pick<CsDraft, 'id' | 'version' | 'body' | 'status'>[]
  const open = drafts.filter((d) => d.status === 'ready' || d.status === 'blocked')
  if (!open.length || sentFromDraft(p.body, drafts)) return 0
  return markSuperseded(deps, conv.id, open)
}

async function markSuperseded(deps: CsDeps, convId: string, open: Pick<CsDraft, 'id' | 'version'>[]): Promise<number> {
  let n = 0
  for (const d of open) {
    const { data: upd } = await deps.db.from('cs_drafts').update({ status: 'superseded' }).eq('id', d.id).in('status', ['ready', 'blocked']).select('id')
    if (!upd?.length) continue
    await logEvent(deps.db, convId, SUPERSEDED_EVENT, `${SUPERSEDED_TEXT} (v${d.version})`)
    n++
  }
  return n
}

/**
 * The same rule once for rows from before it: open drafts on conversations whose newest message
 * is ours and newer than the draft (and not an approved XCMS draft). Runs on the first poll after
 * deploy, then never again (SUPERSEDE_BACKFILL_KEY).
 */
export async function supersedeBackfillOnce(deps: CsDeps, opts: { force?: boolean } = {}): Promise<number> {
  if (!opts.force && await getHrSecret(deps.db, SUPERSEDE_BACKFILL_KEY)) return 0
  const { data } = await deps.db.from('cs_drafts').select('id, version, conversation_id, created_at, status').in('status', ['ready', 'blocked']).limit(1000)
  const byConv = new Map<string, { id: string; version: number; created_at: string }[]>()
  for (const d of data ?? []) {
    const list = byConv.get(d.conversation_id as string) ?? []
    list.push({ id: d.id as string, version: d.version as number, created_at: d.created_at as string })
    byConv.set(d.conversation_id as string, list)
  }
  let n = 0
  for (const [convId, open] of byConv) {
    const { data: last } = await deps.db.from('cs_messages').select('direction, sent_at, body_text').eq('conversation_id', convId).order('sent_at', { ascending: false }).limit(1)
    const newest = last?.[0]
    if (!newest || newest.direction !== 'out' || !newest.sent_at) continue
    const sentMs = new Date(newest.sent_at as string).getTime()
    const stale = open.filter((d) => new Date(d.created_at).getTime() < sentMs)
    if (!stale.length) continue
    const { data: appr } = await deps.db.from('cs_drafts').select('body, status').eq('conversation_id', convId).eq('status', 'approved')
    if (sentFromDraft((newest.body_text as string) ?? '', (appr ?? []) as Pick<CsDraft, 'body' | 'status'>[])) continue
    n += await markSuperseded(deps, convId, stale)
  }
  await setHrSecret(deps.db, SUPERSEDE_BACKFILL_KEY, deps.now.toISOString())
  return n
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
