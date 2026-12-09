// Pins the Xocks Card (CRM) pure rules. Run: npx tsx scripts/test-crm.ts
import assert from 'node:assert/strict'
import { normalizeCardPhone } from '../lib/crm/phone'
import { generateCardCode, isCardCode, maskCardCode, formatMytDate } from '../lib/crm/codes'
import { checkVoucher, cardDiscountAmount, cardLabel, type CardVoucher } from '../lib/crm/voucher-rules'
import { parseCardSettings, CARD_SETTING_DEFAULTS } from '../lib/crm/config'
import type { DiscountLine } from '../lib/pos/discounts'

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

console.log(`\n${passed} checks passed`)
