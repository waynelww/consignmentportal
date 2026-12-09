// Pins the Xocks Card (CRM) pure rules. Run: npx tsx scripts/test-crm.ts
import assert from 'node:assert/strict'
import { normalizeCardPhone } from '../lib/crm/phone'
import { generateCardCode, isCardCode, maskCardCode, formatMytDate } from '../lib/crm/codes'
import { checkVoucher, cardDiscountAmount, cardLabel, type CardVoucher } from '../lib/crm/voucher-rules'
import { parseCardSettings, CARD_SETTING_DEFAULTS } from '../lib/crm/config'
import type { DiscountLine } from '../lib/pos/discounts'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import {
  expiresAt, mytMonth, voucherStatus, classifyIdentity, redemptionOutcome, cmMarkDecision,
  eligibleEntrants, pickWinners, drawRunDecision, underCap, buildFunnel, DAY_MS,
} from '../lib/crm/rules'
import { parseDrawSettings, DRAW_DEFAULTS } from '../lib/crm/config'

let passed = 0
function check(name: string, fn: () => void) {
  fn()
  passed++
  console.log(`ok  ${name}`)
}

check('phone: Malaysian mobiles normalise to +60…', () => {
  assert.equal(normalizeCardPhone('012-345 6789'), '+60123456789')
  assert.equal(normalizeCardPhone('+60 12 345 6789'), '+60123456789')
  assert.equal(normalizeCardPhone('60123456789'), '+60123456789')
  assert.equal(normalizeCardPhone('0123456789'), '+60123456789')
  assert.equal(normalizeCardPhone('011-1234 5678'), '+601112345678')
})

check('phone: rejects non-mobile and junk', () => {
  assert.equal(normalizeCardPhone(''), null)
  assert.equal(normalizeCardPhone('03-1234 5678'), null)  // landline
  assert.equal(normalizeCardPhone('12345'), null)
  assert.equal(normalizeCardPhone('abc'), null)
  assert.equal(normalizeCardPhone('6060123456789'), null)
})

check('codes: XCARD- prefix, 8 safe characters, no O/I/L/0', () => {
  for (let i = 0; i < 500; i++) {
    const c = generateCardCode()
    assert.ok(isCardCode(c), c)
    assert.match(c, /^XCARD-[A-HJKMNP-Z1-9]{8}$/)
  }
  assert.equal(isCardCode('WAYNE15ABC'), false)  // a Gang code is not a card code
  assert.equal(isCardCode('XCARD-ABC'), false)
})

check('codes: mask shows only the last 4', () => {
  assert.equal(maskCardCode('XCARD-ABCD2345'), '••••••••••2345')
})

check('codes: expiry formats DD/MM/YYYY in Malaysian time', () => {
  // 2027-03-08 23:30 UTC is 2027-03-09 07:30 MYT
  assert.equal(formatMytDate(new Date('2027-03-08T23:30:00Z')), '09/03/2027')
})

const base: CardVoucher = {
  code: 'XCARD-ABCD2345', percent: 10, min_spend: 25,
  valid_until: '2027-03-09T00:00:00Z', redeemed_at: null, deactivate_status: 'done',
}
const now = new Date('2027-01-01T00:00:00Z')

check('voucher: valid at or above RM25, below minimum refused', () => {
  assert.deepEqual(checkVoucher(base, 25, now), { ok: true })
  assert.deepEqual(checkVoucher(base, 99.5, now), { ok: true })
  const r = checkVoucher(base, 24.99, now)
  assert.equal(r.ok, false)
  assert.equal(r.ok === false && r.reason, 'below_min')
})

check('voucher: used once and expired are refused', () => {
  const used = checkVoucher({ ...base, redeemed_at: '2026-12-20T10:00:00Z' }, 100, now)
  assert.equal(used.ok === false && used.reason, 'redeemed')
  const expired = checkVoucher(base, 100, new Date('2027-03-09T00:00:00Z'))
  assert.equal(expired.ok === false && expired.reason, 'expired')
})

check('discount: 10% of the whole cart to the sen, one line of cart', () => {
  const lines: DiscountLine[] = [
    { unit_price: 19.9, qty: 2, is_pair: true, is_patch: false, design: false },
    { unit_price: 4, qty: 1, is_pair: false, is_patch: true, design: false },
  ]
  // subtotal 43.80 -> 4.38
  assert.equal(cardDiscountAmount(10, lines), 4.38)
  assert.equal(cardLabel(10), 'Xocks Card 10%')
})

check('settings: defaults and overrides', () => {
  assert.deepEqual(parseCardSettings([]), CARD_SETTING_DEFAULTS)
  assert.deepEqual(
    parseCardSettings([{ key: 'crm_offer_percent', value: '15' }, { key: 'crm_min_spend', value: '30' }, { key: 'crm_valid_days', value: '60' }]),
    { offer_percent: 15, min_spend: 30, valid_days: 60 },
  )
  assert.equal(parseCardSettings([{ key: 'crm_min_spend', value: 'abc' }]).min_spend, 25)
})

check('duplicates: same WhatsApp is the same member; WhatsApp wins over email and conflicts are reported', () => {
  assert.deepEqual(classifyIdentity([], '+60123456789', 'a@x.co'), { kind: 'none' })
  const one = classifyIdentity([{ id: 'm1', whatsapp: '+60123456789', email: 'a@x.co' }], '+60123456789', 'other@x.co')
  assert.deepEqual(one, { kind: 'match', memberId: 'm1', viaWhatsapp: true, conflictingMemberIds: [] })
  const byEmail = classifyIdentity([{ id: 'm2', whatsapp: '+60199999999', email: 'a@x.co' }], '+60123456789', 'a@x.co')
  assert.deepEqual(byEmail, { kind: 'match', memberId: 'm2', viaWhatsapp: false, conflictingMemberIds: [] })
  const clash = classifyIdentity(
    [{ id: 'm1', whatsapp: '+60123456789', email: 'x@x.co' }, { id: 'm2', whatsapp: '+60188888888', email: 'a@x.co' }],
    '+60123456789', 'a@x.co',
  )
  assert.equal(clash.kind === 'match' && clash.memberId, 'm1')
  assert.deepEqual(clash.kind === 'match' && clash.conflictingMemberIds, ['m2'])
})

check('minimum spend: RM25 exactly is allowed, RM24.99 is refused', () => {
  const v = { code: 'XCARD-ABCD2345', percent: 10, min_spend: 25, valid_until: '2027-01-01T00:00:00Z', redeemed_at: null, deactivate_status: null }
  const now = new Date('2026-12-09T00:00:00Z')
  assert.deepEqual(checkVoucher(v, 25, now), { ok: true })
  const low = checkVoucher(v, 24.99, now)
  assert.equal(low.ok, false)
  assert.equal(!low.ok && low.reason, 'below_min')
})

check('expiry: 90 days from registration; valid up to the moment, expired at it', () => {
  const reg = new Date('2026-03-01T04:00:00Z')
  const end = expiresAt(reg, 90)
  assert.equal(end.getTime() - reg.getTime(), 90 * DAY_MS)
  const base = { redeemed_at: null, redeemed_channel: null, shopify_status: 'active' as const, valid_until: end.toISOString() }
  assert.equal(voucherStatus(base, new Date(end.getTime() - 1)), 'active')
  assert.equal(voucherStatus(base, end), 'expired')
  assert.equal(voucherStatus({ ...base, valid_until: '2099-01-01T00:00:00Z', expired_at: '2026-06-01T00:00:00Z' }, new Date('2026-06-02T00:00:00Z')), 'expired')
})

check('status: redeemed wins over expired; Shopify failures show before expiry', () => {
  const past = '2020-01-01T00:00:00Z'
  assert.equal(voucherStatus({ redeemed_at: past, redeemed_channel: 'cm', shopify_status: 'active', valid_until: past, expired_at: past }, new Date()), 'redeemed_cm')
  assert.equal(voucherStatus({ redeemed_at: past, redeemed_channel: 'online', shopify_status: 'active', valid_until: past }, new Date()), 'redeemed_online')
  assert.equal(voucherStatus({ redeemed_at: null, redeemed_channel: null, shopify_status: 'failed', valid_until: past }, new Date()), 'shopify_failed')
})

check('first channel wins: online record, retry of same order is a no-op, other order is a conflict', () => {
  assert.equal(redemptionOutcome({ redeemed_at: null, redeemed_channel: null, redeemed_order_id: null }, 'o1'), 'record')
  assert.equal(redemptionOutcome({ redeemed_at: 'x', redeemed_channel: 'online', redeemed_order_id: 'o1' }, 'o1'), 'already_recorded')
  assert.equal(redemptionOutcome({ redeemed_at: 'x', redeemed_channel: 'cm', redeemed_order_id: null }, 'o2'), 'conflict')
})

check('CM test guard: a test PT never marks a real voucher; a real sale with a voucher does', () => {
  assert.equal(cmMarkDecision({ isTest: true, hasVoucher: true }), 'simulate')
  assert.equal(cmMarkDecision({ isTest: false, hasVoucher: true }), 'mark')
  assert.equal(cmMarkDecision({ isTest: false, hasVoucher: false }), 'none')
  assert.equal(cmMarkDecision({ isTest: true, hasVoucher: false }), 'none')
})

check('draw eligibility: MYT month boundary, consent, anonymised and past winners excluded', () => {
  const m = (id: string, created: string, opt = true, anon: string | null = null) => ({ id, created_at: created, lucky_draw_opt_in: opt, anonymised_at: anon })
  const members = [
    m('early', '2026-11-30T16:00:00Z'),          // 1 Dec 00:00 MYT -> December
    m('lastNov', '2026-11-30T15:59:59Z'),        // 30 Nov 23:59:59 MYT -> November
    m('nocons', '2026-12-05T01:00:00Z', false),
    m('anon', '2026-12-05T01:00:00Z', true, '2026-12-06T00:00:00Z'),
    m('former', '2026-12-05T01:00:00Z'),
    m('ok', '2026-12-20T01:00:00Z'),
  ]
  assert.equal(mytMonth(new Date('2026-11-30T16:00:00Z')), '2026-12')
  assert.deepEqual(eligibleEntrants(members, '2026-12', new Set(['former'])).sort(), ['early', 'ok'])
  assert.deepEqual(eligibleEntrants(members, '2026-11', new Set()), ['lastNov'])
})

check('draw pick: no duplicates, never more than the pool, deterministic with a fake rng', () => {
  const ids = ['a', 'b', 'c', 'd', 'e']
  const picked = pickWinners(ids, 3, (max) => max - 1)
  assert.equal(picked.length, 3)
  assert.equal(new Set(picked).size, 3)
  assert.deepEqual(pickWinners(ids, 9, () => 0).length, 5)
  assert.deepEqual(pickWinners([], 3, () => 0), [])
  assert.deepEqual(pickWinners(['a', 'b'], 2, () => 0), ['a', 'b'])
})

check('draw run-once: first run ok; existing draw refused without reason; redraw with reason', () => {
  assert.equal(drawRunDecision({ activeExists: false, reason: null }), 'run')
  assert.equal(drawRunDecision({ activeExists: true, reason: null }), 'refuse_exists')
  assert.equal(drawRunDecision({ activeExists: true, reason: '   ' }), 'refuse_exists')
  assert.equal(drawRunDecision({ activeExists: true, reason: 'winner did not reply' }), 'redraw')
})

check('draw settings: defaults 3 winners and 3 pairs; bad values fall back', () => {
  assert.deepEqual(parseDrawSettings([]), DRAW_DEFAULTS)
  assert.deepEqual(parseDrawSettings([{ key: 'crm_draw_winners', value: '5' }, { key: 'crm_draw_pairs', value: '2' }]), { winners: 5, pairs: 2 })
  assert.deepEqual(parseDrawSettings([{ key: 'crm_draw_winners', value: '0' }, { key: 'crm_draw_pairs', value: '1.5' }]), { winners: 3, pairs: 3 })
})

check('rate limit: new cards per IP are allowed below the cap only', () => {
  assert.equal(underCap(0, 5), true)
  assert.equal(underCap(4, 5), true)
  assert.equal(underCap(5, 5), false)
})

check('funnel: counts by MYT month and store; redeemed is never counted as expired', () => {
  const now = new Date('2026-12-09T00:00:00Z')
  const past = '2026-01-01T00:00:00Z'
  const future = '2027-06-01T00:00:00Z'
  const funnel = buildFunnel(
    [
      { created_at: '2026-11-30T16:00:00Z', source_store_id: 's1', voucher: { redeemed_at: null, redeemed_channel: null, shopify_status: 'active', valid_until: future } },
      { created_at: '2026-11-30T16:30:00Z', source_store_id: 's1', voucher: { redeemed_at: past, redeemed_channel: 'online', shopify_status: 'active', valid_until: past } },
      { created_at: '2026-11-30T17:00:00Z', source_store_id: 's2', voucher: { redeemed_at: null, redeemed_channel: null, shopify_status: 'active', valid_until: past } },
      { created_at: '2026-11-30T17:30:00Z', source_store_id: 's2', voucher: null },
    ],
    [{ scanned_at: '2026-11-30T15:00:00Z' }, { scanned_at: '2026-12-02T10:00:00Z' }],
    now,
  )
  const dec = funnel.months.find((r) => r.month === '2026-12')!
  assert.equal(dec.scans, 1)
  assert.equal(dec.registrations, 4)
  assert.equal(dec.codes, 3)
  assert.equal(dec.redeemed_online, 1)
  assert.equal(dec.expired, 1)
  assert.equal(dec.registrations, dec.codes + 1, 'the one without a voucher is the only non-code registration')
  const s1 = funnel.stores.find((r) => r.store_id === 's1')!
  assert.equal(s1.registrations, 2)
  assert.equal(s1.redeemed_online, 1)
  assert.equal(s1.expired, 0)
})

check('stock safety: Xocks Card code never reads or writes products, location_stock or stock_transfers', () => {
  const dirs = ['lib/crm', 'app/api/admin/crm', 'app/api/cron/crm-expire', 'app/api/crm', 'components/admin/crm', 'app/card']
  // Quoted table names only: a .from('products') or an rpc touching stock. Comments that name them are fine.
  const banned = [/['"`](products|location_stock|stock_transfers)['"`]/]
  const walk = (dir: string): string[] => readdirSync(dir).flatMap((f) => {
    const p = join(dir, f)
    if (statSync(p).isDirectory()) return walk(p)
    return /\.(ts|tsx)$/.test(f) ? [p] : []
  })
  const offenders: string[] = []
  for (const d of dirs) {
    for (const file of walk(d)) {
      const src = readFileSync(file, 'utf8')
      for (const re of banned) if (re.test(src)) offenders.push(`${file} matches ${re}`)
    }
  }
  assert.deepEqual(offenders, [])
})

console.log(`\n${passed} checks passed`)
