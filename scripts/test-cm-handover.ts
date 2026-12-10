// npx tsx scripts/test-cm-handover.ts — pins the QR + spot-check handover rules and the PIN
// message: token and short code, settings, spot-check picks (no reason leaked), counts and
// cash agreement, the states, the PT-facing shapes, the exact PIN text and WhatsApp numbers,
// and that a PIN never reaches a log line or the till-link message.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  SHORT_CODE_ALPHABET, SHORT_CODE_PATTERN, breakdownSen, cashAgrees, handoverState, isCompleteBreakdown,
  mismatchedLines, normalizeShortCode, pickSpotSkus, randomShortCode, readHandoverSettings, rmTextToSen, type SpotLine,
} from '../lib/cm/handover-rules'
import { hashHandoverToken, isHandoverTokenShape, newHandoverToken, newShortCode } from '../lib/cm/handover-token'
import { handoverLines, incomingView, outgoingStatus } from '../lib/cm/handover-view'
import { buildPinMessage, whatsappDigits, whatsappPinUrl, TILL_URL } from '../lib/cm/pin-message'
import { HANDOVER_PENDING_MESSAGE, cmDbError, isHandoverPendingRefusal } from '../lib/cm/errors'
import { refusalKind, sendItem } from '../lib/cm/sync'
import type { SalePayload } from '../lib/cm/client-types'

const root = join(__dirname, '..')
let passed = 0
const ok = (label: string) => { passed++; console.log(`ok  ${label}`) }

/** A seeded generator, so each run of a case is the same. */
const lcg = (seed: number) => {
  let s = seed >>> 0
  return (n: number) => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0
    return s % n
  }
}

// ── Token and short code ───────────────────────────────────────────────────
{
  const t1 = newHandoverToken()
  const t2 = newHandoverToken()
  assert.ok(isHandoverTokenShape(t1), 'token is 32 url-safe characters')
  assert.notEqual(t1, t2, 'tokens are random')
  assert.equal(hashHandoverToken(t1).length, 64, 'stored form is a sha256 hex')
  assert.notEqual(hashHandoverToken(t1), t1, 'the token itself is never the stored form')
  assert.equal(hashHandoverToken(t1), hashHandoverToken(t1), 'the hash is stable (lookup by hash works)')
  assert.equal(isHandoverTokenShape('short'), false, 'a short string is not a token')
  ok('token: random, 32 url-safe characters, stored only as a sha256 hash')
}
{
  assert.equal(SHORT_CODE_ALPHABET.length, 31)
  assert.equal(new Set(SHORT_CODE_ALPHABET).size, 31, 'alphabet has no repeats')
  for (const bad of ['0', 'O', '1', 'I', 'L']) assert.equal(SHORT_CODE_ALPHABET.includes(bad), false, `no ${bad} in the alphabet`)
  for (let i = 0; i < 300; i++) {
    const c = newShortCode()
    assert.equal(c.length, 6)
    assert.ok(SHORT_CODE_PATTERN.test(c), `generated code ${c} matches the pattern`)
  }
  assert.equal(randomShortCode(lcg(7)).length, 6)
  ok('short code: 6 characters from 31 (no 0, 1, I, L, O), from the crypto RNG')
}
{
  assert.equal(normalizeShortCode(' abcd-23 '), 'ABCD23', 'case, spaces and dashes are ignored')
  assert.equal(normalizeShortCode('ABCO23'), null, 'O is not a code character')
  assert.equal(normalizeShortCode('ABC0Z2'), null, 'zero is not a code character')
  assert.equal(normalizeShortCode('ABCDE'), null, 'five characters is not a code')
  assert.equal(normalizeShortCode(''), null)
  ok('typed code: normalised, and anything that cannot be a code is refused')
}

// ── Settings ───────────────────────────────────────────────────────────────
{
  assert.deepEqual(readHandoverSettings([]), { tokenMinutes: 10, spotSkus: 5, cashMode: 'total' }, 'defaults when no rows')
  assert.deepEqual(readHandoverSettings([
    { key: 'cm_handover_token_minutes', value: '15' },
    { key: 'cm_handover_spot_skus', value: '7' },
    { key: 'cm_handover_cash_mode', value: 'denominations' },
  ]), { tokenMinutes: 15, spotSkus: 7, cashMode: 'denominations' })
  assert.equal(readHandoverSettings([{ key: 'cm_handover_token_minutes', value: '0' }]).tokenMinutes, 10, 'zero minutes is refused')
  assert.equal(readHandoverSettings([{ key: 'cm_handover_token_minutes', value: '600' }]).tokenMinutes, 10, 'more than an hour is refused')
  assert.equal(readHandoverSettings([{ key: 'cm_handover_spot_skus', value: 'lots' }]).spotSkus, 5)
  assert.equal(readHandoverSettings([{ key: 'cm_handover_cash_mode', value: 'anything' }]).cashMode, 'total')
  ok('settings: defaults 10 minutes, 5 SKUs, total; bad values fall back')
}

// ── Cash ───────────────────────────────────────────────────────────────────
{
  assert.equal(breakdownSen({ '100': 1, '50': 1, '0.05': 1 }), 15005, 'sen, exact')
  const full = { '100': 0, '50': 0, '20': 0, '10': 0, '5': 0, '1': 0, '0.5': 0, '0.2': 0, '0.1': 0, '0.05': 0 }
  assert.equal(isCompleteBreakdown(full), true)
  assert.equal(isCompleteBreakdown({ ...full, '0.05': -1 }), false, 'negative count refused')
  const { '0.05': _drop, ...nine } = full
  assert.equal(isCompleteBreakdown(nine), false, 'nine keys refused')
  assert.equal(rmTextToSen('12.5'), 1250)
  assert.equal(rmTextToSen('12'), 1200)
  assert.equal(rmTextToSen('12.345'), null, 'more than two decimals is refused')
  assert.equal(rmTextToSen('-1'), null)
  assert.equal(rmTextToSen(''), null)
  assert.equal(cashAgrees(10000, 10000), true)
  assert.equal(cashAgrees(10000, 9999), false, 'one sen out is a mismatch')
  assert.equal(cashAgrees(10000, null), false, 'no incoming cash is a mismatch')
  ok('cash: exact sen, full ten-key breakdown, one sen out is a mismatch')
}

// ── Spot-check picks ───────────────────────────────────────────────────────
{
  const lines: SpotLine[] = ['a', 'b', 'c', 'd', 'e', 'f'].map((id, i) => ({
    product_id: id, expected: 4, outgoing: i === 2 ? 0 : i === 4 ? 9 : 4,   // c differs by 4, e by 5
  }))
  for (let seed = 1; seed <= 25; seed++) {
    const picked = pickSpotSkus(lines, 5, lcg(seed))
    assert.equal(picked.length, 5, 'five SKUs')
    assert.equal(new Set(picked).size, 5, 'no SKU twice')
    assert.ok(picked.every((p) => lines.some((l) => l.product_id === p)), 'every pick is on the list')
    assert.ok(picked.includes('e') && picked.includes('c'), 'the two SKUs that differ most are always picked (floor(5/2)=2)')
  }
  ok('picks: N SKUs, unique, and the largest differences always included')
}
{
  const same: SpotLine[] = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map((id) => ({ product_id: id, expected: 4, outgoing: 4 }))
  const picked = pickSpotSkus(same, 5, lcg(3))
  assert.equal(new Set(picked).size, 5, 'no differences: all five are random')
  const few: SpotLine[] = [{ product_id: 'x', expected: 4, outgoing: 3 }, { product_id: 'y', expected: 4, outgoing: 4 }, { product_id: 'z', expected: 4, outgoing: 4 }]
  assert.equal(pickSpotSkus(few, 5, lcg(9)).length, 3, 'fewer SKUs than N: all of them')
  assert.ok(pickSpotSkus(few, 5, lcg(9)).includes('x'), 'the one difference is always in')
  assert.deepEqual(pickSpotSkus(same, 0, lcg(1)), [], 'zero picks')
  // Fewer differing SKUs than the difference share: random fills the rest (one diff, 5 picks).
  const oneDiff: SpotLine[] = ['a', 'b', 'c', 'd', 'e', 'f'].map((id, i) => ({ product_id: id, expected: 4, outgoing: i === 0 ? 1 : 4 }))
  for (let seed = 1; seed <= 10; seed++) {
    const p = pickSpotSkus(oneDiff, 5, lcg(seed))
    assert.equal(p.length, 5)
    assert.ok(p.includes('a'))
  }
  ok('picks: no differences -> random; fewer differences -> random fills; fewer SKUs than N -> all')
}
{
  // The pick is not announced: the order of the result does not follow the size of the difference.
  const lines: SpotLine[] = ['a', 'b', 'c', 'd', 'e', 'f'].map((id, i) => ({ product_id: id, expected: 4, outgoing: i === 0 ? 0 : 4 }))
  const positions = new Set<number>()
  for (let seed = 1; seed <= 40; seed++) {
    const picked = pickSpotSkus(lines, 5, lcg(seed))
    positions.add(picked.indexOf('a'))
  }
  assert.ok(positions.size > 1, 'the differing SKU lands in different places: order is random, not by difference')
  assert.equal(pickSpotSkus(lines, 5, lcg(11)).join(), pickSpotSkus(lines, 5, lcg(11)).join(), 'same seed, same picks')
  ok('picks: the order is shuffled, so the reason for a pick is not shown')
}

// ── Comparing counts ───────────────────────────────────────────────────────
{
  const ref = new Map([['a', 1], ['b', 2], ['c', 3]])
  const counted = new Map([['a', 1], ['b', 9]])
  assert.deepEqual(mismatchedLines(['a', 'b', 'c'], ref, counted), ['b', 'c'], 'a count that differs, and one that is missing, are mismatches')
  assert.deepEqual(mismatchedLines(['a'], ref, new Map([['a', 1]])), [], 'equal counts agree')
  ok('comparing: only the SKU ids that differ come back')
}

// ── States ─────────────────────────────────────────────────────────────────
{
  const base = { used: false, cancelled: false, expired: false, round: 0, kind: null as 'spot' | 'recount' | null }
  assert.equal(handoverState(base), 'waiting')
  assert.equal(handoverState({ ...base, round: 1, kind: 'spot' }), 'checking')
  assert.equal(handoverState({ ...base, round: 2, kind: 'recount' }), 'recount')
  assert.equal(handoverState({ ...base, cancelled: true }), 'cancelled')
  assert.equal(handoverState({ ...base, expired: true }), 'expired')
  assert.equal(handoverState({ ...base, used: true, round: 3, kind: 'recount' }), 'done')
  ok('states: waiting, checking, recount, done, cancelled, expired')
}

// ── PT-facing shapes ───────────────────────────────────────────────────────
{
  const rows = [
    { product_id: 'p2', sku: 'A2', name: 'Plain Series - B', category: 'ankle', image_url: null },
    { product_id: 'p1', sku: 'A1', name: 'Plain Series - A', category: 'ankle', image_url: 'https://x/a.jpg' },
    { product_id: 'p3', sku: 'A3', name: 'Plain Series - C', category: null, image_url: null },
  ]
  const lines = handoverLines(rows, ['p2', 'p1'])
  assert.deepEqual(lines.map((l) => l.sku), ['A1', 'A2'], 'only the picked lines, in SKU order (not in pick order)')
  assert.deepEqual(Object.keys(lines[0]).sort(), ['category', 'image_url', 'name', 'product_id', 'sku'], 'a line is SKU, name, photo only')
  const view = incomingView({
    handover_id: 'h', state: 'checking', is_test: false, outgoing_name: 'Ann', expires_at: 'x', round: 1, kind: 'spot',
    cash_mode: 'total', cash_required: true, lines, you_submitted: false,
  })
  assert.deepEqual(Object.keys(view).sort(), ['cash_mode', 'cash_required', 'expires_at', 'handover_id', 'is_test', 'kind', 'lines', 'outgoing_name', 'round', 'state', 'you_submitted'])
  const status = outgoingStatus({
    handover_id: 'h', state: 'recount', is_test: false, expires_at: 'x', round: 2, kind: 'recount', incoming_name: 'Ben',
    recount: { lines, cash_required: false, you_submitted: false, they_submitted: true }, handed_over_to: null, result: null,
  })
  assert.equal(status.recount?.they_submitted, true, 'the outgoing PT learns only that the other PT has counted')
  ok('PT shapes: lines are SKU, name and photo; statuses carry names and flags only')
}

// ── PIN message ────────────────────────────────────────────────────────────
{
  const text = buildPinMessage({ name: 'Siti', pin: '4821', isTest: false })
  assert.equal(text, [
    "Hi Siti, here's your Xocks Central Market till login.",
    `Till: ${TILL_URL}`,
    'Your PIN: 4821',
    "Keep this PIN to yourself, don't share it with anyone. If you think someone else knows it, tell the admin and we'll reset it.",
  ].join('\n'), 'the exact text for a real PT')
  assert.equal(TILL_URL, 'https://consignmentportal.vercel.app/cm')
  const test = buildPinMessage({ name: 'Siti', pin: '4821', isTest: true })
  assert.equal(test.split('\n')[0], '(TEST account)', 'a test PT gets the TEST line first')
  assert.equal(test.split('\n').slice(1).join('\n'), text, 'and the rest is the same text')
  ok('PIN message: exact text, and "(TEST account)" first for a test PT')
}
{
  assert.equal(whatsappDigits('012-345 6789'), '60123456789')
  assert.equal(whatsappDigits('+60 12-345 6789'), '60123456789')
  assert.equal(whatsappDigits('60123456789'), '60123456789')
  assert.equal(whatsappDigits('12'), null, 'too short')
  assert.equal(whatsappDigits(''), null)
  assert.equal(whatsappDigits(null), null)
  const url = whatsappPinUrl('012-345 6789', 'Hi & bye')
  assert.ok(url.startsWith('https://wa.me/60123456789?text='))
  assert.equal(decodeURIComponent(url.split('?text=')[1]), 'Hi & bye', 'the text is encoded once and round-trips')
  assert.equal(whatsappPinUrl(null, 'x'), 'https://wa.me/?text=x', 'no phone: the chat picker')
  ok('WhatsApp: phone normalised to 60..., text encoded, no phone opens the picker')
}
{
  // A PIN never reaches a log, and the till-link message never carries one.
  const logFiles = [
    'lib/cm/pin-message.ts',
    'app/api/admin/cm/staff/pin/route.ts',
    'components/admin/central-market/settings-tabs.tsx',
    'components/admin/central-market/till-link-card.tsx',
  ]
  for (const f of logFiles) {
    const src = readFileSync(join(root, f), 'utf8')
    const logsPin = /console\.(log|info|warn|error|debug)\([^)]*\bpin\b/i.test(src)
    assert.equal(logsPin, false, `${f} does not log a PIN`)
  }
  // The till-link card may say "your PIN is sent separately", but it must never handle a PIN value
  // or the PIN message builder.
  const tillLink = readFileSync(join(root, 'components/admin/central-market/till-link-card.tsx'), 'utf8')
  assert.equal(/\bpin\b/.test(tillLink), false, 'the till-link card has no PIN variable')
  assert.equal(/buildPinMessage|whatsappPinUrl/.test(tillLink), false, 'the till-link card never uses the PIN message')
  ok('PIN: never logged, and the PT till-link message stays PIN-free')
}

// ── Rules are shared with the browser ──────────────────────────────────────
{
  const src = readFileSync(join(root, 'lib/cm/handover-rules.ts'), 'utf8')
  assert.equal(/from ['"](node:|crypto|fs)/.test(src), false, 'handover-rules is bundled into the till: no Node imports')
  ok('handover-rules has no Node imports (safe in the till bundle)')
}

// ── Sync: a pending handover pauses a queued item, it is never parked ────────
// Runs the real sendItem path with fetch stubbed, so the classification is the one the queue uses.
const sendChecks = async () => {
  const realFetch = globalThis.fetch
  const answer = (status: number, error: string) => {
    globalThis.fetch = (async () => new Response(JSON.stringify({ error }), { status, headers: { 'Content-Type': 'application/json' } })) as typeof fetch
  }
  const sale = { client_id: 'c1', shift_id: 's1', staff_id: 'p1', payment: 'cash', lines: [], discount_id: null, offline: true } as unknown as SalePayload
  try {
    assert.deepEqual(cmDbError('CM:HANDOVER_PENDING:'), { status: 409, error: HANDOVER_PENDING_MESSAGE }, 'the server message is the shared constant')
    assert.equal(isHandoverPendingRefusal(409, HANDOVER_PENDING_MESSAGE), true)
    assert.equal(isHandoverPendingRefusal(409, 'Another PT has already taken this handover.'), false)
    assert.equal(refusalKind(401, HANDOVER_PENDING_MESSAGE), 'signin', 'sign-in comes first')
    assert.equal(refusalKind(503, 'x'), 'retry'); assert.equal(refusalKind(429, 'x'), 'retry'); assert.equal(refusalKind(408, 'x'), 'retry')
    assert.equal(refusalKind(400, 'Counts must be 0 or more.'), 'refused')

    answer(409, HANDOVER_PENDING_MESSAGE)
    const paused = await sendItem('sale', sale)
    assert.equal(paused.ok, false)
    assert.equal(paused.ok ? '' : paused.reason, 'paused', 'a pending handover pauses the sale (not refused, not needs_attention)')

    answer(409, 'That sale is already voided.')
    const refused = await sendItem('sale', sale)
    assert.equal(refused.ok ? '' : refused.reason, 'refused', 'other 409s are still refusals')

    answer(503, 'Server error (503). Try again.')
    const retry = await sendItem('sale', sale)
    assert.equal(retry.ok ? '' : retry.reason, 'retry')
    ok('sync: a 409 HANDOVER_PENDING pauses the item (never needs_attention); other refusals unchanged')
  } finally {
    globalThis.fetch = realFetch
  }
}

sendChecks()
  .then(() => console.log(`\n${passed} CM handover checks passed`))
  .catch((err) => { console.error(err); process.exit(1) })
