// Replays the 16 drafts production blocked on 22–23 Dec 2026 (anonymised, scripts/cs-fixtures/)
// through the NEW code checker, the order-number insert and ONE rewrite.
// No AI here (no API key in tests): the "rewrite" is a scripted stand-in that fixes only the
// reasons the checker names, the way the rewrite prompt asks the drafter to. The AI check is not run.
// Run: npx tsx scripts/test-cs-fixtures.ts
import assert from 'node:assert/strict'
import { codeCheck, IMPROVE_RE, type CheckContext } from '../lib/cs/checker'
import { ensureOrderNamed } from '../lib/cs/process'
import { bankBlock, csSettingsFromRows } from '../lib/cs/settings'
import { BLOCKED_FIXTURES, type BlockedFixture } from './cs-fixtures/blocked-drafts-2026-12-22'

const NOW = new Date('2026-12-22T10:30:00Z') // Tue 22 Dec 6:30pm MYT, when prod drafted them
const BATCHES = [new Date('2026-12-23T06:00:00Z'), new Date('2026-12-23T10:00:00Z')]
const settings = csSettingsFromRows([])

function ctx(f: BlockedFixture, body: string): CheckContext {
  return {
    body, language: f.language, topic: f.topic, orderName: f.orderName, customerOrders: f.customerOrders,
    // Every one of these carries a firm update time → the issue is still open.
    issueOpen: true, carrier: null, trackingNo: null,
    allowedPromises: f.allowedPromises ?? [], allowedInstants: [new Date(f.firm), ...BATCHES], allowedText: f.sop,
    customerEmail: 'customer@example.test', customerPhone: null,
    settings: { bank: settings.bank, companyPhones: [] }, now: NOW,
  }
}

const sentences = (body: string) => body.split(/(?<=[.!?])\s+(?=\S)|\n/)
function dropSentences(body: string, test: (s: string) => boolean): string {
  return body.split('\n').map((line) => sentences(line).filter((s) => !test(s)).join(' ')).join('\n').replace(/\n{3,}/g, '\n\n')
}
/** The scripted stand-in for "fix ONLY these problems and change nothing else". */
function scriptedRewrite(body: string, reasons: string[]): string {
  let b = body
  for (const r of reasons) {
    if (/Promises to improve/.test(r)) b = dropSentences(b, (s) => IMPROVE_RE.test(s))
    const named = /Names order (.+), which/.exec(r)
    if (named) for (const n of named[1].split(', ')) b = dropSentences(b, (s) => s.includes(n))
    const word = /Mentions "([^"]+)"/.exec(r)?.[1]?.toLowerCase()
    if (word === 'courier') b = b.replace(/return courier cost/gi, 'return shipping cost').replace(/\bcourier\b/gi, 'delivery')
    if (word === 'system') b = b.replace(/our system shows/gi, 'we can see').replace(/\bsystem\b/gi, 'records')
    if (word && /gdex|j&t/.test(word)) b = b.replace(/\b(GDEX|J&T)\b/g, 'the pickup service')
    const date = /Gives the date (\d+ \w+)/.exec(r)
    if (date) b = dropSentences(b, (s) => s.toLowerCase().includes(date[1].toLowerCase()))
  }
  return b
}

const results: { id: string; automated: boolean; first: string[]; after: string[] }[] = []
for (const f of BLOCKED_FIXTURES) {
  let body = f.body.replace('{{BANK}}', bankBlock(settings))
  if (f.orderName) body = ensureOrderNamed(body, f.orderName, f.language)
  const first = codeCheck(ctx(f, body))
  const after = first.length ? codeCheck(ctx(f, scriptedRewrite(body, first))) : []
  results.push({ id: f.id, automated: f.automated, first, after })
}

const customer = results.filter((r) => !r.automated)
const automated = results.filter((r) => r.automated)
const passFirst = customer.filter((r) => !r.first.length).length
const passAfter = customer.filter((r) => !r.after.length).length
console.log(`Prod blocked drafts replayed: ${results.length} (${automated.length} automated / not-customer, ${customer.length} customer)`)
console.log(`Automated senders: the classifier now sends them to Not CS (no draft). If one still got a holding reply, its code check: ${automated.filter((r) => !(r.first.length ? r.after : r.first).length).length}/${automated.length} pass (${automated.filter((r) => !r.first.length).length} first time).`)
console.log(`Customer drafts: ${passFirst}/${customer.length} pass the code check first time (order number inserted), ${passAfter}/${customer.length} after one rewrite.`)
for (const r of results) {
  const left = r.first.length ? r.after : r.first
  console.log(`  ${r.id.padEnd(24)} first: ${r.first.length ? r.first.join(' | ') : 'pass'}${r.first.length ? `\n  ${''.padEnd(24)} after rewrite: ${left.length ? left.join(' | ') : 'pass'}` : ''}`)
}
// What may still block after one rewrite: only a real SOP limit (a promise this topic's SOP doesn't
// allow, e.g. a return pickup), which is a Needs-person case by design.
for (const r of results) for (const x of r.first.length ? r.after : []) assert.ok(/^Promises (a pickup|a refund)/.test(x), `${r.id}: unexpected block after rewrite: ${x}`)
// The prod-only failures are gone: no "always be here" while open, no promise-to-improve slip, no missing order number.
for (const r of results) for (const x of r.after) assert.ok(!/always be here|Promises to improve|Doesn't name the order|didn't give us|Mentions/.test(x), `${r.id}: ${x}`)
console.log('fixtures: ok')
