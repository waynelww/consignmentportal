// CM PT pay against the LOCAL test database (scripts/e2e/order-tracker/local-stack.sh).
// Invented PTs and sales, a fake Shopify (injected) and the mock Google Sheets server.
// Refuses to run unless NEXT_PUBLIC_SUPABASE_URL is 127.0.0.1 / localhost.
//
// Run:
//   scripts/e2e/order-tracker/local-stack.sh start
//   eval "$(scripts/e2e/order-tracker/local-stack.sh env | sed 's/^/export /')"
//   scripts/mobile/with-local-env.sh npx tsx scripts/test-cm-pt-pay-db.ts
import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'
import { createClient } from '@supabase/supabase-js'

const URL_ = process.env.NEXT_PUBLIC_SUPABASE_URL ?? ''
if (!/^http:\/\/(127\.0\.0\.1|localhost):/.test(URL_)) {
  console.error('Refusing: NEXT_PUBLIC_SUPABASE_URL is not a local address. This test only runs on the local test stack.')
  process.exit(1)
}
const db = createClient(URL_, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } })
const anon = createClient(URL_, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, { auth: { persistSession: false } })
const ADMIN = '00000000-0000-4000-8000-00000000a001'
const OPS = '00000000-0000-4000-8000-00000000a002'
const WEEK = '2026-12-17'
const LATE = '2026-12-31' // spans Dec → Jan 2027; fully after the till switch (XCMS till)
const SPAN = '2026-12-24' // Thu 24 – Wed 30 Dec: Shopify 24–28, XCMS till 29–30

let passed = 0
async function step(name: string, fn: () => Promise<void>) {
  try { await fn(); passed++; console.log(`PASS ${name}`) } catch (e) { console.error(`FAIL ${name}`); throw e }
}
const code = (e: unknown) => String((e as { message?: string })?.message ?? e)

async function main() {
  // Mock Google: the module is .mjs; load it at run time.
  const { startMockGoogle, SHEET_ID } = (await import('./e2e/cm-pt-pay/mock-google.mjs')) as {
    startMockGoogle: (o?: { port?: number }) => Promise<{ url: string; state: { grid: unknown[][]; calls: { kind: string; ranges: string[]; render?: string }[]; denied: boolean; icRead: boolean; failWrite: boolean }; close: () => Promise<void> }>
    SHEET_ID: string
  }
  const g = await startMockGoogle()
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  process.env.GOOGLE_SERVICE_ACCOUNT_JSON = JSON.stringify({ client_email: 'xcms-test@mock-project.iam.gserviceaccount.test', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }) })
  process.env.GOOGLE_SHEETS_API_BASE = g.url
  process.env.GOOGLE_OAUTH_TOKEN_URL = `${g.url}/token`
  process.env.CM_PT_SHEET_ID = SHEET_ID
  // Pin PT pay's clock after every test week has ended (the "day has ended" check).
  process.env.CM_PT_TEST_NOW = '2027-01-14T16:00:00Z'

  // Import after env so the modules see it.
  const P = await import('../lib/cm/pt-pay-db')
  const { cmDbError } = await import('../lib/cm/errors')
  const { maskAccount } = await import('../lib/cm/pt-pay')

  // ── Clean slate (local only) ──────────────────────────────────────────────
  // The log is append-only and approved weeks cannot be deleted (by design), so the LOCAL test
  // database is reset with TRUNCATE (row triggers do not fire on it).
  await psqlRun('truncate public.cm_pay_week_events, public.cm_pay_lines, public.cm_pay_weeks, public.cm_pt_roster')
  await db.from('cm_pt_roster').delete().not('id', 'is', null)
  // Till rows this test made last time (invented PTs only), before the PTs themselves.
  const mine = `(select id from public.cm_staff where name like 'Test PT %')`
  await psqlRun(`delete from public.cm_sales where staff_id in ${mine}; delete from public.cm_shift_staff where shift_id in (select id from public.cm_shifts where staff_id in ${mine}); delete from public.cm_shifts where staff_id in ${mine}`)
  await db.from('cm_staff').delete().like('name', 'Test PT %')
  await db.from('cm_staff').delete().like('name', 'Test Sheet %')

  // Kiosks: every till row names its kiosk. Central Market is 'cm'; Sunway Pyramid's till starts 2027-01-01.
  const kioskRows = (await db.from('cm_kiosks').select('id, code, till_start').order('sort')).data as { id: string; code: string; till_start: string | null }[]
  const CMK = kioskRows.find((k) => k.code === 'cm')!
  const SWK = kioskRows.find((k) => k.code === 'sunway')!
  const CM = CMK.id
  const SW = SWK.id
  assert.equal(SWK.till_start, '2027-01-01')

  const mk = async (name: string, bank: string | null, acct: string | null) => {
    const { data, error } = await db.from('cm_staff').insert({ name, phone: '0100000000', bank_name: bank, bank_account_no: acct }).select('id').single()
    if (error) throw error
    return data.id as string
  }
  const A = await mk('Test PT Aina', 'Mock Bank A', '1111222233334444')
  const B = await mk('Test PT Badrul', 'Mock Bank B', '5555666677')
  const C = await mk('Test PT Chong', null, null)

  const utc = (day: string, h: number) => new Date(Date.parse(`${day}T00:00:00Z`) + (h - 8) * 3600_000).toISOString()
  let sales: { h: string; s: number }[] = []
  let shopifyDown = false
  // Shopify is faked (pre-cutover days + the "still on Shopify" check); the till is the real cm_sales.
  const fakeShopify = {
    shopify: async () => (shopifyDown ? { error: 'Shopify refused the token (HTTP 403).' } : { hourly: sales, method: 'orders' as const, detail: 'mock orders' }),
    till: P.loadTillHourly,
  }
  // Invented till data: a closed shift with sign-ins, and sales on it.
  const myt = (day: string, h: number, m = 0) => new Date(Date.parse(`${day}T00:00:00Z`) + ((h - 8) * 60 + m) * 60_000).toISOString()
  let saleNo = 9000
  const { randomUUID } = await import('node:crypto')
  async function tillShift(day: string, owner: string, crew: { staff: string; role: 'owner' | 'helper'; from: [number, number]; to: [number, number] | null }[], isTest = false, kiosk = CM) {
    const { data, error } = await db.from('cm_shifts').insert({ kiosk_id: kiosk, client_id: randomUUID(), staff_id: owner, business_day: day, status: 'closed', first_of_day: true, opening_float: 0, is_test: isTest, started_at: myt(day, 9, 50), ended_at: myt(day, 22, 5) }).select('id').single()
    if (error) throw error
    for (const c of crew) {
      const r = await db.from('cm_shift_staff').insert({ shift_id: data.id, staff_id: c.staff, role: c.role, joined_at: myt(day, ...c.from), left_at: c.to ? myt(day, ...c.to) : null })
      if (r.error) throw r.error
    }
    return data.id as string
  }
  async function tillSale(shift: string, staff: string, day: string, h: number, total: number, o: { test?: boolean; voided?: boolean; kiosk?: string } = {}) {
    const r = await db.from('cm_sales').insert({ kiosk_id: o.kiosk ?? CM, client_id: randomUUID(), sale_no: saleNo++, shift_id: shift, staff_id: staff, business_day: day, is_test: Boolean(o.test), payment_method: 'cash', subtotal: total, total, created_at: myt(day, h, 20), voided_at: o.voided ? myt(day, h, 40) : null })
    if (r.error) throw r.error
  }

  // ── RLS / grants ──────────────────────────────────────────────────────────
  await step('pay tables and bank columns are unreadable by anon and authenticated users', async () => {
    const authed = createClient(URL_, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, { auth: { persistSession: false } })
    const { error: signErr } = await authed.auth.signInWithPassword({ email: 'tracker-admin@example.test', password: 'local-test-only-123' })
    assert.equal(signErr, null)
    for (const client of [anon, authed]) {
      for (const t of ['cm_pay_weeks', 'cm_pay_lines', 'cm_pay_week_events', 'cm_pt_roster']) {
        const r = await client.from(t).select('*').limit(1)
        assert.ok(r.error || (r.data ?? []).length === 0, `${t} readable`)
        assert.ok(r.error, `${t}: expected permission error, got rows=${r.data?.length}`)
        const ins = await client.from(t).insert({}).select('id')
        assert.ok(ins.error, `${t} insert allowed`)
      }
      const s = await client.from('cm_staff').select('bank_account_no').limit(1)
      assert.ok(s.error, 'cm_staff bank_account_no readable')
      for (const fn of ['cm_pay_save_week', 'cm_pay_approve', 'cm_pay_reopen', 'cm_pay_mark_sheet']) {
        const r = await client.rpc(fn, {})
        assert.ok(r.error, `${fn} callable`)
      }
    }
    const { rows } = await sqlRows(`select c.relname, c.relrowsecurity from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relname in ('cm_pay_weeks','cm_pay_lines','cm_pay_week_events','cm_pt_roster') order by 1`)
    assert.deepEqual(rows.map((r) => r.relrowsecurity), [true, true, true, true])
    const pol = await sqlRows(`select count(*)::int n from pg_policies where tablename in ('cm_pay_weeks','cm_pay_lines','cm_pay_week_events','cm_pt_roster')`)
    assert.equal(pol.rows[0].n, 0)
    const grants = await sqlRows(`select grantee, table_name from information_schema.role_table_grants where table_name in ('cm_pay_weeks','cm_pay_lines','cm_pay_week_events','cm_pt_roster') and grantee in ('anon','authenticated','PUBLIC')`)
    assert.equal(grants.rows.length, 0, JSON.stringify(grants.rows))
  })

  // ── Roster + calculate ────────────────────────────────────────────────────
  await step('roster: one slot per day+shift (upsert), nobody = null', async () => {
    await P.saveRosterSlot(db, CM, { business_day: '2026-12-17', shift: 'morning', staff_id: B, note: '' }, ADMIN)
    await P.saveRosterSlot(db, CM, { business_day: '2026-12-17', shift: 'morning', staff_id: A, note: 'swap' }, ADMIN) // replaces
    await P.saveRosterSlot(db, CM, { business_day: '2026-12-17', shift: 'evening', staff_id: B, note: '' }, ADMIN)
    await P.saveRosterSlot(db, CM, { business_day: '2026-12-19', shift: 'morning', staff_id: A, note: '' }, ADMIN)
    await P.saveRosterSlot(db, CM, { business_day: '2026-12-19', shift: 'evening', staff_id: A, note: '' }, ADMIN) // full weekend day
    await P.saveRosterSlot(db, CM, { business_day: '2026-12-20', shift: 'morning', staff_id: C, note: '' }, ADMIN) // RM0, no bank
    await P.saveRosterSlot(db, CM, { business_day: '2026-12-21', shift: 'morning', staff_id: null, note: 'closed?' }, OPS)
    const r = await P.loadRoster(db, WEEK, CM)
    assert.equal(r.length, 6)
    assert.equal(r.find((x) => x.business_day === '2026-12-17' && x.shift === 'morning')!.staff_id, A)
    const dup = await db.from('cm_pt_roster').insert({ kiosk_id: CM, business_day: '2026-12-17', shift: 'morning', staff_id: B })
    assert.ok(dup.error && /duplicate|unique/i.test(dup.error.message))
    const bad = await db.from('cm_pt_roster').insert({ kiosk_id: CM, business_day: '2026-12-18', shift: 'night' })
    assert.ok(bad.error)
  })

  let calcAt = ''
  await step('calculate saves a draft with lines, totals, hourly cache and a log entry', async () => {
    sales = [
      { h: utc('2026-12-17', 11), s: 400 }, { h: utc('2026-12-17', 18), s: 650 },
      { h: utc('2026-12-19', 11), s: 500 }, { h: utc('2026-12-19', 15), s: 300 }, { h: utc('2026-12-19', 20), s: 1100 },
      { h: utc('2026-12-21', 12), s: 77.7 }, // nobody rostered
    ]
    const { week, result } = await P.calculateWeek(db, WEEK, ADMIN, 'calculated', fakeShopify)
    calcAt = week.calculated_at!
    assert.equal(week.status, 'draft')
    assert.equal(week.week_end, '2026-12-23')
    const lines = await P.loadLines(db, week.id)
    assert.equal(lines.length, 5)
    const sat = lines.filter((l) => l.business_day === '2026-12-19')
    assert.deepEqual(sat.map((l) => [l.shift, l.hours, Number(l.sales), l.commission_tier, l.pay === null ? null : Number(l.pay)]), [['morning', 12, 650, 50, 120 + 50 + 100], ['evening', null, 1250, 100, null]])
    assert.equal(result.total_pay, 80 + 110 + 270 + 70)
    assert.equal(Number(week.totals.total_pay), 530)
    assert.equal((week.hourly_sales as unknown[]).length, 6)
    const kinds = (week.totals.flags ?? []).map((f) => f.kind).sort()
    assert.deepEqual(kinds, ['missing_bank', 'no_pt', 'zero_sales'])
    const ev = await P.loadEvents(db, week.id)
    assert.equal(ev[0].kind, 'calculated')
  })

  await step('recalculate replaces the lines (never duplicates)', async () => {
    sales.push({ h: utc('2026-12-20', 11), s: 10 })
    const { week } = await P.calculateWeek(db, WEEK, OPS, 'calculated', fakeShopify)
    assert.equal((await P.loadLines(db, week.id)).length, 5)
    assert.notEqual(week.calculated_at, calcAt)
    assert.equal(week.calculated_by, OPS)
    calcAt = week.calculated_at!
  })

  await step('approve refuses a stale calculation, then locks the week with a payout snapshot', async () => {
    const w = (await P.loadWeek(db, WEEK))!
    await assert.rejects(P.approveWeek(db, w.id, ADMIN, '2026-01-01T00:00:00Z'), (e) => /PAY_STALE/.test(code(e)))
    assert.match(cmDbError('CM:PAY_STALE:').error, /recalculated/i); assert.equal(cmDbError('CM:PAY_STALE:').status, 409)
    await P.approveWeek(db, w.id, ADMIN, calcAt)
    const a = (await P.loadWeek(db, WEEK))!
    assert.equal(a.status, 'approved'); assert.equal(a.approved_by, ADMIN); assert.ok(a.approved_at)
    const payout = await P.weekPayout(db, a)
    assert.deepEqual(payout.map((p) => [p.name, p.bank_account_no, p.total]), [['Test PT Aina', '1111222233334444', 80 + 270], ['Test PT Badrul', '5555666677', 110], ['Test PT Chong', '', 70]])
    await assert.rejects(P.approveWeek(db, w.id, ADMIN, calcAt), (e) => /PAY_ALREADY_APPROVED/.test(code(e)))
  })

  await step('approved week is read-only: no recalc, no line edits/deletes, no week edits, no delete', async () => {
    const w = (await P.loadWeek(db, WEEK))!
    await assert.rejects(P.calculateWeek(db, WEEK, ADMIN, 'calculated', fakeShopify), /approved and locked/)
    const save = await db.rpc('cm_pay_save_week', { p_week_start: WEEK, p_lines: [], p_totals: {}, p_hourly: [], p_source_note: '', p_fetched_at: null, p_actor: ADMIN, p_kind: 'cron_draft' })
    assert.match(save.error?.message ?? '', /PAY_LOCKED/)
    const upd = await db.from('cm_pay_lines').update({ pay: 9999 }).eq('pay_week_id', w.id).select('id')
    assert.match(upd.error?.message ?? '', /PAY_LOCKED/)
    const del = await db.from('cm_pay_lines').delete().eq('pay_week_id', w.id).select('id')
    assert.match(del.error?.message ?? '', /PAY_LOCKED/)
    const ins = await db.from('cm_pay_lines').insert({ kiosk_id: CM, pay_week_id: w.id, business_day: '2026-12-22', shift: 'evening', staff_id: A, staff_name: 'x', hours: 6, sales: 0, base_pay: 60, commission: 0, commission_tier: 0, pay: 60 })
    assert.match(ins.error?.message ?? '', /PAY_LOCKED/)
    const tw = await db.from('cm_pay_weeks').update({ totals: {} }).eq('id', w.id).select('id')
    assert.match(tw.error?.message ?? '', /PAY_LOCKED/)
    const back = await db.from('cm_pay_weeks').update({ status: 'draft', approved_by: null, approved_at: null }).eq('id', w.id).select('id')
    assert.match(back.error?.message ?? '', /PAY_LOCKED/, 'status cannot be flipped without Reopen')
    const dw = await db.from('cm_pay_weeks').delete().eq('id', w.id).select('id')
    assert.ok(dw.error, 'approved week deleted')
    const lines = await P.loadLines(db, w.id)
    assert.equal(lines.reduce((s, l) => s + Number(l.pay ?? 0), 0), 530)
  })

  await step('event log is append-only', async () => {
    const w = (await P.loadWeek(db, WEEK))!
    const u = await db.from('cm_pay_week_events').update({ reason: 'x' }).eq('pay_week_id', w.id).select('id')
    assert.match(u.error?.message ?? '', /PAY_LOG_READ_ONLY/)
    const d = await db.from('cm_pay_week_events').delete().eq('pay_week_id', w.id).select('id')
    assert.match(d.error?.message ?? '', /PAY_LOG_READ_ONLY/)
  })

  // ── Sheet write (mock Google) ─────────────────────────────────────────────
  await step('write to sheet: only approved weeks; writes C (if empty), H–K and O–R; read-back matches; never reads E', async () => {
    const w = (await P.loadWeek(db, WEEK))!
    const res = await P.writeWeekToSheet(db, w, ADMIN, new Date('2026-12-24T04:00:00Z'))
    assert.ok(res.cells > 0)
    const ranges = g.state.calls.filter((c) => c.kind === 'update').flatMap((c) => c.ranges)
    for (const r of ranges) assert.match(r, /^'CM PT'!(C\d+:C\d+|H\d+:K\d+|O\d+:R\d+)$/, r)
    assert.equal(g.state.icRead, false)
    const grid = g.state.grid as (string | number)[][]
    const thu = grid.findIndex((row, i) => row[0] === '17' && i > grid.findIndex((x) => x[0] === 'DEC'))
    assert.deepEqual([grid[thu][2], grid[thu][7], grid[thu][8], grid[thu][9], grid[thu][10]], ['Test PT Aina', 6, 400, 80, '20 incentive'])
    assert.equal(grid[thu - 1][14], '17/12 - 23/12')
    assert.deepEqual(grid[thu].slice(14, 18), ['Test PT Aina', '1111222233334444', 'Mock Bank A', grid[thu][17]])
    assert.match(String(grid[thu][17]), /^=SUM\(J\d+(,J\d+)*\)$/)
    const after = (await P.loadWeek(db, WEEK))!
    assert.ok(after.sheet_written_at); assert.equal(after.sheet_written_by, ADMIN)
    assert.equal(after.sheet_summary!.label_row, thu)
    // Second write: same place, nothing doubled.
    const again = await P.writeWeekToSheet(db, after, ADMIN, new Date('2026-12-24T04:00:00Z'))
    assert.equal(again.summary.label_row, thu)
    assert.equal(grid.filter((row) => row[14] === '17/12 - 23/12').length, 1)
  })

  await step('write to sheet: no access → exact error with the service account email; bad read-back → error, not stamped', async () => {
    const w = (await P.loadWeek(db, WEEK))!
    g.state.denied = true
    await assert.rejects(P.writeWeekToSheet(db, w, ADMIN), (e) => /no access/.test(code(e)) && /xcms-test@mock-project/.test(code(e)))
    g.state.denied = false
    g.state.failWrite = true
    const before = (await P.loadWeek(db, WEEK))!.sheet_written_at
    await assert.rejects(P.writeWeekToSheet(db, w, ADMIN, new Date('2026-12-24T04:00:00Z')), /read-back does not match/)
    g.state.failWrite = false
    assert.equal((await P.loadWeek(db, WEEK))!.sheet_written_at, before)
  })

  // ── Reopen ────────────────────────────────────────────────────────────────
  await step('reopen needs a reason, logs it with the approved lines and payout, back to draft', async () => {
    const w = (await P.loadWeek(db, WEEK))!
    await assert.rejects(P.reopenWeek(db, w.id, ADMIN, 'oops'), (e) => /PAY_REASON/.test(code(e)))
    await assert.rejects(P.reopenWeek(db, w.id, ADMIN, '12345 !!'), (e) => /PAY_REASON/.test(code(e)))
    await P.reopenWeek(db, w.id, OPS, 'Wrong PT on Saturday morning')
    const d = (await P.loadWeek(db, WEEK))!
    assert.equal(d.status, 'draft'); assert.equal(d.approved_by, null); assert.equal(d.totals.payout, undefined)
    const { data: ev } = await db.from('cm_pay_week_events').select('kind, actor, reason, detail').eq('pay_week_id', w.id).eq('kind', 'reopened').single()
    assert.equal(ev!.actor, OPS); assert.equal(ev!.reason, 'Wrong PT on Saturday morning')
    assert.equal(ev!.detail.was_approved_by, ADMIN)
    assert.equal(ev!.detail.lines.length, 5)
    assert.equal(ev!.detail.payout.length, 3)
    await assert.rejects(P.reopenWeek(db, w.id, OPS, 'again please'), (e) => /PAY_NOT_APPROVED/.test(code(e)))
    // Lines can change again once reopened, and the sheet stamp may not be set on a draft.
    const mark = await db.rpc('cm_pay_mark_sheet', { p_week_id: w.id, p_actor: ADMIN, p_summary: {}, p_detail: {} })
    assert.match(mark.error?.message ?? '', /PAY_NOT_APPROVED/)
    await assert.rejects(P.writeWeekToSheet(db, d, ADMIN), /Only an approved week/)
    await P.saveRosterSlot(db, CM, { business_day: '2026-12-19', shift: 'morning', staff_id: B, note: 'fixed' }, OPS)
    const { week } = await P.calculateWeek(db, WEEK, OPS, 'calculated', fakeShopify)
    const sat = (await P.loadLines(db, week.id)).filter((l) => l.business_day === '2026-12-19')
    assert.deepEqual(sat.map((l) => [l.staff_name, l.hours]), [['Test PT Badrul', 7], ['Test PT Aina', 7]])
    const ev2 = await P.loadEvents(db, week.id)
    assert.deepEqual(ev2.map((e) => e.kind).slice(0, 6), ['calculated', 'reopened', 'sheet_written', 'sheet_written', 'approved', 'calculated'])
    assert.equal('detail' in (ev2[1] as object) && JSON.stringify(ev2[1]).includes('1111222233334444'), false, 'event list sent to the page carries no bank numbers')
  })

  await step('cron draft: saved with no actor, kind cron_draft; never approves; a draft cannot be approved without an actor', async () => {
    await P.saveRosterSlot(db, CM, { business_day: LATE, shift: 'morning', staff_id: A, note: '' }, ADMIN)
    await P.saveRosterSlot(db, CM, { business_day: '2027-01-02', shift: 'evening', staff_id: B, note: '' }, ADMIN)
    // Fully after the switch: the till pays, Shopify only checked (nothing there).
    sales = []
    const s1 = await tillShift(LATE, A, [{ staff: A, role: 'owner', from: [9, 50], to: null }])
    await tillSale(s1, A, LATE, 11, 600)
    const s2 = await tillShift('2027-01-02', B, [{ staff: B, role: 'owner', from: [14, 0], to: null }])
    await tillSale(s2, B, '2027-01-02', 21, 1200)
    const { week } = await P.calculateWeek(db, LATE, null, 'cron_draft', fakeShopify)
    // Sunway Pyramid's till starts 1 Jan, so this week covers both kiosks (Sunway: no sales yet).
    assert.ok(week.sales_source_note.startsWith('CM: Sales: XCMS till 31 Dec–6 Jan · Sunway: Sales: not open 31 Dec · XCMS till 1–6 Jan'), week.sales_source_note)
    assert.deepEqual((week.hourly_sales as { src: string }[]).map((h) => h.src), ['till', 'till'])
    const noSales = (k: string) => (week.totals.flags ?? []).filter((f) => f.kind === 'till_no_sales' && f.kiosk === k).map((f) => (f as { business_day: string }).business_day)
    assert.deepEqual(noSales('CM'), ['2027-01-01', '2027-01-03', '2027-01-04', '2027-01-05', '2027-01-06'])
    assert.deepEqual(noSales('Sunway'), ['2027-01-01', '2027-01-02', '2027-01-03', '2027-01-04', '2027-01-05', '2027-01-06'], 'Sunway: no flag before its till start')
    assert.equal(week.status, 'draft'); assert.equal(week.calculated_by, null); assert.equal(week.week_end, '2027-01-06')
    assert.equal(Number(week.totals.total_pay), 60 + 50 + 70 + 100)
    const ev = await P.loadEvents(db, week.id)
    assert.equal(ev[0].kind, 'cron_draft')
    const r = await db.rpc('cm_pay_approve', { p_week_id: week.id, p_actor: null, p_calculated_at: week.calculated_at, p_payout: [] })
    assert.match(r.error?.message ?? '', /PAY_NO_ACTOR/)
  })

  await step('a pay week must start on a Thursday; lines must be inside the week', async () => {
    await assert.rejects(P.calculateWeek(db, '2026-12-18', ADMIN, 'calculated', fakeShopify), /Thursday/)
    const r = await db.rpc('cm_pay_save_week', { p_week_start: '2026-12-18', p_lines: [], p_totals: {}, p_hourly: [], p_source_note: '', p_fetched_at: null, p_actor: ADMIN, p_kind: 'calculated' })
    assert.match(r.error?.message ?? '', /PAY_NOT_THURSDAY/)
    const out = await db.rpc('cm_pay_save_week', { p_week_start: '2027-01-07', p_lines: [{ kiosk_id: CM, business_day: '2027-01-20', shift: 'morning', staff_id: A, staff_name: 'x', hours: 6, sales: 0, base_pay: 60, commission: 0, commission_tier: 0, pay: 60 }], p_totals: {}, p_hourly: [], p_source_note: '', p_fetched_at: null, p_actor: ADMIN, p_kind: 'calculated' })
    assert.match(out.error?.message ?? '', /PAY_LINE_OUTSIDE_WEEK/)
    assert.equal(await P.loadWeek(db, '2027-01-07'), null, 'failed save rolled back')
  })


  // ── Sales source by date (CM_TILL_START = 2026-12-29; 28 Dec is still Shopify) ─────────────────────
  await step('week spanning the switch: Shopify for 24–28 Dec, XCMS till (not test, not voided) for 29–30; flags', async () => {
    await P.saveRosterSlot(db, CM, { business_day: '2026-12-24', shift: 'morning', staff_id: A, note: '' }, ADMIN)
    await P.saveRosterSlot(db, CM, { business_day: '2026-12-29', shift: 'morning', staff_id: B, note: '' }, ADMIN)
    const sh = await tillShift('2026-12-29', B, [
      { staff: B, role: 'owner', from: [9, 55], to: [16, 5] },
      { staff: A, role: 'helper', from: [15, 0], to: [22, 0] },
    ])
    await tillSale(sh, B, '2026-12-29', 11, 450)
    await tillSale(sh, B, '2026-12-29', 11, 999, { voided: true })
    await tillSale(sh, B, '2026-12-29', 12, 333, { test: true })
    const t = await tillShift('2026-12-29', C, [{ staff: C, role: 'owner', from: [10, 0], to: [22, 0] }], true) // a test shift
    await tillSale(t, C, '2026-12-29', 13, 50, { test: true })
    sales = [
      { h: utc('2026-12-24', 11), s: 300 }, // Shopify day: counted
      { h: utc('2026-12-29', 12), s: 80 }, // Shopify after the switch: NOT counted, flagged
    ]
    const { week, result } = await P.calculateWeek(db, SPAN, ADMIN, 'calculated', fakeShopify)
    assert.ok(week.sales_source_note.startsWith('Sales: Shopify POS 24–28 Dec · XCMS till 29–30 Dec'), week.sales_source_note)
    assert.deepEqual(week.totals.day_sources!.map((d) => d.source), ['shopify', 'shopify', 'shopify', 'shopify', 'shopify', 'till', 'till'])
    assert.deepEqual((week.hourly_sales as { h: string; s: number; src: string }[]).map((h) => [h.h, h.s, h.src]),
      [['2026-12-24T03:00:00Z', 300, 'shopify'], ['2026-12-29T03:00:00Z', 450, 'till']])
    const lines = await P.loadLines(db, week.id)
    assert.deepEqual(lines.map((l) => [l.business_day, l.staff_name, Number(l.sales), l.pay === null ? null : Number(l.pay)]),
      [['2026-12-24', 'Test PT Aina', 300, 60], ['2026-12-29', 'Test PT Badrul', 450, 80]])
    assert.equal(result.total_sales, 750)
    const f = (week.totals.flags ?? []).map((x) => [x.kind, (x as { business_day?: string }).business_day, (x as { sales?: number }).sales ?? null])
    assert.deepEqual(f.map((x) => x[0]).sort(), ['shopify_after_till', 'till_no_sales'])
    assert.deepEqual(f.find((x) => x[0] === 'shopify_after_till'), ['shopify_after_till', '2026-12-29', 80])
    // Calculated mid-week (Wed 30 Dec 13:00 MYT): 29 has sales and 30 has not ended, so no "no till sales" flag.
    const mid = await P.calculateWeek(db, SPAN, ADMIN, 'calculated', fakeShopify, new Date('2026-12-30T05:00:00Z'))
    assert.deepEqual((mid.week.totals.flags ?? []).map((x) => x.kind), ['shopify_after_till'])
    await P.calculateWeek(db, SPAN, ADMIN, 'calculated', fakeShopify) // back to the pinned clock
  })

  await step('roster suggestions from till sign-ins (not test); nothing saved', async () => {
    const before = (await P.loadRoster(db, SPAN, CM)).length
    const sug = await P.rosterSuggestions(db, SPAN, CMK, new Set())
    assert.deepEqual(sug.map((x) => [x.business_day, x.shift, x.staff_id, x.minutes, x.others.map((o) => o.staff_id)]), [
      ['2026-12-29', 'morning', B, 360, [A]], // B 10:00–16:00, A 15:00–16:00 (60 min); test shift ignored
      ['2026-12-29', 'evening', A, 360, []], // B's 5 min after 4pm is under 30 min
    ])
    assert.equal((await P.loadRoster(db, SPAN, CM)).length, before, 'suggestions saved a roster slot')
    assert.deepEqual(await P.rosterSuggestions(db, WEEK, CMK, new Set()), [], 'no suggestions before the till switch')
  })

  await step('Shopify down: a till-only week still calculates (flagged); a week with Shopify days fails', async () => {
    shopifyDown = true
    try {
      await P.saveRosterSlot(db, CM, { business_day: '2027-01-08', shift: 'morning', staff_id: A, note: '' }, ADMIN)
      const { week } = await P.calculateWeek(db, '2027-01-07', ADMIN, 'calculated', fakeShopify)
      assert.ok((week.totals.flags ?? []).some((f) => f.kind === 'shopify_check_failed'))
      const { PtSalesError } = await import('../lib/cm/pt-pay-shopify')
      await assert.rejects(P.calculateWeek(db, SPAN, ADMIN, 'calculated', fakeShopify), (e) => e instanceof PtSalesError && /403/.test(code(e)))
    } finally { shopifyDown = false }
  })

  // ── Two kiosks in one week (Central Market + Sunway Pyramid) ─────────────
  await step('two kiosks: roster per kiosk, sales from each till, tiers per shift per kiosk, one payout per PT, labelled lines', async () => {
    const W2 = '2027-01-14' // Thu 14 – Wed 20 Jan 2027
    // Roster per kiosk: the same slot can hold a different PT at each kiosk.
    await P.saveRosterSlot(db, CM, { business_day: '2027-01-14', shift: 'morning', staff_id: A, note: '' }, ADMIN)
    await P.saveRosterSlot(db, SW, { business_day: '2027-01-14', shift: 'evening', staff_id: A, note: '' }, ADMIN)
    await P.saveRosterSlot(db, CM, { business_day: '2027-01-15', shift: 'morning', staff_id: C, note: '' }, ADMIN)
    await P.saveRosterSlot(db, SW, { business_day: '2027-01-15', shift: 'morning', staff_id: C, note: 'double booked' }, ADMIN)
    await P.saveRosterSlot(db, SW, { business_day: '2027-01-16', shift: 'morning', staff_id: A, note: '' }, ADMIN)
    await P.saveRosterSlot(db, SW, { business_day: '2027-01-16', shift: 'evening', staff_id: B, note: '' }, ADMIN)
    assert.deepEqual((await P.loadRoster(db, W2, CM)).map((r) => [r.business_day, r.shift, r.staff_id]).sort(), [['2027-01-14', 'morning', A], ['2027-01-15', 'morning', C]])
    assert.equal((await P.loadRoster(db, W2, SW)).length, 4)
    // Saving Sunway's slot did not touch Central Market's.
    await P.saveRosterSlot(db, SW, { business_day: '2027-01-14', shift: 'morning', staff_id: B, note: '' }, ADMIN)
    assert.equal((await P.loadRoster(db, W2, CM)).find((r) => r.business_day === '2027-01-14' && r.shift === 'morning')!.staff_id, A)
    await P.saveRosterSlot(db, SW, { business_day: '2027-01-14', shift: 'morning', staff_id: null, note: '' }, ADMIN)

    // Till sales at each kiosk.
    const cmThu = await tillShift('2027-01-14', A, [{ staff: A, role: 'owner', from: [9, 50], to: [16, 0] }])
    await tillSale(cmThu, A, '2027-01-14', 11, 450) // CM morning: +20
    const swThu = await tillShift('2027-01-14', A, [{ staff: A, role: 'owner', from: [16, 0], to: [22, 0] }], false, SW)
    await tillSale(swThu, A, '2027-01-14', 18, 650, { kiosk: SW }) // Sunway evening: +50 (not added to CM's 450)
    const cmSat = await tillShift('2027-01-16', B, [{ staff: B, role: 'owner', from: [9, 50], to: [22, 0] }])
    await tillSale(cmSat, B, '2027-01-16', 11, 999) // CM Saturday: nobody rostered at CM
    const swSat = await tillShift('2027-01-16', A, [{ staff: A, role: 'owner', from: [9, 50], to: [17, 0] }, { staff: B, role: 'helper', from: [15, 0], to: [22, 0] }], false, SW)
    await tillSale(swSat, A, '2027-01-16', 11, 300, { kiosk: SW })
    await tillSale(swSat, A, '2027-01-16', 15, 200, { kiosk: SW }) // 3–5pm overlap: 100 each
    await tillSale(swSat, B, '2027-01-16', 20, 1100, { kiosk: SW })
    sales = []
    const { week } = await P.calculateWeek(db, W2, ADMIN, 'calculated', fakeShopify)
    const lines = await P.loadLines(db, week.id)
    assert.deepEqual(lines.map((l) => [l.business_day, l.kiosk, l.shift, l.staff_name, Number(l.sales), l.commission_tier, l.pay === null ? null : Number(l.pay)]), [
      ['2027-01-14', 'CM', 'morning', 'Test PT Aina', 450, 20, 80],
      ['2027-01-14', 'Sunway', 'evening', 'Test PT Aina', 650, 50, 110],
      ['2027-01-15', 'CM', 'morning', 'Test PT Chong', 0, 0, 60],
      ['2027-01-15', 'Sunway', 'morning', 'Test PT Chong', 0, 0, 60],
      ['2027-01-16', 'Sunway', 'morning', 'Test PT Aina', 400, 20, 90],
      ['2027-01-16', 'Sunway', 'evening', 'Test PT Badrul', 1200, 100, 170],
    ])
    assert.ok(lines.every((l) => l.kiosk_id === (l.kiosk === 'CM' ? CM : SW)))
    const t = week.totals
    assert.deepEqual(t.per_pt!.map((p) => [p.staff_name, p.shifts, p.pay]), [['Test PT Aina', 3, 280], ['Test PT Chong', 2, 120], ['Test PT Badrul', 1, 170]])
    assert.equal(Number(t.total_pay), 570)
    assert.equal(Number(t.total_sales), 450 + 650 + 999 + 300 + 200 + 1100)
    assert.equal(Number(t.unassigned_sales), 999)
    const flags = (t.flags ?? []).map((f) => [f.kind, f.kiosk ?? null, (f as { business_day?: string }).business_day ?? null])
    assert.deepEqual(flags.filter((f) => f[0] === 'no_pt'), [['no_pt', 'CM', '2027-01-16']], 'CM sales with nobody rostered at CM; Sunway unaffected')
    assert.deepEqual(flags.filter((f) => f[0] === 'two_kiosks'), [['two_kiosks', null, '2027-01-15']])
    assert.equal(flags.filter((f) => f[0] === 'missing_bank').length, 1, 'bank flag once per PT, not per kiosk')
    assert.deepEqual(t.kiosk_sources!.map((k) => k.kiosk), ['CM', 'Sunway'])
    assert.deepEqual(t.days!.map((d) => d.kiosk).filter((k, i, a) => a.indexOf(k) === i), ['CM', 'Sunway'])
    assert.ok(week.sales_source_note.startsWith('CM: Sales: XCMS till 14–20 Jan · Sunway: Sales: XCMS till 14–20 Jan'), week.sales_source_note)
    // Approve once: covers both kiosks.
    await P.approveWeek(db, week.id, ADMIN, week.calculated_at!)
    const a = (await P.loadWeek(db, W2))!
    const payout = await P.weekPayout(db, a)
    assert.deepEqual(payout.map((p) => [p.name, p.total]), [['Test PT Aina', 280], ['Test PT Chong', 120], ['Test PT Badrul', 170]])
    // Sheet: CM shifts in the day rows (H–K), Sunway shifts below the summary with a "Sunway" prefix; R sums both.
    const res = await P.writeWeekToSheet(db, a, ADMIN, new Date('2027-01-14T04:00:00Z'))
    const grid = g.state.grid as (string | number)[][]
    const label = res.summary.label_row - 1
    assert.equal(grid[label][14], '14/1 - 20/1')
    const sw = grid.slice(label + 4, label + 4 + 3).map((r) => r.slice(14, 18))
    assert.deepEqual(sw, [
      ['Sunway · Thu 14/1 · Evening', 'Test PT Aina', '6h · RM650.00', 110],
      ['Sunway · Fri 15/1 · Morning', 'Test PT Chong', '6h · RM0.00', 60],
      ['Sunway · Sat 16/1 · Morning', 'Test PT Aina', '7h · RM400.00', 90],
    ])
    const ainaRow = grid[label + 1]
    assert.equal(ainaRow[14], 'Test PT Aina')
    assert.match(String(ainaRow[17]), new RegExp(`^=SUM\\(J\\d+,R${label + 5},R${label + 7}\\)$`), String(ainaRow[17]))
    assert.equal(res.summary.rows, 1 + 3 + 4)
    // The CM day row has CM's line only.
    const thu = grid.findIndex((row, i) => row[0] === '14' && i > grid.findIndex((x) => x[0] === 'JAN'))
    assert.deepEqual([grid[thu][2], grid[thu][8], grid[thu][9]], ['Test PT Aina', 450, 80])
    assert.notEqual(grid[thu + 1][2], 'Test PT Aina', 'Sunway evening not written into the CM evening row')
  })

  await step('two kiosks: roster suggestions and till sales are read per kiosk', async () => {
    const W2 = '2027-01-14'
    const cmS = await P.rosterSuggestions(db, W2, CMK, new Set())
    const swS = await P.rosterSuggestions(db, W2, SWK, new Set())
    assert.deepEqual(cmS.map((x) => [x.business_day, x.shift, x.staff_id]), [['2027-01-14', 'morning', A], ['2027-01-16', 'morning', B], ['2027-01-16', 'evening', B]])
    assert.deepEqual(swS.map((x) => [x.business_day, x.shift, x.staff_id]), [['2027-01-14', 'evening', A], ['2027-01-16', 'morning', A], ['2027-01-16', 'evening', B]])
    assert.equal((await P.loadTillHourly(db, W2, CMK)).reduce((s, h) => s + h.s, 0), 450 + 999)
    assert.equal((await P.loadTillHourly(db, W2, SWK)).reduce((s, h) => s + h.s, 0), 650 + 300 + 200 + 1100)
    // Before Sunway's till start: nothing read for Sunway.
    assert.deepEqual(await P.loadTillHourly(db, SPAN, SWK), [])
    assert.deepEqual(await P.rosterSuggestions(db, SPAN, SWK, new Set()), [])
  })

  // ── Import ────────────────────────────────────────────────────────────────
  await step('import preview reads names/phones/bank (not IC), saves nothing; confirm adds new and fills only empty fields', async () => {
    await db.from('cm_staff').insert({ name: 'Test Sheet Chong', phone: '0199999999', bank_name: null, bank_account_no: null })
    const before = (await db.from('cm_staff').select('id')).data!.length
    const pv = await P.importPreview(db, new Date('2026-12-24T04:00:00Z'))
    assert.equal((await db.from('cm_staff').select('id')).data!.length, before, 'preview saved something')
    assert.equal(g.state.icRead, false)
    const names = pv.map((r) => r.name).filter((n) => n.startsWith('Test Sheet')).sort()
    assert.ok(pv.some((r) => r.name === 'Test PT Aina' && r.existing_id), 'names XCMS wrote to C show as existing')
    assert.deepEqual(names, ['Test Sheet Aina', 'Test Sheet Badrul', 'Test Sheet Chong'])
    const chong = pv.find((r) => r.name === 'Test Sheet Chong')!
    assert.ok(chong.existing_id); assert.deepEqual(chong.fills, [])
    assert.equal(maskAccount(pv.find((r) => r.name === 'Test Sheet Aina')!.bank_account_no), '•••• 0101')
    const res = await P.importConfirm(db, pv.filter((r) => r.name !== 'Test Sheet Badrul' && !r.fills.length).map((r) => r.key), new Date('2026-12-24T04:00:00Z'))
    assert.deepEqual(res, { added: 1, updated: 0, skipped: 1 + pv.filter((r) => r.name.startsWith('Test PT')).length })
    const aina = (await db.from('cm_staff').select('phone, bank_name, bank_account_no').eq('name', 'Test Sheet Aina').single()).data!
    assert.deepEqual(aina, { phone: '0100000101', bank_name: 'Mock Bank A', bank_account_no: '7000000101' })
    const kept = (await db.from('cm_staff').select('phone').eq('name', 'Test Sheet Chong').single()).data!
    assert.equal(kept.phone, '0199999999', 'existing phone overwritten')
    assert.equal((await db.from('cm_staff').select('id').eq('name', 'Test Sheet Badrul')).data!.length, 0, 'unticked name saved')
  })

  await g.close()
  console.log(`\n${passed} DB steps passed`)
}

// Read-only catalog checks through PostgREST are not possible; use the local stack's psql.
async function sqlRows(q: string): Promise<{ rows: Record<string, unknown>[] }> {
  const { execFileSync } = await import('node:child_process')
  const out = execFileSync('psql', ['-h', '127.0.0.1', '-p', '54322', '-U', 'postgres', '-d', 'postgres', '-At', '-c', `select coalesce(json_agg(t),'[]') from (${q}) t`], { env: { ...process.env, PGPASSWORD: 'postgres' } }).toString().trim()
  return { rows: JSON.parse(out) }
}

async function psqlRun(q: string) {
  const { execFileSync } = await import('node:child_process')
  execFileSync('psql', ['-h', '127.0.0.1', '-p', '54322', '-U', 'postgres', '-d', 'postgres', '-q', '-c', q], { env: { ...process.env, PGPASSWORD: 'postgres' } })
}

main().catch((e) => { console.error(e); process.exit(1) })
