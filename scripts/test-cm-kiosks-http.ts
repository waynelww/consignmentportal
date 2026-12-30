// Kiosk isolation through the real till routes (/api/cm/*), against the LOCAL test stack only.
// Two phones: one on /cm (no kiosk header, like every CM phone today) and one on /sunway
// (x-cm-kiosk: sunway). Invented PTs only ("Test PT Kiosk …"). Refuses to run unless local.
//
// Run (next start on the local database, kiosk migration applied locally):
//   BASE_URL=http://localhost:3100 scripts/mobile/with-local-env.sh npx tsx scripts/test-cm-kiosks-http.ts
//
// Covers: one PIN at both kiosks with separate sessions; each kiosk's state shows its own shift;
// a PT cannot open shifts at both kiosks (BM/EN message naming the other kiosk); a Sunway sale,
// void and refill change only Sunway; a CM shift id is refused on a Sunway sale (and the other way
// round); a sale sent with no kiosk (an old offline item) lands at Central Market.
// It puts the kiosks, zones and location_stock back at the end.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { createClient } from '@supabase/supabase-js'

const URL_ = process.env.NEXT_PUBLIC_SUPABASE_URL ?? ''
if (!/^http:\/\/(127\.0\.0\.1|localhost):/.test(URL_)) { console.error('Refusing: not the local test stack.'); process.exit(1) }
const BASE = (process.env.BASE_URL ?? 'http://localhost:3100').replace(/\/$/, '')
if (!/^http:\/\/(127\.0\.0\.1|localhost):/.test(BASE)) { console.error('Refusing: BASE_URL is not local.'); process.exit(1) }
const db = createClient(URL_, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } })

let passed = 0
async function step(name: string, fn: () => Promise<void>) {
  try { await fn(); passed++; console.log(`PASS ${name}`) } catch (e) { console.error(`FAIL ${name}`); throw e }
}
function psql(q: string): string {
  return execFileSync('psql', ['-h', '127.0.0.1', '-p', '54322', '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-Atqc', q],
    { env: { ...process.env, PGPASSWORD: 'postgres' }, stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim()
}

class Device {
  cookie = ''
  constructor(readonly kiosk: 'cm' | 'sunway' | null) {}
  async call(method: string, path: string, body?: unknown, kioskOverride?: string | null) {
    const k = kioskOverride === undefined ? this.kiosk : kioskOverride
    const res = await fetch(`${BASE}${path}`, {
      method,
      headers: { 'content-type': 'application/json', ...(k ? { 'x-cm-kiosk': k } : {}), ...(this.cookie ? { cookie: this.cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    for (const c of res.headers.getSetCookie?.() ?? []) { const kv = c.split(';')[0]; if (kv.startsWith('xcms_cm')) this.cookie = kv }
    const raw = await res.text()
    let data: any = null
    try { data = JSON.parse(raw) } catch { data = raw }
    return { status: res.status, data, raw }
  }
}

const PIN_A = '3817', PIN_B = '4928'
const snap = (kiosk: string) => psql(`select md5(coalesce(string_agg(product_id || ':' || display_qty || ':' || back_qty || ':' || active, ',' order by product_id), '')) from public.cm_stock_zones where kiosk_id = '${kiosk}'`)
const lsSnap = (loc: string) => psql(`select coalesce(sum(quantity),0) || ':' || count(*) from public.location_stock where location_id = '${loc}'`)
const rows = (kiosk: string) => psql(`select (select count(*) from public.cm_sales where kiosk_id = '${kiosk}') || ':' || (select count(*) from public.cm_refills where kiosk_id = '${kiosk}') || ':' || (select count(*) from public.cm_shifts where kiosk_id = '${kiosk}')`)

async function main() {
  const { setCmPin } = await import('../lib/cm/session')
  const ks = (await db.from('cm_kiosks').select('id, code, location_id')).data as { id: string; code: string; location_id: string }[]
  const CM = ks.find((k) => k.code === 'cm')!, SW = ks.find((k) => k.code === 'sunway')!

  // ── Save and set up (local only) ────────────────────────────────────────
  psql(`create table if not exists public._t_kh_kiosks as select * from public.cm_kiosks;
        create table if not exists public._t_kh_zones as select * from public.cm_stock_zones;
        create table if not exists public._t_kh_ls as select * from public.location_stock;`)
  const PTS = `(select id from public.cm_staff where name like 'Test PT Kiosk %')`
  const SH = `(select id from public.cm_shifts where staff_id in ${PTS})`
  const cleanPts = `select set_config('xcms.cm_internal', 'on', true);
        delete from public.cm_flags where sale_id in (select id from public.cm_sales where shift_id in ${SH});
        delete from public.cm_sale_audit where shift_id in ${SH};
        delete from public.cm_sale_items where sale_id in (select id from public.cm_sales where shift_id in ${SH});
        delete from public.cm_sales where shift_id in ${SH};
        delete from public.cm_refills where shift_id in ${SH};
        delete from public.cm_adjustments where shift_id in ${SH} or staff_id in ${PTS};
        delete from public.cm_start_checks where shift_id in ${SH};
        delete from public.cm_opening_draft_lines where counted_by_staff in ${PTS};
        update public.cm_kiosks set baseline_at = null, baseline_by_staff = null where baseline_by_staff in ${PTS};
        delete from public.cm_shift_counts where shift_id in ${SH};
        delete from public.cm_shift_staff where shift_id in ${SH};
        delete from public.cm_shifts where staff_id in ${PTS};
        delete from public.cm_staff_pins where staff_id in ${PTS};
        delete from public.cm_staff where name like 'Test PT Kiosk %';`
  psql(cleanPts)
  const mk = async (name: string, pin: string) => {
    const { data, error } = await db.from('cm_staff').insert({ name, is_test: false, active: true }).select('id').single()
    if (error) throw error
    await setCmPin(db, data.id, pin)
    return data.id as string
  }
  const A = await mk('Test PT Kiosk Aina', PIN_A)
  const B = await mk('Test PT Kiosk Bella', PIN_B)

  // Both kiosks live with stock: each takes its go-live count through the real function.
  for (const k of [CM, SW]) {
    psql(`update public.cm_kiosks set baseline_at = null, baseline_by_staff = null, baseline_by_user = null where id = '${k.id}'`)
    const list = (await db.from('cm_stock_zones').select('product_id').eq('kiosk_id', k.id).eq('active', true)).data!
    const r = await db.rpc('cm_confirm_opening_by_staff', { p_kiosk: k.id, p_staff: B, p_rows: list.map((z) => ({ product_id: z.product_id, display: 6, back: 4 })) })
    assert.equal(r.error, null, r.error?.message)
  }

  const cmPhone = new Device(null) // a CM phone as it is today: no kiosk header
  const swPhone = new Device('sunway')
  let cmShift = '', swShift = ''

  await step('one PIN signs in at both kiosks; separate session cookies', async () => {
    assert.equal((await cmPhone.call('POST', '/api/cm/login', { staff_id: A, pin: PIN_A })).status, 200)
    assert.equal((await swPhone.call('POST', '/api/cm/login', { staff_id: A, pin: PIN_A })).status, 200)
    assert.equal((await swPhone.call('POST', '/api/cm/login', { staff_id: B, pin: PIN_B })).status, 200)
    assert.match(cmPhone.cookie, /^xcms_cm=/)
    assert.match(swPhone.cookie, /^xcms_cm_sunway=/)
    const wrongJar = await swPhone.call('GET', '/api/cm/catalog', undefined, null) // Sunway cookie sent to CM
    assert.equal(wrongJar.status, 401, 'a Sunway session is not a CM session')
  })

  await step('shifts: A opens at CM, B opens at Sunway; each state shows its own kiosk and shift', async () => {
    const a = await cmPhone.call('POST', '/api/cm/shift/open', { client_id: randomUUID(), staff_id: A, opening_float: 200 })
    assert.equal(a.status, 200, a.raw)
    const b = await swPhone.call('POST', '/api/cm/shift/open', { client_id: randomUUID(), staff_id: B, opening_float: 200 })
    assert.equal(b.status, 200, b.raw)
    cmShift = psql(`select id from public.cm_shifts where staff_id = '${A}' and status = 'open'`)
    swShift = psql(`select id from public.cm_shifts where staff_id = '${B}' and status = 'open'`)
    assert.equal(psql(`select kiosk_id from public.cm_shifts where id = '${cmShift}'`), CM.id)
    assert.equal(psql(`select kiosk_id from public.cm_shifts where id = '${swShift}'`), SW.id)
    const sc = await cmPhone.call('GET', '/api/cm/state')
    const ss = await swPhone.call('GET', '/api/cm/state')
    assert.equal(sc.data.kiosk.code, 'cm'); assert.equal(ss.data.kiosk.code, 'sunway')
    assert.equal(sc.data.open_shift?.id, cmShift); assert.equal(ss.data.open_shift?.id, swShift)
  })

  await step('one PT, one kiosk: A (open at CM) cannot open a Sunway shift; clear BM/EN message', async () => {
    const r = await swPhone.call('POST', '/api/cm/shift/open', { client_id: randomUUID(), staff_id: A, opening_float: 200 })
    assert.equal(r.status, 409, r.raw)
    assert.match(r.data.error, /still on a shift at Central Market/)
    assert.match(r.data.error, /masih dalam syif di Central Market/)
    // The Sunway till tells A before they try: open_elsewhere names Central Market.
    const st = await swPhone.call('GET', '/api/cm/state')
    assert.deepEqual(st.data.open_elsewhere, [{ staff_id: A, kiosk_name: 'Central Market' }])
    assert.deepEqual((await cmPhone.call('GET', '/api/cm/state')).data.open_elsewhere, [])
  })

  const cat = async (d: Device) => (await d.call('GET', '/api/cm/catalog')).data
  await step('a Sunway sale, void and refill change Sunway only; CM zones, stock and rows identical', async () => {
    const cmZ = snap(CM.id), cmLs = lsSnap(CM.location_id), cmRows = rows(CM.id), swLs0 = lsSnap(SW.location_id)
    const c = await cat(swPhone)
    const tile = c.tiles.find((t: any) => t.in_stock && t.is_pair)
    assert.ok(tile, 'Sunway has a pair in stock')
    const s = await swPhone.call('POST', '/api/cm/sales', { client_id: randomUUID(), shift_id: swShift, staff_id: B, payment: 'card', lines: [{ key: tile.id, qty: 2 }] })
    assert.equal(s.status, 200, s.raw)
    const sale = psql(`select id || ':' || kiosk_id from public.cm_sales where staff_id = '${B}' order by created_at desc limit 1`).split(':')
    assert.equal(sale[1], SW.id)
    assert.notEqual(lsSnap(SW.location_id), swLs0, 'Sunway stock moved')
    const v = await swPhone.call('POST', `/api/cm/sales/${sale[0]}/void`, { client_id: randomUUID(), shift_id: swShift, staff_id: B, reason: 'test void' })
    assert.equal(v.status, 200, v.raw)
    const z = c.zones[0]
    const rf = await swPhone.call('POST', '/api/cm/refills', { client_id: randomUUID(), shift_id: swShift, staff_id: B, items: [{ product_id: z.product_id, qty: 1 }] })
    assert.equal(rf.status, 200, rf.raw)
    assert.equal(psql(`select kiosk_id from public.cm_refills where staff_id = '${B}' order by created_at desc limit 1`), SW.id)
    assert.equal(snap(CM.id), cmZ); assert.equal(lsSnap(CM.location_id), cmLs); assert.equal(rows(CM.id), cmRows)
  })

  await step('a CM shift id is refused on a Sunway sale, and a Sunway shift id on a CM sale', async () => {
    const swTile = (await cat(swPhone)).tiles.find((t: any) => t.in_stock && t.is_pair)
    const cmTile = (await cat(cmPhone)).tiles.find((t: any) => t.in_stock && t.is_pair)
    const before = rows(CM.id) + '|' + rows(SW.id)
    // B is signed in on the Sunway phone; sends a CM shift id there.
    const x = await swPhone.call('POST', '/api/cm/sales', { client_id: randomUUID(), shift_id: cmShift, staff_id: B, payment: 'card', lines: [{ key: swTile.id, qty: 1 }] })
    assert.equal(x.status, 409, x.raw)
    assert.match(x.data.error, /another kiosk, not Sunway Pyramid/)
    const y = await cmPhone.call('POST', '/api/cm/sales', { client_id: randomUUID(), shift_id: swShift, staff_id: A, payment: 'card', lines: [{ key: cmTile.id, qty: 1 }] })
    assert.equal(y.status, 409, y.raw)
    assert.match(y.data.error, /another kiosk, not Central Market/)
    assert.equal(rows(CM.id) + '|' + rows(SW.id), before, 'nothing recorded')
  })

  await step('an old offline item (no kiosk) lands at Central Market; Sunway unchanged', async () => {
    const swZ = snap(SW.id), swLs = lsSnap(SW.location_id), swRows = rows(SW.id)
    const tile = (await cat(cmPhone)).tiles.find((t: any) => t.in_stock && t.is_pair)
    const cid = randomUUID()
    const r = await cmPhone.call('POST', '/api/cm/sales', { client_id: cid, shift_id: cmShift, staff_id: A, payment: 'card', lines: [{ key: tile.id, qty: 1 }], offline: true }, null)
    assert.equal(r.status, 200, r.raw)
    assert.equal(psql(`select kiosk_id from public.cm_sales where client_id = '${cid}'`), CM.id)
    assert.equal(snap(SW.id), swZ); assert.equal(lsSnap(SW.location_id), swLs); assert.equal(rows(SW.id), swRows)
  })

  await step('unknown kiosk refused (never silently Central Market)', async () => {
    const r = await cmPhone.call('GET', '/api/cm/state', undefined, 'nowhere')
    assert.ok(r.status === 400 || r.status === 404, r.raw)
  })

  // ── Put the local database back ─────────────────────────────────────────
  psql(`${cleanPts}
        delete from public.cm_adjustments where kind = 'opening'; delete from public.cm_opening_draft_lines where true;
        delete from public.stock_transfers where created_at > now() - interval '1 hour' and (reason like 'CM%' or reason like 'Kiosk%' or reason like 'Sunway%');
        update public.cm_kiosks k set baseline_at = s.baseline_at, baseline_by_staff = s.baseline_by_staff, baseline_by_user = s.baseline_by_user from public._t_kh_kiosks s where s.id = k.id;
        update public.cm_stock_zones z set display_qty = s.display_qty, back_qty = s.back_qty, active = s.active from public._t_kh_zones s where s.kiosk_id = z.kiosk_id and s.product_id = z.product_id;
        update public.location_stock l set quantity = s.quantity from public._t_kh_ls s where s.location_id = l.location_id and s.product_id = l.product_id;
        delete from public.location_stock l where not exists (select 1 from public._t_kh_ls s where s.location_id = l.location_id and s.product_id = l.product_id);
        drop table public._t_kh_kiosks; drop table public._t_kh_zones; drop table public._t_kh_ls;`)
  console.log(`\nALL ${passed} PASSED (local test stack only)`)
}

main().catch((e) => { console.error(e); process.exit(1) })
