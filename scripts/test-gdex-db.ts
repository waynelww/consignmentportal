// GDEX return pickups against the LOCAL test database (scripts/e2e/order-tracker/local-stack.sh)
// and a fake GDEX on 127.0.0.1 (scripts/e2e/gdex/mock-gdex.mjs). No real GDEX call, no real Gmail.
// Refuses to run unless NEXT_PUBLIC_SUPABASE_URL is 127.0.0.1 / localhost.
//
// Run:
//   scripts/e2e/order-tracker/local-stack.sh start
//   scripts/e2e/order-tracker/local-stack.sh sql -f supabase/migrations/20261228_gdex_pickups.sql   (LOCAL only)
//   scripts/mobile/with-local-env.sh npx tsx scripts/test-gdex-db.ts
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createClient } from '@supabase/supabase-js'
import { GdexClient, gdexAnswered } from '../lib/gdex/client'
import { gdexConfig } from '../lib/gdex/env'
import { bookPickup, cancelPickup, fetchPdf, gdexOrderId, loadPickup, lookupBooking, markProofSeen, pdfBytes, pdfSignedUrl, realGdexDeps, refreshStatus, runGdexSync, savePickup, type GdexDeps, type PickupInput } from '../lib/gdex/pickups'
import { cardState } from '../lib/gdex/card'
import { makeGdexReply } from '../lib/gdex/reply'
import { GDEX_CN_FACT } from '../lib/gdex/draft-facts'
import { runAction } from '../lib/cs/actions'
import type { CsAi } from '../lib/cs/ai'
import type { CsDeps } from '../lib/cs/core'
import type { GmailApi } from '../lib/cs/gmail'
import { decodeRaw } from '../lib/cs/mime'
import { csSettingsFromRows } from '../lib/cs/settings'
import type { CsConversation } from '../lib/cs/types'
import { loadTargets } from '../lib/orders/targets'
import { MOCK_KEY, MOCK_PDF, MOCK_TOKEN, startMockGdex } from './e2e/gdex/mock-gdex.mjs'

const URL_ = process.env.NEXT_PUBLIC_SUPABASE_URL ?? ''
if (!/^http:\/\/(127\.0\.0\.1|localhost):/.test(URL_)) {
  console.error('Refusing: NEXT_PUBLIC_SUPABASE_URL is not a local address. This test only runs on the local test stack.')
  process.exit(1)
}
const db = createClient(URL_, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } })
const anon = createClient(URL_, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, { auth: { persistSession: false } })

let passed = 0
async function step(name: string, fn: () => Promise<void>) {
  try { await fn(); passed++; console.log(`PASS ${name}`) } catch (e) { console.error(`FAIL ${name}`); throw e }
}
function sqlRows(q: string): Record<string, unknown>[] {
  const out = execFileSync('psql', ['-h', '127.0.0.1', '-p', '54322', '-U', 'postgres', '-d', 'postgres', '-At', '-c', `select coalesce(json_agg(t),'[]') from (${q}) t`], { env: { ...process.env, PGPASSWORD: 'postgres' } }).toString().trim()
  return JSON.parse(out)
}
function psql(q: string): { ok: boolean; err: string } {
  try {
    execFileSync('psql', ['-h', '127.0.0.1', '-p', '54322', '-U', 'postgres', '-d', 'postgres', '-q', '-v', 'ON_ERROR_STOP=1', '-c', q], { env: { ...process.env, PGPASSWORD: 'postgres' }, stdio: ['ignore', 'pipe', 'pipe'] })
    return { ok: true, err: '' }
  } catch (e) { return { ok: false, err: String((e as { stderr?: Buffer }).stderr ?? e) } }
}

const NOW = new Date('2026-12-28T02:00:00Z') // Mon 10:00 MYT
const DATE = '2026-12-30'
const TABLES = ['gdex_pickups', 'gdex_pickup_events', 'gdex_calls']

// ── Fakes ───────────────────────────────────────────────────────────────────────────────────
function fakeGmail() {
  const drafts = new Map<string, { threadId: string; raw: string }>()
  let seq = 0
  const g: GmailApi & { drafts: typeof drafts } = {
    drafts,
    async profile() { return { emailAddress: 'cs@example.test', historyId: '1' } },
    async listMessages() { return { messages: [] } },
    async history() { return { history: [], historyId: '1' } as never },
    async getMessage() { throw new Error('not used') },
    async getThread(id) { return { id, messages: [] } },
    async listLabels() { return [] },
    async createLabel(name) { return { id: `L-${name}`, name } as never },
    async modifyThread() {},
    async createDraft(threadId, raw) { const id = `d${++seq}`; drafts.set(id, { threadId, raw }); return { id } },
    async updateDraft(id, threadId, raw) { drafts.set(id, { threadId, raw }); return { id } },
    async getDraft(id) { return drafts.has(id) ? { id } : null },
    async deleteDraft(id) { drafts.delete(id) },
    async send() { throw new Error('tests never send') },
  }
  return g
}
const fakeAi = { async check() { return { ok: true, reasons: [] } } } as unknown as CsAi

async function main() {
  const mock = await startMockGdex(0, { today: '2026-12-28' }) // same day as NOW: pickups on DATE (30th) can be cancelled
  const ctl = async (path: string, body?: unknown) => (await fetch(`http://127.0.0.1:${mock.port}${path}`, { method: body ? 'POST' : 'GET', body: body ? JSON.stringify(body) : undefined })).json()
  Object.assign(process.env, { GDEX_ENV: 'test', GDEX_API_TOKEN: MOCK_TOKEN, GDEX_SUBSCRIPTION_KEY: MOCK_KEY, GDEX_BASE_URL: mock.base })
  const real = (now = NOW) => realGdexDeps(db, now)
  /** Like realGdexDeps (calls logged to gdex_calls) but with a short timeout for the timeout tests. */
  const fast = (now = NOW, timeoutMs = 400): GdexDeps => {
    const base = realGdexDeps(db, now)
    return { ...base, client: (pid) => new GdexClient({ config: gdexConfig(), timeoutMs, onCall: async (l) => { await db.from('gdex_calls').insert({ env: l.env, operation: l.operation, ok: l.ok, http_status: l.httpStatus, error_text: l.error, consignment_no: l.consignmentNo, pickup_id: pid, ms: l.ms }) } }) }
  }

  // Clean slate (local only).
  psql(`delete from public.gdex_calls; alter table public.gdex_pickup_events disable trigger user; delete from public.gdex_pickup_events; alter table public.gdex_pickup_events enable trigger user; delete from public.gdex_pickups;`)
  await db.from('notifications').delete().eq('reference_type', 'gdex_pickup')
  await db.from('cs_conversations').delete().like('gmail_thread_id', 't-gdex-%')
  await db.storage.from('gdex-cn').remove(['test/x.pdf']).catch(() => null)

  // ── RLS / grants ──────────────────────────────────────────────────────────────────────
  await step('RLS: anon and a signed-in admin cannot read or write any GDEX table; service role can', async () => {
    const authed = createClient(URL_, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, { auth: { persistSession: false } })
    const { error: signErr } = await authed.auth.signInWithPassword({ email: 'tracker-admin@example.test', password: 'local-test-only-123' })
    assert.equal(signErr, null)
    for (const client of [anon, authed]) {
      for (const t of TABLES) {
        const r = await client.from(t).select('*').limit(1)
        assert.ok(r.error, `${t}: expected a permission error, got ${r.data?.length} rows`)
        const ins = await client.from(t).insert({}).select('id')
        assert.ok(ins.error, `${t} insert allowed`)
      }
    }
    for (const t of TABLES) assert.equal((await db.from(t).select('id').limit(1)).error, null, `${t} unreadable by service role`)
    const rls = sqlRows(`select c.relname, c.relrowsecurity from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relname in ('gdex_pickups','gdex_pickup_events','gdex_calls') order by 1`)
    assert.deepEqual(rls.map((r) => r.relrowsecurity), [true, true, true])
    assert.equal(sqlRows(`select count(*)::int n from pg_policies where schemaname='public' and tablename in ('gdex_pickups','gdex_pickup_events','gdex_calls')`)[0].n, 0)
    const grants = sqlRows(`select grantee, table_name, privilege_type from information_schema.role_table_grants where table_schema='public' and table_name in ('gdex_pickups','gdex_pickup_events','gdex_calls') and grantee in ('anon','authenticated','PUBLIC')`)
    assert.equal(grants.length, 0, JSON.stringify(grants))
    const svc = sqlRows(`select distinct table_name from information_schema.role_table_grants where table_schema='public' and table_name in ('gdex_pickups','gdex_pickup_events','gdex_calls') and grantee='service_role'`)
    assert.equal(svc.length, 3)
  })
  await step('settings: account 1323719, weight 0.3, Motorbike, enabled', async () => {
    const { data } = await db.from('settings').select('key, value').like('key', 'gdex_%').order('key')
    assert.deepEqual(Object.fromEntries((data ?? []).map((r) => [r.key, r.value])), { gdex_account_no: '1323719', gdex_default_weight_kg: '0.3', gdex_pickups_enabled: 'true', gdex_transport: 'Motorbike' })
  })
  await step('bucket gdex-cn is private; anon cannot read or sign', async () => {
    const b = sqlRows(`select public, file_size_limit, allowed_mime_types from storage.buckets where id='gdex-cn'`)
    assert.equal(b.length, 1)
    assert.equal(b[0].public, false)
    const up = await db.storage.from('gdex-cn').upload('test/x.pdf', MOCK_PDF, { contentType: 'application/pdf', upsert: true })
    assert.equal(up.error, null, up.error?.message)
    const a = await anon.storage.from('gdex-cn').download('test/x.pdf')
    assert.ok(a.error, 'anon downloaded a consignment note')
    const s = await anon.storage.from('gdex-cn').createSignedUrl('test/x.pdf', 60)
    assert.ok(s.error, 'anon signed a URL')
    await db.storage.from('gdex-cn').remove(['test/x.pdf'])
  })

  // ── A CS conversation + its pickup ────────────────────────────────────────────────────────
  const { data: convRows, error: convErr } = await db.from('cs_conversations').insert({
    gmail_thread_id: 't-gdex-1', subject: 'Change design #91390', customer_email: 'amy@example.test', customer_name: 'Amy Tan',
    status: 'needs_person', topic: 'change_design', language: 'en', shopify_order_name: '#91390',
    last_customer_at: new Date(NOW.getTime() - 3600_000).toISOString(),
  }).select('*')
  assert.equal(convErr, null, convErr?.message)
  const conv = convRows![0] as CsConversation
  await db.from('cs_messages').insert({ conversation_id: conv.id, gmail_message_id: 'gdex-m1', rfc_message_id: '<gdex-m1@mail.example.test>', direction: 'in', from_email: 'amy@example.test', from_name: 'Amy Tan', sent_at: new Date(NOW.getTime() - 3600_000).toISOString(), subject: 'Change design #91390', body_text: 'Hi, can I change the design of my socks? Thanks, Amy' })

  const input: PickupInput = {
    order_no: '#91390', channel: 'web', reason: 'change_design', payment_rule: 'rm5_30_paid', sender_name: 'Amy Tan', sender_mobile: '+60 12-345 6789',
    sender_email: 'amy@example.test', sender_address1: '1 Jalan Contoh', sender_address2: 'Taman Ujian', sender_address3: '', sender_postcode: '47301',
    sender_city: 'Petaling Jaya', sender_state: 'Selangor', weight_kg: 0.3, pickup_date: DATE,
  } as PickupInput
  let id = ''

  await step('card: shown for change_design, suggests RM5.30, env test with banner', async () => {
    const s = await cardState(real(), conv, null)
    assert.equal(s.enabled, true)
    assert.equal(s.env, 'test')
    assert.equal(s.banner, 'GDEX TEST — sandbox, nothing is real')
    assert.equal(s.suggested, true)
    assert.equal(s.accountNo, '1323719')
  })
  await step('save: creates a draft pickup with a created event (no address in the event)', async () => {
    const r = await savePickup(real(), input, 'Ops', { conversationId: conv.id })
    assert.ok(r.ok, !r.ok ? r.error : '')
    id = r.pickup!.id
    const p = await loadPickup(db, id)
    assert.equal(p!.status, 'draft')
    assert.equal(p!.sender_mobile, '0123456789')
    const { data: ev } = await db.from('gdex_pickup_events').select('kind, detail').eq('pickup_id', id)
    assert.deepEqual(ev!.map((e) => e.kind), ['created'])
    assert.ok(!JSON.stringify(ev).includes('Jalan') && !JSON.stringify(ev).includes('0123456789'))
  })
  await step('book: blocked until the RM5.30 payment proof is ticked; no GDEX call', async () => {
    await ctl('/ctl/reset')
    const r = await bookPickup(real(), id, 'Ops', 'test')
    assert.ok(!r.ok)
    assert.match(r.error, /Payment proof seen/)
    assert.equal((await ctl('/ctl/state')).calls.length, 0)
  })
  await step('DB: a booked RM5.30 row without proof is refused by the table itself', async () => {
    const r = psql(`update public.gdex_pickups set status='booked', consignment_no='X1' where id='${id}'`)
    assert.ok(!r.ok && /proof_before_booking/.test(r.err), r.err)
  })
  await step('book: the confirm dialog env must match (TEST vs LIVE)', async () => {
    assert.ok((await markProofSeen(real(), id, 'Ops')).ok)
    const p = await loadPickup(db, id)
    assert.equal(p!.payment_proof_seen_by, 'Ops')
    const r = await bookPickup(real(), id, 'Ops', 'live')
    assert.ok(!r.ok && /LIVE/.test(r.error))
  })
  let cn = ''
  await step('book: CreateRCShipment once with the right body, CN saved, PDF fetched into gdex-cn', async () => {
    const r = await bookPickup(real(), id, 'Ops', 'test')
    assert.ok(r.ok, !r.ok ? r.error : '')
    const p = r.pickup!
    cn = p.consignment_no!
    assert.match(cn, /^MYMOCK/)
    assert.equal(p.status, 'booked')
    assert.equal(p.booking_unclear_at, null)
    assert.match(p.pickup_reference_no ?? '', /^PU\d+$/)
    assert.equal(p.cn_pdf_path, `test/${cn}.pdf`)
    const st = await ctl('/ctl/state')
    const creates = st.calls.filter((c: { op: string }) => c.op === 'CreateRCShipment')
    assert.equal(creates.length, 1)
    assert.ok(st.calls.every((c: { headersOk: boolean }) => c.headersOk), 'both GDEX headers sent')
    const body = st.shipments[0].body
    assert.equal(body.orderID, gdexOrderId('#91390'))
    assert.ok(body.orderID.length <= 30 && body.note1.length <= 50)
    assert.deepEqual([body.shipmentType, body.totalPiece, body.shipmentContent, body.shipmentWeight, body.transportationId, body.consignmentPrintingSize, body.havePickup, body.senderCountry], ['Parcel', 1, 'Socks', 0.3, 'Motorbike', 'A5', true, 'Malaysia'])
    const bytes = await pdfBytes(db, p)
    assert.ok(bytes && bytes.equals(MOCK_PDF))
    assert.ok(await pdfSignedUrl(db, p))
    const { data: ev } = await db.from('gdex_pickup_events').select('kind').eq('pickup_id', id).order('at')
    assert.deepEqual(ev!.map((e) => e.kind), ['created', 'status', 'booked', 'pdf_fetched'])
  })
  await step('book again: refused (already booked); still one shipment at GDEX', async () => {
    const r = await bookPickup(real(), id, 'Ops', 'test')
    assert.ok(!r.ok && /Already booked/.test(r.error))
    assert.equal((await ctl('/ctl/state')).shipments.length, 1)
  })
  await step('one open pickup per order: a second pickup for the same order cannot be booked', async () => {
    const r = await savePickup(real(), { ...input, payment_rule: 'free', reason: 'return_refund' }, 'Ops', { conversationId: conv.id })
    assert.ok(r.ok)
    const b = await bookPickup(real(), r.pickup!.id, 'Ops', 'test')
    assert.ok(!b.ok && /already has a booked pickup/.test(b.error), !b.ok ? b.error : '')
    const raw = psql(`update public.gdex_pickups set status='booked', consignment_no='DUP1' where id='${r.pickup!.id}'`)
    assert.ok(!raw.ok && /gdex_pickups_one_open_per_order/.test(raw.err), raw.err)
    assert.ok((await cancelPickup(real(), r.pickup!.id, 'Ops', 'made by mistake')).ok)
  })

  // ── Reply with the consignment note ───────────────────────────────────────────────────────
  const gmail = fakeGmail()
  const settingsRows = ((await db.from('settings').select('key, value').like('key', 'cs_%')).data ?? []) as { key: string; value: string }[]
  const cs: CsDeps = { db, ai: fakeAi, gmail, now: NOW, settings: csSettingsFromRows(settingsRows), targets: await loadTargets(db), shopifyByEmail: null, address: null }
  await step('make reply: a CS draft with the CN, the date and the pack line, checker passed', async () => {
    const r = await makeGdexReply(cs, real(), conv.id, id, 'Ops')
    assert.ok(r.ok, !r.ok ? r.error : '')
    assert.ok(r.ok && r.checkerOk, r.ok ? r.reasons.join(' | ') : '')
    const { data: d } = await db.from('cs_drafts').select('*').eq('conversation_id', conv.id).order('version', { ascending: false }).limit(1)
    const draft = d![0]
    assert.equal(draft.status, 'ready')
    assert.ok(draft.body.includes(cn) && draft.body.includes('Wed, 30 Dec') && /pack the socks unused, in the original packaging/.test(draft.body))
    assert.ok(/hand it to the GDEX rider/.test(draft.body))
    assert.ok((draft.facts as { label: string }[]).some((f) => f.label === GDEX_CN_FACT))
    assert.equal(gmail.drafts.size, 0, 'nothing in Gmail until a person approves')
    const { data: c } = await db.from('cs_conversations').select('status').eq('id', conv.id).single()
    assert.equal(c!.status, 'draft_ready')
  })
  await step('approve: the Gmail draft carries the consignment note PDF (draft-first, never sent)', async () => {
    const r = await runAction(cs, conv.id, { action: 'approve' }, 'Ops')
    assert.ok(r.ok, JSON.stringify(r))
    assert.equal(gmail.drafts.size, 1)
    const [draft] = [...gmail.drafts.values()]
    assert.equal(draft.threadId, 't-gdex-1')
    const dec = decodeRaw(draft.raw)
    assert.deepEqual(dec.attachments.map((a) => [a.filename, a.mimeType, a.size]), [[`GDEX-consignment-note-${cn}.pdf`, 'application/pdf', MOCK_PDF.length]])
    assert.ok(dec.body.includes(cn))
    const { data: ev } = await db.from('cs_events').select('kind, body').eq('conversation_id', conv.id).eq('kind', 'approved')
    assert.match(ev![0].body, /GDEX-consignment-note-/)
  })
  await step('make reply: refused for another conversation, or when the order differs', async () => {
    const { data: other } = await db.from('cs_conversations').insert({ gmail_thread_id: 't-gdex-2', subject: 'x', customer_email: 'b@example.test', status: 'needs_person', topic: 'return_refund', language: 'en', shopify_order_name: '#91391' }).select('*')
    const r = await makeGdexReply(cs, real(), other![0].id, id, 'Ops')
    assert.ok(!r.ok && /not found for this conversation/.test(r.error))
  })

  // ── Status refresh + arrival alert ────────────────────────────────────────────────────────
  await step('refresh: Pending → no change; Picked Up → picked_up (forward only)', async () => {
    const a = await refreshStatus(real(), id, 'Ops')
    assert.ok(a.ok && a.pickup!.status === 'booked')
    await ctl('/ctl/set', { status: { [cn]: 'Picked Up' } })
    const b = await refreshStatus(real(), id, 'Ops')
    assert.ok(b.ok && b.pickup!.status === 'picked_up')
    await ctl('/ctl/set', { status: { [cn]: 'Pending' } })
    const c = await refreshStatus(real(), id, 'Ops')
    assert.ok(c.ok && c.pickup!.status === 'picked_up', 'never goes backwards')
  })
  await step('cancel: refused once picked up (only Pending/booked)', async () => {
    const r = await cancelPickup(real(), id, 'Ops', 'customer changed mind')
    assert.ok(!r.ok && /still Pending/.test(r.error))
  })
  await step('sync slice: delivered → status delivered + ONE in-app alert "Return arrived: <order>"', async () => {
    await ctl('/ctl/set', { status: { [cn]: 'Delivered' } })
    const s1 = await runGdexSync(real(), { deadline: Date.now() + 60_000 })
    assert.deepEqual({ checked: s1.checked, changed: s1.changed, arrived: s1.arrived, errors: s1.errors }, { checked: 1, changed: 1, arrived: 1, errors: 0 })
    const p = await loadPickup(db, id)
    assert.equal(p!.status, 'delivered')
    assert.ok(p!.arrival_alerted_at)
    const s2 = await runGdexSync(real(), { deadline: Date.now() + 60_000 })
    assert.equal(s2.checked, 0, 'delivered is not open any more')
    await refreshStatus(real(), id, 'Ops')
    const { data: n } = await db.from('notifications').select('title, message').eq('reference_type', 'gdex_pickup').eq('reference_id', id)
    const titles = [...new Set(n!.map((x) => x.title))]
    assert.deepEqual(titles, ['Return arrived: #91390'])
    const perRecipient = n!.length / Math.max(1, new Set(n!.map((x) => x.message)).size)
    assert.ok(perRecipient >= 1)
    const before = n!.length
    await refreshStatus(real(), id, 'Ops')
    const { count } = await db.from('notifications').select('id', { count: 'exact', head: true }).eq('reference_type', 'gdex_pickup').eq('reference_id', id)
    assert.equal(count, before, 'no second alert')
  })
  await step('sync slice: max 20 per run, open pickups only, oldest check first', async () => {
    const rows = Array.from({ length: 23 }, (_, i) => ({
      order_no: `#9140${String(i).padStart(2, '0')}`, channel: 'web', reason: 'return_refund', payment_rule: 'free', sender_name: 'Sync Test', sender_mobile: '0123456789',
      sender_address1: 'x', sender_postcode: '47301', sender_city: 'PJ', sender_state: 'Selangor', weight_kg: 0.3, pickup_date: DATE,
      consignment_no: `SYNC${i}`, status: 'booked', env: 'test', created_by: 'test', booked_by: 'test', booked_at: NOW.toISOString(),
    }))
    const { error } = await db.from('gdex_pickups').insert(rows)
    assert.equal(error, null, error?.message)
    await ctl('/ctl/reset')
    const s = await runGdexSync(real(), { deadline: Date.now() + 60_000 })
    assert.equal(s.checked, 20)
    assert.equal(s.errors, 20, 'the mock does not know these CNs: each is an error, none crashes the run')
    const statusCalls = (await ctl('/ctl/state')).calls.filter((c: { op: string }) => c.op === 'GetShipmentStatusDetail')
    assert.equal(statusCalls.length, 20, 'one call per pickup: a clear "fail" is not retried')
    await db.from('gdex_pickups').delete().like('consignment_no', 'SYNC%')
  })

  // ── Timeout: never book twice ─────────────────────────────────────────────────────────────
  let tid = ''
  await step('timeout: CreateRCShipment not answered → failed + locked, Book blocked, NO automatic retry', async () => {
    await ctl('/ctl/reset')
    const r = await savePickup(real(), { ...input, order_no: '#91392', reason: 'return_refund', payment_rule: 'free' }, 'Ops', { conversationId: conv.id })
    assert.ok(r.ok)
    tid = r.pickup!.id
    await ctl('/ctl/set', { createMode: 'ok_after_timeout' })
    const b = await bookPickup(fast(), tid, 'Ops', 'test')
    assert.ok(!b.ok && /MAY be booked/.test(b.error), !b.ok ? b.error : '')
    const p = await loadPickup(db, tid)
    assert.equal(p!.status, 'failed')
    assert.ok(p!.booking_unclear_at)
    assert.equal(p!.consignment_no, null)
    const again = await bookPickup(fast(), tid, 'Ops', 'test')
    assert.ok(!again.ok && /Look up booking/.test(again.error))
    const save = await savePickup(real(), { ...input, order_no: '#91392', reason: 'return_refund', payment_rule: 'free' }, 'Ops', { id: tid })
    assert.ok(!save.ok && /Look up booking/.test(save.error))
    const cancel = await cancelPickup(real(), tid, 'Ops', 'try cancel')
    assert.ok(!cancel.ok && /Look up booking/.test(cancel.error))
    const st = await ctl('/ctl/state')
    assert.equal(st.calls.filter((c: { op: string }) => c.op === 'CreateRCShipment').length, 1, 'exactly one booking request')
    assert.equal(st.shipments.length, 1)
  })
  await step('look-up finds the booking made during the timeout → booked with that CN (no second booking)', async () => {
    const r = await lookupBooking(real(), tid, 'Ops')
    assert.ok(r.ok, !r.ok ? r.error : '')
    const p = r.pickup!
    assert.equal(p.status, 'booked')
    assert.equal(p.booking_unclear_at, null)
    assert.match(p.consignment_no!, /^MYMOCK/)
    assert.ok(p.cn_pdf_path)
    const st = await ctl('/ctl/state')
    assert.equal(st.calls.filter((c: { op: string }) => c.op === 'CreateRCShipment').length, 1)
    assert.equal(st.calls.find((c: { op: string }) => c.op === 'GetShipmentStatusDetail').query.consignmentNumber, gdexOrderId('#91392'))
  })
  await step('cancel: needs a reason; while Pending → CancelConsignment + CancelPickup, status cancelled', async () => {
    const no = await cancelPickup(real(), tid, 'Ops', ' ')
    assert.ok(!no.ok && /reason/.test(no.error))
    const r = await cancelPickup(real(), tid, 'Ops', 'customer will drop it off')
    assert.ok(r.ok, !r.ok ? r.error : '')
    const p = await loadPickup(db, tid)
    assert.equal(p!.status, 'cancelled')
    assert.equal(p!.cancel_reason, 'customer will drop it off')
    assert.ok(r.ok && /no pickup reference.*call GDEX/.test(r.message), 'a looked-up booking has no pickup ref: the person is told to call GDEX')
    const st = await ctl('/ctl/state')
    assert.ok(st.shipments[0].cancelled)
    assert.equal(st.calls.filter((c: { op: string }) => c.op === 'CancelPickup').length, 0)
    const pdf = await fetchPdf(real(), tid, 'Ops')
    assert.ok(!pdf.ok, 'no PDF for a cancelled pickup')
  })
  await step('timeout then look-up: GDEX has nothing → Book allowed again', async () => {
    await ctl('/ctl/reset')
    const r = await savePickup(real(), { ...input, order_no: '#91393', reason: 'return_refund', payment_rule: 'free' }, 'Ops', { conversationId: conv.id })
    const pid = r.pickup!.id
    await ctl('/ctl/set', { createMode: 'timeout' })
    assert.ok(!(await bookPickup(fast(), pid, 'Ops', 'test')).ok)
    const l = await lookupBooking(real(), pid, 'Ops')
    assert.ok(l.ok && /book again/.test(l.message), JSON.stringify(l))
    await ctl('/ctl/set', { createMode: 'ok' })
    const b = await bookPickup(real(), pid, 'Ops', 'test')
    assert.ok(b.ok, !b.ok ? b.error : '')
    assert.equal((await ctl('/ctl/state')).calls.filter((c: { op: string }) => c.op === 'CreateRCShipment').length, 2, 'one try that timed out + one deliberate try after the look-up')
  })
  await step('a clear GDEX refusal: failed, NOT locked, can retry by hand', async () => {
    const r = await savePickup(real(), { ...input, order_no: '#91394', reason: 'return_refund', payment_rule: 'free' }, 'Ops', { conversationId: conv.id })
    await ctl('/ctl/set', { createMode: 'fail' })
    const b = await bookPickup(real(), r.pickup!.id, 'Ops', 'test')
    assert.ok(!b.ok && /refused/.test(b.error))
    const p = await loadPickup(db, r.pickup!.id)
    assert.equal(p!.status, 'failed')
    assert.equal(p!.booking_unclear_at, null)
    await ctl('/ctl/set', { createMode: 'ok' })
  })
  await step('cancel a normally booked pickup: CancelConsignment + CancelPickup?pickupNumber=<ref>', async () => {
    const { data } = await db.from('gdex_pickups').select('id, pickup_reference_no').eq('order_no', '#91393').eq('status', 'booked').single()
    assert.ok(data!.pickup_reference_no)
    const r = await cancelPickup(real(), data!.id, 'Ops', 'customer will drop it off')
    assert.ok(r.ok && r.message === 'Pickup cancelled.', JSON.stringify(r.ok ? r.message : r.error))
    const st = await ctl('/ctl/state')
    const s = st.shipments.find((x: { pickupReferenceNo: string }) => x.pickupReferenceNo === data!.pickup_reference_no)
    assert.ok(s.cancelled && s.pickupCancelled)
    const call = st.calls.find((c: { op: string }) => c.op === 'CancelPickup')
    assert.deepEqual([call.method, call.query], ['PUT', { pickupNumber: data!.pickup_reference_no }])
    // Live sandbox 28 Dec 2026: CancelConsignment takes the pickup with it; CancelPickup then says 400 "already cancelled".
    const { data: logged } = await db.from('gdex_calls').select('operation, ok, error_text').eq('pickup_id', data!.id).eq('operation', 'CancelPickUp')
    assert.deepEqual(logged, [{ operation: 'CancelPickUp', ok: false, error_text: '400 (GDEX): Pick-up already cancelled.' }], 'GDEX\'s answer is logged as given, under the name the CHECK allows')
    const p = await loadPickup(db, data!.id)
    assert.equal(p!.last_status_text, 'Cancelled (consignment and pickup)')
    const { data: ev } = await db.from('gdex_pickup_events').select('detail').eq('pickup_id', data!.id).eq('kind', 'error').like('detail', 'CancelPickup%')
    assert.equal(ev!.length, 0, '"already cancelled" is not an error')
  })
  await step('CancelPickup itself cancels (GDEX did not take it with the CN): 200 → "Pickup cancelled.", both cancelled', async () => {
    await ctl('/ctl/set', { cascade: false })
    const r0 = await savePickup(real(), { ...input, order_no: '#91398', reason: 'return_refund', payment_rule: 'free', pickup_date: DATE }, 'Ops', { conversationId: conv.id })
    assert.ok((await bookPickup(real(), r0.pickup!.id, 'Ops', 'test')).ok)
    const r = await cancelPickup(real(), r0.pickup!.id, 'Ops', 'customer will drop it off')
    assert.ok(r.ok && r.message === 'Pickup cancelled.', JSON.stringify(r))
    assert.equal((await loadPickup(db, r0.pickup!.id))!.last_status_text, 'Cancelled (consignment and pickup)')
    const { data: logged } = await db.from('gdex_calls').select('ok').eq('pickup_id', r0.pickup!.id).eq('operation', 'CancelPickUp')
    assert.deepEqual(logged, [{ ok: true }])
    await ctl('/ctl/set', { cascade: true })
  })
  await step('cancel on the pickup day: GDEX refuses CancelPickup → its words shown, "call GDEX", pickup left at GDEX', async () => {
    const SAME_DAY = 'Only pick-ups scheduled for tomorrow onward can be cancelled. Please contact GDEX customer service.'
    const r0 = await savePickup(real(), { ...input, order_no: '#91397', reason: 'return_refund', payment_rule: 'free', pickup_date: DATE }, 'Ops', { conversationId: conv.id })
    const b = await bookPickup(real(), r0.pickup!.id, 'Ops', 'test')
    assert.ok(b.ok, !b.ok ? b.error : '')
    await ctl('/ctl/set', { today: DATE }) // it is now the pickup day
    const r = await cancelPickup(real(), r0.pickup!.id, 'Ops', 'customer will drop it off')
    assert.ok(r.ok, !r.ok ? r.error : '')
    assert.ok(r.ok && r.message.includes(`"${SAME_DAY}"`) && /Call GDEX to cancel the rider \(pickup PU\d+\)/.test(r.message), r.ok ? r.message : '')
    const p = await loadPickup(db, r0.pickup!.id)
    assert.equal(p!.status, 'cancelled')
    assert.match(p!.last_status_text ?? '', /pickup NOT cancelled at GDEX: call GDEX/)
    const { data: ev } = await db.from('gdex_pickup_events').select('kind, detail').eq('pickup_id', r0.pickup!.id).eq('kind', 'error')
    assert.ok(ev!.some((e) => (e.detail ?? '').startsWith('CancelPickup refused: Only pick-ups scheduled for tomorrow onward')), JSON.stringify(ev))
    const { data: calls } = await db.from('gdex_calls').select('operation, ok, error_text').eq('pickup_id', r0.pickup!.id).eq('operation', 'CancelPickUp')
    assert.ok(calls!.length === 1 && !calls![0].ok && calls![0].error_text === SAME_DAY, JSON.stringify(calls))
    const st = await ctl('/ctl/state')
    assert.ok(!st.shipments.find((x: { orderID: string }) => x.orderID === gdexOrderId('#91397')).pickupCancelled)
    await ctl('/ctl/set', { today: '2026-12-28' })
  })
  await step('postcode: GetPostCodeLocation/{postcode} — valid gives city/state, invalid is GDEX\'s "Invalid Postcode"; logged as GetPostcodeValidity', async () => {
    const c = real().client(null)
    const v = await c.postcodeValidity('50450')
    assert.ok(v.ok && v.r.valid && v.r.city === 'Kuala Lumpur' && v.r.state === 'Kuala Lumpur', JSON.stringify(v))
    const bad = await c.postcodeValidity('00000')
    assert.ok(!bad.ok && bad.error === 'Invalid Postcode' && gdexAnswered(bad), JSON.stringify(bad))
    const st = await ctl('/ctl/state')
    const pc = st.calls.filter((x: { op: string }) => x.op === 'GetPostCodeLocation')
    assert.deepEqual(pc.slice(-2).map((x: { seg: string; query: object }) => [x.seg, x.query]), [['50450', {}], ['00000', {}]])
    const { data: logged } = await db.from('gdex_calls').select('operation, ok, error_text').is('pickup_id', null).eq('operation', 'GetPostcodeValidity').order('at', { ascending: false }).limit(2)
    assert.deepEqual(logged, [{ operation: 'GetPostcodeValidity', ok: false, error_text: 'Invalid Postcode' }, { operation: 'GetPostcodeValidity', ok: true, error_text: null }])
  })

  await step('look-up answered 404 (APIM, no such path) is NOT "no shipment": Book stays blocked', async () => {
    await ctl('/ctl/reset')
    const r = await savePickup(real(), { ...input, order_no: '#91395', reason: 'return_refund', payment_rule: 'free' }, 'Ops', { conversationId: conv.id })
    const pid = r.pickup!.id
    await ctl('/ctl/set', { createMode: 'timeout' })
    assert.ok(!(await bookPickup(fast(), pid, 'Ops', 'test')).ok)
    await ctl('/ctl/set', { createMode: 'ok', missing: ['GetShipmentStatusDetail'] })
    const l = await lookupBooking(real(), pid, 'Ops')
    assert.ok(!l.ok && /404 \(APIM\): Resource not found/.test(l.error), JSON.stringify(l))
    assert.ok((await loadPickup(db, pid))!.booking_unclear_at, 'still locked')
    const again = await bookPickup(real(), pid, 'Ops', 'test')
    assert.ok(!again.ok, 'Book still blocked after a 404 look-up')
    await ctl('/ctl/set', { missing: [] })
    const l2 = await lookupBooking(real(), pid, 'Ops')
    assert.ok(l2.ok && /book again/.test(l2.message), JSON.stringify(l2))
    assert.equal((await ctl('/ctl/state')).calls.filter((c: { op: string }) => c.op === 'CreateRCShipment').length, 1, 'never booked twice')
  })
  await step('401 from APIM vs GDEX: each keeps its own words on the pickup, its event and gdex_calls.error_text', async () => {
    const { data: row } = await db.from('gdex_pickups').select('id').eq('order_no', '#91395').single()
    for (const [who, want] of [['apim', /^GDEX refused the booking: 401 \(APIM\): Access denied due to invalid subscription key/], ['gdex', /^GDEX refused the booking: 401 \(GDEX\): 401 Access Denied$/]] as const) {
      await ctl('/ctl/set', { deny: { CreateRCShipment: who } })
      const b = await bookPickup(real(), row!.id, 'Ops', 'test')
      assert.ok(!b.ok && want.test(b.error), !b.ok ? b.error : 'booked?')
      const p = await loadPickup(db, row!.id)
      assert.equal(p!.status, 'failed')
      assert.equal(p!.booking_unclear_at, null, 'a 401 is a definite no, not unclear')
    }
    await ctl('/ctl/set', { deny: {} })
    const { data: calls } = await db.from('gdex_calls').select('operation, http_status, error_text').eq('operation', 'CreateRCShipment').eq('http_status', 401).order('at')
    assert.deepEqual(calls!.map((c) => c.error_text!.slice(0, 20)), ['401 (APIM): Access d', '401 (GDEX): 401 Acce'])
    const { data: lk } = await db.from('gdex_calls').select('error_text').eq('operation', 'GetShipmentStatusDetail').eq('http_status', 404)
    assert.ok(lk!.some((c) => c.error_text === '404 (APIM): Resource not found'))
    const { data: ev } = await db.from('gdex_pickup_events').select('detail').eq('pickup_id', row!.id).eq('kind', 'error')
    assert.ok(ev!.some((e) => /401 \(APIM\)/.test(e.detail ?? '')) && ev!.some((e) => /401 \(GDEX\)/.test(e.detail ?? '')))
    const b = await bookPickup(real(), row!.id, 'Ops', 'test')
    assert.ok(b.ok, !b.ok ? b.error : '')
  })


  // ── Append-only + call log ────────────────────────────────────────────────────────────────
  await step('events are append-only (update and delete refused)', async () => {
    const { data: ev } = await db.from('gdex_pickup_events').select('id').eq('pickup_id', id).limit(1)
    const u = await db.from('gdex_pickup_events').update({ detail: 'changed' }).eq('id', ev![0].id).select('id')
    assert.ok(u.error, 'update allowed')
    const d = await db.from('gdex_pickup_events').delete().eq('id', ev![0].id).select('id')
    assert.ok(d.error, 'delete allowed')
  })
  await step('gdex_calls: every call logged with operation/ok/CN, no token, key, address or phone anywhere', async () => {
    const { data: calls } = await db.from('gdex_calls').select('*')
    assert.ok((calls ?? []).length >= 10)
    assert.ok(calls!.some((c) => c.operation === 'CreateRCShipment' && c.ok && c.consignment_no))
    assert.ok(calls!.some((c) => c.operation === 'CreateRCShipment' && !c.ok && /timed out|timeout/i.test(c.error_text ?? '')))
    const { data: ev } = await db.from('gdex_pickup_events').select('detail')
    const blob = JSON.stringify([calls, ev])
    for (const secret of [MOCK_TOKEN, MOCK_KEY, 'Jalan Contoh', '0123456789', 'amy@example.test']) assert.ok(!blob.includes(secret), `found ${secret}`)
  })
  await step('cancelled rows need a reason at the table level', async () => {
    const r = psql(`update public.gdex_pickups set status='cancelled', cancel_reason=null where id='${id}'`)
    assert.ok(!r.ok && /gdex_pickups_cancel_reason/.test(r.err), r.err)
  })

  await mock.close()
  await db.from('cs_conversations').delete().like('gmail_thread_id', 't-gdex-%')
  console.log(`gdex DB: ${passed} tests passed`)
}

main().catch((e) => { console.error(e); process.exit(1) })
