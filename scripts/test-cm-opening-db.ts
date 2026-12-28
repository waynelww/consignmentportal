// Go-live opening count on the till, against the LOCAL test stack only: the real routes over HTTP
// (next start on the local database) plus direct checks of the tables, functions and grants.
// Invented PTs only ("Test PT Opening …"). Refuses to run unless the database is local.
//
// Run (the migration 20261229_cm_opening_till.sql applied to the LOCAL database):
//   STATE_DIR=/tmp/xcms-local scripts/e2e/order-tracker/local-stack.sh start
//   eval "$(STATE_DIR=/tmp/xcms-local scripts/e2e/order-tracker/local-stack.sh env | sed 's/^/export /')"
//   scripts/mobile/with-local-env.sh npx next start -p 3100 &
//   BASE_URL=http://localhost:3100 scripts/mobile/with-local-env.sh npx tsx scripts/test-cm-opening-db.ts
//
// It resets the local CM opening state (baseline_at, draft lines, zones) at the start and puts the
// zones and CM/Office location_stock back at the end.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { createClient } from '@supabase/supabase-js'

const URL_ = process.env.NEXT_PUBLIC_SUPABASE_URL ?? ''
if (!/^http:\/\/(127\.0\.0\.1|localhost):/.test(URL_)) {
  console.error('Refusing: NEXT_PUBLIC_SUPABASE_URL is not a local address. This test only runs on the local test stack.')
  process.exit(1)
}
const BASE = (process.env.BASE_URL ?? 'http://localhost:3100').replace(/\/$/, '')
if (!/^http:\/\/(127\.0\.0\.1|localhost):/.test(BASE)) { console.error('Refusing: BASE_URL is not local.'); process.exit(1) }
const db = createClient(URL_, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } })
const anon = createClient(URL_, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, { auth: { persistSession: false } })

let passed = 0
async function step(name: string, fn: () => Promise<void>) {
  try { await fn(); passed++; console.log(`PASS ${name}`) } catch (e) { console.error(`FAIL ${name}`); throw e }
}
function psql(q: string): string {
  return execFileSync('psql', ['-h', '127.0.0.1', '-p', '54322', '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-Atqc', q],
    { env: { ...process.env, PGPASSWORD: 'postgres' }, stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim()
}
function psqlFails(q: string): string {
  try { psql(q) } catch (e) { return String((e as { stderr?: Buffer }).stderr ?? e) }
  throw new Error(`expected to fail: ${q}`)
}

/** One phone: its own cookie jar (the xcms_cm cookie). */
class Device {
  cookie = ''
  async call(method: string, path: string, body?: unknown): Promise<{ status: number; data: any; raw: string }> {
    const res = await fetch(`${BASE}${path}`, {
      method,
      headers: { 'content-type': 'application/json', ...(this.cookie ? { cookie: this.cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    const set = res.headers.getSetCookie?.() ?? []
    for (const c of set) { const kv = c.split(';')[0]; if (kv.startsWith('xcms_cm=')) this.cookie = kv }
    const raw = await res.text()
    let data: any = null
    try { data = JSON.parse(raw) } catch { data = raw }
    return { status: res.status, data, raw }
  }
  async login(staffId: string, pin: string) {
    const r = await this.call('POST', '/api/cm/login', { staff_id: staffId, pin })
    assert.equal(r.status, 200, `login: ${r.raw}`)
  }
}

/** Every key anywhere in a JSON value. */
function allKeys(v: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(v)) v.forEach((x) => allKeys(x, out))
  else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { out.add(k); allKeys(x, out) }
  return out
}

const PIN_A = '4821', PIN_B = '5932', PIN_T = '6143'
const FUNCS = ['cm_confirm_opening_apply(uuid,uuid,jsonb,boolean)', 'cm_confirm_opening(uuid,jsonb)', 'cm_confirm_opening_by_staff(uuid,jsonb)',
  'cm_opening_save_draft(uuid,jsonb)', 'cm_test_confirm_opening(uuid,jsonb)', 'cm_test_reset()']

async function main() {
  const { setCmPin } = await import('../lib/cm/session')
  const settings = (await db.from('cm_settings').select('location_id').eq('id', 1).single()).data!
  const CM = settings.location_id as string

  // ── Clean slate (local only) ────────────────────────────────────────────
  psql(`create table if not exists public._t_opening_zones as select * from public.cm_stock_zones;
        create table if not exists public._t_opening_ls as select * from public.location_stock;`)
  psql(`select set_config('xcms.cm_internal', 'on', true);
        update public.cm_settings set baseline_at = null, baseline_by_staff = null, baseline_by_user = null,
          test_baseline_at = null, test_baseline_by_staff = null where id = 1;
        delete from public.cm_opening_draft_lines where true; delete from public.cm_test_opening_draft_lines where true;
        delete from public.cm_adjustments where kind = 'opening';
        delete from public.cm_shift_staff where shift_id in (select id from public.cm_shifts where staff_id in (select id from public.cm_staff where name like 'Test PT Opening %'));
        delete from public.cm_shifts where staff_id in (select id from public.cm_staff where name like 'Test PT Opening %');
        delete from public.cm_staff_pins where staff_id in (select id from public.cm_staff where name like 'Test PT Opening %');
        delete from public.cm_staff where name like 'Test PT Opening %';
        update public.cm_stock_zones z set display_qty = s.display_qty, back_qty = s.back_qty, active = s.active from public._t_opening_zones s where s.product_id = z.product_id;
        update public.cm_test_stock_zones z set display_qty = s.display_qty, back_qty = s.back_qty, active = s.active from public._t_opening_zones s where s.product_id = z.product_id;
        update public.location_stock l set quantity = s.quantity from public._t_opening_ls s where s.location_id = l.location_id and s.product_id = l.product_id;`)

  const mk = async (name: string, is_test: boolean, pin: string) => {
    const { data, error } = await db.from('cm_staff').insert({ name, is_test, active: true }).select('id').single()
    if (error) throw error
    await setCmPin(db, data.id, pin)
    return data.id as string
  }
  const A = await mk('Test PT Opening Aina', false, PIN_A)
  const B = await mk('Test PT Opening Bella', false, PIN_B)
  const T = await mk('Test PT Opening Tina', true, PIN_T)

  const list = (await db.from('cm_stock_zones').select('product_id, display_qty, back_qty, active, products!inner(sku, name)').eq('active', true)).data as any[]
  assert.ok(list.length >= 5, 'the local DB has listed CM SKUs')
  const ids = list.map((z) => z.product_id as string)
  const otherLs = psql(`select coalesce(sum(quantity),0) || ':' || count(*) from public.location_stock where location_id <> '${CM}'`)
  const transfersBefore = Number(psql(`select count(*) from public.stock_transfers`))

  const dA = new Device(), dB = new Device(), dT = new Device()
  await dA.login(A, PIN_A); await dB.login(B, PIN_B); await dT.login(T, PIN_T)

  // ── Grants, RLS, search_path ────────────────────────────────────────────
  await step('tables: RLS on, no policies, no anon/authenticated privileges', async () => {
    for (const t of ['cm_opening_draft_lines', 'cm_test_opening_draft_lines']) {
      assert.equal(psql(`select relrowsecurity from pg_class where oid = 'public.${t}'::regclass`), 't', `${t} RLS`)
      assert.equal(psql(`select count(*) from pg_policies where tablename = '${t}'`), '0', `${t} no policies`)
      for (const role of ['anon', 'authenticated']) {
        for (const priv of ['SELECT', 'INSERT', 'UPDATE', 'DELETE']) {
          assert.equal(psql(`select has_table_privilege('${role}', 'public.${t}', '${priv}')`), 'f', `${role} ${priv} ${t}`)
        }
      }
      assert.equal(psql(`select has_table_privilege('service_role', 'public.${t}', 'SELECT')`), 't')
    }
  })
  await step('functions: service role only, search_path set', async () => {
    for (const f of FUNCS) {
      for (const role of ['anon', 'authenticated', 'public']) {
        const r = role === 'public'
          ? psql(`select coalesce(bool_or(a.grantee = 0), false) from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where p.oid = 'public.${f}'::regprocedure and a.privilege_type = 'EXECUTE'`)
          : psql(`select has_function_privilege('${role}', 'public.${f}', 'EXECUTE')`)
        assert.equal(r, 'f', `${role} can execute ${f}`)
      }
      assert.equal(psql(`select has_function_privilege('service_role', 'public.${f}', 'EXECUTE')`), 't', `service_role ${f}`)
      assert.match(psql(`select array_to_string(proconfig, ',') from pg_proc where oid = 'public.${f}'::regprocedure`), /search_path=public/, `${f} search_path`)
    }
  })
  await step('anon key (PostgREST): table and RPCs refused', async () => {
    const t = await anon.from('cm_opening_draft_lines').select('*')
    assert.ok(t.error, 'anon select refused')
    const ins = await anon.from('cm_opening_draft_lines').insert({ product_id: ids[0], display: 1, back: 1 })
    assert.ok(ins.error, 'anon insert refused')
    for (const [fn, args] of [
      ['cm_opening_save_draft', { p_staff: A, p_lines: [] }],
      ['cm_confirm_opening_by_staff', { p_staff: A, p_rows: [] }],
      ['cm_confirm_opening', { p_actor: randomUUID(), p_rows: [] }],
      ['cm_test_confirm_opening', { p_staff: T, p_rows: [] }],
      ['cm_confirm_opening_apply', { p_actor: null, p_staff: A, p_rows: [], p_listed_only: true }],
    ] as const) {
      const r = await anon.rpc(fn, args)
      assert.ok(r.error, `anon rpc ${fn} refused`)
    }
    assert.match(psqlFails(`set role authenticated; select * from public.cm_opening_draft_lines`), /permission denied/)
    assert.match(psqlFails(`set role authenticated; select public.cm_opening_save_draft('${A}', '[]'::jsonb)`), /permission denied/)
    assert.match(psqlFails(`set role anon; select public.cm_confirm_opening_by_staff('${A}', '[]'::jsonb)`), /permission denied/)
  })

  // ── Before go-live: gate + blind view ───────────────────────────────────
  await step('state: real PT sees opening needed; shift open refused (NOT_LIVE)', async () => {
    const s = await dA.call('GET', '/api/cm/state')
    assert.equal(s.status, 200)
    assert.equal(s.data.live, false)
    assert.equal(s.data.opening.needed, true)
    assert.equal(s.data.opening.total_skus, ids.length)
    assert.equal(s.data.opening.counted_skus, 0)
    const o = await dA.call('POST', '/api/cm/shift/open', { client_id: randomUUID(), staff_id: A, opening_float: 200 })
    assert.equal(o.status, 409, o.raw)
    assert.match(o.data.error, /not live/i)
  })
  await step('GET /api/cm/opening is blind (no xcms_qty, no expected or stock figures)', async () => {
    const r = await dA.call('GET', '/api/cm/opening')
    assert.equal(r.status, 200, r.raw)
    assert.equal(r.data.mode, 'real')
    assert.equal(r.data.total_skus, ids.length)
    assert.equal(r.data.lines.length, ids.length)
    const keys = allKeys(r.data)
    const allowed = new Set(['mode', 'confirmed', 'lines', 'total_skus', 'counted_skus', 'saved_at', 'product_id', 'sku', 'name', 'detail', 'group',
      'typed_display', 'typed_back', 'counted_by_name', 'counted_at'])
    for (const k of keys) assert.ok(allowed.has(k), `unexpected key in the blind view: ${k}`)
    assert.doesNotMatch(r.raw, /xcms_qty|quantity|expected|variance|display_qty|back_qty|par|cost|price|prev_/i)
    for (const l of r.data.lines) { assert.equal(l.typed_display, null); assert.equal(l.typed_back, null) }
    const noSession = await new Device().call('GET', '/api/cm/opening')
    assert.equal(noSession.status, 401)
  })

  // ── Save and resume across two PTs on two phones ────────────────────────
  const half = ids.slice(0, Math.ceil(ids.length / 2))
  const rest = ids.slice(half.length)
  const val = (id: string, i: number) => ({ product_id: id, display: (i % 4) + 1, back: i % 3 === 0 ? 0 : i + 2 })
  await step('PT A saves half; PT B on another phone sees it with A\'s name', async () => {
    const r = await dA.call('PUT', '/api/cm/opening', { staff_id: A, lines: half.map(val) })
    assert.equal(r.status, 200, r.raw)
    assert.ok(r.data.saved_at)
    const g = await dB.call('GET', '/api/cm/opening')
    const mine = g.data.lines.filter((l: any) => half.includes(l.product_id))
    assert.equal(g.data.counted_skus, half.length)
    for (const l of mine) { assert.equal(l.counted_by_name, 'Test PT Opening Aina'); assert.ok(l.counted_at) }
    const st = await dB.call('GET', '/api/cm/state')
    assert.equal(st.data.opening.counted_skus, half.length)
  })
  await step('one box only = not counted; B changes one of A\'s lines → B is the counter', async () => {
    const r = await dB.call('PUT', '/api/cm/opening', { staff_id: B, lines: [{ product_id: rest[0], display: 2, back: null }, { ...val(half[0], 0), display: 9 }] })
    assert.equal(r.status, 200, r.raw)
    const g = await dA.call('GET', '/api/cm/opening')
    assert.equal(g.data.counted_skus, half.length, 'a line with one box is not counted')
    const changed = g.data.lines.find((l: any) => l.product_id === half[0])
    assert.equal(changed.typed_display, 9)
    assert.equal(changed.counted_by_name, 'Test PT Opening Bella')
    const same = g.data.lines.find((l: any) => l.product_id === half[1])
    assert.equal(same.counted_by_name, 'Test PT Opening Aina')
    // Re-saving the same numbers keeps the counter.
    await dB.call('PUT', '/api/cm/opening', { staff_id: B, lines: [val(half[1], 1)] })
    const g2 = await dA.call('GET', '/api/cm/opening')
    assert.equal(g2.data.lines.find((l: any) => l.product_id === half[1]).counted_by_name, 'Test PT Opening Aina')
  })
  await step('bad input refused: negative, fraction, not on the list, wrong staff', async () => {
    const neg = await dA.call('PUT', '/api/cm/opening', { staff_id: A, lines: [{ product_id: ids[0], display: -1, back: 0 }] })
    assert.equal(neg.status, 400)
    const frac = await dA.call('PUT', '/api/cm/opening', { staff_id: A, lines: [{ product_id: ids[0], display: 1.5, back: 0 }] })
    assert.equal(frac.status, 400)
    const notListed = await dA.call('PUT', '/api/cm/opening', { staff_id: A, lines: [{ product_id: randomUUID(), display: 1, back: 0 }] })
    assert.ok(notListed.status >= 400 && notListed.status < 500, notListed.raw)
    const other = await dA.call('PUT', '/api/cm/opening', { staff_id: B, lines: [val(ids[0], 0)] })
    assert.equal(other.status, 401, 'B is not signed in on phone A')
    const dup = await db.rpc('cm_confirm_opening_by_staff', { p_staff: A, p_rows: [...ids, ids[0]].map((id) => ({ product_id: id, display: 1, back: 1 })) })
    assert.match(dup.error?.message ?? '', /CM:DUPLICATE_SKU/)
  })
  await step('confirm refused while SKUs are empty; wrong PIN is 400; nothing changes', async () => {
    const wrong = await dA.call('POST', '/api/cm/opening', { staff_id: A, pin: '0000' })
    assert.equal(wrong.status, 400)
    assert.match(wrong.data.error, /Wrong PIN/)
    const inc = await dA.call('POST', '/api/cm/opening', { staff_id: A, pin: PIN_A })
    assert.equal(inc.status, 400, inc.raw)
    assert.match(inc.data.error, /still need both boxes/)
    assert.equal(psql(`select baseline_at is null from public.cm_settings where id = 1`), 't')
    const direct = await db.rpc('cm_confirm_opening_by_staff', { p_staff: A, p_rows: half.map(val) })
    assert.match(direct.error?.message ?? '', /CM:COUNT_INCOMPLETE/)
    assert.equal(psql(`select count(*) from public.cm_adjustments where kind = 'opening'`), '0')
  })

  // ── Test PT: practice only ──────────────────────────────────────────────
  await step('test PT: not gated, practice on the sandbox, never sets baseline_at', async () => {
    const s = await dT.call('GET', '/api/cm/state')
    assert.equal(s.data.opening.needed, false)
    assert.equal(s.data.opening.practice_done, false)
    const g = await dT.call('GET', '/api/cm/opening')
    assert.equal(g.data.mode, 'test')
    assert.equal(g.data.counted_skus, 0, 'a test PT never sees the real draft')
    const tl = (await db.from('cm_test_stock_zones').select('product_id').eq('active', true)).data!.map((z) => z.product_id as string)
    const put = await dT.call('PUT', '/api/cm/opening', { staff_id: T, lines: tl.map((id) => ({ product_id: id, display: 1, back: 2 })) })
    assert.equal(put.status, 200, put.raw)
    assert.equal(psql(`select count(*) from public.cm_opening_draft_lines where counted_by_staff = '${T}'`), '0', 'no test line in the real draft')
    const ok = await dT.call('POST', '/api/cm/opening', { staff_id: T, pin: PIN_T })
    assert.equal(ok.status, 200, ok.raw)
    assert.equal(ok.data.test, true)
    assert.equal(psql(`select (baseline_at is null)::text || ',' || (test_baseline_at is not null)::text from public.cm_settings where id = 1`), 'true,true')
    assert.equal(psql(`select count(*) from public.cm_test_stock_zones where active and (display_qty <> 1 or back_qty <> 2)`), '0')
    const again = await dT.call('POST', '/api/cm/opening', { staff_id: T, pin: PIN_T })
    assert.equal(again.status, 409)
    assert.match(again.data.error, /Already done by Test PT Opening Tina/)
    const viaReal = await db.rpc('cm_confirm_opening_by_staff', { p_staff: T, p_rows: ids.map((id) => ({ product_id: id, display: 1, back: 1 })) })
    assert.match(viaReal.error?.message ?? '', /CM:MODE_MISMATCH/, 'a test PT cannot confirm the real count')
    // Reset test data clears the practice.
    psql(`select public.cm_test_reset()`)
    assert.equal(psql(`select count(*) from public.cm_test_opening_draft_lines`), '0')
    assert.equal(psql(`select (test_baseline_at is null)::text from public.cm_settings where id = 1`), 'true')
    assert.equal(psql(`select (baseline_at is null)::text from public.cm_settings where id = 1`), 'true')
    assert.ok(Number(psql(`select count(*) from public.cm_opening_draft_lines`)) > 0, 'reset leaves the real draft alone')
  })
  await step('inactive PT refused', async () => {
    const X = await mk('Test PT Opening Xena', false, '7254')
    await db.from('cm_staff').update({ active: false }).eq('id', X)
    const r = await db.rpc('cm_opening_save_draft', { p_staff: X, p_lines: [] })
    assert.match(r.error?.message ?? '', /CM:STAFF_INACTIVE/)
    const c = await db.rpc('cm_confirm_opening_by_staff', { p_staff: X, p_rows: [] })
    assert.match(c.error?.message ?? '', /CM:STAFF_INACTIVE/)
  })

  // ── Complete and confirm (PT B) ─────────────────────────────────────────
  const final = new Map<string, { display: number; back: number }>()
  await step('B fills the rest; progress reaches all', async () => {
    const lines = rest.map((id, i) => val(id, i + 50))
    const r = await dB.call('PUT', '/api/cm/opening', { staff_id: B, lines })
    assert.equal(r.status, 200, r.raw)
    const g = await dB.call('GET', '/api/cm/opening')
    assert.equal(g.data.counted_skus, ids.length)
    for (const l of g.data.lines) final.set(l.product_id, { display: l.typed_display, back: l.typed_back })
  })
  const before = new Map(list.map((z) => [z.product_id as string, { d: z.display_qty as number, b: z.back_qty as number }]))
  const lsBefore = new Map((await db.from('location_stock').select('product_id, quantity').eq('location_id', CM)).data!.map((r) => [r.product_id as string, Number(r.quantity)]))
  await step('B confirms with PIN: baseline set once, by B', async () => {
    const r = await dB.call('POST', '/api/cm/opening', { staff_id: B, pin: PIN_B })
    assert.equal(r.status, 200, r.raw)
    assert.equal(r.data.skus, ids.length)
    assert.equal(r.data.by_name, 'Test PT Opening Bella')
    assert.equal(psql(`select (baseline_at is not null)::text || ',' || baseline_by_staff || ',' || coalesce(baseline_by_user::text, 'null') from public.cm_settings where id = 1`), `true,${B},null`)
  })
  await step('zones, CM location_stock, opening adjustments and transfers are right', async () => {
    const zones = (await db.from('cm_stock_zones').select('product_id, display_qty, back_qty').in('product_id', ids)).data!
    for (const z of zones) {
      const f = final.get(z.product_id)!
      assert.equal(z.display_qty, f.display, `display ${z.product_id}`)
      assert.equal(z.back_qty, f.back, `back ${z.product_id}`)
    }
    const ls = new Map((await db.from('location_stock').select('product_id, quantity').eq('location_id', CM).in('product_id', ids)).data!.map((r) => [r.product_id as string, Number(r.quantity)]))
    let expectTransfers = 0, expectAdj = 0
    for (const id of ids) {
      const f = final.get(id)!
      assert.equal(ls.get(id), f.display + f.back, `CM total ${id}`)
      const b = before.get(id)!
      const dd = f.display - b.d, db_ = f.back - b.b
      const adj = psql(`select coalesce(string_agg(zone || ':' || delta || ':' || coalesce(staff_id::text,'-') || ':' || coalesce(actor_id::text,'-'), ',' order by zone), '') from public.cm_adjustments where kind = 'opening' and product_id = '${id}'`)
      const parts = adj ? adj.split(',') : []
      const expected = [db_ !== 0 ? `back:${db_}:${B}:-` : null, dd !== 0 ? `display:${dd}:${B}:-` : null].filter(Boolean)
      assert.deepEqual(parts, expected, `adjustments ${id}`)
      expectAdj += expected.length
      const oldTotal = lsBefore.get(id) ?? 0
      const newTotal = f.display + f.back
      if (newTotal !== oldTotal) {
        expectTransfers++
        const t = psql(`select quantity || ':' || coalesce(from_location_id::text,'-') || ':' || coalesce(to_location_id::text,'-') || ':' || reason from public.stock_transfers where product_id = '${id}' and reason = 'CM opening count adjustment (till)' order by created_at desc limit 1`)
        const dir = newTotal > oldTotal ? `-:${CM}` : `${CM}:-`
        assert.equal(t, `${Math.abs(newTotal - oldTotal)}:${dir}:CM opening count adjustment (till)`, `transfer ${id}`)
      }
    }
    assert.equal(Number(psql(`select count(*) from public.cm_adjustments where kind = 'opening'`)), expectAdj)
    assert.equal(Number(psql(`select count(*) from public.stock_transfers`)) - transfersBefore, expectTransfers)
    assert.equal(psql(`select count(*) from public.stock_transfers where created_at > now() - interval '10 minutes' and reason like 'CM opening%' and coalesce(from_location_id, to_location_id) <> '${CM}'`), '0', 'only the CM location moves')
  })
  await step('Office and other locations untouched', async () => {
    assert.equal(psql(`select coalesce(sum(quantity),0) || ':' || count(*) from public.location_stock where location_id <> '${CM}'`), otherLs)
  })
  await step('draft lines kept as the confirmed record, with the previous XCMS figures', async () => {
    assert.equal(psql(`select count(*) from public.cm_opening_draft_lines where confirmed_at is null`), '0')
    assert.equal(Number(psql(`select count(*) from public.cm_opening_draft_lines where confirmed_at is not null`)), ids.length)
    for (const id of ids.slice(0, 3)) {
      const b = before.get(id)!
      assert.equal(psql(`select prev_display || ':' || prev_back || ':' || prev_total from public.cm_opening_draft_lines where product_id = '${id}'`),
        `${b.d}:${b.b}:${lsBefore.get(id) ?? 0}`)
    }
    // The counter stays the PT who typed the line, not the PT who confirmed.
    assert.equal(psql(`select counted_by_staff from public.cm_opening_draft_lines where product_id = '${half[1]}'`), A)
  })
  await step('second confirm refused: "Already done by Bella"; saving refused; state live', async () => {
    const r = await dA.call('POST', '/api/cm/opening', { staff_id: A, pin: PIN_A })
    assert.equal(r.status, 409)
    assert.match(r.data.error, /^Already done by Test PT Opening Bella at /)
    const p = await dA.call('PUT', '/api/cm/opening', { staff_id: A, lines: [val(ids[0], 0)] })
    assert.equal(p.status, 409)
    const direct = await db.rpc('cm_confirm_opening_by_staff', { p_staff: A, p_rows: ids.map((id) => ({ product_id: id, ...final.get(id)! })) })
    assert.match(direct.error?.message ?? '', /CM:BASELINE_DONE/)
    const admin = await db.rpc('cm_confirm_opening', { p_actor: randomUUID(), p_rows: ids.map((id) => ({ product_id: id, ...final.get(id)! })) })
    assert.match(admin.error?.message ?? '', /CM:BASELINE_DONE/)
    const s = await dA.call('GET', '/api/cm/state')
    assert.equal(s.data.live, true)
    assert.equal(s.data.opening.needed, false)
    const g = await dA.call('GET', '/api/cm/opening')
    assert.equal(g.data.confirmed.by_name, 'Test PT Opening Bella')
    assert.doesNotMatch(g.raw, /xcms_qty|prev_|quantity/i, 'still blind after the confirm')
  })
  await step('after go-live the normal Open shift works', async () => {
    const o = await dA.call('POST', '/api/cm/shift/open', { client_id: randomUUID(), staff_id: A, opening_float: 200 })
    assert.equal(o.status, 200, o.raw)
  })

  // ── Put the local database back ─────────────────────────────────────────
  psql(`select set_config('xcms.cm_internal', 'on', true);
        delete from public.cm_shift_staff where shift_id in (select id from public.cm_shifts where staff_id in (select id from public.cm_staff where name like 'Test PT Opening %'));
        delete from public.cm_shifts where staff_id in (select id from public.cm_staff where name like 'Test PT Opening %');
        update public.cm_settings set baseline_at = null, baseline_by_staff = null, baseline_by_user = null, test_baseline_at = null, test_baseline_by_staff = null where id = 1;
        delete from public.cm_opening_draft_lines where true; delete from public.cm_test_opening_draft_lines where true;
        delete from public.cm_adjustments where kind = 'opening';
        delete from public.stock_transfers where reason like 'CM opening count adjustment%';
        update public.cm_stock_zones z set display_qty = s.display_qty, back_qty = s.back_qty, active = s.active from public._t_opening_zones s where s.product_id = z.product_id;
        update public.location_stock l set quantity = s.quantity from public._t_opening_ls s where s.location_id = l.location_id and s.product_id = l.product_id;
        delete from public.cm_staff_pins where staff_id in (select id from public.cm_staff where name like 'Test PT Opening %');
        delete from public.cm_staff where name like 'Test PT Opening %';
        drop table public._t_opening_zones; drop table public._t_opening_ls;`)
  console.log(`\nALL ${passed} PASSED (local test stack only)`)
}

main().catch((e) => { console.error(e); process.exit(1) })
