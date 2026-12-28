// Customer service (email) against the LOCAL test database (scripts/e2e/order-tracker/local-stack.sh).
// A fake in-memory Gmail, a fake AI and a fake Shopify/Flexship: nothing leaves this machine.
// Refuses to run unless NEXT_PUBLIC_SUPABASE_URL is 127.0.0.1 / localhost.
//
// Run:
//   scripts/e2e/order-tracker/local-stack.sh start
//   scripts/e2e/order-tracker/local-stack.sh sql -f supabase/migrations/20261225_cs_email.sql   (LOCAL only)
//   scripts/mobile/with-local-env.sh npx tsx scripts/test-cs-db.ts
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { createClient } from '@supabase/supabase-js'
import type { CsAi, ClassifyResult, DraftResult, RelevanceInput, RelevanceResult } from '../lib/cs/ai'
import { alertOverdue, overdueReason } from '../lib/cs/escalate'
import { draftPromise, PROMISE_CLEANUP_KEY, PROMISE_CLEARED_EVENT, PROMISE_FACT, PROMISE_SET_EVENT, promiseCleanupOnce, promiseSetBody, promiseSetTimes } from '../lib/cs/promise'
import { addWorkingHours } from '../lib/cs/time'
import { runAction } from '../lib/cs/actions'
import { runAddressChange, type AddressDeps, type ShopifyOrderLive } from '../lib/cs/address'
import { loadConversation, type CsDeps } from '../lib/cs/core'
import { ALWAYS_HERE_LINE } from '../lib/cs/prompts'
import { connectGmail, getBackfill, gmailStatus, GmailError, GmailRateLimited, GmailScopeMissing, GmailWrongAccount, GMAIL_SECRET_KEYS, HistoryExpired, httpGmail, type GmailApi, type GmailHistory } from '../lib/cs/gmail'
import { b64urlEncode, decodeRaw, type GmailMessage } from '../lib/cs/mime'
import { BACKFILL_QUERY, importThread, MAX_FETCH_PER_RUN, pollInbox, RATE_LIMIT_STOP, SUPERSEDE_BACKFILL_KEY, SUPERSEDED_EVENT, supersedeBackfillOnce } from '../lib/cs/poll'
import { csSettingsFromRows } from '../lib/cs/settings'
import { CS_LABELS, CS_MAILBOX, SIGN_OFF, type CsConversation, type CsSettings, type NewAddress } from '../lib/cs/types'
import type { FlexshipEditClient } from '../lib/flexship/edit'
import type { FlexshipReader } from '../lib/flexship/client'
import { loadTargets } from '../lib/orders/targets'

const URL_ = process.env.NEXT_PUBLIC_SUPABASE_URL ?? ''
if (!/^http:\/\/(127\.0\.0\.1|localhost):/.test(URL_)) {
  console.error('Refusing: NEXT_PUBLIC_SUPABASE_URL is not a local address. This test only runs on the local test stack.')
  process.exit(1)
}
process.env.CRON_SECRET ??= 'local-test-only-cron-secret'
const db = createClient(URL_, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } })
const anon = createClient(URL_, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, { auth: { persistSession: false } })

let passed = 0
async function step(name: string, fn: () => Promise<void>) {
  try { await fn(); passed++; console.log(`PASS ${name}`) } catch (e) { console.error(`FAIL ${name}`); throw e }
}

const NOW = new Date('2026-12-22T02:00:00Z') // Tue 10:00 MYT
const END = SIGN_OFF
const SIZES_BODY = `Hi there! Thanks for writing to us 😊\n\nOur socks come in sizes S, M and L, and M fits most feet.\n\n${END}`
const ASK_ORDER_BODY = `Hi there! Thanks for writing to us 😊\n\nCould you share your order number so we can check it for you?\n\n${END}`
const HOLD_BODY = `Hi there! Thanks for your patience 🙏\n\nA teammate is checking this for you now and will update you soon.\n\n${ALWAYS_HERE_LINE.en}\n\n${SIGN_OFF}`

// ── Fake Gmail ──────────────────────────────────────────────────────────────────────────────
interface FakeGmail extends GmailApi {
  msgs: Map<string, GmailMessage>
  historyAdds: { id: string; threadId: string }[]
  historyId: number
  expired: boolean
  drafts: Map<string, { threadId: string; raw: string }>
  sent: { threadId: string; raw: string }[]
  threadLabels: Map<string, Set<string>>
  failSend: number
  /** Send attempts that are delivered but whose request then times out. */
  timeoutAfterSend: number
  calls: string[]
  /** messages.get calls answered so far; after quotaAfterGets of them, Gmail says "Quota exceeded". */
  gets: number
  quotaAfterGets: number
  /** A non-rate-limit failure for messages.get (e.g. a real 403). */
  failGet: Error | null
  deliver(m: { from: string; threadId: string; subject: string; body: string; at: string; labels?: string[]; headers?: Record<string, string> }): string
}
function fakeGmail(prefix = 'm'): FakeGmail {
  let seq = 0
  const labels: { id: string; name: string }[] = [{ id: 'INBOX', name: 'INBOX' }]
  const g: FakeGmail = {
    msgs: new Map(), historyAdds: [], historyId: 1000, expired: false, drafts: new Map(), sent: [], threadLabels: new Map(), failSend: 0, timeoutAfterSend: 0, calls: [], gets: 0, quotaAfterGets: Infinity, failGet: null,
    deliver(m) {
      const id = `${prefix}${++seq}`
      const headers = [
        { name: 'From', value: m.from }, { name: 'To', value: CS_MAILBOX }, { name: 'Subject', value: m.subject },
        { name: 'Date', value: new Date(m.at).toUTCString() },
        ...(m.headers?.['Message-ID'] ? [] : [{ name: 'Message-ID', value: `<${id}@mail.example.test>` }]),
        ...Object.entries(m.headers ?? {}).map(([name, value]) => ({ name, value })),
      ]
      g.msgs.set(id, {
        id, threadId: m.threadId, labelIds: m.labels ?? ['INBOX', 'UNREAD'], internalDate: String(new Date(m.at).getTime()),
        payload: { mimeType: 'text/plain', headers, body: { data: b64urlEncode(m.body) } },
      })
      g.historyAdds.push({ id, threadId: m.threadId })
      g.historyId += 1
      return id
    },
    async profile() { g.calls.push('profile'); return { emailAddress: CS_MAILBOX, historyId: String(g.historyId) } },
    async listMessages(q) {
      g.calls.push(`list:${q}`)
      // Like Gmail: newest first.
      return { messages: [...g.msgs.values()].reverse().map((m) => ({ id: m.id, threadId: m.threadId })) }
    },
    async history(start): Promise<GmailHistory> {
      g.calls.push(`history:${start}`)
      if (g.expired) throw new HistoryExpired()
      const from = Number(start) - 1000
      const adds = g.historyAdds.slice(Math.max(0, from))
      return { history: adds.map((a) => ({ messagesAdded: [{ message: a }] })), historyId: String(g.historyId) }
    },
    async getMessage(id) {
      g.calls.push(`get:${id}`)
      if (g.failGet) throw g.failGet
      if (g.gets >= g.quotaAfterGets) throw new GmailRateLimited("Gmail rate limit (403): Quota exceeded for quota metric 'Total Query Cost'")
      const m = g.msgs.get(id)
      if (!m) throw new GmailError(404, 'Gmail 404: Not Found')
      g.gets += 1
      return m
    },
    async getThread(id) { return { id, messages: [...g.msgs.values()].filter((m) => m.threadId === id) } },
    async listLabels() { return labels },
    async createLabel(name) { const l = { id: `Label_${labels.length}`, name }; labels.push(l); return l },
    async modifyThread(threadId, add, remove) {
      for (const l of [...add, ...remove]) assert.ok(!/^(INBOX|UNREAD|TRASH|SPAM|SENT|DRAFT)$/.test(l), `touched a system label ${l}`)
      const s = g.threadLabels.get(threadId) ?? new Set<string>()
      for (const r of remove) s.delete(r)
      for (const a of add) s.add(a)
      g.threadLabels.set(threadId, s)
    },
    async createDraft(threadId, raw) { const id = `d${++seq}`; g.drafts.set(id, { threadId, raw }); g.calls.push(`createDraft:${threadId}`); return { id } },
    async updateDraft(draftId, threadId, raw) {
      if (!g.drafts.has(draftId)) throw new Error('draft gone')
      g.drafts.set(draftId, { threadId, raw }); g.calls.push(`updateDraft:${draftId}`); return { id: draftId }
    },
    async getDraft(id) { return g.drafts.has(id) ? { id } : null },
    async deleteDraft(id) { g.drafts.delete(id) },
    async send(threadId, raw) {
      if (g.failSend > 0) { g.failSend--; throw new Error('Gmail 500') }
      g.sent.push({ threadId, raw })
      if (g.timeoutAfterSend > 0) {
        // Gmail sent it (it is in the thread with SENT), but our request timed out.
        g.timeoutAfterSend--
        const d = decodeRaw(raw)
        g.deliver({ from: `Xocks <${CS_MAILBOX}>`, threadId, subject: d.headers.subject ?? '', body: d.body, at: new Date().toISOString(), labels: ['SENT'], headers: { 'Message-ID': d.headers['message-id'] } })
        throw Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' })
      }
      return { id: `s${++seq}`, threadId }
    },
  }
  return g
}

// ── Fake AI ─────────────────────────────────────────────────────────────────────────────────
interface FakeAi extends CsAi {
  cls: Partial<ClassifyResult>; body: string; extra: Partial<DraftResult>; fail: number; prompts: string[]
  /** What the drafter answers to a rewrite request (null → the normal body); rewriteFail → the rewrite errors. */
  rewriteBody: string | null; rewriteFail: boolean
  /** The gate's relevance answers (default: job applications and shop notifications are skipped). */
  rel: (p: RelevanceInput) => RelevanceResult; relCalls: string[]
  /** The acknowledgement check's answers (default: needs a reply). */
  ackAnswer: (text: string) => 'ack_only' | 'needs_reply'; ackCalls: string[]
}
function fakeAi(): FakeAi {
  const ai: FakeAi = {
    cls: {}, body: SIZES_BODY, extra: {}, fail: 0, prompts: [], rewriteBody: null, rewriteFail: false, relCalls: [], ackCalls: [],
    ackAnswer: () => 'needs_reply',
    async ack(p) { ai.ackCalls.push(p.text); return { answer: ai.ackAnswer(p.text) } },
    rel: (p) => (/resume|vacancy|new order/i.test(`${p.subject} ${p.text}`) ? { decision: 'skip', note: 'Job application or shop notification' } : { decision: 'import', note: 'Customer question' }),
    async relevance(p) { ai.relCalls.push(p.subject); return ai.rel(p) },
    async classify() {
      if (ai.fail > 0) { ai.fail--; throw new Error('AI is down') }
      return { topic: 'sizes', language: 'en', is_angry: false, asks_for_human: false, confidence: 'high', order_numbers: [], summary: 'Asks about sizes', ...ai.cls }
    },
    async draft(prompt) {
      ai.prompts.push(prompt)
      const holding = prompt.includes("TASK: A person must handle this")
      const rewrite = prompt.includes('YOUR PREVIOUS DRAFT WAS BLOCKED')
      if (rewrite && ai.rewriteFail) throw new Error('AI is down (rewrite)')
      return { body: holding ? HOLD_BODY : rewrite && ai.rewriteBody != null ? ai.rewriteBody : ai.body, facts: [], actions: [], promised_update_at: null, needs_person: false, needs_person_reason: null, address: null, missing_address_fields: [], ...ai.extra }
    },
    async check() { return { ok: true, reasons: [] } },
  }
  return ai
}

let settingsRows: { key: string; value: string }[] = []
const settings = (over: Partial<CsSettings> = {}): CsSettings => ({ ...csSettingsFromRows(settingsRows), ...over })

async function deps(g: GmailApi | null, ai: FakeAi, over: Partial<CsDeps> = {}): Promise<CsDeps & { emails: { to: string[]; subject: string }[] }> {
  const emails: { to: string[]; subject: string }[] = []
  return {
    db, ai, gmail: g, now: NOW, settings: settings(), targets: await loadTargets(db), shopifyByEmail: null, address: null,
    sendEmail: async (p) => { emails.push({ to: p.to, subject: p.subject }); return { ok: true } },
    emails, ...over,
  }
}

async function reset() {
  await db.from('cs_events').delete().neq('kind', '__none__')
  await db.from('cs_skipped').delete().neq('reason', '__none__')
  await db.from('cs_drafts').delete().neq('kind', '__none__')
  await db.from('cs_messages').delete().neq('direction', '__none__')
  await db.from('cs_conversations').delete().neq('status', '__none__')
  await db.from('hr_secrets').delete().in('key', [...Object.values(GMAIL_SECRET_KEYS), SUPERSEDE_BACKFILL_KEY, PROMISE_CLEANUP_KEY])
  await db.from('notifications').delete().in('reference_type', ['cs_conversation', 'cs_settings'])
  await db.from('order_tracking').delete().like('order_name', '#913%')
  await db.from('cs_sops').update({ auto_send: false }).neq('key', '__none__')
}
const convByThread = async (t: string) => (await db.from('cs_conversations').select('*').eq('gmail_thread_id', t).single()).data as CsConversation
const events = async (convId: string | null, kind?: string) => {
  let q = db.from('cs_events').select('kind, body, actor').order('at', { ascending: true })
  q = convId ? q.eq('conversation_id', convId) : q.is('conversation_id', null)
  if (kind) q = q.eq('kind', kind)
  return (await q).data ?? []
}
const at = (minAgo: number) => new Date(NOW.getTime() - minAgo * 60_000).toISOString()

async function main() {
  settingsRows = ((await db.from('settings').select('key, value').like('key', 'cs_%')).data ?? []) as typeof settingsRows
  await reset()

  // ── Poll ─────────────────────────────────────────────────────────────────────────────────
  const g = fakeGmail()
  const ai = fakeAi()
  g.deliver({ from: 'Amy Tan <amy@example.test>', threadId: 't-sizes', subject: 'Which size?', body: 'Hi, which size fits a UK 8 foot?', at: at(60) })
  g.deliver({ from: 'Shopify <mailer@shopify.com>', threadId: 't-shopify', subject: 'Order #9999 placed', body: 'You have a new order', at: at(50) })
  g.deliver({ from: 'Ben <ben@example.test>', threadId: 't-job', subject: 'Job application: designer', body: 'Please find my resume attached for the vacancy', at: at(40) })
  g.deliver({ from: 'News <news@brand.example.test>', threadId: 't-bulk', subject: 'Big sale', body: 'Sale now', at: at(30), headers: { 'List-Unsubscribe': '<mailto:x@example.test>' } })
  g.deliver({ from: 'Wayne <draft@example.test>', threadId: 't-draft', subject: 'test draft', body: 'a draft', at: at(20), labels: ['DRAFT'] })

  await step('poll: first run backfills 7 days and saves the history id', async () => {
    const d = await deps(g, ai)
    const s = await pollInbox(d, { actor: 'test' })
    assert.equal(s.ok, true, s.stopped)
    assert.equal(s.mode, 'backfill')
    assert.ok(g.calls.includes(`list:${BACKFILL_QUERY}`))
    assert.ok(BACKFILL_QUERY.includes('newer_than:7d'))
    assert.equal(s.fetched, 4, 'the DRAFT message is skipped')
    assert.equal(s.newConversations, 1, 'only the customer question is imported')
    assert.deepEqual(s.skipped, { sender: 1, already_replied: 0, not_cs: 2 })
    const hid = (await db.from('hr_secrets').select('value').eq('key', GMAIL_SECRET_KEYS.historyId).single()).data!.value
    assert.equal(hid, String(g.historyId))
  })

  await step('gate: Shopify / job application / bulk mail are skipped, not stored (one cs_skipped row each, no body)', async () => {
    const want: Record<string, string> = { 't-shopify': 'not_cs', 't-job': 'not_cs', 't-bulk': 'sender' }
    for (const [t, reason] of Object.entries(want)) {
      assert.equal((await db.from('cs_conversations').select('id').eq('gmail_thread_id', t)).data!.length, 0, `${t}: no conversation`)
      const rows = (await db.from('cs_skipped').select('*').eq('gmail_thread_id', t)).data!
      assert.equal(rows.length, 1, t)
      assert.equal(rows[0].reason, reason, t)
      assert.ok(rows[0].subject && rows[0].from_email && rows[0].received_at, t)
      // Only these columns exist: no message body is kept anywhere for skipped mail.
      assert.deepEqual(Object.keys(rows[0]).sort(), ['ai_note', 'created_at', 'from_email', 'from_name', 'gmail_message_id', 'gmail_thread_id', 'id', 'reason', 'received_at', 'subject'])
      assert.ok(!/resume attached|new order|Sale now/i.test(JSON.stringify(rows[0])), `${t}: body text kept`)
    }
    assert.equal((await db.from('cs_messages').select('id')).data!.length, 1, 'only the imported email is in cs_messages')
    assert.equal((await db.from('cs_skipped').select('ai_note').eq('gmail_thread_id', 't-bulk').single()).data!.ai_note, 'Mailing list / bulk mail')
    assert.deepEqual(ai.relCalls.sort(), ['Job application: designer', 'Order #9999 placed', 'Which size?'], 'the bulk sender never reached the AI')
    assert.equal((await db.from('cs_conversations').select('id').eq('gmail_thread_id', 't-draft')).data!.length, 0, 'drafts in the mailbox are never read in')
  })

  await step('poll: a CS email is drafted (checker passed) → Ready, labelled XCMS/Draft ready', async () => {
    const c = await convByThread('t-sizes')
    assert.equal(c.status, 'draft_ready', c.needs_reason ?? '')
    assert.equal(c.topic, 'sizes')
    const L = (await loadConversation(db, c.id))!
    assert.equal(L.drafts.length, 1)
    assert.equal(L.drafts[0].status, 'ready')
    assert.equal(L.drafts[0].checker_ok, true)
    const names = (await g.listLabels()).filter((l) => (g.threadLabels.get('t-sizes') ?? new Set()).has(l.id)).map((l) => l.name)
    assert.deepEqual(names, [CS_LABELS.draftReady])
    assert.equal(g.drafts.size, 0, 'testing mode: nothing goes to Gmail until Approve')
    assert.equal(g.sent.length, 0)
  })

  await step('poll: idempotent (same messages again → nothing new, no extra draft)', async () => {
    await db.from('hr_secrets').delete().eq('key', GMAIL_SECRET_KEYS.historyId) // force a second backfill of the same mail
    const relBefore = ai.relCalls.length
    g.calls.length = 0
    const s = await pollInbox(await deps(g, ai), { actor: 'test' })
    assert.equal(s.fetched, 0)
    assert.equal(s.newConversations, 0)
    assert.equal(ai.relCalls.length, relBefore, 'a skipped message is never judged again')
    const skippedIds = ((await db.from('cs_skipped').select('gmail_message_id')).data ?? []).map((r) => `get:${r.gmail_message_id}`)
    assert.equal(skippedIds.length, 3)
    assert.ok(!g.calls.some((c) => skippedIds.includes(c)), 'nor fetched again')
    assert.equal((await db.from('cs_messages').select('id')).data!.length, 1)
    assert.equal((await db.from('cs_skipped').select('id')).data!.length, 3)
    const c = await convByThread('t-sizes')
    assert.equal((await loadConversation(db, c.id))!.drafts.length, 1)
  })

  await step('poll: resumes from the history id; a new message in the thread re-drafts', async () => {
    g.calls.length = 0
    const saved = (await db.from('hr_secrets').select('value').eq('key', GMAIL_SECRET_KEYS.historyId).single()).data!.value
    g.deliver({ from: 'Amy Tan <amy@example.test>', threadId: 't-sizes', subject: 'Re: Which size?', body: 'Also, do you have kids sizes?', at: at(10) })
    const s = await pollInbox(await deps(g, ai), { actor: 'test' })
    assert.equal(s.mode, 'history')
    assert.ok(g.calls.includes(`history:${saved}`))
    assert.equal(s.fetched, 1)
    const c = await convByThread('t-sizes')
    const L = (await loadConversation(db, c.id))!
    assert.equal(L.messages.length, 2, 'one thread = one conversation')
    assert.deepEqual(L.drafts.map((d) => d.status), ['superseded', 'ready'])
  })

  await step('poll: a too-old history id falls back to a 7-day backfill (dedupe keeps it safe)', async () => {
    g.expired = true
    g.calls.length = 0
    const s = await pollInbox(await deps(g, ai), { actor: 'test' })
    g.expired = false
    assert.equal(s.ok, true)
    assert.equal(s.mode, 'backfill')
    assert.ok(g.calls.includes(`list:${BACKFILL_QUERY}`))
    assert.equal(s.fetched, 0)
  })

  await step('poll: switched off (cs_enabled false) → nothing read', async () => {
    const s = await pollInbox(await deps(g, ai, { settings: settings({ enabled: false }) }))
    assert.match(s.stopped ?? '', /switched off/)
  })

  // ── Import anyway ──
  await step('Import anyway: the skipped thread becomes a normal CS conversation; the cs_skipped row goes; who did it is logged', async () => {
    const row = (await db.from('cs_skipped').select('*').eq('gmail_thread_id', 't-job').single()).data!
    const d = await deps(g, ai)
    const r = await importThread(d, row.gmail_thread_id, null, { actor: 'tester', anyway: true })
    assert.equal(r.ok, true)
    const c = await convByThread('t-job')
    assert.equal(c.status, 'new')
    assert.equal(c.customer_email, 'ben@example.test')
    assert.equal((await db.from('cs_skipped').select('id').eq('gmail_thread_id', 't-job')).data!.length, 0)
    const L = (await loadConversation(db, c.id))!
    assert.equal(L.messages.length, 1)
    assert.match(L.messages[0].body_text ?? '', /resume/)
    assert.ok((await events(c.id)).some((e) => e.kind === 'imported_anyway' && e.actor === 'tester'))
    assert.equal(d.emails.length, 0)
    // The next poll run drafts it like any new conversation.
    await pollInbox(d, { actor: 'test' })
    assert.equal((await convByThread('t-job')).status, 'draft_ready')
  })

  // ── Not CS → back ──
  await step('Not CS → Move back drafts it; Not CS again labels it', async () => {
    const c = await convByThread('t-job')
    const d = await deps(g, ai)
    await runAction(d, c.id, { action: 'not_cs' }, 'tester')
    const r = await runAction(d, c.id, { action: 'back_to_cs' }, 'tester')
    assert.equal(r.ok, true, r.message)
    assert.equal((await convByThread('t-job')).status, 'draft_ready')
    const r2 = await runAction(d, c.id, { action: 'not_cs' }, 'tester')
    assert.equal(r2.ok, true)
    assert.equal((await convByThread('t-job')).status, 'not_cs')
    assert.ok((await events(c.id)).some((e) => e.kind === 'back_to_cs' && e.actor === 'tester'))
  })

  // ── Approve → Gmail draft; reply seen ──
  await step('Approve → a Gmail draft in the thread (from the CS mailbox), status approved_draft_in_gmail', async () => {
    const c = await convByThread('t-sizes')
    const r = await runAction(await deps(g, ai), c.id, { action: 'approve' }, 'tester')
    assert.equal(r.ok, true, r.message)
    assert.ok(r.gmailLink?.includes('t-sizes'))
    assert.equal(g.drafts.size, 1)
    const [dr] = [...g.drafts.values()]
    assert.equal(dr.threadId, 't-sizes')
    const raw = decodeRaw(dr.raw)
    assert.ok(raw.headers.from?.includes(CS_MAILBOX))
    assert.ok(raw.body.includes('sizes S, M and L'))
    assert.equal((await convByThread('t-sizes')).status, 'approved_draft_in_gmail')
    assert.equal(g.sent.length, 0, 'testing mode never sends')
  })

  await step('Approve again after an edit → the SAME Gmail draft is updated (not a second one)', async () => {
    const c = await convByThread('t-sizes')
    await db.from('cs_conversations').update({ status: 'new' }).eq('id', c.id)
    const d = await deps(g, ai)
    await runAction(d, c.id, { action: 'redraft', note: 'mention kids sizes' }, 'tester')
    const r = await runAction(d, c.id, { action: 'approve', body: SIZES_BODY.replace('M fits most feet', 'M fits most feet, and kids come in XS') }, 'tester')
    assert.equal(r.ok, true, r.message)
    assert.equal(g.drafts.size, 1)
    assert.ok(g.calls.some((x) => x.startsWith('updateDraft:')))
    assert.ok([...g.drafts.values()][0].raw.length > 0)
    const L = (await loadConversation(db, c.id))!
    assert.equal(L.drafts.at(-1)!.edited, true)
  })

  await step('Reply seen: the person sends it from Gmail → replied, labelled Done', async () => {
    const id = [...g.drafts.keys()][0]
    g.drafts.delete(id)
    g.deliver({ from: `Xocks <${CS_MAILBOX}>`, threadId: 't-sizes', subject: 'Re: Which size?', body: 'Our socks come in…', at: at(5), labels: ['SENT'] })
    const s = await pollInbox(await deps(g, ai), { actor: 'test' })
    assert.equal(s.replies, 1)
    const c = await convByThread('t-sizes')
    assert.equal(c.status, 'replied')
    assert.ok((await events(c.id)).some((e) => e.kind === 'reply_seen'))
  })

  await step('Reply seen: an approved draft deleted in Gmail for 24 h → back to Ready', async () => {
    g.deliver({ from: 'Cara <cara@example.test>', threadId: 't-del', subject: 'Size question', body: 'Do you have size L?', at: at(4) })
    const d = await deps(g, ai)
    await pollInbox(d)
    const c = await convByThread('t-del')
    assert.equal((await runAction(d, c.id, { action: 'approve' }, 'tester')).ok, true)
    const draftId = [...g.drafts.entries()].find(([, v]) => v.threadId === 't-del')![0]
    g.drafts.delete(draftId)
    await pollInbox(d)
    assert.ok((await convByThread('t-del')).draft_missing_since, 'first seen missing: wait 24 h')
    assert.equal((await convByThread('t-del')).status, 'approved_draft_in_gmail')
    const later = await deps(g, ai, { now: new Date(NOW.getTime() + 25 * 3600_000) })
    const s = await pollInbox(later)
    assert.equal(s.backToReady, 1)
    const after = await convByThread('t-del')
    assert.equal(after.status, 'draft_ready')
    assert.match(after.needs_reason ?? '', /deleted without sending/)
  })

  // ── Blocked / reject / hand / done / write myself / AI error ──
  await step('Checker blocks → Needs person with reasons; edit fixes it → Ready; Approve works', async () => {
    ai.body = 'Hi! Your parcel will come on 30 Dec. 😊'
    g.deliver({ from: 'Dan <dan@example.test>', threadId: 't-block', subject: 'Sizes?', body: 'What sizes?', at: at(3) })
    const d = await deps(g, ai)
    await pollInbox(d)
    ai.body = SIZES_BODY
    const c = await convByThread('t-block')
    assert.equal(c.status, 'needs_person')
    const L = (await loadConversation(db, c.id))!
    assert.equal(L.drafts.at(-1)!.status, 'blocked')
    assert.ok(L.drafts.at(-1)!.checker_reasons.some((r) => /sign-off|always be here|30 Dec|date/i.test(r)), L.drafts.at(-1)!.checker_reasons.join(' | '))
    const blocked = await runAction(d, c.id, { action: 'approve' }, 'tester')
    assert.equal(blocked.ok, false)
    assert.ok(blocked.reasons?.length)
    const e = await runAction(d, c.id, { action: 'edit', body: SIZES_BODY }, 'tester')
    assert.equal(e.ok, true)
    assert.equal(e.reasons, undefined)
    assert.equal((await convByThread('t-block')).status, 'draft_ready')
    assert.equal((await runAction(d, c.id, { action: 'approve' }, 'tester')).ok, true)
  })

  await step('Reject needs a reason → Needs person; Hand to person; Mark done', async () => {
    g.deliver({ from: 'Eve <eve@example.test>', threadId: 't-rej', subject: 'Size?', body: 'Size M ok?', at: at(2) })
    const d = await deps(g, ai)
    await pollInbox(d)
    const c = await convByThread('t-rej')
    assert.equal((await runAction(d, c.id, { action: 'reject', reason: '  ' }, 'tester')).ok, false)
    assert.equal((await runAction(d, c.id, { action: 'reject', reason: 'Too vague' }, 'tester')).ok, true)
    const r = await convByThread('t-rej')
    assert.equal(r.status, 'needs_person')
    assert.match(r.needs_reason ?? '', /Too vague/)
    assert.equal((await runAction(d, c.id, { action: 'hand_to_person', note: 'Wayne' }, 'tester')).ok, true)
    assert.equal((await runAction(d, c.id, { action: 'done' }, 'tester')).ok, true)
    assert.equal((await convByThread('t-rej')).status, 'done')
    const kinds = (await events(c.id)).map((e) => e.kind)
    for (const k of ['rejected', 'handed', 'done']) assert.ok(kinds.includes(k), k)
  })

  await step('AI error → retried once inside the AI; error shown; Retry and Write it myself both work', async () => {
    ai.fail = 1
    g.deliver({ from: 'Fay <fay@example.test>', threadId: 't-aierr', subject: 'Size?', body: 'Size S?', at: at(1) })
    const d = await deps(g, ai)
    const s = await pollInbox(d)
    assert.equal(s.aiErrors, 1)
    const c = await convByThread('t-aierr')
    assert.equal(c.status, 'needs_person')
    assert.match(c.last_error ?? c.needs_reason ?? '', /AI couldn't draft this|AI is down/)
    const retry = await runAction(d, c.id, { action: 'retry' }, 'tester')
    assert.equal(retry.ok, true, retry.message)
    assert.equal((await convByThread('t-aierr')).status, 'draft_ready')
    const w = await runAction(d, c.id, { action: 'write_myself' }, 'tester')
    assert.equal(w.ok, true, w.message)
    assert.equal((await loadConversation(db, c.id))!.drafts.at(-1)!.kind, 'manual')
  })

  // ── Order linking ──
  await db.from('order_tracking').insert([
    { shopify_order_id: 'gid://shopify/Order/913001', order_name: '#91301', email: 'gil@example.test', paid_at: at(3000) },
    { shopify_order_id: 'gid://shopify/Order/913002', order_name: '#91302', email: 'hui@example.test', paid_at: at(3000) },
    { shopify_order_id: 'gid://shopify/Order/913003', order_name: '#91303', email: 'hui@example.test', paid_at: at(2000) },
  ])
  await step('Order linking: a named order number wins', async () => {
    ai.cls = { topic: 'sizes' }
    g.deliver({ from: 'Gil <gil@example.test>', threadId: 't-named', subject: 'About #91301', body: 'Order #91301: what size did I buy?', at: at(1) })
    await pollInbox(await deps(g, ai))
    assert.equal((await convByThread('t-named')).shopify_order_name, '#91301')
  })
  await step('Order linking: several orders by email → the picker; Pick order links it', async () => {
    g.deliver({ from: 'Hui <hui@example.test>', threadId: 't-picker', subject: 'Sizes', body: 'Which size did I order?', at: at(1) })
    const d = await deps(g, ai)
    await pollInbox(d)
    const c = await convByThread('t-picker')
    assert.equal(c.shopify_order_name, null)
    assert.deepEqual(c.order_candidates, ['#91303', '#91302'], 'newest first')
    const r = await runAction(d, c.id, { action: 'pick_order', orderName: '#91302' }, 'tester')
    assert.equal(r.ok, true, r.message)
    assert.equal((await convByThread('t-picker')).shopify_order_name, '#91302')
  })
  await step('Order linking: no order anywhere → the draft asks for the order number (Shopify by email read-only)', async () => {
    ai.cls = { topic: 'where_is_my_order' }
    ai.body = ASK_ORDER_BODY
    const looked: string[] = []
    g.deliver({ from: 'Ivy <ivy@example.test>', threadId: 't-none', subject: 'Where is my parcel', body: 'Where is my parcel?', at: at(1) })
    await pollInbox(await deps(g, ai, { shopifyByEmail: async (e) => { looked.push(e); return [] } }))
    const c = await convByThread('t-none')
    assert.deepEqual(looked, ['ivy@example.test'])
    assert.equal(c.shopify_order_name, null)
    const L = (await loadConversation(db, c.id))!
    assert.equal(L.drafts.at(-1)!.checker_ok, true, L.drafts.at(-1)!.checker_reasons.join(' | '))
    ai.cls = {}
    ai.body = SIZES_BODY
  })

  // ── Order linking: only an order the customer gave us (confirmation reply / typed number / person's pick) ──
  const days = (n: number) => at(n * 1440)
  await db.from('order_tracking').insert([
    { shopify_order_id: 'gid://shopify/Order/913010', order_name: '#91310', customer_name: 'Nur Aina binti Rahman', email: 'aina.old@example.test', phone: '60123456789', ship_state: 'Selangor', paid_at: days(3), placed_at: days(3) },
    { shopify_order_id: 'gid://shopify/Order/913012', order_name: '#91312', customer_name: 'Lim Wei Jie', email: 'lwj.a@example.test', paid_at: days(9), placed_at: days(9) },
    { shopify_order_id: 'gid://shopify/Order/913020', order_name: '#91320', customer_name: 'Kim Soo Ah', email: 'kim@example.test', paid_at: days(4), placed_at: days(4), tracking_no: '630099887766', label_at: days(2) },
    { shopify_order_id: 'gid://shopify/Order/913021', order_name: '#91321', customer_name: 'Kim Soo Ah', email: 'kim@example.test', paid_at: days(5), placed_at: days(5) },
  ])
  await step('Fresh "where is my parcel?" from a known email → NOT linked; reply asks for the number; team suggestion shown; "Use this order" → next draft uses it', async () => {
    ai.cls = { topic: 'where_is_my_order', customer_full_name: null }
    ai.body = ASK_ORDER_BODY
    ai.prompts.length = 0
    g.deliver({ from: 'Aina Rahman <aina.old@example.test>', threadId: 't-known', subject: 'My parcel', body: 'Hi, where is my parcel? Thanks', at: at(1) })
    const d = await deps(g, ai)
    await pollInbox(d)
    const c = await convByThread('t-known')
    assert.equal(c.shopify_order_name, null, 'never auto-linked by email')
    assert.deepEqual(c.order_candidates, ['#91310'], 'team-only suggestion')
    assert.deepEqual((await events(c.id, 'order_linked')).map((e) => e.body), ['none (team suggestions #91310)'])
    const draft = (await loadConversation(db, c.id))!.drafts.at(-1)!
    assert.equal(draft.checker_ok, true, draft.checker_reasons.join(' | '))
    assert.equal(c.status, 'draft_ready')
    assert.ok(/order number/i.test(draft.body) && !draft.body.includes('#91310'), 'the reply asks, and never names the suggestion')
    assert.ok(!ai.prompts.some((p) => p.includes('#91310')), 'suggestions never reach the AI')
    // The person checks it and clicks "Use this order".
    ai.body = `Hi Aina! Thanks for waiting 😊\n\nYour order is being prepared and goes out with our next batch.\n\n${SIGN_OFF}`
    const r = await runAction(d, c.id, { action: 'pick_order', orderName: '#91310' }, 'tester')
    assert.equal(r.ok, true, r.message)
    const L = (await loadConversation(db, c.id))!
    assert.equal(L.conv.shopify_order_name, '#91310')
    assert.deepEqual((await events(c.id, 'order_linked')).map((e) => e.body), ['none (team suggestions #91310)', 'person_picked: #91310'])
    assert.ok(ai.prompts.at(-1)!.includes('#91310'), 'the next draft gets the picked order')
    const after = L.drafts.at(-1)!
    assert.ok(after.body.includes('Your order #91310 is being prepared'), after.body)
    assert.equal(after.checker_ok, true, after.checker_reasons.join(' | '))
    // A later run keeps the person's pick.
    g.deliver({ from: 'Aina Rahman <aina.old@example.test>', threadId: 't-known', subject: 'Re: My parcel', body: 'Any news?', at: at(0) })
    await pollInbox(d)
    assert.equal((await convByThread('t-known')).shopify_order_name, '#91310')
  })
  await step('A name match from a new address → suggestion only; never in the prompt or the reply', async () => {
    ai.body = ASK_ORDER_BODY
    ai.prompts.length = 0
    g.deliver({ from: 'Lim Wei Jie <lwj.new@example.test>', threadId: 't-byname', subject: 'Order', body: 'where is my order', at: at(1) })
    await pollInbox(await deps(g, ai))
    const c = await convByThread('t-byname')
    assert.equal(c.shopify_order_name, null)
    assert.deepEqual(c.order_candidates, ['#91312'])
    assert.ok(!ai.prompts.some((p) => p.includes('#91312')))
    assert.ok(!(await loadConversation(db, c.id))!.drafts.at(-1)!.body.includes('#91312'))
  })
  await step('Confirmation reply ("Re: Order #N confirmed") → linked; the reply gives the tracking number with the carrier', async () => {
    ai.body = `Hi Kim! Thanks for your message 😊\n\nYour order #91320 is on its way with J&T, tracking number 630099887766.\n\n${SIGN_OFF}`
    ai.prompts.length = 0
    g.deliver({ from: 'Kim Soo Ah <kim@example.test>', threadId: 't-confirm', subject: 'Re: Order #91320 confirmed', body: 'When will it arrive?', at: at(1) })
    await pollInbox(await deps(g, ai))
    const c = await convByThread('t-confirm')
    assert.equal(c.shopify_order_name, '#91320', 'the confirmation wins over the other order on that email')
    assert.deepEqual((await events(c.id, 'order_linked')).map((e) => e.body), ['confirmation_reply: #91320'])
    assert.ok(ai.prompts.at(-1)!.includes('630099887766'), 'the tracking number is in the facts')
    const draft = (await loadConversation(db, c.id))!.drafts.at(-1)!
    assert.equal(draft.checker_ok, true, draft.checker_reasons.join(' | '))
    assert.equal(c.status, 'draft_ready')
  })
  await step('Quoted confirmation in the reply body → linked; the quote itself is not stored', async () => {
    ai.body = `Hi Kim! 😊\n\nYour order #91321 is being prepared.\n\n${SIGN_OFF}`
    g.deliver({ from: 'Kim Soo Ah <kim@example.test>', threadId: 't-quoted', subject: 'hello', body: 'Can I add one more pair?\n\nOn Sat, 19 Dec 2026, Xocks wrote:\n> Thank you for your purchase!\n> Order #91321\n> We\'re getting your order ready to be shipped.', at: at(1) })
    await pollInbox(await deps(g, ai))
    const c = await convByThread('t-quoted')
    assert.equal(c.shopify_order_name, '#91321')
    assert.deepEqual((await events(c.id, 'order_linked')).map((e) => e.body), ['confirmation_reply: #91321'])
    const L = (await loadConversation(db, c.id))!
    assert.ok(!(L.messages[0].body_text ?? '').includes('Thank you for your purchase'), 'quote not stored')
    assert.deepEqual((await events(c.id, 'quoted_order')).map((e) => e.body), ['#91321'], 'only the order number is kept')
  })
  await step('A sender who is not on the order is still caught (sender check kept)', async () => {
    g.deliver({ from: 'Someone <other@example.test>', threadId: 't-notyours', subject: 'Re: Order #91320 confirmed', body: 'Where is it?', at: at(1) })
    await pollInbox(await deps(g, ai))
    const c = await convByThread('t-notyours')
    assert.equal(c.status, 'needs_person')
    assert.ok(/email|sender|not the/i.test(c.needs_reason ?? ''), c.needs_reason ?? '')
    ai.cls = {}
    ai.body = SIZES_BODY
  })

  // ── One rewrite ──
  const NO_ASK_BODY = `Hi there! Thanks for writing to us 😊\n\nWe're checking where your parcel is right now.\n\n${SIGN_OFF}`
  await step('Rewrite: a draft blocked for not asking for the order number is fixed by one rewrite → Ready', async () => {
    ai.cls = { topic: 'where_is_my_order' }
    ai.body = NO_ASK_BODY
    ai.rewriteBody = ASK_ORDER_BODY
    ai.prompts.length = 0
    g.deliver({ from: 'Rae <rae@example.test>', threadId: 't-rewrite', subject: 'Parcel', body: 'Where is my parcel?', at: at(1) })
    await pollInbox(await deps(g, ai))
    const c = await convByThread('t-rewrite')
    assert.equal(c.status, 'draft_ready', c.needs_reason ?? '')
    const rw = ai.prompts.find((p) => p.includes('YOUR PREVIOUS DRAFT WAS BLOCKED'))
    assert.ok(rw && rw.includes("doesn't ask for the order number") && rw.includes(NO_ASK_BODY.split('\n')[2]), 'the rewrite gets the reasons and the old draft')
    const L = (await loadConversation(db, c.id))!
    assert.equal(L.drafts.at(-1)!.body, ASK_ORDER_BODY.replace('Hi there! ', 'Hi Rae,\n\n'), 'greeted by the From name (no sign-off)')
    assert.equal(L.drafts.at(-1)!.checker_ok, true)
    assert.ok((await events(c.id, 'drafted')).some((e) => /after one rewrite/.test(e.body ?? '')))
  })
  await step('Rewrite: still wrong after one rewrite → blocked + Needs person, with both reason lists', async () => {
    ai.rewriteBody = NO_ASK_BODY.replace('right now', 'right now, see you on 30 Dec')
    g.deliver({ from: 'Sam <sam@example.test>', threadId: 't-rewrite2', subject: 'Parcel', body: 'Where is my parcel?', at: at(1) })
    await pollInbox(await deps(g, ai))
    const c = await convByThread('t-rewrite2')
    assert.equal(c.status, 'needs_person')
    const d = (await loadConversation(db, c.id))!.drafts.at(-1)!
    assert.equal(d.status, 'blocked')
    assert.ok(d.checker_reasons.some((r) => /30 Dec/.test(r)), 'the rewrite\'s reasons')
    assert.ok(d.checker_reasons.some((r) => /^First draft: .*doesn't ask for the order number/.test(r)), d.checker_reasons.join(' | '))
    assert.ok((await events(c.id, 'drafted')).some((e) => /still blocked after one rewrite/.test(e.body ?? '')))
  })
  await step('Rewrite: an AI error on the rewrite keeps the first blocked draft', async () => {
    ai.rewriteBody = null
    ai.rewriteFail = true
    g.deliver({ from: 'Tia <tia@example.test>', threadId: 't-rewrite3', subject: 'Parcel', body: 'Where is my parcel?', at: at(1) })
    await pollInbox(await deps(g, ai))
    const c = await convByThread('t-rewrite3')
    const d = (await loadConversation(db, c.id))!.drafts.at(-1)!
    assert.equal(d.status, 'blocked')
    assert.equal(d.body, NO_ASK_BODY.replace('Hi there! ', 'Hi Tia,\n\n'))
    assert.ok((await events(c.id, 'drafted')).some((e) => /rewrite failed/.test(e.body ?? '')))
    ai.rewriteFail = false
    ai.cls = {}
    ai.body = SIZES_BODY
  })

  // ── #28148 replay (23 Dec 2026): greeting name, no stock promise, no reply-wait line, hand reply supersedes ──
  await step('#28148 replay: signed "Regards, Ms Loh" on an order for "Yen Loh" → "Hi Ms Loh,", stock promise blocked then rewritten, no reply-wait line', async () => {
    await db.from('order_tracking').insert({ shopify_order_id: 'gid://shopify/Order/913048', order_name: '#91348', customer_name: 'Yen Loh', email: 'loh@example.test', paid_at: at(1500), placed_at: at(1500) })
    ai.cls = { topic: 'change_design', summary: 'Ordered the wrong colour, wants black' }
    // What the AI wrote on 23 Dec (mocked): the order's first name, a stock promise, a reply-wait line.
    ai.body = `Hi Yen! Thanks for letting us know 😊\n\nNo problem, we'll swap them for black on the spot for order #91348.\n\nWe'll check your reply by Thu 24 Dec, 1pm.\n\n${SIGN_OFF}`
    ai.rewriteBody = `Hi Yen! Thanks for letting us know 😊\n\nWe've noted that you'd like black instead for order #91348. A teammate will check if we can change it and get back to you.\n\n${SIGN_OFF}`
    ai.prompts.length = 0
    g.deliver({ from: 'Loh <loh@example.test>', threadId: 't-28148', subject: 'Re: Order #91348 confirmed', body: 'Hi, wrongly ordered colour, need black. Can change?\n\nRegards,\nMs Loh', at: at(2) })
    await pollInbox(await deps(g, ai))
    const c = await convByThread('t-28148')
    assert.equal(c.shopify_order_name, '#91348')
    const first = ai.prompts[0]
    assert.ok(first.includes('GREETING: start the reply with exactly "Hi Ms Loh,"'), 'the drafter is told the greeting')
    assert.ok(/no stock check/i.test(first), 'the drafter is told there is no stock check')
    const rw = ai.prompts.find((p) => p.includes('YOUR PREVIOUS DRAFT WAS BLOCKED'))
    assert.ok(rw && /on the spot/i.test(rw), 'the first draft was blocked for the stock promise')
    assert.ok(!/check your reply/i.test(rw), 'the reply-wait line was removed before the check, so it is not a reason')
    const L = (await loadConversation(db, c.id))!
    const d = L.drafts.at(-1)!
    assert.equal(d.status, 'ready', d.checker_reasons.join(' | '))
    assert.ok(d.body.startsWith('Hi Ms Loh,\n\n'), d.body)
    assert.ok(!/\bYen\b/.test(d.body), 'one name only')
    assert.ok(!/on the spot|in stock|we have black/i.test(d.body))
    assert.ok(!/check your reply/i.test(d.body))
    assert.ok((await events(c.id, 'drafted')).some((e) => /greeting from their sign-off/.test(e.body ?? '')))
    console.log(`  #28148 replay draft v${d.version} (${d.status}):\n${d.body.split('\n').map((l) => `    | ${l}`).join('\n')}`)
  })
  await step('#28148 replay: the team replies by hand in Gmail → the open draft is superseded, one draft_superseded event', async () => {
    g.deliver({ from: `Xocks <${CS_MAILBOX}>`, threadId: 't-28148', subject: 'Re: Order #91348 confirmed', body: 'Hi Ms Loh, sure, we have changed your order to black.', at: at(1), labels: ['SENT'] })
    const s = await pollInbox(await deps(g, ai))
    assert.equal(s.superseded, 1)
    const c = await convByThread('t-28148')
    assert.equal(c.status, 'replied')
    const L = (await loadConversation(db, c.id))!
    assert.deepEqual(L.drafts.map((x) => x.status), ['superseded'])
    const ev = await events(c.id, SUPERSEDED_EVENT)
    assert.equal(ev.length, 1)
    assert.match(ev[0].body ?? '', /^Replied by hand in Gmail: open draft superseded \(v\d+\)$/)
    const log = (await db.from('cs_events').select('body').eq('kind', 'poll').order('at', { ascending: false }).limit(1)).data![0].body as string
    assert.ok(log.includes('1 draft(s) superseded by a hand reply'), log)
    console.log(`  #28148 replay after the hand reply: draft ${L.drafts[0].status}, event "${ev[0].body}"`)
    ai.cls = {}
    ai.body = SIZES_BODY
    ai.rewriteBody = null
  })
  await step('order number: the AI names a different order (#91349) on a thread linked to #91348 → fixed to #91348, logged, Ready', async () => {
    ai.cls = { topic: 'where_is_my_order' }
    ai.body = `Hi Ms Loh! 😊\n\nYour order #91349 is being prepared and ships in the next batch.\n\n${SIGN_OFF}`
    g.deliver({ from: 'Loh <loh@example.test>', threadId: 't-wrongnum', subject: 'Re: Order #91348 confirmed', body: 'When will it ship?\n\nRegards,\nMs Loh', at: at(1) })
    await pollInbox(await deps(g, ai))
    const c = await convByThread('t-wrongnum')
    assert.equal(c.shopify_order_name, '#91348')
    const d = (await loadConversation(db, c.id))!.drafts.at(-1)!
    assert.ok(d.body.includes('Your order #91348 is being prepared'), d.body)
    assert.ok(!d.body.includes('#91349'), 'the wrong number is gone')
    assert.equal((d.body.match(/#91348/g) ?? []).length, 1, 'named once')
    assert.equal(d.checker_ok, true, d.checker_reasons.join(' | '))
    assert.deepEqual((await events(c.id, 'order_fixed')).map((e) => e.body), ['Draft named #91349: changed to the linked order #91348'])
    console.log(`  wrong order number → stored draft:\n${d.body.split('\n').map((l) => `    | ${l}`).join('\n')}`)
  })
  await step('order number: no linked order and the AI names one the customer never gave → blocked, Needs person (never sent)', async () => {
    ai.cls = { topic: 'where_is_my_order' }
    ai.body = `Hi there! 😊\n\nYour order #91399 is being prepared.\n\n${SIGN_OFF}`
    ai.rewriteBody = null
    g.deliver({ from: 'Noor <noor@example.test>', threadId: 't-guessnum', subject: 'Parcel', body: 'Where is my parcel?', at: at(1) })
    await pollInbox(await deps(g, ai))
    const c = await convByThread('t-guessnum')
    assert.equal(c.shopify_order_name, null)
    assert.equal(c.status, 'needs_person')
    const d = (await loadConversation(db, c.id))!.drafts.at(-1)!
    assert.equal(d.status, 'blocked')
    assert.ok(d.checker_reasons.some((r) => /Names order #91399, which the customer didn't give us/.test(r)), d.checker_reasons.join(' | '))
    assert.equal((await events(c.id, 'order_fixed')).length, 0)
    ai.cls = {}
    ai.body = SIZES_BODY
  })
  await step('supersede: a reply sent from an approved XCMS draft does NOT supersede the newer open draft', async () => {
    g.deliver({ from: 'Ann <ann@example.test>', threadId: 't-appr', subject: 'Sizes', body: 'Which size for kids?', at: at(3) })
    const d = await deps(g, ai)
    await pollInbox(d)
    const c = await convByThread('t-appr')
    assert.equal((await runAction(d, c.id, { action: 'approve' }, 'tester')).ok, true)
    const v1 = (await loadConversation(db, c.id))!.drafts.at(-1)!
    assert.equal(v1.status, 'approved')
    await db.from('cs_drafts').insert({ conversation_id: c.id, version: v1.version + 1, kind: 'reply', body: 'Hi Ann,\n\nAnother try.', status: 'ready', checker_ok: true, checker_reasons: [], facts: [], actions: [] })
    g.deliver({ from: `Xocks <${CS_MAILBOX}>`, threadId: 't-appr', subject: 'Re: Sizes', body: `${v1.body}\n\nOn Tue, Ann wrote:\n> Which size for kids?`, at: at(2), labels: ['SENT'] })
    const s = await pollInbox(await deps(g, ai))
    assert.ok(!s.superseded, 'not superseded')
    const L = (await loadConversation(db, c.id))!
    assert.deepEqual(L.drafts.map((x) => x.status), ['approved', 'ready'])
    assert.equal((await events(c.id, SUPERSEDED_EVENT)).length, 0)
  })
  await step('supersede: a customer message newer than the hand reply keeps its draft (read out of order)', async () => {
    g.deliver({ from: 'Bo <bo@example.test>', threadId: 't-order', subject: 'Sizes', body: 'Which size for a UK 9?', at: at(1) })
    await pollInbox(await deps(g, ai))
    const c = await convByThread('t-order')
    g.deliver({ from: `Xocks <${CS_MAILBOX}>`, threadId: 't-order', subject: 'Re: Sizes', body: 'Earlier answer typed by hand.', at: at(5), labels: ['SENT'] })
    const s = await pollInbox(await deps(g, ai))
    assert.ok(!s.superseded)
    assert.deepEqual((await loadConversation(db, c.id))!.drafts.map((x) => x.status), ['ready'])
  })
  await step('supersede backfill: existing open drafts whose newest message is ours and newer → superseded once (marker in hr_secrets)', async () => {
    g.deliver({ from: 'Cy <cy@example.test>', threadId: 't-old1', subject: 'Sizes', body: 'Size for UK 10?', at: at(3) })
    g.deliver({ from: 'Di <di@example.test>', threadId: 't-old2', subject: 'Sizes', body: 'Size for UK 4?', at: at(3) })
    await pollInbox(await deps(g, ai))
    const c1 = await convByThread('t-old1')
    const c2 = await convByThread('t-old2')
    // Before the rule: a hand reply stored on t-old1 (newer than its draft); t-old2 has no reply.
    const later = new Date(Date.now() + 60_000).toISOString()
    await db.from('cs_messages').insert({ conversation_id: c1.id, gmail_message_id: 'bf-out-1', direction: 'out', from_email: CS_MAILBOX, sent_at: later, subject: 'Re: Sizes', body_text: 'Answered by hand.' })
    await db.from('hr_secrets').delete().eq('key', SUPERSEDE_BACKFILL_KEY)
    const n = await supersedeBackfillOnce(await deps(g, ai))
    assert.equal(n, 1)
    assert.deepEqual((await loadConversation(db, c1.id))!.drafts.map((x) => x.status), ['superseded'])
    assert.deepEqual((await loadConversation(db, c2.id))!.drafts.map((x) => x.status), ['ready'])
    assert.equal((await events(c1.id, SUPERSEDED_EVENT)).length, 1)
    assert.ok((await db.from('hr_secrets').select('value').eq('key', SUPERSEDE_BACKFILL_KEY).single()).data?.value, 'marker saved')
    // Runs once: a second stale draft is left alone without force.
    await db.from('cs_messages').insert({ conversation_id: c2.id, gmail_message_id: 'bf-out-2', direction: 'out', from_email: CS_MAILBOX, sent_at: later, subject: 'Re: Sizes', body_text: 'Answered by hand.' })
    assert.equal(await supersedeBackfillOnce(await deps(g, ai)), 0)
    assert.deepEqual((await loadConversation(db, c2.id))!.drafts.map((x) => x.status), ['ready'])
  })

  // ── A7: automated / non-customer senders ──
  await step('A7: the classifier says "not from a customer" (e.g. a stock report) → Not CS, no holding reply', async () => {
    ai.cls = { topic: 'other', not_customer: true }
    g.deliver({ from: 'Reports <reports@pos.example.test>', threadId: 't-report', subject: 'Closing Stock Report', body: 'Attached is the closing stock report for 22 Dec.', at: at(1) })
    await pollInbox(await deps(g, ai))
    const c = await convByThread('t-report')
    assert.equal(c.status, 'not_cs')
    assert.match(c.not_cs_reason ?? '', /Not from a customer/)
    assert.equal((await loadConversation(db, c.id))!.drafts.length, 0, 'no holding reply')
    // A person moves it back to CS: it is drafted, and the next message does not send it to Not CS again.
    const d = await deps(g, ai)
    assert.equal((await runAction(d, c.id, { action: 'back_to_cs' }, 'tester')).ok, true)
    assert.notEqual((await convByThread('t-report')).status, 'not_cs')
    g.deliver({ from: 'Reports <reports@pos.example.test>', threadId: 't-report', subject: 'Re: Closing Stock Report', body: 'Updated report attached.', at: at(0) })
    await pollInbox(d)
    assert.notEqual((await convByThread('t-report')).status, 'not_cs', 'a person\'s "Back to CS" is kept')
    ai.cls = {}
  })

  // ── Address change ──
  const NEWADDR: NewAddress = { name: 'Jay Lim', phone: '0129998888', address1: '12 Jalan Baru 3', address2: '', city: 'Petaling Jaya', zip: '47300', province: 'Selangor' }
  function fakeAddress(o: { fulfillment?: string; doStatus?: string | null; doId?: string | null; email?: string; flexOk?: boolean } = {}) {
    let order: ShopifyOrderLive = {
      id: 'gid://shopify/Order/913009', name: '#91309', email: o.email ?? 'jay@example.test', phone: '0123334444',
      fulfillmentStatus: o.fulfillment ?? 'UNFULFILLED', cancelled: false,
      shipping: { name: 'Jay Lim', phone: '0123334444', address1: '9 Jalan Lama', address2: null, city: 'Kuala Lumpur', zip: '50000', provinceCode: 'KUL', countryCode: 'MY' },
    }
    const calls = { shopifyUpdates: 0, submitted: 0 }
    const reader = {
      findOrder: async () => ({ ok: true, data: o.doId === null ? null : { referenceNo: '91309', deliveryOrderId: o.doId ?? '555', status: o.doStatus ?? 'Pending', statusText: o.doStatus ?? 'Pending' } }),
    } as unknown as FlexshipReader
    const edit: FlexshipEditClient = {
      openPage: async (path) => {
        if (path.includes('account/order/edit')) {
          return { url: path, html: `<form action="index.php?route=account/order/edit" method="post"><input type="hidden" name="order_id" value="555"><input name="shipping_name" value="Jay Lim"><input name="shipping_telephone" value="0123334444"><textarea name="shipping_address">9 Jalan Lama</textarea><input name="shipping_postcode" value="50000"><input name="shipping_city" value="Kuala Lumpur"><select name="shipping_country_id"><option value="129" selected>Malaysia</option></select><select name="shipping_zone_id"><option value="1971" selected>Kuala Lumpur</option><option value="1978">Selangor</option></select><input name="product[0][product_id]" value="SKU-1"><input name="product[0][quantity]" value="2"></form>` }
        }
        if (path.includes('country_id=')) return { url: path, html: JSON.stringify({ zone: [{ zone_id: 1971, name: 'Kuala Lumpur' }, { zone_id: 1978, name: 'Selangor' }] }) }
        if (path.includes('account/order/info')) return { url: path, html: o.flexOk === false || !calls.submitted ? '<p>9 Jalan Lama</p>' : '<p>12 Jalan Baru 3 47300 Petaling Jaya</p>' }
        throw new Error(`unexpected ${path}`)
      },
      submitForm: async (p) => { calls.submitted++; return { url: p, html: 'ok' } },
    }
    const dep: AddressDeps = {
      shopifyOrder: async () => order,
      shopifyUpdate: async (_id, a, province) => {
        calls.shopifyUpdates++
        order = { ...order, shipping: { ...order.shipping!, address1: a.address1, city: a.city, zip: a.zip, provinceCode: province } }
        return { ok: true }
      },
      flexship: async () => ({ reader, edit, end: async () => {} }),
    }
    return { dep, calls }
  }
  const conv0 = (await db.from('cs_conversations').insert({ channel: 'email', gmail_thread_id: 't-addr0', status: 'new', customer_email: 'jay@example.test', sender_kind: 'person' }).select('id').single()).data!.id as string
  const addr = (dep: AddressDeps, email = 'jay@example.test') =>
    runAddressChange(db, dep, { conversationId: conv0, orderName: '#91309', address: NEWADDR, senderEmail: email, senderText: 'please change my address', actor: 'tester' })

  await step('address: Flexship Pending → Shopify + Flexship changed (old → new logged in cs_events only)', async () => {
    const f = fakeAddress()
    const r = await addr(f.dep)
    assert.deepEqual(r, { kind: 'ok', flexship: 'updated' })
    assert.equal(f.calls.shopifyUpdates, 1)
    assert.equal(f.calls.submitted, 1)
    const ev = await events(conv0, 'address_flexship')
    assert.match(ev.at(-1)!.body!, /9 Jalan Lama.*→.*12 Jalan Baru 3/)
  })
  await step('address: not in Flexship yet → Shopify alone is enough', async () => {
    const f = fakeAddress({ doId: null })
    assert.deepEqual(await addr(f.dep), { kind: 'ok', flexship: 'not_in_flexship' })
    assert.equal(f.calls.submitted, 0)
  })
  await step('address: Flexship Picking Completed → too late, nothing changed', async () => {
    const f = fakeAddress({ doStatus: 'Picking Completed' })
    const r = await addr(f.dep)
    assert.equal(r.kind, 'too_late')
    assert.equal(f.calls.shopifyUpdates, 0)
    assert.equal(f.calls.submitted, 0)
  })
  await step('address: Shopify fulfilled → too late, nothing changed', async () => {
    const f = fakeAddress({ fulfillment: 'FULFILLED' })
    const r = await addr(f.dep)
    assert.equal(r.kind, 'too_late')
    assert.equal(f.calls.shopifyUpdates, 0)
  })
  await step('address: sender does not match the order → mismatch, nothing changed', async () => {
    const f = fakeAddress()
    const r = await addr(f.dep, 'someone-else@example.test')
    assert.equal(r.kind, 'mismatch')
    assert.equal(f.calls.shopifyUpdates, 0)
  })
  await step('address: Flexship not verified → partial (Shopify changed)', async () => {
    const f = fakeAddress({ flexOk: false })
    const r = await addr(f.dep)
    assert.equal(r.kind, 'partial')
    assert.equal(f.calls.shopifyUpdates, 1)
  })

  async function addressConv(thread: string) {
    const { data } = await db.from('cs_conversations').insert({
      channel: 'email', gmail_thread_id: thread, subject: 'Change address #91309', status: 'draft_ready', topic: 'change_address',
      customer_email: 'jay@example.test', sender_kind: 'person', shopify_order_name: '#91309', last_customer_at: at(5),
    }).select('id').single()
    const id = data!.id as string
    await db.from('cs_messages').insert({ conversation_id: id, gmail_message_id: `${thread}-m1`, direction: 'in', from_email: 'jay@example.test', sent_at: at(5), subject: 'Change address #91309', body_text: 'Please change the address of #91309 to 12 Jalan Baru 3, 47300 Petaling Jaya, Selangor' })
    await db.from('cs_drafts').insert({
      conversation_id: id, version: 1, kind: 'reply', topic: 'change_address', sop_key: 'change_address', status: 'ready', checker_ok: true, checker_reasons: [], facts: [],
      body: `Hi Jay! Done 😊 Order #91309 will now go to 12 Jalan Baru 3, 47300 Petaling Jaya, Selangor.\n\n${END}`,
      actions: [{ key: 'change_address', label: 'Change the address', done: false, address: NEWADDR }],
    })
    return id
  }
  await step('Approve on an address change: change FIRST, then the confirmation goes to Gmail; checklist ticked', async () => {
    const id = await addressConv('t-addr-ok')
    const f = fakeAddress()
    const r = await runAction(await deps(g, ai, { address: f.dep }), id, { action: 'approve' }, 'tester')
    assert.equal(r.ok, true, r.message)
    assert.equal(f.calls.shopifyUpdates, 1)
    assert.ok([...g.drafts.values()].some((d) => d.threadId === 't-addr-ok'))
    const L = (await loadConversation(db, id))!
    const a = L.drafts.find((d) => d.version === 1)!.actions.find((x) => x.key === 'change_address')!
    assert.equal(a.done, true)
  })
  await step('Approve on an address change that is too late → no confirmation; a "can\'t change now" draft instead', async () => {
    const id = await addressConv('t-addr-late')
    const f = fakeAddress({ doStatus: 'Picking Completed' })
    ai.cls = { topic: 'change_address' }
    ai.body = `Hi Jay! Sorry 🙏 order #91309 is already being packed, so we can't change the address now. You can ask the rider to deliver to the new address.\n\n${END}`
    const r = await runAction(await deps(g, ai, { address: f.dep }), id, { action: 'approve' }, 'tester')
    assert.equal(r.ok, false)
    assert.match(r.message, /NOT changed/)
    assert.ok(![...g.drafts.values()].some((d) => d.threadId === 't-addr-late'), 'the confirmation was not put in Gmail')
    const L = (await loadConversation(db, id))!
    assert.equal(L.drafts.at(-1)!.kind, 'too_late')
    ai.cls = {}
    ai.body = SIZES_BODY
  })
  await step('Approve on a partial change → Needs person + "Flexship updated" card; Done refused until ticked', async () => {
    const id = await addressConv('t-addr-part')
    const f = fakeAddress({ flexOk: false })
    ai.cls = { topic: 'change_address' }
    ai.body = `Hi Jay! We're updating the address of order #91309 to 12 Jalan Baru 3, 47300 Petaling Jaya, Selangor now 😊\n\n${END}`
    const d = await deps(g, ai, { address: f.dep })
    const r = await runAction(d, id, { action: 'approve' }, 'tester')
    assert.equal(r.ok, false)
    const c = (await loadConversation(db, id))!
    assert.equal(c.conv.status, 'needs_person')
    assert.equal(c.conv.flexship_pending, true)
    assert.ok(c.drafts.at(-1)!.actions.some((a) => a.key === 'flexship_updated' && !a.done))
    assert.equal((await runAction(d, id, { action: 'done' }, 'tester')).ok, false)
    assert.equal((await runAction(d, id, { action: 'tick', key: 'flexship_updated', done: true }, 'tester')).ok, true)
    assert.equal((await runAction(d, id, { action: 'done' }, 'tester')).ok, true)
    assert.ok((await events(id)).some((e) => e.kind === 'ticked' || e.kind === 'tick'))
    ai.cls = {}
    ai.body = SIZES_BODY
  })

  // ── Auto mode ──
  await step('auto: send mode + topic on auto → sent via Gmail, labelled, logged', async () => {
    await db.from('cs_sops').update({ auto_send: true }).eq('key', 'sizes')
    g.deliver({ from: 'Kim <kim@example.test>', threadId: 't-auto', subject: 'Size?', body: 'Size for UK 9?', at: at(1) })
    const before = g.sent.length
    await pollInbox(await deps(g, ai, { settings: settings({ sendMode: 'send' }) }))
    assert.equal(g.sent.length, before + 1)
    const c = await convByThread('t-auto')
    assert.equal(c.status, 'replied')
    assert.ok((await events(c.id)).some((e) => e.kind === 'auto_sent'))
  })
  await step('auto: 1 per thread per 10 min (a second message within 10 min → Needs person, not sent)', async () => {
    g.deliver({ from: 'Kim <kim@example.test>', threadId: 't-auto', subject: 'Re: Size?', body: 'And for kids?', at: at(0) })
    const before = g.sent.length
    await pollInbox(await deps(g, ai, { settings: settings({ sendMode: 'send' }) }))
    assert.equal(g.sent.length, before)
    const c = await convByThread('t-auto')
    assert.equal(c.status, 'needs_person')
    assert.match(c.needs_reason ?? '', /1 per thread per 10 minutes/)
  })
  await step('auto: topic NOT on auto → a draft for review (nothing sent)', async () => {
    await db.from('cs_sops').update({ auto_send: false }).eq('key', 'sizes')
    g.deliver({ from: 'Lee <lee@example.test>', threadId: 't-noauto', subject: 'Size?', body: 'Size L?', at: at(0) })
    const before = g.sent.length
    await pollInbox(await deps(g, ai, { settings: settings({ sendMode: 'send' }) }))
    assert.equal(g.sent.length, before)
    assert.equal((await convByThread('t-noauto')).status, 'draft_ready')
  })
  await step('auto: Pause all → drafts only', async () => {
    await db.from('cs_sops').update({ auto_send: true }).eq('key', 'sizes')
    g.deliver({ from: 'May <may@example.test>', threadId: 't-paused', subject: 'Size?', body: 'Size XL?', at: at(0) })
    const before = g.sent.length
    await pollInbox(await deps(g, ai, { settings: settings({ sendMode: 'send', paused: true }) }))
    assert.equal(g.sent.length, before)
    assert.equal((await convByThread('t-paused')).status, 'draft_ready')
  })
  await step('auto: testing mode (gmail_draft) never sends even with the topic on auto', async () => {
    g.deliver({ from: 'Ned <ned@example.test>', threadId: 't-testing', subject: 'Size?', body: 'Size XS?', at: at(0) })
    const before = g.sent.length
    await pollInbox(await deps(g, ai))
    assert.equal(g.sent.length, before)
    assert.equal((await convByThread('t-testing')).status, 'draft_ready')
  })
  await step('auto: send failure → retried once by the caller path, then Needs person + alert', async () => {
    g.failSend = 5
    g.deliver({ from: 'Oli <oli@example.test>', threadId: 't-sendfail', subject: 'Size?', body: 'Size S?', at: at(0) })
    const d = await deps(g, ai, { settings: settings({ sendMode: 'send', escalationEmails: ['team@example.test'] }) })
    await pollInbox(d)
    g.failSend = 0
    const c = await convByThread('t-sendfail')
    assert.equal(c.status, 'needs_person')
    assert.match(c.needs_reason ?? '', /Auto send failed/)
    assert.ok((await events(c.id)).some((e) => e.kind === 'auto_send_failed'))
    assert.equal(d.emails.length, 1)
    assert.ok(!/@/.test(d.emails[0].subject), 'the alert subject holds no email address')
  })
  await step('auto: first send "times out" but was sent → no second send, counted as sent', async () => {
    g.timeoutAfterSend = 1
    g.deliver({ from: 'Quin <quin@example.test>', threadId: 't-timeout', subject: 'Size?', body: 'Size L?', at: at(0) })
    const before = g.sent.length
    await pollInbox(await deps(g, ai, { settings: settings({ sendMode: 'send' }) }))
    g.timeoutAfterSend = 0
    assert.equal(g.sent.length, before + 1, 'exactly one send')
    const c = await convByThread('t-timeout')
    assert.equal(c.status, 'replied')
    const ev = await events(c.id)
    assert.ok(ev.some((e) => e.kind === 'auto_sent'))
    assert.ok(!ev.some((e) => e.kind === 'auto_send_failed'))
    const L = (await loadConversation(db, c.id))!
    const sentMsg = [...g.msgs.values()].find((m) => m.threadId === 't-timeout' && m.labelIds?.includes('SENT'))!
    assert.equal(L.messages.filter((m) => m.direction === 'out').length, 1, 'one outgoing message stored')
    assert.equal(L.messages.find((m) => m.direction === 'out')!.gmail_message_id, sentMsg.id)
    // The next poll sees the sent message in history: still one outgoing message, no new reply.
    await pollInbox(await deps(g, ai, { settings: settings({ sendMode: 'send' }) }))
    assert.equal(g.sent.length, before + 1)
    assert.equal(((await loadConversation(db, c.id))!).messages.filter((m) => m.direction === 'out').length, 1)
  })
  await step('auto: topic on auto that needs a person → an automatic HOLDING reply, stays Needs person', async () => {
    ai.cls = { asks_for_human: true }
    g.deliver({ from: 'Pat <pat@example.test>', threadId: 't-hold', subject: 'Size?', body: 'Let me talk to a person please, size M?', at: at(0) })
    const before = g.sent.length
    await pollInbox(await deps(g, ai, { settings: settings({ sendMode: 'send' }) }))
    ai.cls = {}
    const c = await convByThread('t-hold')
    assert.equal(c.status, 'needs_person')
    const L = (await loadConversation(db, c.id))!
    assert.equal(L.drafts.at(-1)!.kind, 'holding')
    assert.equal(g.sent.length, before + 1, 'the holding reply went out')
    // Rule 1: the firm time stays on the draft; the sent text names no time, so there is no promise.
    assert.ok(draftPromise(L.drafts.at(-1)!.facts), 'the draft carries its intended update time')
    assert.equal(c.promised_update_at, null, 'the customer was told no time: no promise on the conversation')
    assert.equal((await events(c.id, PROMISE_SET_EVENT)).length, 0)
  })
  await step('auto: never to no-reply / bulk senders', async () => {
    const d = await deps(g, ai, { settings: settings({ sendMode: 'send' }) })
    assert.equal((await importThread(d, 't-bulk', null, { actor: 'tester', anyway: true })).ok, true)
    const c = await convByThread('t-bulk')
    assert.equal(c.sender_kind, 'bulk')
    await runAction(d, c.id, { action: 'back_to_cs' }, 'tester')
    assert.ok(!g.sent.some((s) => s.threadId === 't-bulk'))
    await db.from('cs_sops').update({ auto_send: false }).eq('key', 'sizes')
  })

  // ── Gate: already answered, customer writes again; quiet import of old mail ──
  await step('gate: newest message is our reply → skipped "already replied"; the customer writes again → imported with the thread', async () => {
    g.deliver({ from: 'Cara <cara@example.test>', threadId: 't-ans', subject: 'Sizes?', body: 'Do you have size L?', at: at(9) })
    g.deliver({ from: `Xocks <${CS_MAILBOX}>`, threadId: 't-ans', subject: 'Re: Sizes?', body: 'Yes we do!', at: at(8), labels: ['SENT'] })
    const s1 = await pollInbox(await deps(g, ai), { actor: 'test' })
    assert.equal(s1.skipped.already_replied, 1)
    assert.equal(s1.skipped.sender, 1)
    assert.equal((await db.from('cs_conversations').select('id').eq('gmail_thread_id', 't-ans')).data!.length, 0)
    const relBefore = ai.relCalls.length
    g.deliver({ from: 'Cara <cara@example.test>', threadId: 't-ans', subject: 'Re: Sizes?', body: 'Great, and size M for kids?', at: at(7) })
    const s2 = await pollInbox(await deps(g, ai), { actor: 'test' })
    assert.equal(s2.newConversations, 1)
    assert.equal(ai.relCalls.length, relBefore + 1, 'only the new message is judged')
    const c = await convByThread('t-ans')
    assert.equal(c.status, 'draft_ready')
    const L = (await loadConversation(db, c.id))!
    assert.deepEqual(L.messages.map((m) => m.direction), ['in', 'out', 'in'])
    assert.ok(c.last_reply_at)
    assert.equal((await db.from('cs_skipped').select('id').eq('gmail_thread_id', 't-ans')).data!.length, 0)
  })
  await step('overdue: a FUTURE promised update → no alert; promise passes → exactly one alert; new customer message → one more; 4 h guard', async () => {
    const H = 3600_000
    const { data: row } = await db.from('cs_conversations').insert({
      channel: 'email', gmail_thread_id: 't-overdue', status: 'needs_person', customer_email: 'ova@example.test', sender_kind: 'person',
      needs_reason: 'Refund needs a person', last_customer_at: new Date(NOW.getTime() - 26 * H).toISOString(), // first-reply window long gone
      promised_update_at: new Date(NOW.getTime() + 3 * H).toISOString(), escalated_at: new Date(NOW.getTime() - H).toISOString(),
      // As in prod on 23 Dec: alerted earlier, before the (future) promise time.
      overdue_alerted_at: new Date(NOW.getTime() - 30 * 60_000).toISOString(),
    }).select('id').single()
    const id = row!.id as string
    // The promise was given in a reply we sent an hour ago (rule 1): a promise_set row says when.
    await db.from('cs_events').insert({ conversation_id: id, kind: PROMISE_SET_EVENT, actor: 'system', body: promiseSetBody(new Date(NOW.getTime() + 3 * H), new Date(NOW.getTime() - H), 'test') })
    const alerts = async () => (await events(id, 'overdue')).length
    const notes = async () => (await db.from('notifications').select('id').eq('reference_id', id)).data!.length
    const pollAt = async (msFromNow: number) => { await alertOverdue(await deps(g, ai, { now: new Date(NOW.getTime() + msFromNow) })) }
    // 12 consecutive 5-minute polls while the promise is still ahead: nothing.
    for (let i = 0; i < 12; i++) await pollAt(i * 5 * 60_000)
    assert.equal(await alerts(), 0, 'alerted while the promise is in the future')
    assert.equal(await notes(), 0)
    // The promise passes: 12 polls → exactly one alert.
    for (let i = 1; i <= 12; i++) await pollAt(3 * H + i * 5 * 60_000)
    assert.equal(await alerts(), 1, 'one alert per episode')
    const perAlert = await notes()
    assert.ok(perAlert >= 1, 'in-app notification')
    // The customer writes again at +5 h: a new episode, but not within 4 h of the last alert (+3h05).
    await db.from('cs_conversations').update({ last_customer_at: new Date(NOW.getTime() + 5 * H).toISOString() }).eq('id', id)
    for (let i = 1; i <= 12; i++) await pollAt(5 * H + i * 5 * 60_000) // up to +6 h
    assert.equal(await alerts(), 1, '4 h guard')
    for (let i = 0; i < 12; i++) await pollAt(7 * H + 10 * 60_000 + i * 5 * 60_000) // +7h10 … +8h05
    assert.equal(await alerts(), 2, 'one new alert for the new customer message')
    assert.equal(await notes(), perAlert * 2)
    // Hours later, same episode: still no repeat.
    for (let i = 0; i < 12; i++) await pollAt(14 * H + i * 5 * 60_000)
    assert.equal(await alerts(), 2, 'no repeat in the same episode')
    await db.from('cs_conversations').update({ status: 'done' }).eq('id', id)
  })
  await step('quiet import: newest customer message older than 48 h → no escalation, no overdue alert; skipped mail never alerts', async () => {
    const d = await deps(g, ai, { settings: settings({ escalationEmails: ['ops@example.test'] }) })
    const notesBefore = (await db.from('notifications').select('id').eq('reference_type', 'cs_conversation')).data!.length
    ai.cls = { asks_for_human: true, is_angry: true }
    g.deliver({ from: 'Old Olly <olly@example.test>', threadId: 't-quiet', subject: 'Still waiting!!', body: 'I want to talk to a person, my socks?', at: at(60 * 72) })
    g.deliver({ from: 'Angry Bot <alerts@spam.example.test>', threadId: 't-skip-angry', subject: 'URGENT', body: 'Talk to a person now', at: at(1), headers: { 'Precedence': 'bulk' } })
    await pollInbox(d, { actor: 'test' })
    const c = await convByThread('t-quiet')
    assert.equal(c.status, 'needs_person')
    assert.equal(d.emails.length, 0, 'no escalation email')
    assert.equal((await db.from('notifications').select('id').eq('reference_type', 'cs_conversation')).data!.length, notesBefore, 'no in-app alert either')
    assert.equal((await events(c.id, 'escalated')).length, 0)
    assert.equal((await events(c.id, 'quiet_import')).length, 1)
    assert.equal((await db.from('cs_skipped').select('reason').eq('gmail_thread_id', 't-skip-angry').single()).data!.reason, 'sender')
    // Overdue is checked later too (a day on): still quiet, the customer has not written again.
    await db.from('cs_conversations').update({ overdue_alerted_at: null }).eq('id', c.id)
    const later = await deps(g, ai, { now: new Date(NOW.getTime() + 24 * 3600_000), settings: settings({ escalationEmails: ['ops@example.test'] }) })
    await alertOverdue(later)
    assert.equal(later.emails.length, 0, 'no overdue alert')
    // The customer writes again → alerts work as usual.
    g.deliver({ from: 'Old Olly <olly@example.test>', threadId: 't-quiet', subject: 'Re: Still waiting!!', body: 'Hello? A person please.', at: at(-60) })
    const again = await deps(g, ai, { now: new Date(NOW.getTime() + 2 * 3600_000), settings: settings({ escalationEmails: ['ops@example.test'] }) })
    await pollInbox(again, { actor: 'test' })
    ai.cls = {}
    assert.equal((await events(c.id, 'escalated')).length, 1, 'a new customer message escalates again')
    assert.equal(again.emails.length, 1)
  })

  // ── Customer only acknowledges ("thanks", 👍): no reply needed ──
  const draftsOf = async (convId: string) => (await db.from('cs_drafts').select('id').eq('conversation_id', convId)).data!.length
  const reaction = (threadId: string, emoji: string, minAgo: number) => {
    const id = g.deliver({ from: 'Dina Lee <dina@example.test>', threadId, subject: 'Re: Socks for kids', body: 'x', at: at(minAgo) })
    const m = g.msgs.get(id)!
    m.payload = { mimeType: 'multipart/alternative', headers: m.payload!.headers, parts: [
      { mimeType: 'text/plain', body: { data: b64urlEncode('Dina reacted via Gmail') } },
      { mimeType: 'text/vnd.google.email-reaction+json', body: { data: b64urlEncode(JSON.stringify({ version: 1, emoji })) } },
    ] }
    return id
  }
  let ackConv: CsConversation
  await step('ack: settled conversation + "thank you" → done, no draft, no escalation, message stored', async () => {
    const d = await deps(g, ai, { settings: settings({ escalationEmails: ['ops@example.test'] }) })
    g.deliver({ from: 'Dina Lee <dina@example.test>', threadId: 't-ack', subject: 'Socks for kids', body: 'Do you have socks for kids?', at: at(6) })
    await pollInbox(d, { actor: 'test' })
    g.deliver({ from: `Xocks <${CS_MAILBOX}>`, threadId: 't-ack', subject: 'Re: Socks for kids', body: 'Yes, size S fits kids.', at: at(5), labels: ['SENT'] })
    await pollInbox(d, { actor: 'test' })
    ackConv = await convByThread('t-ack')
    assert.equal(ackConv.status, 'replied')
    const drafts = await draftsOf(ackConv.id)
    const notes = (await db.from('notifications').select('id').eq('reference_type', 'cs_conversation')).data!.length
    g.deliver({ from: 'Dina Lee <dina@example.test>', threadId: 't-ack', subject: 'Re: Socks for kids', body: 'Thank you!\n\nSent from my iPhone', at: at(4) })
    const s = await pollInbox(d, { actor: 'test' })
    assert.equal(s.acknowledged, 1)
    const c = await convByThread('t-ack')
    assert.equal(c.status, 'done')
    assert.equal(await draftsOf(c.id), drafts, 'no draft')
    assert.equal(d.emails.length, 0, 'no escalation email')
    assert.equal((await db.from('notifications').select('id').eq('reference_type', 'cs_conversation')).data!.length, notes, 'no in-app alert')
    assert.deepEqual((await events(c.id, 'ack_closed')).map((e) => e.body), ['Customer acknowledged — closed, no reply needed'])
    assert.equal((await events(c.id, 'escalated')).length, 0)
    const L = (await loadConversation(db, c.id))!
    assert.deepEqual(L.messages.map((m) => m.direction), ['in', 'out', 'in'], 'the thanks is stored in the thread history')
    assert.ok(g.threadLabels.get('t-ack')?.has([...((await g.listLabels()))].find((l) => l.name === CS_LABELS.done)!.id), 'XCMS/Done label')
    // Later: no overdue alert either.
    const later = await deps(g, ai, { now: new Date(NOW.getTime() + 48 * 3600_000), settings: settings({ escalationEmails: ['ops@example.test'] }) })
    await alertOverdue(later)
    assert.equal((await events(c.id, 'overdue')).length, 0)
    assert.equal(ai.ackCalls.length, 0, 'obvious thanks: no AI call')
  })
  await step('ack: a Gmail emoji reaction on a done conversation stays done (no draft)', async () => {
    reaction('t-ack', '👍', 3)
    const d = await deps(g, ai)
    const drafts = await draftsOf(ackConv.id)
    const s = await pollInbox(d, { actor: 'test' })
    assert.equal(s.acknowledged, 1)
    assert.equal((await convByThread('t-ack')).status, 'done')
    assert.equal(await draftsOf(ackConv.id), drafts)
    const ev = await events(ackConv.id, 'ack_closed')
    assert.equal(ev.length, 2)
    assert.match(ev[1].body ?? '', /emoji reaction/)
  })
  await step('ack: pending address change + "ok thanks" → status unchanged, no draft, event says what is pending', async () => {
    const d = await deps(g, ai, { settings: settings({ escalationEmails: ['ops@example.test'] }) })
    g.deliver({ from: 'Evan Ong <evan@example.test>', threadId: 't-ack2', subject: 'Address', body: 'Do you ship to Sabah?', at: at(6) })
    await pollInbox(d, { actor: 'test' })
    g.deliver({ from: `Xocks <${CS_MAILBOX}>`, threadId: 't-ack2', subject: 'Re: Address', body: 'Yes we do.', at: at(5), labels: ['SENT'] })
    await pollInbox(d, { actor: 'test' })
    const before = await convByThread('t-ack2')
    assert.equal(before.status, 'replied')
    await db.from('cs_conversations').update({ flexship_pending: true }).eq('id', before.id)
    const drafts = await draftsOf(before.id)
    g.deliver({ from: 'Evan Ong <evan@example.test>', threadId: 't-ack2', subject: 'Re: Address', body: 'ok thanks', at: at(4) })
    const s = await pollInbox(d, { actor: 'test' })
    assert.equal(s.acknowledged, 1)
    const c = await convByThread('t-ack2')
    assert.equal(c.status, 'replied', 'status unchanged')
    assert.equal(await draftsOf(c.id), drafts, 'no draft')
    assert.equal(d.emails.length, 0, 'no alert email')
    const ev = await events(c.id, 'ack_pending')
    assert.equal(ev.length, 1)
    assert.equal(ev[0].body, 'Customer acknowledged — no reply needed; still pending: address change waiting for Flexship')
    assert.equal((await events(c.id, 'ack_closed')).length, 0)
    // Waiting for approval: also kept as it is (draft_ready), no new draft.
    await db.from('cs_conversations').update({ flexship_pending: false, status: 'draft_ready' }).eq('id', c.id)
    g.deliver({ from: 'Evan Ong <evan@example.test>', threadId: 't-ack2', subject: 'Re: Address', body: 'noted, tq', at: at(3) })
    await pollInbox(d, { actor: 'test' })
    assert.equal((await convByThread('t-ack2')).status, 'draft_ready')
    assert.equal(await draftsOf(c.id), drafts)
    assert.match((await events(c.id, 'ack_pending'))[1].body ?? '', /a reply waiting for approval/)
  })
  await step('ack: not obvious → cheap AI; "needs_reply" drafts as normal, "ack_only" closes', async () => {
    const d = await deps(g, ai)
    await db.from('cs_conversations').update({ status: 'replied' }).eq('id', (await convByThread('t-ack2')).id)
    ai.ackAnswer = (t) => (/blessed/.test(t) ? 'ack_only' : 'needs_reply')
    g.deliver({ from: 'Evan Ong <evan@example.test>', threadId: 't-ack2', subject: 'Re: Address', body: 'Thanks, have a blessed Christmas Eve', at: at(2) })
    await pollInbox(d, { actor: 'test' })
    assert.equal((await convByThread('t-ack2')).status, 'done')
    assert.equal(ai.ackCalls.length, 1)
    ai.ackAnswer = () => 'needs_reply'
  })
  await step('ack: a later real message reopens the conversation and is drafted as normal', async () => {
    const d = await deps(g, ai)
    const drafts = await draftsOf(ackConv.id)
    g.deliver({ from: 'Dina Lee <dina@example.test>', threadId: 't-ack', subject: 'Re: Socks for kids', body: 'Thanks, but one pair is torn', at: at(1) })
    const s = await pollInbox(d, { actor: 'test' })
    assert.equal(s.acknowledged, 0)
    const c = await convByThread('t-ack')
    assert.ok(['draft_ready', 'needs_person'].includes(c.status), c.status)
    assert.equal(await draftsOf(c.id), drafts + 1, 'a new draft')
    assert.equal((await events(c.id, 'received')).at(-1)?.body, 'New customer message: re-drafting')
  })
  await step('ack: a NEW thread that is only thanks is skipped by the gate ("not CS", "Acknowledgement only"), not stored', async () => {
    const d = await deps(g, ai)
    const rel = ai.relCalls.length
    g.deliver({ from: 'Fay <fay@example.test>', threadId: 't-ack-new', subject: 'Re: your parcel', body: 'Terima kasih 🙏', at: at(1) })
    const s = await pollInbox(d, { actor: 'test' })
    assert.equal(s.skipped.not_cs, 1)
    const row = (await db.from('cs_skipped').select('reason, ai_note, subject').eq('gmail_thread_id', 't-ack-new').single()).data!
    assert.deepEqual(row, { reason: 'not_cs', ai_note: 'Acknowledgement only', subject: 'Re: your parcel' })
    assert.equal(ai.relCalls.length, rel, 'relevance AI not asked')
    assert.equal((await db.from('cs_conversations').select('id').eq('gmail_thread_id', 't-ack-new')).data!.length, 0)
  })

  // ── Gmail connect / disconnect ──
  const tokenReplies: Record<string, unknown>[] = []
  const srv = createServer((req, res) => {
    let b = ''
    req.on('data', (c) => (b += c))
    req.on('end', () => {
      const r = tokenReplies.shift() ?? { error: 'invalid_grant' }
      res.writeHead(r.error ? 400 : 200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(r))
    })
  })
  await new Promise<void>((ok) => srv.listen(0, '127.0.0.1', ok))
  process.env.GOOGLE_OAUTH_TOKEN_URL = `http://127.0.0.1:${(srv.address() as AddressInfo).port}/token`
  process.env.GMAIL_API_BASE = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`
  const idToken = (email: string) => `x.${Buffer.from(JSON.stringify({ email })).toString('base64url')}.y`
  const GMAIL_SCOPE = 'https://www.googleapis.com/auth/gmail.modify'

  await step('connect: the wrong account is refused and nothing is saved', async () => {
    tokenReplies.push({ access_token: 'a', refresh_token: 'r', scope: `openid email ${GMAIL_SCOPE}`, id_token: idToken('someone@example.test') })
    await assert.rejects(connectGmail(db, 'code'), (e) => e instanceof GmailWrongAccount && e.account === 'someone@example.test')
    assert.equal((await gmailStatus(db)).connected, false)
  })
  await step('connect: Gmail box not ticked (scope missing) is refused', async () => {
    tokenReplies.push({ access_token: 'a', refresh_token: 'r', scope: 'openid email', id_token: idToken(CS_MAILBOX) })
    await assert.rejects(connectGmail(db, 'code'), (e) => e instanceof GmailScopeMissing)
    assert.equal((await gmailStatus(db)).connected, false)
  })
  await step('connect: the CS mailbox with Gmail ticked → Connected as … since …', async () => {
    tokenReplies.push({ access_token: 'a', refresh_token: 'local-test-refresh', scope: `openid email ${GMAIL_SCOPE}`, id_token: idToken(CS_MAILBOX) })
    assert.equal(await connectGmail(db, 'code'), CS_MAILBOX)
    const s = await gmailStatus(db)
    assert.equal(s.connected, true)
    assert.equal(s.account, CS_MAILBOX)
    assert.ok(s.connectedAt)
  })
  await step('invalid_grant → Disconnected, one admin alert, the poll stops', async () => {
    const d = await deps(httpGmail(db), ai)
    const s1 = await pollInbox(d)
    assert.equal(s1.ok, false)
    assert.match(s1.stopped ?? '', /disconnected/i)
    const st = await gmailStatus(db)
    assert.equal(st.status, 'disconnected')
    assert.equal(st.connected, false)
    const n1 = (await db.from('notifications').select('id').eq('reference_type', 'cs_settings')).data!.length
    assert.ok(n1 > 0)
    // A second run: still stopped, no second alert.
    await pollInbox(await deps(httpGmail(db), ai))
    const n2 = (await db.from('notifications').select('id').eq('reference_type', 'cs_settings')).data!.length
    assert.equal(n2, n1)
    assert.equal((await events(null, 'gmail_disconnected')).length, 1)
  })
  await step('Gmail disconnected: Approve shows a way out (reconnect)', async () => {
    const c = await convByThread('t-noauto')
    const r = await runAction(await deps(null, ai), c.id, { action: 'approve' }, 'tester')
    assert.equal(r.ok, false)
    assert.match(r.message, /Connect Gmail/)
  })
  srv.close()

  // ── Gmail rate limits: keep progress, resume the backfill, history mode keeps its start ──
  const secret = async (k: string) => (await db.from('hr_secrets').select('value').eq('key', k).maybeSingle()).data?.value as string | undefined
  const stored = async (pfx: string) => ((await db.from('cs_messages').select('gmail_message_id').like('gmail_message_id', `${pfx}%`)).data ?? []).map((r) => r.gmail_message_id as string)
  const fresh = async () => { await db.from('hr_secrets').delete().in('key', [GMAIL_SECRET_KEYS.historyId, GMAIL_SECRET_KEYS.backfill, GMAIL_SECRET_KEYS.lastPollResult]) }
  const q = fakeGmail('q')
  await step('rate limit: backfill stops cleanly after N messages, keeps them and a checkpoint (ok, no historyId)', async () => {
    await fresh()
    // Our reply in a thread whose customer email is older than 7 days: listed first, it must still create the thread.
    q.deliver({ from: `Xocks <${CS_MAILBOX}>`, threadId: 'tq-old', subject: 'Re: my socks', body: 'Thanks, all sorted.', at: at(600), labels: ['SENT'] })
    for (let i = 0; i < 30; i++) q.deliver({ from: `Cust ${i % 3} <c${i % 3}@example.test>`, threadId: `tq-${i % 3}`, subject: `Question ${i % 3}`, body: `Which size fits? (${i})`, at: at(500 - i) })
    q.quotaAfterGets = 10
    const startHistory = String(q.historyId)
    const s = await pollInbox(await deps(q, ai), { actor: 'test' })
    assert.equal(s.ok, true, s.stopped)
    assert.equal(s.rateLimited, true)
    assert.equal(s.stopped, RATE_LIMIT_STOP)
    assert.equal(s.fetched, 10)
    assert.equal(s.leftForNextRun, 21)
    assert.equal((await stored('q')).length, 9, 'the 10 fetched messages are kept: 9 stored, our reply skipped')
    assert.equal(s.skipped.sender, 1)
    assert.equal((await db.from('cs_skipped').select('reason').eq('gmail_thread_id', 'tq-old').single()).data!.reason, 'sender')
    assert.equal(await secret(GMAIL_SECRET_KEYS.historyId), undefined, 'historyId only saved at the end')
    const cp = (await getBackfill(db))!
    assert.equal(cp.historyId, startHistory)
    assert.equal(cp.pending.length, 21)
    assert.equal(cp.total, 31)
    assert.ok(s.processed >= 1, 'drafting still ran for stored conversations')
    const st = await gmailStatus(db)
    assert.equal(st.backfillLeft, 21)
    assert.match(st.lastPoll!.text, /Read 10 emails.*21 left.*Gmail rate limit — continues next run/)
    assert.ok(!/@/.test(st.lastPoll!.text))
  })
  await step('rate limit: the next run continues the same backfill (no relisting), finishes, then saves historyId', async () => {
    q.quotaAfterGets = Infinity
    q.calls.length = 0
    q.deliver({ from: 'Late <late@example.test>', threadId: 'tq-late', subject: 'Hello', body: 'Arrived during the catch-up', at: at(5) })
    const s = await pollInbox(await deps(q, ai), { actor: 'test' })
    assert.equal(s.ok, true, s.stopped)
    assert.equal(s.rateLimited, undefined)
    assert.equal(s.mode, 'backfill')
    assert.ok(!q.calls.some((c) => c.startsWith('list:') || c === 'profile'), 'continued from the checkpoint')
    assert.equal(s.fetched, 21)
    assert.equal(s.leftForNextRun, 0)
    const ids = await stored('q')
    assert.equal(ids.length, 30, 'our reply in tq-old is skipped (sender), not stored')
    assert.equal(new Set(ids).size, ids.length, 'no duplicate cs_messages')
    assert.equal((await db.from('cs_conversations').select('id').eq('gmail_thread_id', 'tq-old')).data!.length, 0)
    assert.equal(await getBackfill(db), null, 'checkpoint gone')
    assert.equal(await secret(GMAIL_SECRET_KEYS.historyId), String(Number(q.historyId) - 1), 'the historyId taken when the backfill started')
    assert.equal((await gmailStatus(db)).backfillLeft, null)
    // The message that arrived during the catch-up comes in through history mode.
    const h = await pollInbox(await deps(q, ai), { actor: 'test' })
    assert.equal(h.mode, 'history')
    assert.equal(h.fetched, 1)
    assert.equal((await stored('q')).length, 31)
  })
  await step('a thread first seen through our own reply becomes a CS conversation when the customer writes', async () => {
    q.deliver({ from: 'Old Cust <old@example.test>', threadId: 'tq-old', subject: 'Re: my socks', body: 'One more question: which size for kids?', at: at(3) })
    const s = await pollInbox(await deps(q, ai), { actor: 'test' })
    assert.equal(s.fetched, 1)
    const c = await convByThread('tq-old')
    assert.notEqual(c.status, 'not_cs')
    assert.equal(c.customer_email, 'old@example.test')
    assert.equal(c.sender_kind, 'person')
    const L = (await loadConversation(db, c.id))!
    assert.deepEqual(L.messages.map((m) => m.direction), ['out', 'in'], 'our earlier (skipped) reply comes in with the thread')
    assert.equal((await db.from('cs_skipped').select('id').eq('gmail_thread_id', 'tq-old')).data!.length, 0)
    assert.equal((await stored('q')).length, 33)
  })
  await step('rate limit in history mode: the next run re-reads from the same startHistoryId; nothing lost or doubled', async () => {
    const start = (await secret(GMAIL_SECRET_KEYS.historyId))!
    for (let i = 0; i < 5; i++) q.deliver({ from: 'Dee <dee@example.test>', threadId: 'tq-h', subject: 'Order?', body: `Where is my order (${i})`, at: at(2) })
    q.gets = 0
    q.quotaAfterGets = 2
    q.calls.length = 0
    const s1 = await pollInbox(await deps(q, ai), { actor: 'test' })
    assert.equal(s1.ok, true)
    assert.equal(s1.rateLimited, true)
    assert.equal(s1.mode, 'history')
    assert.equal(s1.fetched, 2)
    assert.equal(s1.leftForNextRun, 3)
    assert.equal(await secret(GMAIL_SECRET_KEYS.historyId), start, 'historyId not moved')
    q.quotaAfterGets = Infinity
    q.calls.length = 0
    const s2 = await pollInbox(await deps(q, ai), { actor: 'test' })
    assert.ok(q.calls.includes(`history:${start}`), 'same startHistoryId')
    assert.equal(s2.fetched, 3)
    assert.equal(s2.leftForNextRun, 0)
    assert.equal(await secret(GMAIL_SECRET_KEYS.historyId), String(q.historyId))
    const ids = await stored('q')
    assert.equal(ids.length, 38)
    assert.equal(new Set(ids).size, ids.length)
  })
  await step('a real Gmail 403 (insufficient permission) is NOT a rate limit: the run stops with an error', async () => {
    q.deliver({ from: 'Eve <eve@example.test>', threadId: 'tq-e', subject: 'Hi', body: 'Hello', at: at(1) })
    q.failGet = new GmailError(403, 'Gmail 403: Request had insufficient authentication scopes.')
    const start = await secret(GMAIL_SECRET_KEYS.historyId)
    const s = await pollInbox(await deps(q, ai), { actor: 'test' })
    q.failGet = null
    assert.equal(s.ok, false)
    assert.match(s.stopped ?? '', /403/)
    assert.equal(await secret(GMAIL_SECRET_KEYS.historyId), start)
    assert.ok((await events(null, 'poll_error')).some((e) => /403/.test(e.body ?? '')))
    assert.equal((await gmailStatus(db)).lastPoll!.ok, false)
    const ok = await pollInbox(await deps(q, ai), { actor: 'test' })
    assert.equal(ok.fetched, 1)
  })
  await step(`cap: at most ${MAX_FETCH_PER_RUN} messages fetched per run; the rest wait for the next run`, async () => {
    await fresh()
    const c = fakeGmail('k')
    for (let i = 0; i < 120; i++) c.deliver({ from: `K <k${i % 4}@example.test>`, threadId: `tk-${i % 4}`, subject: 'Socks', body: `Question ${i}`, at: at(400 - i) })
    const s1 = await pollInbox(await deps(c, ai), { actor: 'test' })
    assert.equal(s1.ok, true)
    assert.equal(s1.fetched, MAX_FETCH_PER_RUN)
    assert.equal(s1.leftForNextRun, 20)
    assert.equal((await getBackfill(db))!.pending.length, 20)
    const s2 = await pollInbox(await deps(c, ai), { actor: 'test' })
    assert.equal(s2.fetched, 20)
    const ids = await stored('k')
    assert.equal(ids.length, 120)
    assert.equal(new Set(ids).size, 120)
    assert.equal(await getBackfill(db), null)
  })
  await step('429 from Gmail then success → the client retries; the message is stored once', async () => {
    await fresh()
    const r = fakeGmail('r')
    r.deliver({ from: 'Rae <rae@example.test>', threadId: 'tr-1', subject: 'Hi', body: 'Hello', at: at(1) })
    let hits = 0
    const gs = createServer((req, res) => {
      hits += 1
      const id = decodeURIComponent((req.url ?? '').split('/messages/')[1]?.split('?')[0] ?? '')
      if (hits === 1) { res.writeHead(429, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: { message: 'Too many requests' } })); return }
      res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(r.msgs.get(id)))
    })
    await new Promise<void>((ok) => gs.listen(0, '127.0.0.1', ok))
    const prev = process.env.GMAIL_API_BASE
    process.env.GMAIL_API_BASE = `http://127.0.0.1:${(gs.address() as AddressInfo).port}`
    try {
      const http = httpGmail(db, { accessToken: async () => 't', minGapMs: 0, retryDelaysMs: [10, 10, 10] })
      const s = await pollInbox(await deps({ ...r, getMessage: http.getMessage }, ai), { actor: 'test' })
      assert.equal(s.ok, true, s.stopped)
      assert.equal(s.fetched, 1)
      assert.equal(hits, 2, 'one retry')
      assert.equal((await stored('r')).length, 1)
    } finally { process.env.GMAIL_API_BASE = prev; gs.close() }
  })

  // ── Update promises (28 Dec 2026): a promise counts only once the customer was told it ──
  await step('#28148 promise replay: draft v1 08:16 with a 13:00 time → kept on the draft, NOT on the conversation', async () => {
    const T = (hhmm: string) => new Date(`2026-12-24T${hhmm}:00+08:00`)
    ai.cls = {}
    ai.body = SIZES_BODY
    ai.extra = { promised_update_at: T('13:00').toISOString() }
    g.deliver({ from: 'Loh <loh2@example.test>', threadId: 't-28148p', subject: 'Re: Order colour', body: 'Hi, wrongly ordered colour, can change to black?\n\nRegards,\nMs Loh', at: T('08:10').toISOString() })
    await pollInbox(await deps(g, ai, { now: T('08:16') }))
    ai.extra = {}
    const c = await convByThread('t-28148p')
    const d = (await loadConversation(db, c.id))!.drafts.at(-1)!
    assert.equal(d.version, 1)
    assert.equal(draftPromise(d.facts)?.toISOString(), T('13:00').toISOString(), 'the intended time is a draft fact')
    assert.ok(d.facts.some((f) => f.label === PROMISE_FACT))
    assert.equal(c.promised_update_at, null, 'drafting no longer writes promised_update_at')
    assert.ok(!/1pm|13:00/.test(d.body), 'the draft tells the customer no time')
  })
  await step('#28148 promise replay: hand reply in Gmail 09:55 (no time) → no promise; at 13:00/13:05 NO overdue alert', async () => {
    const T = (hhmm: string) => new Date(`2026-12-24T${hhmm}:00+08:00`)
    g.deliver({ from: `Xocks <${CS_MAILBOX}>`, threadId: 't-28148p', subject: 'Re: Order colour', body: 'Hi Ms Loh, sure, we have changed your order to black.', at: T('09:55').toISOString(), labels: ['SENT'] })
    const s = await pollInbox(await deps(g, ai, { now: T('09:56') }))
    assert.equal(s.superseded, 1, 'the unsent v1 draft is superseded')
    const c = await convByThread('t-28148p')
    assert.equal(c.promised_update_at, null)
    assert.equal(c.last_reply_at && Date.parse(c.last_reply_at), T('09:55').getTime())
    assert.equal((await events(c.id, PROMISE_SET_EVENT)).length, 0)
    for (const t of ['13:00', '13:01', '13:05']) await alertOverdue(await deps(g, ai, { now: T(t) }))
    assert.equal((await events(c.id, 'overdue')).length, 0, 'no false "Promised an update by …" alert')
    assert.equal((await db.from('notifications').select('id').eq('reference_id', c.id)).data!.length, 0)
  })
  await step('#28148 promise replay: the OLD bug state (draft-time 13:00 on the conversation, never told) → still no alert; clean-up clears it', async () => {
    const T = (hhmm: string) => new Date(`2026-12-24T${hhmm}:00+08:00`)
    const c0 = await convByThread('t-28148p')
    // What prod held on 24 Dec: promised_update_at written at drafting (no promise_set row).
    await db.from('cs_conversations').update({ promised_update_at: T('13:00').toISOString(), status: 'needs_person' }).eq('id', c0.id)
    await alertOverdue(await deps(g, ai, { now: T('13:05') }))
    assert.equal((await events(c0.id, 'overdue')).length, 0, 'a promise never sent is ignored (rule 4)')
    // An alert raised by the old code before deploy:
    await db.from('notifications').insert({ recipient_role: 'super_admin', recipient_store_id: null, type: 'order_case', title: 'Customer service overdue: no order · Sizes', message: 'Promised an update by 24 Dec, 1pm. Open Customer service to reply.', reference_id: c0.id, reference_type: 'cs_conversation', is_read: false })
    const r = (await promiseCleanupOnce(db, T('13:10'), { force: true }))!
    assert.ok(r.clearedIds.includes(c0.id))
    const c = await convByThread('t-28148p')
    assert.equal(c.promised_update_at, null, 'promise cleared')
    const ev = await events(c.id, PROMISE_CLEARED_EVENT)
    assert.equal(ev.length, 1)
    assert.ok((ev[0].body ?? '').includes(T('13:00').toISOString()), 'the old time is logged')
    const n = (await db.from('notifications').select('is_read').eq('reference_id', c.id)).data!
    assert.equal(n.length, 1, 'marked read, not deleted')
    assert.equal(n[0].is_read, true)
    await db.from('cs_conversations').update({ status: 'replied' }).eq('id', c.id)
  })
  await step('#28148 promise replay: customer replies 12:25 → first-reply clock restarts from 12:25 (no old promise back)', async () => {
    const T = (hhmm: string) => new Date(`2026-12-24T${hhmm}:00+08:00`)
    g.deliver({ from: 'Loh <loh2@example.test>', threadId: 't-28148p', subject: 'Re: Order colour', body: 'Thanks. And do you have the same design in size L?', at: T('12:25').toISOString() })
    await pollInbox(await deps(g, ai, { now: T('12:26') }))
    const c = await convByThread('t-28148p')
    assert.equal(Date.parse(c.last_customer_at!), T('12:25').getTime())
    assert.equal(c.promised_update_at, null, 'the old promise does not come back')
    const s = settings()
    const due = addWorkingHours(T('12:25'), s.firstReplyHours)
    const setAt = await promiseSetTimes(db, [c])
    assert.equal(overdueReason(c, T('13:05'), s, setAt.get(c.id)), null, 'not overdue at 13:05')
    assert.equal(overdueReason(c, new Date(due.getTime() - 60_000), s, setAt.get(c.id)), null, 'not before the first-reply time')
    assert.equal(overdueReason(c, new Date(due.getTime() + 60_000), s, setAt.get(c.id)), `No reply within ${s.firstReplyHours} working hours`)
    await alertOverdue(await deps(g, ai, { now: new Date(due.getTime() + 5 * 60_000) }))
    const ev = await events(c.id, 'overdue')
    assert.deepEqual(ev.map((e) => e.body), [`No reply within ${s.firstReplyHours} working hours`], 'one first-reply alert, no "Promised" alert')
    console.log(`  #28148 promise replay: draft 08:16 (13:00 on the draft only) → hand reply 09:55 → no alert at 13:00 → customer 12:25 → first-reply due ${due.toISOString()}`)
    await db.from('cs_conversations').update({ status: 'done' }).eq('id', c.id)
  })
  await step('promise: a SENT holding reply "by Thu 2pm" → promise set; no alert before Thu 2pm, one "Promised" alert after if nothing follows', async () => {
    ai.cls = { asks_for_human: true }
    g.deliver({ from: 'Hana <hana@example.test>', threadId: 't-thu2pm', subject: 'Refund', body: 'I want a refund for my order, a person please.', at: at(5) })
    const d0 = await deps(g, ai)
    await pollInbox(d0)
    ai.cls = {}
    const c0 = await convByThread('t-thu2pm')
    assert.equal(c0.status, 'needs_person')
    const v = (await loadConversation(db, c0.id))!.drafts.at(-1)!
    assert.equal(v.kind, 'holding')
    assert.equal(c0.promised_update_at, null, 'the holding DRAFT sets no promise')
    const thu2 = new Date('2026-12-24T14:00:00+08:00')
    // The team names the time in the holding reply (the draft's fact is that time), approves and sends it.
    await db.from('cs_drafts').update({ facts: [...v.facts.filter((f) => f.label !== PROMISE_FACT), { label: PROMISE_FACT, value: thu2.toISOString() }] }).eq('id', v.id)
    const body = v.body.replace('will update you soon.', 'will update you by Thu 2pm.')
    assert.notEqual(body, v.body)
    const r = await runAction(d0, c0.id, { action: 'approve', body, override: true }, 'tester')
    assert.equal(r.ok, true, r.message)
    assert.equal((await convByThread('t-thu2pm')).promised_update_at, null, 'approved but not sent yet: still no promise')
    const sentAt = new Date(NOW.getTime() + 60_000)
    g.deliver({ from: `Xocks <${CS_MAILBOX}>`, threadId: 't-thu2pm', subject: 'Re: Refund', body: `${body}\n\nOn Tue, Hana wrote:\n> I want a refund`, at: sentAt.toISOString(), labels: ['SENT'] })
    await pollInbox(await deps(g, ai, { now: new Date(NOW.getTime() + 2 * 60_000) }))
    const c = await convByThread('t-thu2pm')
    assert.equal(c.promised_update_at && Date.parse(c.promised_update_at), thu2.getTime(), 'sent → the promise counts')
    const set = await events(c.id, PROMISE_SET_EVENT)
    assert.equal(set.length, 1)
    assert.match(set[0].body ?? '', /named in the XCMS reply sent from Gmail/)
    for (const t of ['2026-12-23T18:00:00+08:00', '2026-12-24T13:55:00+08:00']) await alertOverdue(await deps(g, ai, { now: new Date(t) }))
    assert.equal((await events(c.id, 'overdue')).length, 0, 'no alert before Thu 2pm')
    for (const t of ['2026-12-24T14:01:00+08:00', '2026-12-24T14:30:00+08:00']) await alertOverdue(await deps(g, ai, { now: new Date(t) }))
    const ev = await events(c.id, 'overdue')
    assert.equal(ev.length, 1, 'exactly one alert')
    assert.match(ev[0].body ?? '', /^Promised an update by /)
  })
  await step('promise: our next reply without a time clears the promise (rule 2); one with a new time replaces it', async () => {
    const c0 = await convByThread('t-thu2pm')
    await db.from('cs_conversations').update({ overdue_alerted_at: null }).eq('id', c0.id)
    g.deliver({ from: `Xocks <${CS_MAILBOX}>`, threadId: 't-thu2pm', subject: 'Re: Refund', body: 'Hi Hana, we will get back to you by tomorrow 11am with the refund details.', at: new Date('2026-12-24T15:00:00+08:00').toISOString(), labels: ['SENT'] })
    await pollInbox(await deps(g, ai, { now: new Date('2026-12-24T15:01:00+08:00') }))
    let c = await convByThread('t-thu2pm')
    assert.equal(c.promised_update_at && Date.parse(c.promised_update_at), Date.parse('2026-12-25T11:00:00+08:00'), 'the new stated time is the promise')
    assert.match((await events(c.id, PROMISE_SET_EVENT)).at(-1)!.body ?? '', /stated in the reply typed in Gmail/)
    g.deliver({ from: `Xocks <${CS_MAILBOX}>`, threadId: 't-thu2pm', subject: 'Re: Refund', body: 'Hi Hana, your refund is done.', at: new Date('2026-12-24T16:00:00+08:00').toISOString(), labels: ['SENT'] })
    await pollInbox(await deps(g, ai, { now: new Date('2026-12-24T16:01:00+08:00') }))
    c = await convByThread('t-thu2pm')
    assert.equal(c.promised_update_at, null, 'cleared by a reply with no time')
    assert.equal((await events(c.id, PROMISE_CLEARED_EVENT)).length, 1)
    await alertOverdue(await deps(g, ai, { now: new Date('2026-12-25T12:00:00+08:00') }))
    assert.equal((await events(c.id, 'overdue')).length, 1, 'no alert after the reply')
    await db.from('cs_conversations').update({ status: 'done' }).eq('id', c.id)
  })
  await step('promise: an auto-sent reply with no time clears a live promise (rule 2, auto send)', async () => {
    g.deliver({ from: 'Ivy <ivy@example.test>', threadId: 't-autoprom', subject: 'Size?', body: 'Size M?', at: at(3) })
    await pollInbox(await deps(g, ai))
    const c0 = await convByThread('t-autoprom')
    const when = new Date(NOW.getTime() + 5 * 3600_000)
    await db.from('cs_conversations').update({ promised_update_at: when.toISOString() }).eq('id', c0.id)
    await db.from('cs_events').insert({ conversation_id: c0.id, kind: PROMISE_SET_EVENT, actor: 'system', body: promiseSetBody(when, new Date(NOW.getTime() - 3600_000), 'test') })
    await db.from('cs_sops').update({ auto_send: true }).eq('key', 'sizes')
    const before = g.sent.length
    g.deliver({ from: 'Ivy <ivy@example.test>', threadId: 't-autoprom', subject: 'Re: Size?', body: 'And size L for my husband?', at: at(1) })
    await pollInbox(await deps(g, ai, { settings: settings({ sendMode: 'send' }) }))
    await db.from('cs_sops').update({ auto_send: false }).eq('key', 'sizes')
    assert.equal(g.sent.length, before + 1, 'auto-sent')
    const c = await convByThread('t-autoprom')
    assert.equal(c.promised_update_at, null)
    assert.match((await events(c.id, PROMISE_CLEARED_EVENT))[0].body ?? '', /^Promise cleared: the reply sent automatically gives no update time/)
  })
  await step('one-time clean-up: dry run counts without writing; real run clears unsent promises on OPEN conversations only, keeps told ones, marks their overdue alerts read, runs once', async () => {
    const H = 3600_000
    const mk = async (thread: string, status: string, promise: string, reply: string | null) => {
      const { data } = await db.from('cs_conversations').insert({ channel: 'email', gmail_thread_id: thread, status, customer_email: `${thread}@example.test`, sender_kind: 'person',
        last_customer_at: new Date(NOW.getTime() - 3 * H).toISOString(), last_reply_at: reply ? new Date(NOW.getTime() - 2 * H).toISOString() : null, promised_update_at: promise }).select('id').single()
      const id = data!.id as string
      if (reply) await db.from('cs_messages').insert({ conversation_id: id, gmail_message_id: `${thread}-out`, direction: 'out', from_email: CS_MAILBOX, sent_at: new Date(NOW.getTime() - 2 * H).toISOString(), subject: 'Re: x', body_text: reply })
      await db.from('notifications').insert({ recipient_role: 'super_admin', recipient_store_id: null, type: 'order_case', title: 'Customer service overdue: no order · Other', message: 'x', reference_id: id, reference_type: 'cs_conversation', is_read: false })
      return id
    }
    const thu2 = '2026-12-24T06:00:00.000Z' // Thu 24 Dec, 2pm MYT
    const unsent = await mk('t-pc-unsent', 'needs_person', thu2, 'Hi, a teammate is checking this and will update you soon.')
    const noReply = await mk('t-pc-noreply', 'draft_ready', thu2, null)
    const told = await mk('t-pc-told', 'needs_person', thu2, 'Hi, we will update you by Thu 24 Dec, 2pm.')
    const closed = await mk('t-pc-closed', 'done', thu2, 'Hi, all sorted.')
    const before = async () => ({
      conv: (await db.from('cs_conversations').select('id, promised_update_at').in('id', [unsent, noReply, told, closed])).data,
      ev: (await db.from('cs_events').select('id')).data!.length,
      unread: (await db.from('notifications').select('id').eq('is_read', false)).data!.length,
      flag: (await db.from('hr_secrets').select('value').eq('key', PROMISE_CLEANUP_KEY)).data!.length,
    })
    await db.from('hr_secrets').delete().eq('key', PROMISE_CLEANUP_KEY)
    const snap = await before()
    const dry = (await promiseCleanupOnce(db, NOW, { dryRun: true }))!
    assert.deepEqual(await before(), snap, 'dry run writes nothing')
    for (const id of [unsent, noReply]) assert.ok(dry.clearedIds.includes(id))
    for (const id of [told, closed]) assert.ok(!dry.clearedIds.includes(id))
    const real = (await promiseCleanupOnce(db, NOW))!
    assert.equal(real.cleared, dry.cleared, 'dry-run count = real count')
    assert.equal(real.alertsRead, dry.alertsRead)
    const p = async (id: string) => (await db.from('cs_conversations').select('promised_update_at').eq('id', id).single()).data!.promised_update_at as string | null
    assert.equal(await p(unsent), null)
    assert.equal(await p(noReply), null)
    assert.equal(Date.parse((await p(told))!), Date.parse(thu2), 'a promise the customer was told is kept')
    assert.equal(Date.parse((await p(closed))!), Date.parse(thu2), 'closed conversations are not touched')
    assert.match((await events(unsent, PROMISE_CLEARED_EVENT))[0].body ?? '', /was Thu 24 Dec, 2pm, 2026-12-24T06:00:00.000Z/)
    assert.equal((await events(told, PROMISE_SET_EVENT)).length, 1, 'the kept promise gets its promise_set row (so it still alerts)')
    const read = async (id: string) => (await db.from('notifications').select('is_read').eq('reference_id', id)).data!.map((r) => r.is_read)
    assert.deepEqual(await read(unsent), [true], 'marked read, not deleted')
    assert.deepEqual(await read(noReply), [true])
    assert.deepEqual(await read(told), [false])
    assert.deepEqual(await read(closed), [false])
    assert.ok((await db.from('hr_secrets').select('value').eq('key', PROMISE_CLEANUP_KEY).single()).data?.value, 'flag saved')
    assert.match((await events(null, 'promise_cleanup')).at(-1)!.body ?? '', new RegExp(`${real.cleared} cleared`))
    // Runs once.
    await db.from('cs_conversations').update({ promised_update_at: thu2 }).eq('id', unsent)
    assert.equal(await promiseCleanupOnce(db, NOW), null)
    assert.equal(Date.parse((await p(unsent))!), Date.parse(thu2))
    // The kept promise still alerts after Thu 2pm (nothing sent since).
    await alertOverdue(await deps(g, ai, { now: new Date('2026-12-24T14:10:00+08:00') }))
    assert.equal((await events(told, 'overdue')).length, 1)
    assert.equal((await events(unsent, 'overdue')).filter((e) => /^Promised/.test(e.body ?? '')).length, 0, 'no promise alert without a promise_set row')
    await db.from('cs_conversations').update({ status: 'done' }).in('id', [unsent, noReply, told])
  })
  await step('one-time clean-up: the first poll after deploy runs it and puts the count in the run summary', async () => {
    const { data } = await db.from('cs_conversations').insert({ channel: 'email', gmail_thread_id: 't-pc-poll', status: 'needs_person', customer_email: 'pcp@example.test', sender_kind: 'person',
      last_customer_at: at(60), promised_update_at: new Date(NOW.getTime() + 3600_000).toISOString() }).select('id').single()
    await db.from('hr_secrets').delete().eq('key', PROMISE_CLEANUP_KEY)
    const s = await pollInbox(await deps(g, ai), { actor: 'test' })
    assert.equal(s.promisesCleared, 1)
    const log = (await db.from('cs_events').select('body').eq('kind', 'poll').order('at', { ascending: false }).limit(1)).data![0].body as string
    assert.ok(log.includes('one-time clean-up: 1 unsent promise(s) cleared'), log)
    const s2 = await pollInbox(await deps(g, ai), { actor: 'test' })
    assert.equal(s2.promisesCleared, undefined, 'only once')
    await db.from('cs_conversations').update({ status: 'done' }).eq('id', data!.id)
  })

  // ── Privacy ──
  await step('logs: run summaries and events never hold email text, names or addresses', async () => {
    const all = ((await db.from('cs_events').select('kind, body')).data ?? []) as { kind: string; body: string | null }[]
    const polls = all.filter((e) => e.kind === 'poll')
    assert.ok(polls.length > 0)
    for (const e of polls) assert.ok(!/@|Amy|which size/i.test(e.body ?? ''), e.body ?? '')
    for (const e of all.filter((x) => x.kind !== 'address_flexship' && x.kind !== 'address_shopify')) {
      assert.ok(!/12 Jalan Baru|UK 8 foot/.test(e.body ?? ''), `${e.kind}: ${e.body}`)
    }
  })

  // ── RLS ──
  await step('RLS: anon/no-login sees nothing in any CS table and cannot write', async () => {
    for (const t of ['cs_conversations', 'cs_messages', 'cs_drafts', 'cs_sops', 'cs_events', 'cs_skipped']) {
      const { data } = await anon.from(t).select('*').limit(5)
      assert.equal((data ?? []).length, 0, `${t} readable by anon`)
    }
    const { error } = await anon.from('cs_sops').insert({ key: 'x', title: 'x', when_to_use: 'x', steps: 'x' })
    assert.ok(error, 'anon insert must fail')
    const { error: e2 } = await anon.from('cs_skipped').insert({ gmail_message_id: 'x', gmail_thread_id: 'x', reason: 'sender' })
    assert.ok(e2, 'anon insert into cs_skipped must fail')
    const { data: secrets } = await anon.from('hr_secrets').select('*').limit(5)
    assert.equal((secrets ?? []).length, 0, 'the Gmail token is not readable without the service role')
  })

  await reset()
  console.log(`customer service DB: ${passed} tests passed`)
}

main().catch((e) => { console.error(e); process.exit(1) })
