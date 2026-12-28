// Tests for customer service (email) pure rules and mocked AI / Flexship (no database).
// Run: npx tsx scripts/test-cs.ts
// The database half (poll, history resume, invalid_grant, reply seen, address cases, auto mode,
// RLS) is scripts/test-cs-db.ts, which needs the local test stack.
import assert from 'node:assert/strict'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { anthropicAi, AiError } from '../lib/cs/ai'
import { codeCheck, datesIn, detectLanguage, runChecker, timesIn, type CheckContext } from '../lib/cs/checker'
import { notCsReason, senderKind } from '../lib/cs/filter'
import { gateMessage, newestIsOurs, safeNote, senderSkip } from '../lib/cs/gate'
import { CS_GATE_MODEL, type RelevanceResult } from '../lib/cs/ai'
import { ACK_SYSTEM, GATE_SYSTEM } from '../lib/cs/prompts'
import { ACK_GATE_NOTE, ackByRule, isAcknowledgement, stripSignature } from '../lib/cs/ack'
import { confirmationSubjectOrder, linkOrder, looksLikeNonPerson, namesMatch, normaliseName, orderNumbersIn, quotedConfirmationOrder, searchNames, type NamedOrder } from '../lib/cs/link'
import { allowedFactsFor, customerOrdersIn, ensureOrderNamed, fixOrderNumbers } from '../lib/cs/process'
import { ALWAYS_HERE_LINE, CHECKER_SYSTEM, CLASSIFIER_SYSTEM, FIXED_RULES } from '../lib/cs/prompts'
import { buildReplyRaw, decodeRaw, GMAIL_REACTION_MIME, parseGmailMessage, type GmailMessage, replySubject, stripQuoted, b64urlEncode } from '../lib/cs/mime'
import { draftPrompt } from '../lib/cs/prompts'
import { fmtAddress, missingParts, myState } from '../lib/cs/address'
import { csSettingsFromRows, BANK_PLACEHOLDER } from '../lib/cs/settings'
import { topicStats } from '../lib/cs/stats'
import { addWorkingHours, nextBatches } from '../lib/cs/time'
import { livePromise, overdueReason, overdueEpisodeStart, promiseInFuture } from '../lib/cs/escalate'
import { draftPromise, parsePromiseSet, promiseAfterReply, promiseFact, promiseSetBody, statedPromise, textStatesInstant } from '../lib/cs/promise'
import { GmailError, GmailRateLimited, httpGmail, isGmailRateLimit, signState, verifyState, type GmailApi } from '../lib/cs/gmail'
import { sendFailureKind, sendReply } from '../lib/cs/core'
import { CS_MAILBOX, SIGN_OFF, type CsConversation, type CsMessage } from '../lib/cs/types'
import { mytDow } from '../lib/orders/time'
import { cleanSignedName, ensureGreeting, firstNameOf, greetingLine, namesToAvoid, pickGreetingName, signOffName, stockClaims, stripReplyWait } from '../lib/cs/greeting'
import { sentDraftOf, sentFromDraft } from '../lib/cs/poll'
import { ADDRESS_FIELDS, changeFlexshipAddress, changedFields, flexshipEditOrderId, matchZone, parseEditForm, type FlexshipEditClient } from '../lib/flexship/edit'

let passed = 0
const queue: [string, () => unknown][] = []
function test(name: string, fn: () => unknown) { queue.push([name, fn]) }

// Tuesday 22 Dec 2026, 10:00 MYT.
const NOW = new Date('2026-12-22T02:00:00Z')
const BATCH_2PM = new Date('2026-12-22T06:00:00Z') // 22 Dec 2pm MYT
const BATCH_6PM = new Date('2026-12-22T10:00:00Z') // 22 Dec 6pm MYT
const settings = csSettingsFromRows([])

function ctx(body: string, over: Partial<CheckContext> = {}): CheckContext {
  return {
    body, language: 'en', topic: 'where_is_my_order', orderName: '#28123', customerOrders: [], issueOpen: false,
    allowedPromises: [], allowedInstants: [BATCH_2PM, BATCH_6PM], allowedText: '',
    customerEmail: 'amy@example.test', customerPhone: '012-345 6789', trackingNo: '630012345678',
    settings: { bank: settings.bank, companyPhones: [] }, now: NOW, ...over,
  }
}
const END = SIGN_OFF
const GOOD_EN = `Hi Amy! Thanks for your message 😊\n\nYour order #28123 is packed and will go out with the 2pm batch today, 22 Dec. You will get the tracking link once it is on the way.\n\n${END}`
const GOOD_MS = `Hai Amy! Terima kasih kerana menghubungi kami 😊\n\nPesanan #28123 anda sudah siap dan akan dihantar pada 2pm hari ini, 22 Dis. Kami akan hantar pautan penjejakan untuk anda.\n\n${SIGN_OFF}`
const GOOD_ZH = `您好！谢谢您的来信 😊\n\n您的订单 #28123 已经包装好，将在今天下午2点发出。发货后我们会把追踪链接发给您。\n\n${SIGN_OFF}`

// ---------- checker: every rule ----------
test('checker: good EN / BM / ZH drafts pass', () => {
  assert.deepEqual(codeCheck(ctx(GOOD_EN)), [])
  assert.deepEqual(codeCheck(ctx(GOOD_MS, { language: 'ms' })), [])
  assert.deepEqual(codeCheck(ctx(GOOD_ZH, { language: 'zh' })), [])
})
test('checker: missing sign-off', () => {
  const r = codeCheck(ctx(GOOD_EN.replace(SIGN_OFF, 'Cheers')))
  assert.ok(r.some((x) => /sign-off/.test(x)), r.join('|'))
})
test('checker: forbidden words (warehouse / Flexship / courier / J&T / staff)', () => {
  for (const w of ['warehouse', 'Flexship', 'courier', 'J&T', 'our staff']) {
    const r = codeCheck(ctx(GOOD_EN.replace('is packed', `is at the ${w}`)))
    assert.ok(r.some((x) => /Mentions/.test(x)), `${w}: ${r.join('|')}`)
  }
})
test('checker: "Xocks Team" in the sign-off is not a forbidden word', () => {
  assert.deepEqual(codeCheck(ctx(GOOD_EN)).filter((x) => /Mentions/.test(x)), [])
})
test('checker: promise not allowed (refund / free pair / pickup / cancel / voucher)', () => {
  const cases: [string, string][] = [
    ['We will refund you in full.', 'a refund'], ['We will send you a free pair.', 'free pairs'],
    ['We will arrange a pickup tomorrow.', 'a pickup'], ['We will cancel the order for you.', 'cancelling'],
    ['Here is a voucher for your next order.', 'a discount code'],
  ]
  for (const [s, label] of cases) {
    const r = codeCheck(ctx(GOOD_EN.replace('You will get', `${s} You will get`)))
    assert.ok(r.some((x) => x.includes(`Promises ${label}`)), `${s}: ${r.join('|')}`)
    // Allowed by the SOP → passes.
    const ok = codeCheck(ctx(GOOD_EN.replace('You will get', `${s} You will get`), { allowedPromises: ['refund', 'free pair', 'pickup', 'cancel', 'discount code'] }))
    assert.ok(!ok.some((x) => x.includes('Promises')), `${s} allowed: ${ok.join('|')}`)
  }
  // Negated ("we cannot refund") is not a promise.
  assert.ok(!codeCheck(ctx(GOOD_EN.replace('You will get', 'We cannot refund this one. You will get'))).some((x) => /Promises/.test(x)))
})
test('checker: a date not from status / batches is blocked; a Sunday is blocked', () => {
  const r = codeCheck(ctx(GOOD_EN.replace('22 Dec', '24 Dec')))
  assert.ok(r.some((x) => /date 24 Dec/.test(x)), r.join('|'))
  const sunday = new Date('2026-12-27T06:00:00Z')
  assert.equal(mytDow(sunday), 0)
  const s = codeCheck(ctx(GOOD_EN.replace('22 Dec', '27 Dec'), { allowedInstants: [BATCH_2PM, sunday] }))
  assert.ok(s.some((x) => /Sunday/.test(x)), s.join('|'))
  const bm = codeCheck(ctx(GOOD_MS.replace('22 Dis', '24 Dis'), { language: 'ms' }))
  assert.ok(bm.some((x) => /date 24/.test(x)), bm.join('|'))
  const zh = codeCheck(ctx(GOOD_ZH.replace('今天下午2点', '12月24日'), { language: 'zh' }))
  assert.ok(zh.some((x) => /date 24/.test(x)), zh.join('|'))
})
test('checker: a time that is not a batch / update time is blocked', () => {
  const r = codeCheck(ctx(GOOD_EN.replace('2pm', '4pm')))
  assert.ok(r.some((x) => /time 16:00/.test(x)), r.join('|'))
  const zh = codeCheck(ctx(GOOD_ZH.replace('下午2点', '下午4点'), { language: 'zh' }))
  assert.ok(zh.some((x) => /time 16:00/.test(x)), zh.join('|'))
  // A date the customer wrote themselves is allowed.
  assert.ok(!codeCheck(ctx(GOOD_EN.replace('22 Dec', '30 Dec'), { allowedText: 'I need it by 30 Dec' })).some((x) => /date/.test(x)))
})
test('checker: wrong or missing order number', () => {
  const wrong = codeCheck(ctx(GOOD_EN.replace('#28123', '#28999')))
  assert.ok(wrong.some((x) => /Names order #28999/.test(x)), wrong.join('|'))
  const missing = codeCheck(ctx(GOOD_EN.replace('order #28123', 'order')))
  assert.ok(missing.some((x) => /Doesn't name the order/.test(x)), missing.join('|'))
  const unknown = codeCheck(ctx(GOOD_EN.replace(' #28123', ''), { orderName: null }))
  assert.ok(unknown.some((x) => /doesn't ask for the order number/.test(x)), unknown.join('|'))
  const asks = codeCheck(ctx(GOOD_EN.replace(' #28123', '').replace('You will get', 'Could you share your order number? You will get'), { orderName: null }))
  assert.ok(!asks.some((x) => /order/i.test(x)), asks.join('|'))
  const stranger = codeCheck(ctx(GOOD_EN.replace('#28123', '#27001'), { orderName: null }))
  assert.ok(stranger.some((x) => /didn't give us/.test(x)), stranger.join('|'))
  // A number the customer gave themselves may be named even before it is linked.
  assert.ok(!codeCheck(ctx(GOOD_EN.replace('#28123', '#27001'), { orderName: null, customerOrders: ['#27001'] })).some((x) => /Names order/.test(x)))
})
test("checker: another customer's email / phone", () => {
  const e = codeCheck(ctx(GOOD_EN.replace('You will get', 'Email bob@other.test. You will get')))
  assert.ok(e.some((x) => /another email/.test(x)), e.join('|'))
  assert.ok(!codeCheck(ctx(GOOD_EN.replace('You will get', `Email ${CS_MAILBOX}. You will get`))).some((x) => /email/.test(x)))
  const p = codeCheck(ctx(GOOD_EN.replace('You will get', 'Call 013-999 8888. You will get')))
  assert.ok(p.some((x) => /phone number/.test(x)), p.join('|'))
  assert.ok(!codeCheck(ctx(GOOD_EN.replace('You will get', 'We will call 0123456789. You will get'))).some((x) => /phone/.test(x)))
})
test('checker: asking for OTP / password / card is blocked; "never share your OTP" is fine', () => {
  for (const s of ['Please send us the OTP.', 'Sila beri kata laluan anda.', '请提供验证码。', 'Send your card number.']) {
    const r = codeCheck(ctx(GOOD_EN.replace('You will get', `${s} You will get`)))
    assert.ok(r.some((x) => /OTP/.test(x)), `${s}: ${r.join('|')}`)
  }
  assert.ok(!codeCheck(ctx(GOOD_EN.replace('You will get', 'We will never ask for your OTP. You will get'))).some((x) => /OTP/.test(x)))
})
test('checker: bank details must match Settings; placeholder must be filled', () => {
  const okBank = `Please transfer to:\n${settings.bank.bankName}\nAccount no: ${settings.bank.accountNo}`
  assert.ok(!codeCheck(ctx(GOOD_EN.replace('You will get', `${okBank}\nYou will get`))).some((x) => /bank|long number/i.test(x)))
  const wrongNo = codeCheck(ctx(GOOD_EN.replace('You will get', `Please transfer to account number 1234567890123.\nYou will get`)))
  assert.ok(wrongNo.some((x) => /Bank account number|long number/.test(x)), wrongNo.join('|'))
  const wrongBank = codeCheck(ctx(GOOD_EN.replace('You will get', 'Please pay to Maybank. You will get')))
  assert.ok(wrongBank.some((x) => /Names a bank \(Maybank\)/.test(x)), wrongBank.join('|'))
  const ph = codeCheck(ctx(GOOD_EN.replace('You will get', `${BANK_PLACEHOLDER}\nYou will get`)))
  assert.ok(ph.some((x) => /placeholder/.test(x)), ph.join('|'))
  // The tracking number is not a bank number.
  assert.ok(!codeCheck(ctx(GOOD_EN.replace('You will get', 'Tracking: 630012345678. You will get'))).some((x) => /long number/.test(x)))
})
test('checker: a long number never joins digits across a line break (#28148 v2, 24 Dec 2026)', () => {
  const acc = settings.bank.accountNo
  const longNo = (r: string[]) => r.some((x) => /long number|Bank account number/.test(x))
  const bankLines = `${settings.bank.bankName}\nAccount name: ${settings.bank.accountName}\nAccount no: ${acc}`
  // Bank account followed by a numbered list line.
  const list = `What we need from you:\n1. Pay RM5.30 by bank transfer to:\n${bankLines}\n2. Send us the proof of payment by replying to this email.\n`
  const a = codeCheck(ctx(GOOD_EN.replace('You will get', `${list}You will get`)))
  assert.ok(!longNo(a), a.join('|'))
  // Account at the end of a line, "2." starting the next (also with \r\n).
  for (const nl of ['\n', '\r\n']) {
    const b = codeCheck(ctx(GOOD_EN.replace('You will get', `Account no: ${acc}${nl}2. Reply with your proof.${nl}You will get`)))
    assert.ok(!longNo(b), JSON.stringify(nl) + ' ' + b.join('|'))
  }
  // A stranger's 12-digit number still blocks.
  const c = codeCheck(ctx(GOOD_EN.replace('You will get', 'Please quote 987654321012 when you pay. You will get')))
  assert.ok(c.some((x) => /long number/.test(x)), c.join('|'))
  const c2 = codeCheck(ctx(GOOD_EN.replace('You will get', 'Ref 9876 5432 1012 for this one. You will get')))
  assert.ok(c2.some((x) => /long number/.test(x)), c2.join('|'))
  // The account written with spaces or dashes passes.
  for (const w of ['8605 806 682', '8605-806-682', '8605 806-682']) {
    assert.equal(acc, '8605806682')
    const d = codeCheck(ctx(GOOD_EN.replace('You will get', `${settings.bank.bankName}\nAccount no: ${w}\n2. Send us the proof.\nYou will get`)))
    assert.ok(!longNo(d), w + ' ' + d.join('|'))
  }
})
test('checker: replay of the real #28148 v2 draft (24 Dec 2026, 12:25 MYT) passes the code checks', () => {
  const body = "Hi Ms Loh,\n\nThanks for telling us you're in Johor, that helps. Since Central Market is too far, here's how we sort the black socks for your order #28148 🧦\n\nYour parcel was delivered on Wed 23 Dec, which is within 3 days, so we can arrange a GDEX pickup from you and then reship. You don't need to send it back yourself or use any address.\n\nWhat we need from you:\n1. Pay RM5.30 by bank transfer to:\nCIMB Bank\nAccount name: Wayne Group Holding Sdn Bhd\nAccount no: 8605806682\n2. Send us the proof of payment by replying to this email.\n\nPlease keep the socks unused and in the original packaging. Once we receive your proof, we'll go ahead with the pickup and reship. We can't promise a particular colour or size is available until we check, so we'll confirm that with you.\n\nI'll always be here until this is sorted.\n\n— Xocks Team"
  const r = codeCheck(ctx(body, {
    orderName: '#28148', topic: 'change_design', issueOpen: true, allowedPromises: ['pickup'],
    allowedInstants: [new Date('2026-12-23T04:00:00Z')], allowedText: 'delivered on Wed 23 Dec',
    customerEmail: 'loh@example.test', customerPhone: null, trackingNo: null, now: new Date('2026-12-24T04:25:00Z'),
  }))
  assert.deepEqual(r, [])
})
test('checker: wrong language', () => {
  const r = codeCheck(ctx(GOOD_EN, { language: 'ms' }))
  assert.ok(r.some((x) => /Written in EN/.test(x)), r.join('|'))
  const z = codeCheck(ctx(GOOD_ZH, { language: 'en' }))
  assert.ok(z.some((x) => /Written in ZH/.test(x)), z.join('|'))
  assert.equal(detectLanguage(GOOD_MS), 'ms')
  assert.equal(detectLanguage(GOOD_EN), 'en')
  assert.equal(detectLanguage(GOOD_ZH), 'zh')
})
test('checker: datesIn / timesIn read EN, BM and ZH', () => {
  assert.deepEqual(datesIn('on 3rd January and 22 Dis').map((d) => d.key), ['3 jan', '22 dec'])
  assert.deepEqual(datesIn('12月24日').map((d) => d.key), ['24 dec'])
  assert.deepEqual(timesIn('2pm, 6:30pm, 9 pagi, 下午2点'), ['14:00', '18:30', '9:00', '14:00'])
})

// ---------- classifier / drafter / checker through a mock Anthropic ----------
type Handler = (body: { system: string; messages: { content: string }[]; output_config?: unknown; model: string }) => { status?: number; json: unknown }
async function withMockAnthropic(handler: Handler, fn: (calls: () => number) => Promise<void>) {
  let n = 0
  const srv = createServer((req: IncomingMessage, res: ServerResponse) => {
    let raw = ''
    req.on('data', (c) => (raw += c))
    req.on('end', () => {
      n++
      const out = handler(JSON.parse(raw))
      res.writeHead(out.status ?? 200, { 'content-type': 'application/json' })
      res.end(JSON.stringify(out.json))
    })
  })
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r))
  const prev = { base: process.env.ANTHROPIC_BASE_URL, key: process.env.ANTHROPIC_API_KEY }
  process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`
  process.env.ANTHROPIC_API_KEY = 'test-key-not-real'
  try { await fn(() => n) } finally {
    if (prev.base === undefined) delete process.env.ANTHROPIC_BASE_URL; else process.env.ANTHROPIC_BASE_URL = prev.base
    if (prev.key === undefined) delete process.env.ANTHROPIC_API_KEY; else process.env.ANTHROPIC_API_KEY = prev.key
    await new Promise((r) => srv.close(r))
  }
}
const msg = (obj: unknown, stop = 'end_turn') => ({
  json: { id: 'msg_test', type: 'message', role: 'assistant', model: 'm', stop_reason: stop, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 }, content: [{ type: 'text', text: JSON.stringify(obj) }] },
})
const TOPICS = [{ key: 'where_is_my_order', title: 'Where is my order', when_to_use: 'asks where the parcel is' }, { key: 'change_address', title: 'Change address', when_to_use: 'wants a new address' }]
const FIXTURES = [
  { lang: 'en', text: 'Hi, where is my order #28123? It has been 5 days.', reply: GOOD_EN },
  { lang: 'ms', text: 'Hai, mana pesanan saya #28123? Sudah 5 hari tak sampai lagi.', reply: GOOD_MS },
  { lang: 'zh', text: '你好，我的订单 #28123 到哪里了？已经五天了。', reply: GOOD_ZH },
] as const

test('AI: classifier returns topic + language for EN / BM / ZH (mock Anthropic)', async () => {
  await withMockAnthropic((b) => {
    const c = b.messages[0].content
    const f = FIXTURES.find((x) => c.includes(x.text))!
    assert.ok(b.system.includes('Xocks'))
    assert.ok(JSON.stringify(b.output_config).includes('json_schema'))
    return msg({ topic: 'where_is_my_order', language: f.lang, is_angry: false, asks_for_human: false, confidence: 'high', order_numbers: ['#28123'], summary: 'Asks where the order is' })
  }, async () => {
    const ai = anthropicAi('claude-sonnet-5-5')
    for (const f of FIXTURES) {
      const r = await ai.classify({ topics: TOPICS, subject: 'Order', conversation: f.text })
      assert.equal(r.topic, 'where_is_my_order')
      assert.equal(r.language, f.lang)
    }
  })
})
test('AI: drafter output passes the checker in EN / BM / ZH (mock Anthropic)', async () => {
  await withMockAnthropic((b) => {
    const c = b.messages[0].content
    const f = FIXTURES.find((x) => c.includes(x.text))!
    if (b.system.includes('You check')) return msg({ ok: true, reasons: [] })
    assert.ok(c.includes('SOP (where_is_my_order)'), 'prompt carries the SOP')
    assert.ok(c.includes('customer_line: Packed'), 'prompt carries the customer_line')
    return msg({ body: f.reply, facts: [{ label: 'Stage', value: 'Packed' }], actions: [], promised_update_at: null, needs_person: false, needs_person_reason: null, address: null, missing_address_fields: [] })
  }, async () => {
    const ai = anthropicAi('claude-sonnet-5-5')
    for (const f of FIXTURES) {
      const prompt = draftPrompt({
        mode: 'reply', language: f.lang, sop: { key: 'where_is_my_order', title: 'Where is my order', steps: '1. Give the status.', allowed_promises: [] },
        conversation: [{ direction: 'in', at: '22 Dec 9am', text: f.text }], greetingName: 'Amy',
        order: { order_name: '#28123', channel: 'web', customer_line: 'Packed, going out with the 2pm batch', tracking_no: null, tracking_link: null, expected_ship: '22 Dec, 2pm', expected_delivery: null, delivered_on: null, delivery_late: false, can_change_address: false, ship_state: 'Selangor' },
        allowedDates: ['22 Dec, 2pm', '22 Dec, 6pm'], firmUpdate: '22 Dec, 2pm', note: null, extra: null,
      })
      const d = await ai.draft(prompt)
      const r = await runChecker(ai, ctx(d.body, { language: f.lang }), f.text, ['22 Dec, 2pm'])
      assert.deepEqual(r, { ok: true, reasons: [] }, f.lang)
    }
  })
})
test('AI: the AI check blocking adds "AI check:" reasons; a failing check blocks', async () => {
  let mode: 'block' | 'error' = 'block'
  await withMockAnthropic(() => (mode === 'block' ? msg({ ok: false, reasons: ['sounds rude'] }) : { status: 400, json: { type: 'error', error: { type: 'invalid_request_error', message: 'bad' } } }), async () => {
    const ai = anthropicAi('m')
    const r = await runChecker(ai, ctx(GOOD_EN), 'x', [])
    assert.deepEqual(r, { ok: false, reasons: ['AI check: sounds rude'] })
    mode = 'error'
    const e = await runChecker(ai, ctx(GOOD_EN), 'x', [])
    assert.equal(e.ok, false)
    assert.ok(/AI check couldn't run/.test(e.reasons[0]))
  })
})
test('AI: retries once on a 500, then succeeds', async () => {
  let n = 0
  await withMockAnthropic(() => (++n === 1 ? { status: 500, json: { type: 'error', error: { type: 'api_error', message: 'boom' } } } : msg({ ok: true, reasons: [] })), async (calls) => {
    const r = await anthropicAi('m').check({ body: 'x', language: 'en', orderName: null, allowedPromises: [], allowedDates: [], conversation: '' })
    assert.equal(r.ok, true)
    assert.equal(calls(), 2)
  })
})
test('AI: two failures → AiError with a short reason (shown as "AI couldn\'t draft this")', async () => {
  await withMockAnthropic(() => ({ status: 529, json: { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } } }), async (calls) => {
    await assert.rejects(anthropicAi('m').draft('x'), (e) => e instanceof AiError && /529|Overloaded/.test(e.message))
    assert.equal(calls(), 2)
  })
})
test('AI: 401 is not retried; refusal / max_tokens / bad JSON / empty body are AiErrors', async () => {
  await withMockAnthropic(() => ({ status: 401, json: { type: 'error', error: { type: 'authentication_error', message: 'invalid key' } } }), async (calls) => {
    await assert.rejects(anthropicAi('m').draft('x'), AiError)
    assert.equal(calls(), 1)
  })
  for (const [res, re] of [
    [msg({}, 'refusal'), /declined/], [msg({}, 'max_tokens'), /too long/],
    [{ json: { ...msg({}).json, content: [{ type: 'text', text: 'not json' }] } }, /not valid JSON/],
    [msg({ body: '  ', facts: [], actions: [], promised_update_at: null, needs_person: false, needs_person_reason: null, address: null, missing_address_fields: [] }), /empty reply/],
  ] as const) {
    await withMockAnthropic(() => res, async () => {
      await assert.rejects(anthropicAi('m').draft('x'), (e) => e instanceof AiError && re.test(e.message))
    })
  }
})
test('AI: no API key → a named AiError, no network call', async () => {
  const prev = process.env.ANTHROPIC_API_KEY
  delete process.env.ANTHROPIC_API_KEY
  try {
    await assert.rejects(anthropicAi('m').draft('x'), (e) => e instanceof AiError && /ANTHROPIC_API_KEY/.test(e.message))
  } finally { if (prev !== undefined) process.env.ANTHROPIC_API_KEY = prev }
})
test('prompts: unknown order asks for the number + name, never lists orders; linked order is named once', () => {
  const base = { mode: 'reply' as const, language: 'en' as const, sop: { key: 'x', title: 'X', steps: 's', allowed_promises: [] }, conversation: [], greetingName: null, order: null, allowedDates: [], firmUpdate: 'f', note: null, extra: null }
  const p = draftPrompt(base)
  assert.ok(/ORDER: unknown/.test(p) && /order number and the name on the order/.test(p), p.slice(-800))
  assert.ok(!/recent orders|Ask which order/.test(p), 'no candidates in the prompt')
  const withOrder = draftPrompt({ ...base, order: { order_name: '#27521', channel: 'web', customer_line: 'x', tracking_no: null, tracking_link: null, expected_ship: null, expected_delivery: null, delivered_on: null, delivery_late: false, can_change_address: false, ship_state: null } })
  assert.ok(withOrder.includes('#27521') && /Name the order once/.test(withOrder))
})
test("prompts (A1/A5): no improve step; Wayne's line only while open; banned words listed; rewrite block", () => {
  assert.ok(!FIXED_RULES.includes('until this issue is solved'))
  assert.ok(FIXED_RULES.includes(ALWAYS_HERE_LINE.en))
  for (const w of ['warehouse', 'Flexship', 'courier', 'system', 'staff', 'our team']) assert.ok(FIXED_RULES.includes(w), w)
  assert.ok(!/return courier/.test(FIXED_RULES))
  assert.ok(FIXED_RULES.includes(SIGN_OFF))
  const base = { mode: 'holding' as const, language: 'ms' as const, sop: { key: 'x', title: 'X', steps: 's', allowed_promises: [] }, conversation: [], greetingName: null, order: null, allowedDates: [], firmUpdate: 'f', note: null, extra: null }
  const open = draftPrompt({ ...base, issueOpen: true })
  const closed = draftPrompt({ ...base, issueOpen: false })
  assert.ok(open.includes(ALWAYS_HERE_LINE.ms) && open !== closed)
  const rw = draftPrompt({ ...base, rewrite: { body: 'old body', reasons: ["Doesn't name the order #1"] } })
  assert.ok(/fix ONLY these problems and change nothing else/.test(rw) && rw.includes("Doesn't name the order #1") && rw.includes('old body'))
  assert.ok(/not_customer/.test(CLASSIFIER_SYSTEM))
  assert.ok(/ALLOWED FACTS/.test(CHECKER_SYSTEM) && /ALLOWED LINES/.test(CHECKER_SYSTEM))
})

// ---------- A1: sign-off rule ----------
test('A1: "always be here" allowed only while open; promises to improve always blocked', () => {
  const open = GOOD_EN.replace(SIGN_OFF, `${ALWAYS_HERE_LINE.en}\n\n${SIGN_OFF}`)
  assert.deepEqual(codeCheck(ctx(open, { issueOpen: true })), [], 'open → allowed')
  const closed = codeCheck(ctx(open, { issueOpen: false }))
  assert.ok(closed.some((r) => /always be here/i.test(r)), closed.join('|'))
  const old = codeCheck(ctx(GOOD_EN.replace(SIGN_OFF, "I'll always be here until this issue is solved.\n\n" + SIGN_OFF)))
  assert.ok(old.some((r) => /always be here/i.test(r)), 'the old line on an answered question is blocked too')
  for (const lang of ['ms', 'zh'] as const) {
    const g = lang === 'ms' ? GOOD_MS : GOOD_ZH
    const body = g.replace(SIGN_OFF, `${ALWAYS_HERE_LINE[lang]}\n\n${SIGN_OFF}`)
    assert.deepEqual(codeCheck(ctx(body, { language: lang, issueOpen: true })), [], lang)
    assert.ok(codeCheck(ctx(body, { language: lang, issueOpen: false })).some((r) => /always be here/i.test(r)), lang)
  }
  for (const s of ["We'll keep improving how we handle things like this.", "We'll make our return arrangements smoother going forward.", "We'll keep improving so this doesn't happen again."]) {
    const r = codeCheck(ctx(GOOD_EN.replace('You will get', `${s} You will get`), { issueOpen: true }))
    assert.ok(r.some((x) => /Promises to improve/.test(x)), `${s}: ${r.join('|')}`)
  }
})

// ---------- A2: the linked order is named ----------
test('A2: order number auto-inserted in the first sentence about the order (EN / BM / ZH), then passes', () => {
  const en = 'Hi Tricia,\n\nThanks for your patience. Sorry that your parcel came with only 10 of the 12 pairs. We are checking it now.\n\n' + SIGN_OFF
  const fixed = ensureOrderNamed(en, '#27889', 'en')
  assert.ok(fixed.includes('#27889'), fixed)
  assert.deepEqual(codeCheck(ctx(fixed, { orderName: '#27889', topic: 'missing_item', allowedInstants: [] })), [])
  assert.equal(ensureOrderNamed(fixed, '#27889', 'en'), fixed, 'named once')
  assert.ok(ensureOrderNamed('Hi Sam,\n\nYour order is on its way.\n\n' + SIGN_OFF, '#27521', 'en').includes('Your order #27521 is on its way'))
  const none = ensureOrderNamed('Hi June,\n\nWe are checking this now.\n\n' + SIGN_OFF, '#27804', 'en')
  assert.ok(/About your order #27804: We are checking/.test(none), none)
  assert.ok(ensureOrderNamed('Hai Amy,\n\nPesanan anda sudah siap.\n\n' + SIGN_OFF, '#28123', 'ms').includes('#28123'))
  assert.ok(ensureOrderNamed('您好！\n\n您的包裹已经发出。\n\n' + SIGN_OFF, '#28123', 'zh').includes('#28123'))
  const missing = codeCheck(ctx(GOOD_EN.replace('Your order #28123', 'Your order'), { topic: 'other' }))
  assert.ok(missing.some((r) => /Doesn't name the order #28123/.test(r)), 'named on every topic once linked')
})

// ---------- A3: allowed facts ----------
test('A3: firm update time, store hours (SOP), batches, tracking + J&T/GDEX pass the code check', () => {
  const firm = new Date('2026-12-23T05:00:00Z') // Wed 23 Dec 1pm MYT
  const sop = 'Exchange at our Central Market store, open 10am–10pm daily, including public holidays. Dispatch batches 2pm and 6pm.'
  const body = `Hi Fatimah,\n\nYour order #28123 is with J&T, tracking 630012345678. Exchange at our Central Market store, open 10am–10pm daily. You'll hear from us by Wed 23 Dec, 1pm. 😊\n\n${SIGN_OFF}`
  assert.deepEqual(codeCheck(ctx(body, { allowedInstants: [BATCH_2PM, BATCH_6PM, firm], allowedText: sop, carrier: 'J&T' })), [])
  assert.ok(codeCheck(ctx(body, { allowedInstants: [BATCH_2PM, BATCH_6PM, firm], allowedText: sop, carrier: null })).some((r) => /Mentions/i.test(r)), 'no carrier in the facts → J&T is blocked')
  const g = body.replace('J&T', 'GDEX')
  assert.deepEqual(codeCheck(ctx(g, { allowedInstants: [firm], allowedText: sop, carrier: 'GDEX' })), [])
  const facts = allowedFactsFor({ firm: 'Wed 23 Dec, 1pm', batches: ['Tue 22 Dec, 2pm', 'Tue 22 Dec, 6pm'], status: { tracking_no: '630012345678', tracking_link: 'https://t.example/630012345678', courier: 'J&T' } as never, sopSteps: sop })
  const all = facts.join('\n')
  assert.ok(all.includes('Wed 23 Dec, 1pm') && all.includes('J&T') && all.includes('10am–10pm') && all.includes('630012345678'), all)
})
test('A3: the AI check gets the allowed facts and lines', async () => {
  let seen = ''
  await withMockAnthropic((b) => { seen = JSON.stringify(b.messages); return msg({ ok: true, reasons: [] }) }, async () => {
    const r = await runChecker(anthropicAi('m'), ctx(GOOD_EN, { issueOpen: true, allowedFacts: ['Firm update time: Wed 23 Dec, 1pm', 'SOP facts: open 10am–10pm daily'] }), 'x', [])
    assert.equal(r.ok, true)
  })
  assert.ok(seen.includes('ALLOWED FACTS') && seen.includes('Wed 23 Dec, 1pm') && seen.includes('10am–10pm'), seen.slice(0, 400))
  assert.ok(seen.includes('ALLOWED LINES') && seen.includes(ALWAYS_HERE_LINE.en.replace("'", '')) || seen.includes('always be here'))
})

// ---------- A4 / A5 ----------
test('A4: candidate order numbers never pass; A5: banned words caught', () => {
  const list = `Hi Wayne,\n\nIs it one of your recent orders #25640, #23221 or #23162? Please send us your order number.\n\n${SIGN_OFF}`
  const r = codeCheck(ctx(list, { orderName: null, topic: 'other' }))
  assert.ok(r.some((x) => /#25640/.test(x) && /didn't give us/.test(x)), r.join('|'))
  for (const w of ['our system shows', 'the courier', 'the warehouse', 'Flexship', 'our staff', 'our team']) {
    const b = codeCheck(ctx(GOOD_EN.replace('is packed', `is packed (${w})`)))
    assert.ok(b.some((x) => /Mentions/.test(x)), `${w}: ${b.join('|')}`)
  }
})

// ---------- Not-CS filter ----------
test('filter: Not CS senders and pitches', () => {
  const n = (fromEmail: string, subject = 'Hello', body = '', bulk = false) => notCsReason({ fromEmail, subject, body, bulk })
  assert.equal(n(CS_MAILBOX), `From ${CS_MAILBOX}`)
  assert.equal(n('no-reply@anything.com'), 'No-reply sender')
  assert.equal(n('mailer@shopify.com'), 'From Shopify')
  assert.equal(n('ops@flexship.com.my'), 'From Flexship')
  assert.equal(n('hi@klaviyomail.com'), 'From Klaviyo')
  assert.equal(n('ads@facebookmail.com'), 'From Meta')
  assert.equal(n('seller@tiktokshop.com'), 'From TikTok')
  assert.equal(n('x@shopee.com.my'), 'From Shopee')
  assert.equal(n('track@gdexpress.com'), 'From GDEX')
  assert.equal(n('cs@jtexpress.my'), 'From J&T')
  assert.equal(n('alerts@cimb.com'), 'No-reply sender')
  assert.equal(n('statements@maybank2u.com.my'), 'From a bank')
  assert.equal(n('a@gmail.com', 'Job application – Sales Assistant'), 'Job application')
  assert.equal(n('a@gmail.com', 'Collab', 'Here is our media kit and rate card'), 'Sponsorship / collaboration pitch')
  assert.equal(n('sales@factory.cn', 'Socks', 'We are a leading sock factory with OEM service'), 'Vendor / OEM supplier pitch')
  assert.equal(n('news@brand.com', 'Sale', '', true), 'Newsletter / bulk mail')
  assert.equal(n('amy@gmail.com', 'Where is my order', 'Hi, order #28123?'), null)
  assert.equal(senderKind({ fromEmail: 'x@shopee.com.my', bulk: false }), 'marketplace')
  assert.equal(senderKind({ fromEmail: 'noreply@a.com', bulk: false }), 'no_reply')
  assert.equal(senderKind({ fromEmail: 'amy@gmail.com', bulk: true }), 'bulk')
  assert.equal(senderKind({ fromEmail: 'amy@gmail.com', bulk: false }), 'person')
})

// ---------- order numbers ----------
test('link: order numbers from text (hash first, bare 2xxxx)', () => {
  assert.deepEqual(orderNumbersIn('Order #28123 and # 28124'), { hashed: ['#28123', '#28124'], bare: [] })
  assert.deepEqual(orderNumbersIn('my order 28123 pls, call 0123456789'), { hashed: [], bare: ['#28123'] })
  assert.deepEqual(orderNumbersIn('#28123 also 28123'), { hashed: ['#28123'], bare: [] })
})

// ---------- order by NAME ----------
test('name: normaliser (lowercase, titles off, punctuation ignored, bin/binti/a/l kept)', () => {
  assert.equal(normaliseName('  Mr. Lim  Wei-Jie '), 'lim wei jie')
  assert.equal(normaliseName('Puan Nur Aina binti Rahman'), 'nur aina binti rahman')
  assert.equal(normaliseName('Dato Dr. Rajesh a/l Kumar'), 'rajesh al kumar')
  assert.equal(normaliseName('Ms. Siti, Aminah!'), 'siti aminah')
  assert.equal(normaliseName('ENCIK  Ahmad   bin Ali'), 'ahmad bin ali')
  assert.equal(normaliseName('Tan Mei Ling'), 'tan mei ling', 'Tan is a surname, not a title')
  assert.equal(normaliseName(null), '')
})
test('name: matcher — every word of the shorter name in the other, both 2+ words', () => {
  assert.equal(namesMatch('Aina Rahman', 'Nur Aina binti Rahman'), true)
  assert.equal(namesMatch('Nur Aina binti Rahman', 'aina rahman'), true, 'either way round')
  assert.equal(namesMatch('Mr Lim Wei Jie', 'Lim Wei Jie'), true)
  assert.equal(namesMatch('Lim Wei-Jie', 'LIM WEI JIE'), true)
  assert.equal(namesMatch('Aina', 'Nur Aina binti Rahman'), false, 'a single word never links')
  assert.equal(namesMatch('Aina Rahman', 'Aina'), false)
  assert.equal(namesMatch('Mr Aina', 'Aina Rahman'), false, 'one word once the title is off')
  assert.equal(namesMatch('Aina Rahman', 'Aina Ramli'), false)
  assert.equal(namesMatch('Lim Wei Jie', 'Lim Wei Ming'), false)
  assert.equal(namesMatch('', 'Lim Wei Jie'), false)
})
test('name: company-looking From names are ignored; the written full name comes first', () => {
  for (const n of ['Admin Xyz', 'Info Kedai', 'Aina Shop', 'ABC Trading Sdn Bhd', 'Lim 88', 'Sales Team', 'Ahmad Enterprise']) assert.equal(looksLikeNonPerson(n), true, n)
  for (const n of ['Aina Rahman', 'Lim Wei Jie', 'Nur Aina binti Rahman']) assert.equal(looksLikeNonPerson(n), false, n)
  assert.deepEqual(searchNames('Aina Rahman', 'Lim Wei Jie'), ['aina rahman', 'lim wei jie'])
  assert.deepEqual(searchNames(null, 'ABC Trading Sdn Bhd'), [])
  assert.deepEqual(searchNames(null, 'Info Xocks Fan'), [])
  assert.deepEqual(searchNames('Aina', 'Mr Lim Wei Jie'), ['lim wei jie'], 'a one-word written name is skipped')
  assert.deepEqual(searchNames('Aina Rahman', 'aina rahman'), ['aina rahman'], 'no duplicates')
})

// A db whose order_tracking has nothing (the Shopify fallback decides).
const emptyDb = (() => {
  const chain: Record<string, unknown> = {}
  const p = new Proxy(chain, { get: (_t, k) => (k === 'then' ? (r: (v: unknown) => void) => r({ data: [] }) : () => p) })
  return { from: () => p } as never
})()
const shop = (orders: NamedOrder[], seen: string[] = []) => async (first: string, last: string) => { seen.push(`${first} ${last}`); return orders }
const daysAgo = (d: number) => new Date(NOW.getTime() - d * 86_400_000).toISOString()
test('B3: email / name matches are team-only suggestions, never a link', async () => {
  const seen: string[] = []
  const one = await linkOrder(emptyDb, { subjects: ['Where is my parcel?'], text: 'where is my parcel?', email: 'new@example.test', names: ['aina rahman'], now: NOW },
    { byName: shop([{ name: '#28123', customerName: 'Nur Aina binti Rahman', at: daysAgo(3) }, { name: '#27001', customerName: 'Aina Ramli', at: daysAgo(4) }], seen) })
  assert.deepEqual(one, { orderName: null, orderTrackingId: null, how: 'none', suggestions: ['#28123'] })
  assert.deepEqual(seen, ['aina rahman'])
  const byEmail = await linkOrder(emptyDb, { subjects: ['hello'], text: 'where is my parcel?', email: 'amy@example.test', now: NOW }, { byEmail: async () => ['#28200', '#28100'] })
  assert.deepEqual(byEmail, { orderName: null, orderTrackingId: null, how: 'none', suggestions: ['#28200', '#28100'] }, 'a fresh email from a known address is NOT linked')
  const two = await linkOrder(emptyDb, { subjects: ['hi'], text: 'hi', email: 'new@example.test', names: ['lim wei jie'], now: NOW },
    { byName: shop([{ name: '#28001', customerName: 'Lim Wei Jie', at: daysAgo(10) }, { name: '#28100', customerName: 'Lim Wei Jie', at: daysAgo(2) }]) })
  assert.deepEqual(two.suggestions, ['#28100', '#28001'], 'newest first')
  const old = await linkOrder(emptyDb, { subjects: ['hi'], text: 'hi', email: 'new@example.test', names: ['lim wei jie'], now: NOW }, { byName: shop([{ name: '#25001', customerName: 'Lim Wei Jie', at: daysAgo(91) }]) })
  assert.deepEqual(old.suggestions, [])
  const down = await linkOrder(emptyDb, { subjects: ['hi'], text: 'hi', email: 'new@example.test', names: ['aina rahman'], now: NOW }, { byName: async () => { throw new Error('Shopify 503') } })
  assert.equal(down.how, 'none')
})
test('B2: a number the customer typed links ("customer_gave_number")', async () => {
  const named = await linkOrder(emptyDb, { subjects: ['Did not receive'], text: 'about #28555', email: 'new@example.test', names: ['aina rahman'], now: NOW }, { byName: shop([{ name: '#28123', customerName: 'Aina Rahman', at: daysAgo(3) }]) })
  assert.deepEqual(named, { orderName: '#28555', orderTrackingId: null, how: 'customer_gave_number', suggestions: [] })
  const subj = await linkOrder(emptyDb, { subjects: ['Order #27930'], text: 'please change to black', email: 'x@example.test', now: NOW })
  assert.equal(subj.orderName, '#27930')
  assert.equal(subj.how, 'customer_gave_number', 'a fresh subject with a number (no Re:) is the customer giving it')
})
test('B1: confirmation subjects (Re: / Fwd: / BM / [Xocks]) and a quoted confirmation link the order', async () => {
  for (const [subject, want] of [
    ['Re: Order #28123 confirmed', '#28123'], ['RE: [Xocks] Order #28123', '#28123'], ['Fwd: Pesanan #28123', '#28123'],
    ['Fw: Order #28123 confirmed', '#28123'], ['Balas: Pesanan #28123 disahkan', '#28123'],
  ] as const) assert.equal(confirmationSubjectOrder(subject), want, subject)
  for (const subject of ['Order #28123 confirmed', 'Re: where is my parcel', 'Did not receive order 27804']) assert.equal(confirmationSubjectOrder(subject), null, subject)
  const r = await linkOrder(emptyDb, { subjects: ['Re: Order #28123 confirmed'], text: 'when will it ship?', email: 'amy@example.test', now: NOW }, { byEmail: async () => ['#28200'] })
  assert.deepEqual(r, { orderName: '#28123', orderTrackingId: null, how: 'confirmation_reply', suggestions: [] })
  // Quoted confirmation (Shopify / Klaviyo wording), when the subject was changed.
  const quoted = 'When will it ship?\n\nOn Mon, 21 Dec 2026, Xocks <shop@example.test> wrote:\n> Thank you for your purchase!\n> Order #28124\n> We\'re getting your order ready to be shipped.'
  assert.equal(quotedConfirmationOrder(quoted), '#28124')
  assert.equal(quotedConfirmationOrder('Terima kasih atas pesanan anda! Pesanan #28125'), '#28125')
  assert.equal(quotedConfirmationOrder('感谢您的订购 订单 #28126'), '#28126')
  assert.equal(quotedConfirmationOrder('Where is order #28127?'), null, 'no confirmation wording → not a confirmation')
  const q = await linkOrder(emptyDb, { subjects: ['hello'], text: 'When will it ship?', quotedOrders: ['#28124'], email: 'amy@example.test', now: NOW })
  assert.deepEqual(q, { orderName: '#28124', orderTrackingId: null, how: 'confirmation_reply', suggestions: [] })
  // Parsing: the quote is cut from the stored body but its order number is kept.
  const raw = { id: 'q1', threadId: 't', labelIds: ['INBOX'], payload: { mimeType: 'text/plain', headers: [{ name: 'From', value: 'Amy <amy@example.test>' }, { name: 'Subject', value: 'hello' }], body: { data: b64urlEncode(quoted) } } } as unknown as GmailMessage
  const p = parseGmailMessage(raw)
  assert.ok(!p.body.includes('Order #28124'), p.body)
  assert.equal(p.quotedOrder, '#28124')
  const plain = { ...raw, payload: { ...(raw as never as { payload: object }).payload, body: { data: b64urlEncode('hi, where is my parcel?') } } } as unknown as GmailMessage
  assert.equal(parseGmailMessage(plain).quotedOrder, null)
  assert.deepEqual(customerOrdersIn('Re: Order #28123 confirmed', 'also #28130', ['#28124']).sort(), ['#28123', '#28124', '#28130'])
})
test('B3: fresh email without a number → the checker requires the reply to ask', () => {
  const r = codeCheck(ctx(`Hi Amy,\n\nWe're checking where your parcel is now. 😊\n\n${SIGN_OFF}`, { orderName: null }))
  assert.ok(r.some((x) => /doesn't ask for the order number/.test(x)), r.join('|'))
  assert.deepEqual(codeCheck(ctx(`Hi Amy,\n\nCould you send us your order number and the name on the order? Then we can check it in one go. 😊\n\n${SIGN_OFF}`, { orderName: null })), [])
})


// ---------- the email gate (sender → already replied → AI relevance) ----------
function gp(over: Partial<ReturnType<typeof parseGmailMessage>> = {}) {
  return {
    gmailId: 'g1', threadId: 't1', labelIds: ['INBOX'], fromEmail: 'amy@example.test', fromName: 'Amy Tan', to: CS_MAILBOX,
    subject: 'Where is my order', sentAt: NOW.toISOString(), rfcMessageId: '<m1@x>', references: null,
    body: 'Hi, where is my order #28123?', hasAttachments: false, attachmentNames: [], bulk: false, autoReply: false, ...over,
  }
}
function gateCtx(decision: RelevanceResult | Error, newestOurs = false) {
  const calls = { ai: 0, thread: 0, input: null as null | { subject: string; text: string } }
  return {
    calls,
    ctx: {
      ai: { relevance: async (i: { subject: string; text: string }) => { calls.ai++; calls.input = i; if (decision instanceof Error) throw decision; return decision } },
      threadNewestIsOurs: async () => { calls.thread++; return newestOurs },
    },
  }
}
const IMPORT: RelevanceResult = { decision: 'import', note: 'Order status question' }

test('gate a: sender skips come first (no Gmail thread read, no AI)', async () => {
  const cases: [Partial<ReturnType<typeof gp>>, string][] = [
    [{ fromEmail: CS_MAILBOX }, 'Our own address'],
    [{ labelIds: ['SENT'] }, 'Our own address'],
    [{ fromEmail: 'wayne@xocks.co' }, 'Our own address'],
    [{ fromEmail: 'noreply@shop.example' }, 'No-reply sender'],
    [{ fromEmail: 'orders@shopee.com.my' }, 'Marketplace notification'],
    [{ bulk: true }, 'Mailing list / bulk mail'],
    [{ autoReply: true }, 'Automatic reply'],
    [{ subject: 'Out of Office: back on Monday' }, 'Automatic reply'],
    [{ subject: 'Automatic reply: Order #28123' }, 'Automatic reply'],
  ]
  for (const [over, note] of cases) {
    const { calls, ctx } = gateCtx(IMPORT, true)
    const r = await gateMessage(gp(over), ctx)
    assert.deepEqual(r, { import: false, reason: 'sender', note }, JSON.stringify(over))
    assert.equal(calls.thread, 0); assert.equal(calls.ai, 0)
  }
  assert.equal(senderSkip(gp({ subject: 'Re: out of office socks design?' })), null) // not at the start: a person
  assert.equal(senderSkip(gp()), null)
})

test('gate b: newest message in the thread is ours → already replied (no AI)', async () => {
  const { calls, ctx } = gateCtx(IMPORT, true)
  assert.deepEqual(await gateMessage(gp(), ctx), { import: false, reason: 'already_replied', note: 'We already replied in this thread' })
  assert.equal(calls.thread, 1); assert.equal(calls.ai, 0)
  const meta = (id: string, at: number, from: string, labels: string[] = ['INBOX']): GmailMessage => ({ id, threadId: 't', labelIds: labels, internalDate: String(at), payload: { headers: [{ name: 'From', value: from }] } })
  assert.equal(newestIsOurs({ messages: [meta('a', 1, 'amy@example.test'), meta('b', 2, `Xocks <${CS_MAILBOX}>`, ['SENT'])] }), true)
  assert.equal(newestIsOurs({ messages: [meta('a', 1, `Xocks <${CS_MAILBOX}>`, ['SENT']), meta('b', 2, 'amy@example.test')] }), false)
  // An unsent draft of ours is not a reply; neither is trash.
  assert.equal(newestIsOurs({ messages: [meta('a', 1, 'amy@example.test'), meta('b', 3, CS_MAILBOX, ['DRAFT'])] }), false)
  assert.equal(newestIsOurs({ messages: [meta('a', 1, 'amy@example.test'), meta('b', 3, CS_MAILBOX, ['TRASH'])] }), false)
})

test('gate c: AI skip → not CS; import / unsure / AI error → import', async () => {
  let g = gateCtx({ decision: 'skip', note: 'Supplier pitch for yarn' })
  assert.deepEqual(await gateMessage(gp({ fromEmail: 'sales@yarnfactory.example', subject: 'Best yarn prices' }), g.ctx), { import: false, reason: 'not_cs', note: 'Supplier pitch for yarn' })
  assert.equal(g.calls.thread, 1); assert.equal(g.calls.ai, 1)
  g = gateCtx(IMPORT)
  assert.deepEqual(await gateMessage(gp(), g.ctx), { import: true, note: null })
  g = gateCtx({ decision: 'unsure', note: 'Hard to tell' })
  assert.deepEqual(await gateMessage(gp(), g.ctx), { import: true, note: 'AI unsure: imported for a person to check' })
  g = gateCtx(new Error('AI down'))
  assert.deepEqual(await gateMessage(gp(), g.ctx), { import: true, note: 'AI check failed: imported for a person to check' })
  // The AI sees the subject and only the first 1,500 characters.
  g = gateCtx(IMPORT)
  await gateMessage(gp({ body: 'x'.repeat(5000) }), g.ctx)
  assert.equal(g.calls.input!.text.length, 1500)
})

test('gate c: OEM enquiry → import; consignment store → skip (prompt rules + mocked model)', async () => {
  assert.ok(/custom \/ OEM socks/i.test(GATE_SYSTEM) && /consignment or stockist store/i.test(GATE_SYSTEM) && /unsure/.test(GATE_SYSTEM))
  assert.equal(CS_GATE_MODEL, 'claude-haiku-5-5')
  await withMockAnthropic((b) => {
    assert.equal(b.model, 'claude-haiku-5-5')
    assert.ok(b.system.includes('OEM'))
    const c = b.messages[0].content
    assert.ok(c.length < 2000)
    return msg(/consignment/i.test(c) ? { decision: 'skip', note: 'Consignment store stock update' } : { decision: 'import', note: 'Custom socks enquiry' })
  }, async (calls) => {
    const ai = anthropicAi('claude-sonnet-5-5')
    const oem = await gateMessage(gp({ subject: 'Custom socks with our company logo', body: 'Can you make 200 pairs with our logo for an event?' }), { ai, threadNewestIsOurs: async () => false })
    assert.deepEqual(oem, { import: true, note: null })
    const store = await gateMessage(gp({ fromEmail: 'kedai@store.example', subject: 'Consignment sales November', body: 'Hi, here is our consignment stock count and sales for November.' }), { ai, threadNewestIsOurs: async () => false })
    assert.deepEqual(store, { import: false, reason: 'not_cs', note: 'Consignment store stock update' })
    assert.equal(calls(), 2)
  })
})

test('gate: the AI note never carries the email text, emails or phone numbers', () => {
  const text = 'Hello we are Shenzhen Best Knitting Machine Company with great offers'
  assert.equal(safeNote('Shenzhen Best Knitting Machine Company pitch', text, 'Not a customer-service enquiry'), 'Not a customer-service enquiry')
  assert.equal(safeNote('Contact ali@example.test now', text, 'F'), 'F')
  assert.equal(safeNote('Call 012-345 6789', text, 'F'), 'F')
  assert.equal(safeNote('Supplier pitch', text, 'F'), 'Supplier pitch')
  assert.equal(safeNote('x'.repeat(300), text, 'F').length, 140)
  assert.equal(safeNote('', text, 'F'), 'F')
})

// ---------- MIME ----------
test('mime: parse a Gmail message, strip quotes, detect bulk', () => {
  const m = parseGmailMessage({
    id: 'g1', threadId: 't1', internalDate: String(NOW.getTime()),
    payload: {
      mimeType: 'multipart/alternative',
      headers: [{ name: 'From', value: 'Amy Tan <Amy@Example.test>' }, { name: 'Subject', value: 'Order' }, { name: 'Message-ID', value: '<m1@x>' }, { name: 'List-Unsubscribe', value: '<x>' }],
      parts: [{ mimeType: 'text/plain', body: { data: b64urlEncode('Where is it?\n\nOn Mon, X wrote:\n> old') } }],
    },
  })
  assert.equal(m.fromEmail, 'amy@example.test')
  assert.equal(m.fromName, 'Amy Tan')
  assert.equal(m.body, 'Where is it?')
  assert.equal(m.bulk, true)
  assert.equal(m.autoReply, false)
  assert.equal(m.rfcMessageId, '<m1@x>')
  const auto = parseGmailMessage({ id: 'g2', threadId: 't2', payload: { headers: [{ name: 'From', value: 'a@b.test' }, { name: 'Auto-Submitted', value: 'auto-replied' }], body: { data: b64urlEncode('Away') } } })
  assert.equal(auto.autoReply, true)
  assert.equal(stripQuoted('Hi\n-----Original Message-----\nold'), 'Hi')
})
test('mime: a reply is in the thread, from the CS mailbox, UTF-8 safe', () => {
  const raw = buildReplyRaw({ from: CS_MAILBOX, to: 'amy@example.test', subject: '订单', inReplyTo: '<m1@x>', references: '<m0@x>', body: '您好 😊\n— Xocks Team' })
  const d = decodeRaw(raw)
  assert.equal(d.headers['in-reply-to'], '<m1@x>')
  assert.equal(d.headers.references, '<m0@x> <m1@x>')
  assert.ok(d.headers.from.includes(CS_MAILBOX))
  assert.equal(d.body, '您好 😊\n— Xocks Team')
  assert.equal(replySubject('Re: x'), 'Re: x')
  assert.equal(replySubject(''), 'Re: Your Xocks order')
})

// ---------- OAuth state ----------
test('gmail: OAuth state is signed and bound to the cookie', () => {
  process.env.CRON_SECRET ||= 'test-secret'
  const s = signState('nonce123')
  assert.equal(verifyState(s, s), true)
  assert.equal(verifyState(s, 'other'), false)
  const forged = 'nonce123.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'
  assert.equal(verifyState(forged, forged), false)
  assert.equal(verifyState(null, s), false)
})

// ---------- times, overdue, stats ----------
test('time: next batches skip Sunday; firm time is in working hours', () => {
  const sat5pm = new Date('2026-12-26T09:00:00Z') // Sat 26 Dec 5pm MYT
  const b = nextBatches(sat5pm, ['14:00', '18:00'], 3)
  assert.ok(b.length > 0 && b.every((d) => mytDow(d) !== 0))
  const f = addWorkingHours(sat5pm, 4) // 2h Sat, skip Sunday, 2h Monday → 11am Mon
  assert.equal(f.toISOString(), '2026-12-28T03:00:00.000Z')
})
// A promise counts only with the time a sent reply set it (promise_set): SET = 21 Dec 5pm MYT.
const SET = '2026-12-21T09:00:00Z'
test('escalate: overdue when a promise set by a sent reply has passed', () => {
  const r = overdueReason({ status: 'needs_person', promised_update_at: '2026-12-22T01:00:00Z', last_customer_at: '2026-12-21T08:00:00Z', last_reply_at: SET }, NOW, { firstReplyHours: 4 }, SET)
  assert.match(r!, /Promised an update/)
  assert.equal(overdueReason({ status: 'done', promised_update_at: '2026-12-22T01:00:00Z', last_customer_at: null, last_reply_at: SET }, NOW, { firstReplyHours: 4 }, SET), null)
})
test('escalate: a live promise in the future → not overdue, even past the first-reply window', () => {
  const c = { status: 'needs_person' as const, promised_update_at: '2026-12-22T05:00:00Z', last_customer_at: '2026-12-21T01:00:00Z', last_reply_at: SET }
  assert.equal(promiseInFuture(c, NOW, SET), true)
  assert.equal(overdueReason(c, NOW, { firstReplyHours: 4 }, SET), null)
  // Once the promise has passed it is overdue again.
  assert.match(overdueReason(c, new Date('2026-12-22T05:01:00Z'), { firstReplyHours: 4 }, SET)!, /Promised an update/)
})
test('escalate: overdue episode starts at the latest of last customer message and a PAST live promise, never a future one', () => {
  const c = { promised_update_at: '2026-12-22T05:00:00Z', last_customer_at: '2026-12-22T01:00:00Z', last_reply_at: SET }
  assert.equal(overdueEpisodeStart(c, NOW, SET), Date.parse('2026-12-22T01:00:00Z'))
  assert.equal(overdueEpisodeStart(c, new Date('2026-12-22T06:00:00Z'), SET), Date.parse('2026-12-22T05:00:00Z'))
  assert.equal(overdueEpisodeStart({ promised_update_at: '2026-12-22T05:00:00Z', last_customer_at: null, last_reply_at: SET }, NOW, SET), null)
  // Different timestamp formats compare as times, not strings.
  assert.equal(overdueEpisodeStart({ promised_update_at: '2026-12-22T01:30:00+00:00', last_customer_at: '2026-12-22T01:00:00.000Z', last_reply_at: SET }, NOW, SET), Date.parse('2026-12-22T01:30:00Z'))
  // A draft-time promise (no promise_set) never starts an episode.
  assert.equal(overdueEpisodeStart({ promised_update_at: '2026-12-22T01:30:00Z', last_customer_at: '2026-12-22T01:00:00Z', last_reply_at: null }, NOW, null), Date.parse('2026-12-22T01:00:00Z'))
})

// ---------- promises (#28148 fix, 28 Dec 2026) ----------
// #28148 timeline, 24 Dec 2026 MYT: draft v1 08:16 (13:00 time on the draft only), hand reply 09:55.
const T = (hhmm: string, day = '24') => new Date(`2026-12-${day}T${hhmm}:00+08:00`)
test('promise rule 1: a draft keeps its time as a fact; it counts only if the SENT text names it', () => {
  const facts = promiseFact(T('13:00').toISOString())
  assert.equal(draftPromise(facts)!.toISOString(), T('13:00').toISOString())
  assert.equal(draftPromise([]), null)
  // Holding reply that names the time → the draft's time becomes the promise.
  const holding = 'Hi Ms Loh,\n\nThanks for waiting. We\u2019re checking this and will update you by Thu 24 Dec, 1pm.\n\n— Xocks Team'
  assert.deepEqual(promiseAfterReply(holding, T('08:30'), T('13:00')), { at: T('13:00'), how: 'draft' })
  // Since PR 138 a reply draft never tells the customer the time: nothing is promised.
  const v1 = 'Hi Ms Loh,\n\nNo problem, we can change your order #28148 to black.\n\n— Xocks Team'
  assert.deepEqual(promiseAfterReply(v1, T('08:30'), T('13:00')), { at: null, how: 'none' })
  // A person edited the time out in Gmail before sending → not a promise.
  assert.equal(promiseAfterReply(holding.replace('by Thu 24 Dec, 1pm', 'soon'), T('08:30'), T('13:00')).at, null)
  // Other day, same clock time → not the same promise.
  assert.equal(textStatesInstant('We will update you by Fri 25 Dec, 1pm.', T('13:00'), T('08:30')), false)
  assert.equal(textStatesInstant('We will update you by 1pm today.', T('13:00'), T('08:30')), true)
  assert.equal(textStatesInstant('We will update you by 1pm.', T('13:00'), T('08:30')), true, 'no day named = the send day')
  assert.equal(textStatesInstant('Kami akan maklumkan sebelum Khamis 24 Dis, 1 petang.', T('13:00'), T('08:30')), true)
  assert.equal(textStatesInstant('我们会在12月24日下午1点前回复您。', T('13:00'), T('08:30')), true)
})
test('promise rule 2: any reply clears the promise unless it states a new update time', () => {
  // The 09:55 hand reply in #28148 gives no time → cleared.
  assert.equal(promiseAfterReply('Hi Ms Loh, sure, we can change it to black. Please send it back to us.\n\nRegards', T('09:55'), null).at, null)
  // A hand reply that promises a time → that time is the promise.
  assert.equal(statedPromise("I'll get back to you by Thu 2pm with the tracking.", T('10:00', '22'))!.toISOString(), T('14:00').toISOString())
  assert.equal(statedPromise('Kami akan maklumkan esok sebelum 3 petang.', T('10:00', '22'))!.toISOString(), T('15:00', '23').toISOString())
  assert.equal(statedPromise('我们会在明天下午3点前回复您。', T('10:00', '22'))!.toISOString(), T('15:00', '23').toISOString())
  // A time that isn't an update promise (no update word), or is in the past, is not a promise.
  assert.equal(statedPromise('Your parcel went out with the 2pm batch.', T('15:00')), null)
  assert.equal(statedPromise('We replied to you at 9am yesterday.', T('15:00')), null)
  // Times in the quoted history (the customer's or our older message) don't count.
  const quoted = 'Noted with thanks.\n\nOn Wed, 24 Dec 2026 at 08:16, Ms Loh <x@example.test> wrote:\n> We will update you by 1pm today.'
  assert.equal(promiseAfterReply(quoted, T('09:55'), null).at, null)
})
test('promise rule 4: overdue only for a promise a sent reply set, with no reply after it', () => {
  // #28148: promised_update_at 13:00 written by the draft (no promise_set), hand reply 09:55 → at 13:01 not overdue.
  const loh = { status: 'replied' as const, promised_update_at: T('13:00').toISOString(), last_customer_at: T('08:10').toISOString(), last_reply_at: T('09:55').toISOString() }
  assert.equal(overdueReason({ ...loh, status: 'needs_person' }, T('13:01'), { firstReplyHours: 4 }, null), null)
  assert.equal(livePromise(loh, null), null)
  // The same promise set by a reply at 08:30, but answered again at 09:55 → no longer live.
  assert.equal(livePromise(loh, T('08:30').toISOString()), null)
  // Set by the 09:55 reply itself, nothing after → live.
  assert.equal(livePromise(loh, T('09:55').toISOString()), T('13:00').getTime())
  // promise_set body round-trip.
  assert.deepEqual(parsePromiseSet(promiseSetBody(T('13:00'), T('09:55'), 'stated in the reply typed in Gmail')), { promise: T('13:00').toISOString(), setAt: T('09:55').toISOString() })
})
test('promise rule 3: a new customer message after our reply restarts the first-reply clock; no old promise comes back', () => {
  const c = { status: 'new' as const, promised_update_at: null, last_customer_at: T('12:25').toISOString(), last_reply_at: T('09:55').toISOString() }
  assert.equal(overdueReason(c, T('13:01'), { firstReplyHours: 4 }, null), null)
  assert.equal(overdueReason(c, T('16:24'), { firstReplyHours: 4 }, null), null)
  assert.match(overdueReason(c, T('17:01'), { firstReplyHours: 4 }, null)!, /No reply within 4 working hours/)
})
test('promise: a SENT holding reply "by Thu 2pm" still alerts if nothing follows by Thu 2pm', () => {
  const sentAt = T('10:00', '22') // Tue 22 Dec
  const body = 'Hi Amy,\n\nSorry for the wait. We\u2019ll update you by Thu 2pm.\n\n— Xocks Team'
  const r = promiseAfterReply(body, sentAt, T('14:00'))
  assert.equal(r.how, 'draft')
  const c = { status: 'needs_person' as const, promised_update_at: r.at!.toISOString(), last_customer_at: T('09:00', '22').toISOString(), last_reply_at: sentAt.toISOString() }
  assert.equal(overdueReason(c, T('13:59'), { firstReplyHours: 4 }, sentAt.toISOString()), null)
  assert.match(overdueReason(c, T('14:01'), { firstReplyHours: 4 }, sentAt.toISOString())!, /Promised an update by 24 Dec, 2pm/)
})
test('hand reply: sentDraftOf returns the newest approved draft the sent text came from', () => {
  const a = { status: 'approved' as const, version: 1, body: 'Hi Amy,\n\nYour order #28123 is packed and goes out with the 2pm batch.\n\n— Xocks Team' }
  const b = { ...a, version: 2 }
  assert.equal(sentDraftOf(a.body, [a, b])!.version, 2)
  assert.equal(sentDraftOf('Totally different text', [a]), null)
})
test('stats: ready for auto = ≥20 decided, ≥95% unchanged, 0 blocked in 7 days', () => {
  const row = (status: string, edited = false, ok = true, daysAgo = 1) => ({ topic: 'where_is_my_order', kind: 'reply', status, edited, checker_ok: ok, created_at: new Date(NOW.getTime() - daysAgo * 86400_000).toISOString() })
  const ready = Array.from({ length: 20 }, () => row('approved'))
  assert.equal(topicStats(ready, {}, NOW)[0].readyForAuto, true)
  assert.match(topicStats(ready.slice(0, 19), {}, NOW)[0].whyNot!, /19\/20/)
  assert.match(topicStats([...ready.slice(0, 18), row('approved', true), row('approved', true)], {}, NOW)[0].whyNot!, /90% approved unchanged/)
  assert.match(topicStats([...ready, row('blocked', false, false, 2)], {}, NOW)[0].whyNot!, /1 blocked/)
  assert.equal(topicStats([...ready, row('blocked', false, false, 9)], {}, NOW)[0].readyForAuto, true)
})
test('settings: defaults (testing mode, enabled, not paused, 4h, Sonnet 5.5)', () => {
  assert.deepEqual({ ...settings, bank: undefined }, { enabled: true, sendMode: 'gmail_draft', paused: false, escalationEmails: [], model: 'claude-sonnet-5-5', firstReplyHours: 4, bank: undefined, companyPhones: [] })
  assert.equal(csSettingsFromRows([{ key: 'cs_send_mode', value: 'weird' }]).sendMode, 'gmail_draft')
  assert.equal(csSettingsFromRows([{ key: 'cs_first_reply_hours', value: '500' }]).firstReplyHours, 4)
})

// ---------- address ----------
test('address: states and missing parts', () => {
  assert.deepEqual(myState('WP Kuala Lumpur'), { code: 'KUL', name: 'Kuala Lumpur' })
  assert.deepEqual(myState('Pulau Pinang'), { code: 'PNG', name: 'Penang' })
  assert.equal(myState('Bangkok'), null)
  assert.deepEqual(missingParts({ name: 'A', phone: '012', address1: '', address2: '', city: 'PJ', zip: '4', province: 'Narnia' }), ['unit/house no.', 'street', 'postcode', 'state'])
  assert.ok(fmtAddress({ name: 'Amy', phone: '0123', address1: '1 Jalan A', address2: '', city: 'PJ', zip: '47300', province: 'Selangor' }).includes('47300'))
})

// ---------- Flexship edit form (mock page) ----------
const EDIT_PAGE = `<html><body>
<form action="https://flexship.example/index.php?route=account/order/edit" method="post">
  <input type="hidden" name="order_id" value="555">
  <input type="hidden" name="transaction_type" value="0">
  <input name="shipping_name" value="Amy Tan">
  <input name="shipping_telephone" value="0123456789">
  <textarea name="shipping_address">9 Jalan Lama</textarea>
  <input name="shipping_postcode" value="50000">
  <input name="shipping_city" value="Kuala Lumpur">
  <select name="shipping_country_id"><option value="">--</option><option value="129" selected>Malaysia</option><option value="188">Singapore</option></select>
  <select name="shipping_zone_id"><option value="0">--</option><option value="1971" selected>Kuala Lumpur</option><option value="1978">Selangor</option></select>
  <input name="product[0][product_id]" value="SKU-RED-M">
  <input name="product[0][quantity]" value="2">
  <input name="product[1][product_id]" value="SKU-BLU-L">
  <input name="product[1][quantity]" value="1">
  <select name="order_status_id"><option value="1" selected>Pending</option><option value="2">Processing</option></select>
  <input type="checkbox" name="cod" value="1">
  <input type="submit" value="Save">
</form>
<script>$.ajax({url:'index.php?route=account/account/country&country_id=' + v})</script>
</body></html>`
const ZONES = JSON.stringify({ zone: [{ zone_id: 1971, name: 'W.P. Kuala Lumpur' }, { zone_id: 1978, name: 'Selangor' }, { zone_id: 1980, name: 'Pulau Pinang' }] })
const NEW = { name: 'Amy Tan', phone: '0129998888', address: '12 Jalan Baru 3, Taman Indah', postcode: '47300', city: 'Petaling Jaya', state: 'Selangor' }

function mockFlexship(opts: { zones?: string; infoShowsNew?: boolean; orderId?: string } = {}) {
  const submitted: [string, string][][] = []
  const opened: string[] = []
  const client: FlexshipEditClient = {
    openPage: async (path) => {
      opened.push(path)
      if (path.includes('account/order/edit')) return { url: path, html: opts.orderId ? EDIT_PAGE.replace('name="order_id" value="555"', `name="order_id" value="${opts.orderId}"`) : EDIT_PAGE }
      if (path.includes('country_id=')) return { url: path, html: opts.zones ?? ZONES }
      if (path.includes('account/order/info')) return { url: path, html: opts.infoShowsNew === false || !submitted.length ? '<p>9 Jalan Lama 50000</p>' : `<p>${NEW.address} ${NEW.postcode} ${NEW.city}</p>` }
      throw new Error(`unexpected ${path}`)
    },
    submitForm: async (p, pairs) => { submitted.push(pairs); return { url: p, html: 'ok' } },
  }
  return { client, submitted, opened }
}

test('flexship edit: the edit page order_id is the digits after the last "-" of the DO id', () => {
  // Checked on live Flexship: DO elg1-3388622 → account/order/edit&order_id=3388622.
  assert.equal(flexshipEditOrderId('elg1-3388622'), '3388622')
  // Real DO ids read by the order tracker (prod order_tracking_events, 2026-12-22; all 315 are elg1-<digits>).
  for (const [doId, id] of [
    ['elg1-3314678', '3314678'], ['elg1-3271142', '3271142'], ['elg1-3314354', '3314354'], ['elg1-3380307', '3380307'],
    ['elg1-3387241', '3387241'], ['elg1-3343178', '3343178'], ['elg1-3326070', '3326070'], ['elg1-3365676', '3365676'],
    ['elg1-3363293', '3363293'], ['elg1-3328712', '3328712'], ['elg1-3387111', '3387111'], ['elg1-3381793', '3381793'],
  ]) assert.equal(flexshipEditOrderId(doId), id, doId)
  // Test fixtures and edge cases.
  assert.equal(flexshipEditOrderId('DO-90001'), '90001')
  assert.equal(flexshipEditOrderId(' elg1-3388622 '), '3388622')
  assert.equal(flexshipEditOrderId('3388622'), '3388622')
  assert.equal(flexshipEditOrderId('#3388622'), '3388622')
  assert.equal(flexshipEditOrderId('elg1-'), '')
  assert.equal(flexshipEditOrderId('abc'), '')
})
test('flexship edit: elg1-3388622 opens order_id=3388622 (not 13388622) and saves', async () => {
  const { client, submitted, opened } = mockFlexship({ orderId: '3388622' })
  const r = await changeFlexshipAddress(client, 'elg1-3388622', NEW)
  assert.equal(r.ok, true)
  assert.ok(opened[0].includes('account/order/edit&order_id=3388622&'), opened[0])
  assert.ok(!opened.some((p) => p.includes('13388622')))
  assert.equal(submitted.length, 1)
  assert.equal(submitted[0].find(([k]) => k === 'order_id')?.[1], '3388622')
})
test('flexship edit: parse the whole form (products, qty, status kept; checkbox off skipped)', () => {
  const p = parseEditForm(EDIT_PAGE)
  assert.ok(p.ok)
  if (!p.ok) return
  const names = p.data.pairs.map(([n]) => n)
  assert.ok(names.includes('product[1][quantity]'))
  assert.ok(!names.includes('cod'))
  assert.equal(p.data.zoneRoute, 'account/account/country')
  assert.ok(!parseEditForm('<form action="x"><input name="a"></form>').ok)
})
test('flexship edit: Pending → saved; ONLY shipping_* change; products/qty unchanged; verified', async () => {
  const { client, submitted } = mockFlexship()
  const r = await changeFlexshipAddress(client, 'DO-555', NEW)
  assert.deepEqual(r, { ok: true, old: { name: 'Amy Tan', phone: '0123456789', address: '9 Jalan Lama', postcode: '50000', city: 'Kuala Lumpur' } })
  assert.equal(submitted.length, 1)
  const before = (parseEditForm(EDIT_PAGE) as { ok: true; data: { pairs: [string, string][] } }).data.pairs
  const changed = changedFields(before, submitted[0])
  assert.ok(changed.length > 0 && changed.every((n) => ADDRESS_FIELDS.has(n)), changed.join(','))
  const get = (n: string) => submitted[0].find(([k]) => k === n)?.[1]
  assert.equal(get('product[0][product_id]'), 'SKU-RED-M')
  assert.equal(get('product[0][quantity]'), '2')
  assert.equal(get('product[1][quantity]'), '1')
  assert.equal(get('order_status_id'), '1')
  assert.equal(get('shipping_zone_id'), '1978')
  assert.equal(get('shipping_country_id'), '129')
  assert.equal(get('shipping_address'), NEW.address)
})
test('flexship edit: state not matched → nothing submitted', async () => {
  const { client, submitted } = mockFlexship()
  const r = await changeFlexshipAddress(client, '555', { ...NEW, state: 'Narnia' })
  assert.equal(r.ok, false)
  assert.equal(submitted.length, 0)
  if (!r.ok) assert.equal(r.submitted, false)
  // Two zones with the same name → no exact match → no submit.
  const dup = mockFlexship({ zones: JSON.stringify({ zone: [{ zone_id: 1, name: 'Selangor' }, { zone_id: 2, name: 'Selangor' }] }) })
  const r2 = await changeFlexshipAddress(dup.client, '555', NEW)
  assert.equal(r2.ok, false)
  assert.equal(dup.submitted.length, 0)
})
test('flexship edit: a different order id on the page / no DO id → nothing submitted', async () => {
  const { client, submitted } = mockFlexship()
  assert.equal((await changeFlexshipAddress(client, '999', NEW)).ok, false)
  assert.equal((await changeFlexshipAddress(client, 'abc', NEW)).ok, false)
  assert.equal(submitted.length, 0)
})
test('flexship edit: saved but the info page does not show it → submitted, not verified', async () => {
  const { client, submitted } = mockFlexship({ infoShowsNew: false })
  const r = await changeFlexshipAddress(client, '555', NEW)
  assert.equal(r.ok, false)
  if (!r.ok) assert.equal(r.submitted, true)
  assert.equal(submitted.length, 1)
})
test('flexship edit: zone matching uses state aliases', () => {
  const z = [{ id: '1', name: 'W.P. Kuala Lumpur' }, { id: '2', name: 'Pulau Pinang' }]
  assert.equal(matchZone(z, 'Kuala Lumpur')?.id, '1')
  assert.equal(matchZone(z, 'Penang')?.id, '2')
  assert.equal(matchZone(z, 'Johor'), null)
})

// ── sendReply: never send twice ───────────────────────────────────────────────────────────
function fakeSendGmail(opts: {
  /** What each send attempt does: 'ok', 'timeout_sent' (delivered, then the request times out), 'timeout', 'e429', 'e500', 'e500_sent', 'e400'. */
  attempts: string[]
  /** Gmail replaces our Message-ID on the stored copy. */
  replaceMessageId?: boolean
  threadFails?: boolean
}) {
  const sends: string[] = []
  const thread: GmailMessage[] = [{ id: 'm-in', threadId: 't1', labelIds: ['INBOX'], internalDate: '1', payload: { headers: [{ name: 'Message-ID', value: '<in@x>' }] } }]
  const full = new Map<string, GmailMessage>()
  let n = 0
  const deliver = (raw: string) => {
    const d = decodeRaw(raw)
    const id = `sent-${++n}`
    const mid = opts.replaceMessageId ? `<gmail-${n}@mail.gmail.com>` : d.headers['message-id']
    const m: GmailMessage = { id, threadId: 't1', labelIds: ['SENT'], internalDate: String(Date.now()), payload: { mimeType: 'text/plain', headers: [{ name: 'Message-ID', value: mid }], body: { data: b64urlEncode(d.body) } } }
    thread.push({ ...m, payload: { headers: m.payload!.headers } })
    full.set(id, m)
    return id
  }
  const gmail = {
    async send(_t: string, raw: string) {
      const a = opts.attempts[sends.length] ?? 'ok'
      sends.push(raw)
      if (a === 'ok') return { id: deliver(raw), threadId: 't1' }
      if (a === 'timeout_sent') { deliver(raw); throw Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' }) }
      if (a === 'timeout') throw Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' })
      if (a === 'e500_sent') { deliver(raw); throw new GmailError(500, 'Gmail 500: Backend Error') }
      if (a === 'e500') throw new GmailError(500, 'Gmail 500: Backend Error')
      if (a === 'e429') throw new GmailError(429, 'Gmail 429: Rate limit')
      throw new GmailError(400, 'Gmail 400: Invalid To header')
    },
    async getThread(id: string) {
      if (opts.threadFails) throw new Error('Gmail 503')
      return { id, messages: thread }
    },
    async getMessage(id: string) { const m = full.get(id); if (!m) throw new Error('no message'); return m },
  } as unknown as GmailApi
  return { gmail, sends }
}
const SEND_CONV = { gmail_thread_id: 't1', customer_email: 'buyer@example.com', subject: 'Sizes?' } as unknown as CsConversation
const SEND_MSGS = [{ gmail_message_id: 'm-in', direction: 'in', rfc_message_id: '<in@x>' }] as unknown as CsMessage[]
const SEND_BODY = 'Hi! Our socks fit EU 39–44.\n\n— Xocks Team'

test('sendReply: first send "times out" but was sent → found by Message-ID, NO second send', async () => {
  const f = fakeSendGmail({ attempts: ['timeout_sent'] })
  const r = await sendReply(f.gmail, SEND_CONV, SEND_MSGS, SEND_BODY)
  assert.equal(f.sends.length, 1)
  assert.equal(r.id, 'sent-1')
  assert.match(decodeRaw(f.sends[0]).headers['message-id'], /^<xcms-[0-9a-f-]{36}@[^>]+>$/)
})
test('sendReply: timed out and sent, Gmail replaced the Message-ID → found by body, NO second send', async () => {
  const f = fakeSendGmail({ attempts: ['timeout_sent'], replaceMessageId: true })
  const r = await sendReply(f.gmail, SEND_CONV, SEND_MSGS, SEND_BODY)
  assert.equal(f.sends.length, 1)
  assert.equal(r.id, 'sent-1')
})
test('sendReply: 5xx but the message was created → NO second send', async () => {
  const f = fakeSendGmail({ attempts: ['e500_sent'] })
  assert.equal((await sendReply(f.gmail, SEND_CONV, SEND_MSGS, SEND_BODY)).id, 'sent-1')
  assert.equal(f.sends.length, 1)
})
test('sendReply: timed out and NOT in the thread → one retry, same Message-ID', async () => {
  const f = fakeSendGmail({ attempts: ['timeout', 'ok'] })
  const r = await sendReply(f.gmail, SEND_CONV, SEND_MSGS, SEND_BODY)
  assert.equal(f.sends.length, 2)
  assert.equal(r.id, 'sent-1')
  assert.equal(decodeRaw(f.sends[0]).headers['message-id'], decodeRaw(f.sends[1]).headers['message-id'])
})
test('sendReply: 429 / 500 with nothing created → one retry; a second failure throws (no third send)', async () => {
  const a = fakeSendGmail({ attempts: ['e429', 'ok'] })
  await sendReply(a.gmail, SEND_CONV, SEND_MSGS, SEND_BODY)
  assert.equal(a.sends.length, 2)
  const b = fakeSendGmail({ attempts: ['e500', 'e500', 'ok'] })
  await assert.rejects(sendReply(b.gmail, SEND_CONV, SEND_MSGS, SEND_BODY), /500/)
  assert.equal(b.sends.length, 2)
})
test('sendReply: a clear refusal (400) is not retried', async () => {
  const f = fakeSendGmail({ attempts: ['e400', 'ok'] })
  await assert.rejects(sendReply(f.gmail, SEND_CONV, SEND_MSGS, SEND_BODY), /400/)
  assert.equal(f.sends.length, 1)
})
test('sendReply: timed out and the thread cannot be read → not resent, says it may have been sent', async () => {
  const f = fakeSendGmail({ attempts: ['timeout', 'ok'], threadFails: true })
  await assert.rejects(sendReply(f.gmail, SEND_CONV, SEND_MSGS, SEND_BODY), /may have been sent/)
  assert.equal(f.sends.length, 1)
})
test('sendReply: an older SENT message with the same text is not mistaken for this send', async () => {
  const f = fakeSendGmail({ attempts: ['ok', 'timeout', 'ok'], replaceMessageId: true })
  await sendReply(f.gmail, SEND_CONV, SEND_MSGS, SEND_BODY) // sent-1, now in the thread but known below
  const known = [...SEND_MSGS, { gmail_message_id: 'sent-1', direction: 'out', rfc_message_id: null }] as unknown as CsMessage[]
  const r = await sendReply(f.gmail, SEND_CONV, known, SEND_BODY)
  assert.equal(f.sends.length, 3)
  assert.equal(r.id, 'sent-2')
  assert.equal(sendFailureKind(new Error('fetch failed')), 'check')
  assert.equal(sendFailureKind(new GmailError(503, 'x')), 'check')
  assert.equal(sendFailureKind(new GmailError(401, 'x')), 'retry')
  assert.equal(sendFailureKind(new GmailError(403, 'x')), 'stop')
})

// ── Gmail client: rate limits and pacing ─────────────────────────────────────────────────
async function gmailServer(replies: { status: number; body: unknown; retryAfter?: string }[]) {
  const hits: { path: string; at: number }[] = []
  const srv = createServer((req: IncomingMessage, res: ServerResponse) => {
    hits.push({ path: req.url ?? '', at: Date.now() })
    const r = replies.shift() ?? { status: 200, body: { id: 'm1', threadId: 't1' } }
    res.writeHead(r.status, { 'content-type': 'application/json', ...(r.retryAfter ? { 'retry-after': r.retryAfter } : {}) })
    res.end(JSON.stringify(r.body))
  })
  await new Promise<void>((ok) => srv.listen(0, '127.0.0.1', ok))
  const prev = process.env.GMAIL_API_BASE
  process.env.GMAIL_API_BASE = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`
  const waits: number[] = []
  const api = (o: { minGapMs?: number } = {}) => httpGmail({} as never, { accessToken: async () => 'test-token', minGapMs: o.minGapMs ?? 0, sleep: async (ms) => { waits.push(ms) } })
  const close = () => { process.env.GMAIL_API_BASE = prev; srv.close() }
  return { hits, waits, api, close }
}
const QUOTA_403 = { error: { code: 403, message: "Quota exceeded for quota metric 'Total Query Cost' and limit 'Units per minute per user' of service 'gmail.googleapis.com'", errors: [{ reason: 'rateLimitExceeded' }] } }

test('gmail: which errors are a rate limit', () => {
  assert.equal(isGmailRateLimit(429, {}), true)
  assert.equal(isGmailRateLimit(403, QUOTA_403), true)
  assert.equal(isGmailRateLimit(403, { error: { message: 'User-rate limit exceeded', errors: [{ reason: 'userRateLimitExceeded' }] } }), true)
  assert.equal(isGmailRateLimit(403, { error: { message: "Quota exceeded for quota metric 'Queries'" } }), true)
  assert.equal(isGmailRateLimit(403, { error: { message: 'Request had insufficient authentication scopes.', errors: [{ reason: 'insufficientPermissions' }] } }), false)
  assert.equal(isGmailRateLimit(403, { error: { message: 'Delegation denied' } }), false)
  assert.equal(isGmailRateLimit(500, QUOTA_403), false)
  assert.ok(new GmailRateLimited() instanceof GmailError)
  assert.equal(sendFailureKind(new GmailRateLimited()), 'retry')
})
test('gmail: 429 then success → retried after ~1 s, one result', async () => {
  const g = await gmailServer([{ status: 429, body: { error: { message: 'Too many' } } }, { status: 200, body: { id: 'm9', threadId: 't9' } }])
  try {
    const m = await g.api().getMessage('m9')
    assert.equal(m.id, 'm9')
    assert.equal(g.hits.length, 2)
    assert.equal(g.waits.length, 1)
    assert.ok(g.waits[0] >= 1000 && g.waits[0] <= 1250, String(g.waits[0]))
  } finally { g.close() }
})
test('gmail: 403 quota four times → 3 retries (1 s, 4 s, 10 s + jitter), then GmailRateLimited', async () => {
  const g = await gmailServer([0, 1, 2, 3].map(() => ({ status: 403, body: QUOTA_403 })))
  try {
    await assert.rejects(g.api().getMessage('m1'), (e: unknown) => e instanceof GmailRateLimited && /Quota exceeded/.test((e as Error).message))
    assert.equal(g.hits.length, 4)
    const [a, b, c] = g.waits
    assert.ok(a >= 1000 && a <= 1250 && b >= 4000 && b <= 5000 && c >= 10000 && c <= 12500, g.waits.join(','))
  } finally { g.close() }
})
test('gmail: Retry-After is honoured (capped at 15 s)', async () => {
  const g = await gmailServer([{ status: 429, body: {}, retryAfter: '7' }, { status: 200, body: { id: 'm1', threadId: 't1' } }])
  try {
    await g.api().getMessage('m1')
    assert.ok(g.waits[0] >= 7000 && g.waits[0] < 7100, String(g.waits[0]))
  } finally { g.close() }
})
test('gmail: a real 403 (insufficient permission) is NOT retried and is not a rate limit', async () => {
  const g = await gmailServer([{ status: 403, body: { error: { message: 'Request had insufficient authentication scopes.', errors: [{ reason: 'insufficientPermissions' }] } } }])
  try {
    await assert.rejects(g.api().getMessage('m1'), (e: unknown) => e instanceof GmailError && !(e instanceof GmailRateLimited) && (e as GmailError).status === 403)
    assert.equal(g.hits.length, 1)
    assert.equal(g.waits.length, 0)
  } finally { g.close() }
})
test('gmail: calls are spaced (default ~200 ms ≈ 5 a second)', async () => {
  const g = await gmailServer([])
  try {
    const api = httpGmail({} as never, { accessToken: async () => 'test-token', minGapMs: 200 })
    for (let i = 0; i < 5; i++) await api.getMessage(`m${i}`)
    const gaps = g.hits.slice(1).map((h, i) => h.at - g.hits[i].at)
    assert.ok(gaps.every((x) => x >= 190), gaps.join(','))
    assert.ok(g.hits[4].at - g.hits[0].at >= 790)
  } finally { g.close() }
})

// ---------- acknowledgement only ("thanks", "ok noted", 👍): no reply needed ----------
const ackAi = (answer: 'ack_only' | 'needs_reply' | Error) => {
  const calls: string[] = []
  return { calls, ai: { ack: async (p: { text: string }) => { calls.push(p.text); if (answer instanceof Error) throw answer; return { answer } } } }
}
test('ack: thanks / ok noted / terima kasih / 谢谢 / emoji → acknowledgement by rule (no AI)', async () => {
  const yes: [string, string?][] = [
    ['thanks!'], ['Thank you'], ['ok noted tq'], ['Ok noted, thank you so much!'], ['tq'], ['noted'], ['alright'], ['great'],
    ['received'], ['got it, thanks'], ['terima kasih 🙏'], ['Baik, terima kasih banyak'], ['ok baik'], ['谢谢'], ['好的，谢谢！'], ['收到'],
    ['👍'], ['🙏🙏'], ['😊'], ['👍🏻'], ['no problem, thanks'], ['Thanks Aina', 'Aina Rahman'],
    ['Thanks!\n\nSent from my iPhone'], ['Thank you\n\nBest regards,\nAina Rahman\nAcme Sdn Bhd'],
  ]
  for (const [body, fromName] of yes) {
    const m = ackAi('needs_reply')
    assert.equal(ackByRule({ body, fromName }), 'ack', body)
    assert.deepEqual((await isAcknowledgement({ body, fromName }, m.ai)).ack, true, body)
    assert.equal(m.calls.length, 0, `no AI call for ${body}`)
  }
})
test('ack: a question or a new problem is NOT an acknowledgement (no AI)', async () => {
  const no = [
    'thanks, but where is my parcel?', 'ok, can I change the address?', 'received but one pair is torn', 'Thanks. Still not received',
    'ok thanks, the size is wrong', 'terima kasih, tapi saya belum terima barang', '谢谢，但是还没收到', 'thanks, my order is #28123',
    'ok noted, please cancel it', 'thanks ' + 'x '.repeat(200),
  ]
  for (const body of no) {
    const m = ackAi('ack_only')
    assert.equal(ackByRule({ body }), 'not_ack', body)
    assert.equal((await isAcknowledgement({ body }, m.ai)).ack, false, body)
    assert.equal(m.calls.length, 0, `no AI call for ${body}`)
  }
  // "Thanks" with a photo attached: a person looks.
  assert.equal(ackByRule({ body: 'thanks', hasAttachments: true }), 'not_ack')
  assert.equal(ackByRule({ body: '👍', hasAttachments: true }), 'not_ack')
})
test('ack: not obvious → cheap AI decides; unsure / AI error → NOT an acknowledgement', async () => {
  const body = 'Thanks for sorting this out so quickly, have a blessed Christmas Eve'
  assert.equal(ackByRule({ body }), 'unsure')
  let m = ackAi('ack_only')
  assert.deepEqual(await isAcknowledgement({ body }, m.ai), { ack: true, how: 'ai' })
  assert.equal(m.calls.length, 1)
  m = ackAi('needs_reply')
  assert.equal((await isAcknowledgement({ body }, m.ai)).ack, false)
  m = ackAi(new Error('AI down'))
  assert.equal((await isAcknowledgement({ body }, m.ai)).ack, false)
  assert.equal((await isAcknowledgement({ body }, null)).ack, false, 'no AI → not an ack')
  // The AI sees at most 600 characters, signature cut.
  m = ackAi('needs_reply')
  await isAcknowledgement({ body: `Thanks for everything team ${'lovely '.repeat(30)}\n\nSent from my iPhone` }, m.ai)
  assert.ok(m.calls[0].length <= 600 && !/iPhone/.test(m.calls[0]))
  assert.equal(stripSignature('ok thanks\n--\nAina\n012-345 6789'), 'ok thanks')
  assert.ok(/ack_only/.test(ACK_SYSTEM) && /needs_reply/.test(ACK_SYSTEM) && /not sure/.test(ACK_SYSTEM))
})
test('ack: a Gmail emoji reaction (text/vnd.google.email-reaction+json) is an acknowledgement', async () => {
  const msgOf = (parts: GmailMessage['payload'][]): GmailMessage => ({
    id: 'r1', threadId: 't1', labelIds: ['INBOX'], internalDate: String(NOW.getTime()),
    payload: { mimeType: 'multipart/alternative', headers: [{ name: 'From', value: 'Amy <amy@example.test>' }, { name: 'Subject', value: 'Re: order' }], parts: parts as never },
  })
  const p = parseGmailMessage(msgOf([
    { mimeType: 'text/plain', body: { data: b64urlEncode('Amy reacted via Gmail') } },
    { mimeType: GMAIL_REACTION_MIME, body: { data: b64urlEncode(JSON.stringify({ version: 1, emoji: '👍' })) } },
  ]))
  assert.equal(p.reaction, '👍')
  const m = ackAi('needs_reply')
  assert.deepEqual(await isAcknowledgement({ body: p.body, reaction: p.reaction }, m.ai), { ack: true, how: 'reaction' })
  assert.equal(m.calls.length, 0)
  // Unreadable JSON: still a reaction. A normal email: reaction null.
  assert.equal(parseGmailMessage(msgOf([{ mimeType: GMAIL_REACTION_MIME, body: { data: b64urlEncode('{oops') } }])).reaction, '')
  assert.equal(parseGmailMessage(msgOf([{ mimeType: 'text/plain', body: { data: b64urlEncode('thanks') } }])).reaction, null)
})
test('ack: the gate skips a NEW thread that is only thanks ("not CS", "Acknowledgement only"), before the relevance AI', async () => {
  const { calls, ctx } = gateCtx(IMPORT)
  const m = ackAi('needs_reply')
  const c = { ...ctx, ai: { ...ctx.ai, ...m.ai } }
  assert.deepEqual(await gateMessage(gp({ body: 'Thank you so much! 🙏', subject: 'Re: your order' }), c), { import: false, reason: 'not_cs', note: ACK_GATE_NOTE })
  assert.equal(calls.ai, 0, 'relevance AI not asked')
  assert.deepEqual(await gateMessage(gp({ body: '', reaction: '❤️' }), c), { import: false, reason: 'not_cs', note: ACK_GATE_NOTE })
  // A real question still goes through the relevance check.
  assert.deepEqual(await gateMessage(gp({ body: 'thanks, but where is my parcel?' }), c), { import: true, note: null })
  assert.equal(calls.ai, 1)
})

// ── #28148 fixes (23 Dec 2026): greeting name, no stock claims, no "check your reply by", hand reply ──
test('greeting: sign-off with a title keeps their form ("Regards, Ms Loh" → "Ms Loh")', () => {
  assert.equal(signOffName('wrongly ordered colour, need black\n\nRegards, Ms Loh'), 'Ms Loh')
  assert.equal(signOffName('need black\n\nRegards,\nMs Loh\nSent from my iPhone'), 'Ms Loh')
  assert.equal(signOffName('hi\nBest regards,\nDr. Lim'), 'Dr. Lim')
  const g = pickGreetingName({ inboundBodies: ['wrongly ordered colour, need black\n\nRegards, Ms Loh'], fromName: 'Yen Loh', orderCustomerName: 'Yen Loh' })
  assert.deepEqual(g, { name: 'Ms Loh', source: 'sign_off' })
  assert.equal(greetingLine(g.name, 'en'), 'Hi Ms Loh,')
})
test('greeting: sign-off with a first name only ("Thanks, Aina"; "thanks aina"; "- Aina")', () => {
  assert.equal(signOffName('Where is my parcel?\nThanks, Aina'), 'Aina')
  assert.equal(signOffName('Where is my parcel?\nthanks aina'), 'Aina')
  assert.equal(signOffName('Where is my parcel?\n\n- Aina'), 'Aina')
  assert.deepEqual(pickGreetingName({ inboundBodies: ['Where is my parcel?\nThanks, Aina'], fromName: 'Nur Aina Rahman', orderCustomerName: 'Aina Rahman' }), { name: 'Aina', source: 'sign_off' })
  // Not names: "Thanks for your help", "Thank you!", "Best colour…", device footers.
  assert.equal(signOffName('Please check.\nThanks for your help'), null)
  assert.equal(signOffName('Please check.\nThank you!'), null)
  assert.equal(signOffName('Best colour ever'), null)
  assert.equal(signOffName('ok\nSent from my iPhone'), null)
  assert.equal(cleanSignedName('012-345 6789'), null)
  assert.equal(cleanSignedName('aina@example.test'), null)
})
test('greeting: no sign-off + a person From name → the From first name', () => {
  assert.deepEqual(pickGreetingName({ inboundBodies: ['Where is my order #28148?'], fromName: 'Aina Rahman', orderCustomerName: 'Siti Rahman' }), { name: 'Aina', source: 'from_name' })
  assert.equal(firstNameOf('Ms Tan Mei Ling'), 'Ms Tan')
})
test('greeting: no sign-off + a company From name → the order first name, else "Hi there"', () => {
  assert.deepEqual(pickGreetingName({ inboundBodies: ['Where is my order?'], fromName: 'ABC Trading Sdn Bhd', orderCustomerName: 'Yen Loh' }), { name: 'Yen', source: 'order_name' })
  assert.deepEqual(pickGreetingName({ inboundBodies: ['Where is my order?'], fromName: 'Customer Service', orderCustomerName: null }), { name: null, source: 'none' })
  assert.equal(greetingLine(null, 'en'), 'Hi there,')
  assert.equal(greetingLine(null, 'ms'), 'Hai,')
  assert.equal(greetingLine(null, 'zh'), '您好！')
})
test('greeting: Malay / Chinese sign-offs ("Terima kasih, Siti", "谢谢, 王")', () => {
  assert.equal(signOffName('Saiz salah, boleh tukar?\nTerima kasih, Siti'), 'Siti')
  assert.equal(signOffName('Saiz salah\n\nTerima kasih banyak,\nSiti'), 'Siti')
  assert.equal(signOffName('颜色错了\n谢谢, 王'), '王')
  assert.equal(signOffName('颜色错了\n谢谢，王小明'), '王小明')
  assert.equal(greetingLine('Siti', 'ms'), 'Hai Siti,')
  assert.equal(greetingLine('王', 'zh'), '王，您好！')
})
test('greeting: the reply greets with ONE name (ensureGreeting + the checker blocks another name)', () => {
  assert.equal(ensureGreeting('Hi Yen,\n\nThanks for letting us know.\n\n— Xocks Team', 'Ms Loh', 'en'), 'Hi Ms Loh,\n\nThanks for letting us know.\n\n— Xocks Team')
  assert.equal(ensureGreeting('Hi Yen, thanks for letting us know.', 'Ms Loh', 'en'), 'Hi Ms Loh,\n\nthanks for letting us know.')
  assert.equal(ensureGreeting('Thanks for letting us know.', null, 'en'), 'Hi there,\n\nThanks for letting us know.')
  assert.equal(ensureGreeting('Hai Yen,\n\nTerima kasih.', 'Siti', 'ms'), 'Hai Siti,\n\nTerima kasih.')
  assert.equal(ensureGreeting('小明您好，\n\n谢谢。', '王', 'zh'), '王，您好！\n\n谢谢。')
  const avoid = namesToAvoid('Ms Loh', ['Yen Loh', 'Loh Yen Ling'])
  assert.deepEqual(avoid.sort(), ['Ling', 'Yen'])
  const mixed = codeCheck(ctx('Hi Ms Loh,\n\nThanks Yen, we will sort your order #27521 today.\n\n— Xocks Team', { greetingName: 'Ms Loh', avoidNames: avoid }))
  assert.ok(mixed.some((r) => /Calls the customer "Yen" as well as "Ms Loh"/.test(r)), mixed.join('; '))
  assert.ok(!codeCheck(ctx('Hi Ms Loh,\n\nWe will sort your order #27521.\n\n— Xocks Team', { greetingName: 'Ms Loh', avoidNames: ['Will'] })).some((r) => /Calls the customer/.test(r)), '"will" is not the name Will')
})
test('stock: "in stock" / "available" / "on the spot" / "we have black" (EN/BM/ZH) are blocked; negated is fine', () => {
  const claims = [
    "We'll swap them for black on the spot.",
    "No problem, we'll swap them for black on the spot for order #28148.",
    'Tiada masalah, kami ada stok warna hitam.',
    '没问题，黑色有货。',
    'Black is in stock, so we can send it.',
    'Size L is available for you.',
    'Good news, we have black ready.',
    'We have size M for you.',
    'Kami ada stok warna hitam.',
    'Warna hitam masih tersedia.',
    'Kami boleh tukar di tempat.',
    '黑色有货，我们马上换给您。',
    '我们有黑色的。',
  ]
  for (const c of claims) {
    assert.ok(stockClaims(c).length > 0, c)
    const r = codeCheck(ctx(`Hi Amy,\n\n${c} Your order #27521.\n\n— Xocks Team`, { language: /[\u4e00-\u9fff]/.test(c) ? 'zh' : /kami|warna/i.test(c) ? 'ms' : 'en' }))
    assert.ok(r.some((x) => /no stock check/.test(x)), `${c} → ${r.join('; ')}`)
  }
  for (const ok of ["We'll check if black is available and confirm by Tue 22 Dec, 2pm.".replace('is available', "can't be confirmed yet"), 'Your tracking will be available once it ships.', 'Black is not in stock yet.', 'We will check what we can do for black.']) {
    assert.equal(stockClaims(ok).length, 0, ok)
  }
  // A real stock check in the facts lets it through.
  assert.ok(!codeCheck(ctx('Hi Amy,\n\nBlack is in stock for your order #27521.\n\n— Xocks Team', { stockChecked: true })).some((x) => /no stock check/.test(x)))
  assert.ok(/on the spot/.test(FIXED_RULES) && /in stock/.test(FIXED_RULES) && /on the spot/.test(CHECKER_SYSTEM))
})
test('greeting: "Hi Yen! 😊" keeps the emoji on the greeting line, no lone emoji paragraph', () => {
  assert.equal(ensureGreeting('Hi Yen! 😊\n\nYour order is packed.', 'Ms Loh', 'en'), 'Hi Ms Loh, 😊\n\nYour order is packed.')
  assert.equal(ensureGreeting('Hi there! 🙏😊\n\nWe are checking.', null, 'en'), 'Hi there, 🙏😊\n\nWe are checking.')
  assert.equal(ensureGreeting('Hi Yen! Thanks 😊\n\nOk.', 'Ms Loh', 'en'), 'Hi Ms Loh,\n\nThanks 😊\n\nOk.')
})
test('order number: a number the customer did not give becomes the linked order; theirs stay; then named once', () => {
  const r = fixOrderNumbers('Hi Ms Loh,\n\nYour order #28149 is being prepared.\n\n— Xocks Team', '#28148', [])
  assert.deepEqual(r.replaced, ['#28149'])
  assert.ok(r.body.includes('Your order #28148 is being prepared') && !r.body.includes('#28149'), r.body)
  assert.equal(ensureOrderNamed(r.body, '#28148', 'en'), r.body, 'not inserted a second time')
  const two = fixOrderNumbers('Hi Amy,\n\nOrder #27521 is packed and # 27600 too, and #99999.', '#27521', ['#27600'])
  assert.deepEqual(two.replaced, ['#99999'])
  assert.ok(two.body.includes('# 27600') && two.body.endsWith('#27521.'), two.body)
  assert.deepEqual(fixOrderNumbers('Hi,\n\nYour order #28148 is packed.', '28148', []).replaced, [])
  // Before the fix: the insert put the linked order next to the wrong one.
  assert.ok(!ensureOrderNamed(fixOrderNumbers('Hi,\n\nYour order #28149 is on its way.', '#28148', []).body, '#28148', 'en').includes('#28148 #28149'))
})
test('reply wait: "We\'ll check your reply by <time>" is removed (EN/BM/ZH) and blocked by the checker', () => {
  const body = "Hi Ms Loh,\n\nSorry about the colour mix-up on your order #28148. Could you tell us the size you need? We'll check your reply by Thu 24 Dec, 1pm.\n\n— Xocks Team"
  const out = stripReplyWait(body)
  assert.ok(!/check your reply/i.test(out), out)
  assert.ok(/Could you tell us the size you need\?/.test(out))
  assert.ok(codeCheck(ctx(body.replace('#28148', '#27521'))).some((r) => /when we'll check their reply/.test(r)))
  assert.equal(stripReplyWait("Hi,\n\nOnce you reply, we'll update you by 2pm.\n\n— Xocks Team"), 'Hi,\n\n— Xocks Team')
  assert.ok(!/balasan anda/.test(stripReplyWait('Hai,\n\nKami akan semak balasan anda sebelum Khamis 24 Dis.\n\n— Xocks Team')))
  assert.ok(!/回复/.test(stripReplyWait('您好！\n\n我们会在周四下午1点前查看您的回复。\n\n— Xocks Team')))
  // An update on something WE do keeps its time.
  const ours = "Hi,\n\nWe'll update you on your refund by Tue 22 Dec, 6pm.\n\n— Xocks Team"
  assert.equal(stripReplyWait(ours), ours)
  assert.ok(/never "We'll check your reply by/.test(FIXED_RULES))
  const p = draftPrompt({ mode: 'reply', language: 'en', sop: { key: 'x', title: 'X', steps: 's', allowed_promises: [] }, conversation: [], greetingName: 'Ms Loh', order: null, allowedDates: [], firmUpdate: 'f', note: null, extra: null })
  assert.ok(p.includes('start the reply with exactly "Hi Ms Loh,"') && /no stock check was done/.test(p) && !/CUSTOMER FIRST NAME/.test(p))
})
test('hand reply: a sent message that is an approved XCMS draft is recognised; a hand reply is not', () => {
  const draft = { status: 'approved' as const, body: 'Hi Ms Loh,\n\nThanks for your patience, your order #28148 is on its way.\n\n— Xocks Team' }
  assert.equal(sentFromDraft(draft.body, [draft]), true)
  assert.equal(sentFromDraft(`${draft.body}\n\nSent from Gmail`, [draft]), true)
  assert.equal(sentFromDraft('Hi, sure we can change it to black. Please send it back.', [draft]), false)
  assert.equal(sentFromDraft(draft.body, [{ ...draft, status: 'ready' as never }]), false, 'only APPROVED drafts count')
})

;(async () => {
  for (const [name, fn] of queue) {
    try { await fn(); passed++ } catch (e) { console.error(`FAIL ${name}`); throw e }
  }
  console.log(`customer service: ${passed} tests passed`)
})().catch((e) => { console.error(e); process.exit(1) })
