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
const LATE = '2026-12-31' // spans Dec → Jan 2027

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

  // Import after env so the modules see it.
  const P = await import('../lib/cm/pt-pay-db')
  const { cmDbError } = await import('../lib/cm/errors')
  const { maskAccount } = await import('../lib/cm/pt-pay')

  // ── Clean slate (local only) ──────────────────────────────────────────────
  // The log is append-only and approved weeks cannot be deleted (by design), so the LOCAL test
  // database is reset with TRUNCATE (row triggers do not fire on it).
  await psqlRun('truncate public.cm_pay_week_events, public.cm_pay_lines, public.cm_pay_weeks, public.cm_pt_roster')
  await db.from('cm_pt_roster').delete().not('id', 'is', null)
  await db.from('cm_staff').delete().like('name', 'Test PT %')
  await db.from('cm_staff').delete().like('name', 'Test Sheet %')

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
  const fakeShopify = async () => ({ hourly: sales, query: 'mock' })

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
    await P.saveRosterSlot(db, { business_day: '2026-12-17', shift: 'morning', staff_id: B, note: '' }, ADMIN)
    await P.saveRosterSlot(db, { business_day: '2026-12-17', shift: 'morning', staff_id: A, note: 'swap' }, ADMIN) // replaces
    await P.saveRosterSlot(db, { business_day: '2026-12-17', shift: 'evening', staff_id: B, note: '' }, ADMIN)
    await P.saveRosterSlot(db, { business_day: '2026-12-19', shift: 'morning', staff_id: A, note: '' }, ADMIN)
    await P.saveRosterSlot(db, { business_day: '2026-12-19', shift: 'evening', staff_id: A, note: '' }, ADMIN) // full weekend day
    await P.saveRosterSlot(db, { business_day: '2026-12-20', shift: 'morning', staff_id: C, note: '' }, ADMIN) // RM0, no bank
    await P.saveRosterSlot(db, { business_day: '2026-12-21', shift: 'morning', staff_id: null, note: 'closed?' }, OPS)
    const r = await P.loadRoster(db, WEEK)
    assert.equal(r.length, 6)
    assert.equal(r.find((x) => x.business_day === '2026-12-17' && x.shift === 'morning')!.staff_id, A)
    const dup = await db.from('cm_pt_roster').insert({ business_day: '2026-12-17', shift: 'morning', staff_id: B })
    assert.ok(dup.error && /duplicate|unique/i.test(dup.error.message))
    const bad = await db.from('cm_pt_roster').insert({ business_day: '2026-12-18', shift: 'night' })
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
    const ins = await db.from('cm_pay_lines').insert({ pay_week_id: w.id, business_day: '2026-12-22', shift: 'evening', staff_id: A, staff_name: 'x', hours: 6, sales: 0, base_pay: 60, commission: 0, commission_tier: 0, pay: 60 })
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
    await P.saveRosterSlot(db, { business_day: '2026-12-19', shift: 'morning', staff_id: B, note: 'fixed' }, OPS)
    const { week } = await P.calculateWeek(db, WEEK, OPS, 'calculated', fakeShopify)
    const sat = (await P.loadLines(db, week.id)).filter((l) => l.business_day === '2026-12-19')
    assert.deepEqual(sat.map((l) => [l.staff_name, l.hours]), [['Test PT Badrul', 7], ['Test PT Aina', 7]])
    const ev2 = await P.loadEvents(db, week.id)
    assert.deepEqual(ev2.map((e) => e.kind).slice(0, 6), ['calculated', 'reopened', 'sheet_written', 'sheet_written', 'approved', 'calculated'])
    assert.equal('detail' in (ev2[1] as object) && JSON.stringify(ev2[1]).includes('1111222233334444'), false, 'event list sent to the page carries no bank numbers')
  })

  await step('cron draft: saved with no actor, kind cron_draft; never approves; a draft cannot be approved without an actor', async () => {
    await P.saveRosterSlot(db, { business_day: LATE, shift: 'morning', staff_id: A, note: '' }, ADMIN)
    await P.saveRosterSlot(db, { business_day: '2027-01-02', shift: 'evening', staff_id: B, note: '' }, ADMIN)
    sales = [{ h: utc(LATE, 11), s: 600 }, { h: utc('2027-01-02', 21), s: 1200 }]
    const { week } = await P.calculateWeek(db, LATE, null, 'cron_draft', fakeShopify)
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
    const out = await db.rpc('cm_pay_save_week', { p_week_start: '2027-01-07', p_lines: [{ business_day: '2027-01-20', shift: 'morning', staff_id: A, staff_name: 'x', hours: 6, sales: 0, base_pay: 60, commission: 0, commission_tier: 0, pay: 60 }], p_totals: {}, p_hourly: [], p_source_note: '', p_fetched_at: null, p_actor: ADMIN, p_kind: 'calculated' })
    assert.match(out.error?.message ?? '', /PAY_LINE_OUTSIDE_WEEK/)
    assert.equal(await P.loadWeek(db, '2027-01-07'), null, 'failed save rolled back')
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
