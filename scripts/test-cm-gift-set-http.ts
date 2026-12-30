// Gift sets (Sunway) through the real till routes (/api/cm/*) and SQL, against the LOCAL test stack
// only. Invented PTs only ("Test PT Gift …"). Refuses to run unless local.
//
// Run (next start on the local database, gift set migration applied locally):
//   BASE_URL=http://localhost:3100 scripts/mobile/with-local-env.sh npx tsx scripts/test-cm-gift-set-http.ts
//
// Covers: the catalogue offers gift sets at Sunway only; a Sunway sale with 3 sets + a loose pair
// takes the set pairs off Sunway DISPLAY with the normal ledger line, stores each set (pair, patch,
// set no., set price, 3-for saving) and ignores any price from the phone; void puts the pairs back;
// a gift set at Central Market is refused (route 403 CM:GIFT_SET_OFF, BM/EN; SQL too) with nothing
// recorded; SQL refuses a tampered set (CM:GIFT_SET_INVALID); an offline-queued gift sale syncs (and
// a resend is not recorded twice); the shift's cash expected, the closing result's gift set count
// and the PT pay till hours include the sets. It puts the kiosks, zones and stock back at the end.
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
function psqlErr(q: string): string {
  try { psql(q); return '' } catch (e) { return String((e as { stderr?: Buffer }).stderr ?? e) }
}

class Device {
  cookie = ''
  constructor(readonly kiosk: 'cm' | 'sunway' | null) {}
  async call(method: string, path: string, body?: unknown) {
    const res = await fetch(`${BASE}${path}`, {
      method,
      headers: { 'content-type': 'application/json', ...(this.kiosk ? { 'x-cm-kiosk': this.kiosk } : {}), ...(this.cookie ? { cookie: this.cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    for (const c of res.headers.getSetCookie?.() ?? []) { const kv = c.split(';')[0]; if (kv.startsWith('xcms_cm')) this.cookie = kv }
    const raw = await res.text()
    let data: any = null
    try { data = JSON.parse(raw) } catch { data = raw }
    return { status: res.status, data, raw }
  }
}

// Cash by denomination for an exact amount (greedy, in sen).
function breakdownFor(rm: number): Record<string, number> {
  let sen = Math.round(rm * 100)
  const out: Record<string, number> = {}
  for (const [k, v] of [['100', 10000], ['50', 5000], ['20', 2000], ['10', 1000], ['5', 500], ['1', 100], ['0.5', 50], ['0.2', 20], ['0.1', 10], ['0.05', 5]] as const) {
    out[k] = Math.floor(sen / v); sen -= out[k] * v
  }
  assert.equal(sen, 0, 'amount must be in 5 sen')
  return out
}

const PIN_A = '5162', PIN_B = '6273'
const CARD = 'XCARD-GFTSTAB2'
const dropCard = `delete from public.crm_vouchers where code = '${CARD}'; delete from public.crm_members where first_name = 'Test Member Gift';`
const zone = (kiosk: string, pid: string) => psql(`select display_qty || ':' || back_qty from public.cm_stock_zones where kiosk_id = '${kiosk}' and product_id = '${pid}'`)
const ls = (loc: string, pid: string) => Number(psql(`select coalesce(sum(quantity),0) from public.location_stock where location_id = '${loc}' and product_id = '${pid}'`))
const ledgerOut = (loc: string, pid: string) => Number(psql(`select coalesce(sum(quantity), 0) from public.stock_transfers where from_location_id = '${loc}' and product_id = '${pid}' and reason = 'Sunway Pyramid sale (display)'`))
const rows = (kiosk: string) => psql(`select (select count(*) from public.cm_sales where kiosk_id = '${kiosk}') || ':' || (select count(*) from public.cm_sale_items i join public.cm_sales s on s.id = i.sale_id where s.kiosk_id = '${kiosk}')`)

async function main() {
  const { setCmPin } = await import('../lib/cm/session')
  const { loadTillHourly } = await import('../lib/cm/pt-pay-db')
  const { weekStartOf } = await import('../lib/cm/pt-pay')
  const { cmBusinessDay } = await import('../lib/cm/day')
  const ks = (await db.from('cm_kiosks').select('id, code, location_id, name, gift_set_enabled, gift_set_price, gift_set_bundle_price')).data as
    { id: string; code: string; location_id: string; name: string; gift_set_enabled: boolean; gift_set_price: number; gift_set_bundle_price: number }[]
  const CM = ks.find((k) => k.code === 'cm')!, SW = ks.find((k) => k.code === 'sunway')!
  assert.equal(CM.gift_set_enabled, false, 'migration: CM off'); assert.equal(SW.gift_set_enabled, true, 'migration: Sunway on')
  assert.equal(Number(SW.gift_set_price), 29); assert.equal(Number(SW.gift_set_bundle_price), 69)

  // ── Save and set up (local only) ────────────────────────────────────────
  psql(`create table if not exists public._t_gs_kiosks as select * from public.cm_kiosks;
        create table if not exists public._t_gs_zones as select * from public.cm_stock_zones;
        create table if not exists public._t_gs_ls as select * from public.location_stock;`)
  const PTS = `(select id from public.cm_staff where name like 'Test PT Gift %')`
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
        delete from public.cm_staff where name like 'Test PT Gift %';`
  psql(dropCard + cleanPts)
  // No other open shift may sit at either kiosk (one open shift per kiosk).
  assert.equal(psql(`select count(*) from public.cm_shifts where status = 'open' and is_test = false`), '0', 'close other local open shifts first')
  const mk = async (name: string, pin: string) => {
    const { data, error } = await db.from('cm_staff').insert({ name, is_test: false, active: true }).select('id').single()
    if (error) throw error
    await setCmPin(db, data.id, pin)
    return data.id as string
  }
  const A = await mk('Test PT Gift Aina', PIN_A)
  const B = await mk('Test PT Gift Bella', PIN_B)
  for (const k of [CM, SW]) {
    psql(`update public.cm_kiosks set baseline_at = null, baseline_by_staff = null, baseline_by_user = null where id = '${k.id}'`)
    const list = (await db.from('cm_stock_zones').select('product_id').eq('kiosk_id', k.id).eq('active', true)).data!
    const r = await db.rpc('cm_confirm_opening_by_staff', { p_kiosk: k.id, p_staff: B, p_rows: list.map((z) => ({ product_id: z.product_id, display: 6, back: 4 })) })
    assert.equal(r.error, null, r.error?.message)
  }
  // An invented Xocks Card member and card (10%, min spend RM30), local only.
  psql(`${dropCard}
        insert into public.crm_members (first_name, privacy_notice_version, privacy_consented_at) values ('Test Member Gift', 'test', now());
        insert into public.crm_vouchers (member_id, code, percent, min_spend, valid_from, valid_until, shopify_status)
          select id, '${CARD}', 10, 30, now() - interval '1 day', now() + interval '30 days', 'active' from public.crm_members where first_name = 'Test Member Gift';`)
  // The PATCHES product (live has it; a fresh local database may not). Removed at the end if added here.
  psql(`insert into public.products (sku, name, category, color, selling_price, cost_price, is_active)
        select 'PATCHES', 'Test PATCHES (local)', 'ankle', '-', 4, 1, true
        where not exists (select 1 from public.products where sku ilike 'PATCHES' and is_active)`)

  const cmPhone = new Device(null)
  const swPhone = new Device('sunway')
  assert.equal((await cmPhone.call('POST', '/api/cm/login', { staff_id: A, pin: PIN_A })).status, 200)
  assert.equal((await swPhone.call('POST', '/api/cm/login', { staff_id: B, pin: PIN_B })).status, 200)
  assert.equal((await cmPhone.call('POST', '/api/cm/shift/open', { client_id: randomUUID(), staff_id: A, opening_float: 200 })).status, 200)
  const swOpen = await swPhone.call('POST', '/api/cm/shift/open', { client_id: randomUUID(), staff_id: B, opening_float: 200 })
  assert.equal(swOpen.status, 200, swOpen.raw)
  const cmShift = psql(`select id from public.cm_shifts where staff_id = '${A}' and status = 'open'`)
  const swShift = psql(`select id from public.cm_shifts where staff_id = '${B}' and status = 'open'`)

  const swCat = (await swPhone.call('GET', '/api/cm/catalog')).data
  const cmCat = (await cmPhone.call('GET', '/api/cm/catalog')).data
  const pairs = swCat.tiles.filter((t: any) => t.in_stock && t.is_pair && !t.unlimited)
  const P1 = pairs[0], P2 = pairs[1]
  const cmPair = cmCat.tiles.find((t: any) => t.in_stock && t.is_pair && !t.unlimited)

  const PATCH = swCat.tiles.find((t: any) => t.sku === 'PATCHES' && t.unlimited)
  await step('catalogue: gift set config at Sunway (RM29, 3 for RM69, no patch list); none at Central Market', async () => {
    assert.deepEqual(swCat.gift_set, { enabled: true, price: 29, bundle_price: 69 })
    assert.ok(PATCH, 'the till has the PATCHES product')
    assert.equal(cmCat.gift_set, null)
    assert.ok(P1 && P2, 'two Sunway pairs in stock')
  })

  let giftSaleId = ''
  await step('Sunway: 3 sets + 1 loose pair, cash: server price, set pairs off DISPLAY + ledger, each set stored', async () => {
    const z1 = zone(SW.id, P1.product_id).split(':').map(Number), z2 = zone(SW.id, P2.product_id).split(':').map(Number)
    const l1 = ls(SW.location_id, P1.product_id), l2 = ls(SW.location_id, P2.product_id)
    const cmRows = rows(CM.id)
    const ledgerBefore = ledgerOut(SW.location_id, P1.product_id)
    const looseTotal = Number(P2.price)
    const expected = Math.round((looseTotal + 69) * 100) / 100
    const r = await swPhone.call('POST', '/api/cm/sales', {
      client_id: randomUUID(), shift_id: swShift, staff_id: B, payment: 'cash', cash_received: 500,
      lines: [{ key: P2.id, qty: 1 }],
      // A tampered phone: prices, totals and a patch design it sends are ignored.
      gift_sets: [{ pair_key: P1.id, price: 1 }, { pair_key: P1.id, patch: 'Hornbill', price: 1 }, { pair_key: P2.id, price: 1 }],
      total: 1, subtotal: 1,
    })
    assert.equal(r.status, 200, r.raw)
    assert.equal(r.data.total, expected); assert.equal(r.data.gift_sets, 3)
    assert.equal(r.data.gift_set_total, 69); assert.equal(r.data.gift_set_saving, 18)
    const s = psql(`select id || '|' || subtotal || '|' || discount_amount || '|' || total || '|' || gift_sets || '|' || gift_set_total || '|' || gift_set_saving || '|' || change from public.cm_sales where shift_id = '${swShift}' order by created_at desc limit 1`).split('|')
    giftSaleId = s[0]
    assert.equal(Number(s[1]), Math.round((looseTotal + 87) * 100) / 100, 'subtotal = loose + 3 x 29')
    assert.equal(Number(s[2]), 0); assert.equal(Number(s[3]), expected)
    assert.deepEqual(s.slice(4, 7).map(Number), [3, 69, 18])
    assert.equal(Number(s[7]), Math.round((500 - expected) * 100) / 100, 'change')
    const items = psql(`select string_agg(kind || ':' || sku || ':' || coalesce(gift_set_no::text, '-') || ':' || unit_price || ':' || is_pair || ':' || name, ',' order by kind, gift_set_no) from public.cm_sale_items where sale_id = '${giftSaleId}'`).split(',')
    assert.deepEqual(items.filter((i) => i.startsWith('gift_pair')), [
      `gift_pair:${P1.sku}:1:29.00:true:${P1.name}`, `gift_pair:${P1.sku}:2:29.00:true:${P1.name}`, `gift_pair:${P2.sku}:3:29.00:true:${P2.name}`])
    // Each set's patch is the till's PATCHES product, qty 1, RM0, "Patch (gift set)": no design.
    assert.deepEqual(items.filter((i) => i.startsWith('gift_patch')), [1, 2, 3].map((n) => `gift_patch:PATCHES:${n}:0.00:false:Patch (gift set)`))
    assert.equal(psql(`select count(*) from public.cm_sale_items where sale_id = '${giftSaleId}' and kind = 'gift_patch' and product_id = '${PATCH.product_id}' and qty = 1 and stock_qty = 0`), '3', 'gift_patch rows = PATCHES product, qty 1, no stock')
    assert.equal(items.filter((i) => i.startsWith('stock')).length, 1)
    // Stock: P1 −2 (two sets), P2 −2 (one set + one loose), off DISPLAY and the location.
    assert.deepEqual(zone(SW.id, P1.product_id).split(':').map(Number), [z1[0] - 2, z1[1]])
    assert.deepEqual(zone(SW.id, P2.product_id).split(':').map(Number), [z2[0] - 2, z2[1]])
    assert.equal(ls(SW.location_id, P1.product_id), l1 - 2); assert.equal(ls(SW.location_id, P2.product_id), l2 - 2)
    assert.equal(ledgerOut(SW.location_id, P1.product_id) - ledgerBefore, 2, 'ledger: 2 out, reason "Sunway Pyramid sale (display)"')
    assert.equal(rows(CM.id), cmRows, 'Central Market untouched')
  })

  await step('void puts the set pairs back on Sunway DISPLAY (like a normal void)', async () => {
    const z1 = zone(SW.id, P1.product_id).split(':').map(Number), l1 = ls(SW.location_id, P1.product_id)
    const v = await swPhone.call('POST', `/api/cm/sales/${giftSaleId}/void`, { client_id: randomUUID(), shift_id: swShift, staff_id: B, reason: 'test void' })
    assert.equal(v.status, 200, v.raw)
    assert.deepEqual(zone(SW.id, P1.product_id).split(':').map(Number), [z1[0] + 2, z1[1]])
    assert.equal(ls(SW.location_id, P1.product_id), l1 + 2)
  })

  await step('Central Market refuses a gift set: 403 CM:GIFT_SET_OFF (BM/EN), nothing recorded', async () => {
    const before = rows(CM.id) + '|' + zone(CM.id, cmPair.product_id)
    const r = await cmPhone.call('POST', '/api/cm/sales', {
      client_id: randomUUID(), shift_id: cmShift, staff_id: A, payment: 'card', lines: [], gift_sets: [{ pair_key: cmPair.id }],
    })
    assert.equal(r.status, 403, r.raw)
    assert.equal(r.data.code, 'CM:GIFT_SET_OFF')
    assert.match(r.data.error, /tak dijual/); assert.match(r.data.error, /not sold at this kiosk/)
    const card = await cmPhone.call('POST', '/api/cm/xocks-card/check', {
      staff_id: A, code: 'XC-TEST-0000', lines: [], gift_sets: [{ pair_key: cmPair.id }],
    })
    assert.equal(card.status, 403, card.raw); assert.match(card.data.error, /not sold at this kiosk/)
    assert.equal(rows(CM.id) + '|' + zone(CM.id, cmPair.product_id), before)
  })

  const rec = (kiosk: string, shift: string, staff: string, items: unknown[], money: { sub: number; total: number }) =>
    psqlErr(`select public.cm_record_sale('${kiosk}', '${randomUUID()}', '${shift}', '${staff}', 'card', ${money.sub}, null, 0, ${money.total}, null, null, '${JSON.stringify(items)}'::jsonb, false)`)
  const giftItems = (pid: string, price: number, patchPrice = 0, no = 1) => [
    { product_id: pid, sku: 'X', name: 'X', kind: 'gift_pair', qty: 1, stock_qty: 1, unit_price: price, is_pair: true, gift_set_no: no },
    { product_id: PATCH.product_id, sku: 'PATCHES', name: 'Patch (gift set)', kind: 'gift_patch', qty: 1, stock_qty: 0, unit_price: patchPrice, is_pair: false, gift_set_no: no },
  ]
  await step('SQL: gift set at a kiosk with it off = CM:GIFT_SET_OFF; tampered sets = CM:GIFT_SET_INVALID', async () => {
    const before = rows(CM.id) + '|' + rows(SW.id)
    assert.match(rec(CM.id, cmShift, A, giftItems(cmPair.product_id, 29), { sub: 29, total: 29 }), /CM:GIFT_SET_OFF/)
    assert.match(rec(SW.id, swShift, B, giftItems(P1.product_id, 1), { sub: 1, total: 1 }), /CM:GIFT_SET_INVALID/, 'cheap pair')
    assert.match(rec(SW.id, swShift, B, giftItems(P1.product_id, 29, 4), { sub: 33, total: 33 }), /CM:GIFT_SET_INVALID/, 'priced patch')
    assert.match(rec(SW.id, swShift, B, [...giftItems(P1.product_id, 29), ...giftItems(P1.product_id, 29), ...giftItems(P1.product_id, 29)], { sub: 87, total: 87 }), /CM:GIFT_SET_INVALID/, 'set numbers repeat')
    const three = [...giftItems(P1.product_id, 29, 0, 1), ...giftItems(P1.product_id, 29, 0, 2), ...giftItems(P1.product_id, 29, 0, 3)]
    assert.match(rec(SW.id, swShift, B, three, { sub: 87, total: 87 }), /CM:GIFT_SET_INVALID/, '3 sets without the 3-for price')
    assert.match(rec(SW.id, swShift, B, giftItems(P1.product_id, 29).slice(0, 1), { sub: 29, total: 29 }), /CM:GIFT_SET_INVALID/, 'pair without patch')
    assert.equal(rows(CM.id) + '|' + rows(SW.id), before, 'nothing recorded')
  })

  await step('offline: a queued gift sale syncs (offline flag, stock taken); the resend is not recorded twice', async () => {
    const z1 = zone(SW.id, P1.product_id).split(':').map(Number)
    const body = {
      client_id: randomUUID(), shift_id: swShift, staff_id: B, payment: 'qr', offline: true,
      // Queued by a till from before the patch became automatic: its `patch` field is ignored.
      lines: [], gift_sets: [{ pair_key: P1.id, patch: 'Hornbill' }],
    }
    const r1 = await swPhone.call('POST', '/api/cm/sales', body)
    assert.equal(r1.status, 200, r1.raw)
    const r2 = await swPhone.call('POST', '/api/cm/sales', body)
    assert.equal(r2.status, 200, r2.raw)
    assert.equal(psql(`select count(*) || ':' || bool_and(offline) || ':' || sum(gift_sets) || ':' || sum(total) from public.cm_sales where client_id = '${body.client_id}'`), '1:true:1:29.00')
    assert.equal(psql(`select string_agg(i.name, ',') from public.cm_sale_items i join public.cm_sales s on s.id = i.sale_id where s.client_id = '${body.client_id}' and i.kind = 'gift_patch'`), 'Patch (gift set)')
    assert.deepEqual(zone(SW.id, P1.product_id).split(':').map(Number), [z1[0] - 1, z1[1]])
  })

  await step('Xocks Card at Sunway: sets never count for the min spend and never get the %; loose items do', async () => {
    const price = Number(P2.price)
    // Loose RM < min spend RM30, sets push the cart far over: still refused (sets don't count).
    const low = await swPhone.call('POST', '/api/cm/xocks-card/check', { staff_id: B, code: CARD, lines: [{ key: P2.id, qty: 1 }], gift_sets: [{ pair_key: P1.id }, { pair_key: P1.id }, { pair_key: P1.id }] })
    assert.equal(low.status, 400, low.raw); assert.match(low.data.error, /at least RM30/)
    const qty = Math.ceil(30 / price)
    const loose = Math.round(qty * price * 100) / 100
    const disc = Math.round(loose * 10) / 100
    const sets3 = [{ pair_key: P1.id }, { pair_key: P2.id }, { pair_key: P1.id }]
    const chk = await swPhone.call('POST', '/api/cm/xocks-card/check', { staff_id: B, code: CARD, lines: [{ key: P2.id, qty }], gift_sets: sets3 })
    assert.equal(chk.status, 200, chk.raw)
    assert.equal(chk.data.discount_amount, disc)
    assert.equal(chk.data.total, Math.round((loose - disc + 69) * 100) / 100)
    const sale = await swPhone.call('POST', '/api/cm/sales', { client_id: randomUUID(), shift_id: swShift, staff_id: B, payment: 'card', voucher_code: CARD, lines: [{ key: P2.id, qty }], gift_sets: sets3 })
    assert.equal(sale.status, 200, sale.raw)
    assert.equal(sale.data.total, chk.data.total)
    const row = psql(`select s.discount_label || '|' || s.discount_amount || '|' || s.total || '|' || s.gift_sets || '|' || s.gift_set_saving || '|' || v.cm_discount || '|' || (v.redeemed_at is not null) from public.cm_sales s join public.crm_vouchers v on v.cm_sale_id = s.id where v.code = '${CARD}'`).split('|')
    assert.deepEqual([row[0], Number(row[1]), Number(row[2]), Number(row[3]), Number(row[4]), Number(row[5]), row[6]],
      ['Xocks Card 10%', disc, chk.data.total, 3, 18, disc, 'true'])
  })

  let cardCashSale = 0
  await step('a second cash gift sale (2 sets + loose) for the shift totals', async () => {
    const r = await swPhone.call('POST', '/api/cm/sales', {
      client_id: randomUUID(), shift_id: swShift, staff_id: B, payment: 'cash', cash_received: 100,
      lines: [{ key: P2.id, qty: 1 }], gift_sets: [{ pair_key: P2.id }, { pair_key: P1.id }],
    })
    assert.equal(r.status, 200, r.raw)
    cardCashSale = r.data.total
    assert.equal(cardCashSale, Math.round((Number(P2.price) + 58) * 100) / 100)
  })

  await step('end of day: cash expected includes gift sets; result says Gift sets: 6 (day); PT pay till hours include them', async () => {
    const cashSales = Number(psql(`select coalesce(sum(total), 0) from public.cm_sales where shift_id = '${swShift}' and payment_method = 'cash' and voided_at is null`))
    assert.equal(cashSales, cardCashSale, 'only the 2nd cash sale (the 1st was voided)')
    const zones = (await db.from('cm_stock_zones').select('product_id, display_qty, back_qty').eq('kiosk_id', SW.id).eq('active', true)).data!
    const cash = 200 + cashSales
    const end = await swPhone.call('POST', '/api/cm/shift/handover', {
      client_id: randomUUID(), shift_id: swShift, outgoing_staff_id: B,
      display: zones.map((z) => ({ product_id: z.product_id, counted: z.display_qty })),
      back: zones.map((z) => ({ product_id: z.product_id, counted: z.back_qty })),
      cash_counted: cash, cash_breakdown: breakdownFor(cash), card_terminal_total: 0,
    })
    assert.equal(end.status, 200, end.raw)
    assert.equal(end.data.cash_expected, cash, 'cash expected = float + cash sales incl. gift sets')
    assert.equal(end.data.gift_sets, 6, 'closing: the day\'s gift sets (1 offline QR + 3 card + 2 cash; the voided 3 not counted)')
    assert.equal(end.data.closed_day, true)
    // PT pay: Sunway's till hours for the week include the gift sale totals (not the void).
    const day = cmBusinessDay()
    const hourly = await loadTillHourly(db, weekStartOf(day), { id: SW.id, code: 'sunway', till_start: '2026-01-01' })
    const tillSen = hourly.reduce((s, h) => s + Math.round(h.s * 100), 0)
    const dbSen = Math.round(Number(psql(`select coalesce(sum(total), 0) from public.cm_sales where kiosk_id = '${SW.id}' and is_test = false and voided_at is null and business_day between '${weekStartOf(day)}' and '${day}'`)) * 100)
    assert.equal(tillSen, dbSen)
    assert.ok(dbSen >= Math.round((cardCashSale + 29) * 100))
  })

  await step('Central Market end of day: its result has no gift set count (text unchanged)', async () => {
    const zones = (await db.from('cm_stock_zones').select('product_id, display_qty, back_qty').eq('kiosk_id', CM.id).eq('active', true)).data!
    const end = await cmPhone.call('POST', '/api/cm/shift/handover', {
      client_id: randomUUID(), shift_id: cmShift, outgoing_staff_id: A,
      display: zones.map((z) => ({ product_id: z.product_id, counted: z.display_qty })),
      back: zones.map((z) => ({ product_id: z.product_id, counted: z.back_qty })),
      cash_counted: 200, cash_breakdown: breakdownFor(200), card_terminal_total: 0,
    })
    assert.equal(end.status, 200, end.raw)
    assert.equal(end.data.gift_sets, undefined)
  })

  // ── Put the local database back ─────────────────────────────────────────
  psql(`${dropCard}
        ${cleanPts}
        delete from public.cm_adjustments where kind = 'opening'; delete from public.cm_opening_draft_lines where true;
        delete from public.stock_transfers where created_at > now() - interval '1 hour' and (reason like 'CM%' or reason like 'Kiosk%' or reason like 'Sunway%' or reason like 'Central Market%');
        update public.cm_kiosks k set baseline_at = s.baseline_at, baseline_by_staff = s.baseline_by_staff, baseline_by_user = s.baseline_by_user from public._t_gs_kiosks s where s.id = k.id;
        update public.cm_stock_zones z set display_qty = s.display_qty, back_qty = s.back_qty, active = s.active from public._t_gs_zones s where s.kiosk_id = z.kiosk_id and s.product_id = z.product_id;
        update public.location_stock l set quantity = s.quantity from public._t_gs_ls s where s.location_id = l.location_id and s.product_id = l.product_id;
        delete from public.location_stock l where not exists (select 1 from public._t_gs_ls s where s.location_id = l.location_id and s.product_id = l.product_id);
        delete from public.products where name = 'Test PATCHES (local)';
        drop table public._t_gs_kiosks; drop table public._t_gs_zones; drop table public._t_gs_ls;`)
  console.log(`\nALL ${passed} PASSED (local test stack only)`)
}

main().catch((e) => { console.error(e); process.exit(1) })
