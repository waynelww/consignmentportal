// The checker: every AI (or person) draft passes these code checks and the AI check before it
// is shown as "ready". A blocked draft goes to Needs person with the reasons, still editable.
// The code checks are pure and deterministic; the AI check catches what words can't.
import { CUSTOMER_FORBIDDEN } from '@/lib/orders/lines'
import { fmtDay, fmtTime, mytDow } from '@/lib/orders/time'
import type { CsAi } from './ai'
import { isReplyWaitSentence, stockClaims } from './greeting'
import { globalAllowedLines } from './prompts'
import { BANK_PLACEHOLDER } from './settings'
import { CS_MAILBOX, ORDER_TOPICS, SIGN_OFF, type CsLanguage, type CsSettings } from './types'

export interface CheckContext {
  body: string
  language: CsLanguage
  topic: string
  orderName: string | null
  /** Order numbers the customer gave us themselves (typed, or our confirmation they replied to). Any other number is blocked. */
  customerOrders: string[]
  /** The issue is still open (holding reply / needs a person / something pending): Wayne's "always be here" line is allowed. */
  issueOpen: boolean
  /** The carrier from the order facts (J&T / GDEX): its name may appear with the tracking number. */
  carrier?: string | null
  /** Facts the AI check must accept (firm update time, SOP facts, tracking, carrier). */
  allowedFacts?: string[]
  allowedPromises: string[]
  /** Instants the reply may name (status dates, next batches, the firm update time). */
  allowedInstants: Date[]
  /** Free text whose dates/times are allowed too (the SOP, the customer's own messages). */
  allowedText: string
  customerEmail: string | null
  customerPhone: string | null
  trackingNo: string | null
  settings: Pick<CsSettings, 'bank' | 'companyPhones'>
  now: Date
  /** The name the reply greets with (pickGreetingName). */
  greetingName?: string | null
  /** The customer's other names (order / email name words) the reply must not use: one name only. */
  avoidNames?: string[]
  /** A real stock check is in the facts (none exist yet): only then may a reply say something is in stock. */
  stockChecked?: boolean
}

/** Wayne's line ("I'll always be here until this is sorted.") and its old form, EN / BM / ZH. */
export const ALWAYS_HERE_RE = /always be here|sentiasa ada di sini|sentiasa di sini|一直在这里|一直都在/i
/** "We'll keep improving…" and other promises to improve: never in a reply. */
export const IMPROVE_RE = /keep improving|(?:we(?:'ll| will)|will) (?:make|keep) (?:\w+ ){0,4}(?:smoother|better|easier|clearer)|improv(?:e|ing) how we|so this doesn't happen again|akan terus (?:memperbaiki|menambah baik)|会继续改进|不断改进/i
/** Carrier brand names: fine only with the tracking number from the order facts. */
const CARRIER_RE = /j\s*&\s*t(?: express)?|\bjnt\b|\bgdex\b/gi

const MONTHS_EN = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
const MONTHS_MS = ['jan', 'feb', 'mac', 'apr', 'mei', 'jun', 'jul', 'ogos', 'sep', 'okt', 'nov', 'dis']
const MONTH_RE = /(\d{1,2})\s*(?:st|nd|rd|th)?\s+(jan(?:uari|uary)?|feb(?:ruari|ruary)?|mac|mar(?:ch)?|apr(?:il)?|mei|may|jun(?:e)?|jul(?:ai|y)?|ogos|aug(?:ust)?|sep(?:t|tember)?|okt(?:ober)?|oct(?:ober)?|nov(?:ember)?|dis(?:ember)?|dec(?:ember)?)\b/gi
const ZH_DATE_RE = /(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]/g
const TIME_RE = /\b(\d{1,2})(?::(\d{2}))?\s*(am|pm|pagi|petang|malam|tengah hari)\b/gi
const ZH_TIME_RE = /(上午|下午|晚上)\s*(\d{1,2})\s*点/g

function monthIndex(word: string): number {
  const w = word.toLowerCase().slice(0, 4)
  for (const list of [MONTHS_EN, MONTHS_MS]) {
    const i = list.findIndex((m) => w.startsWith(m))
    if (i >= 0) return i
  }
  return -1
}

/** "23 Dec" keys for every date written in the text (EN/BM/ZH). */
export function datesIn(text: string): { key: string; day: number; month: number }[] {
  const out: { key: string; day: number; month: number }[] = []
  for (const m of text.matchAll(MONTH_RE)) {
    const mi = monthIndex(m[2])
    if (mi >= 0) out.push({ key: `${Number(m[1])} ${MONTHS_EN[mi]}`, day: Number(m[1]), month: mi })
  }
  for (const m of text.matchAll(ZH_DATE_RE)) {
    const mi = Number(m[1]) - 1
    if (mi >= 0 && mi < 12) out.push({ key: `${Number(m[2])} ${MONTHS_EN[mi]}`, day: Number(m[2]), month: mi })
  }
  return out
}

/** "2pm" / "2:30pm" keys for every clock time in the text. */
export function timesIn(text: string): string[] {
  const out: string[] = []
  for (const m of text.matchAll(TIME_RE)) {
    let h = Number(m[1])
    const suffix = m[3].toLowerCase()
    const pm = suffix === 'pm' || suffix === 'petang' || suffix === 'malam' || (suffix === 'tengah hari' && h < 12)
    if (pm && h < 12) h += 12
    if (!pm && h === 12) h = 0
    out.push(timeKey(h, Number(m[2] ?? 0)))
  }
  for (const m of text.matchAll(ZH_TIME_RE)) {
    let h = Number(m[2])
    if (m[1] !== '上午' && h < 12) h += 12
    out.push(timeKey(h, 0))
  }
  return out
}
const timeKey = (h: number, m: number) => `${h}:${String(m).padStart(2, '0')}`

function instantKeys(d: Date): { day: string; time: string } {
  const day = fmtDay(d).toLowerCase() // "23 dec"
  const t = fmtTime(d) // "2pm" / "2:30pm"
  return { day, time: timesIn(t)[0] ?? '' }
}

/** Which year a "23 Dec" is in, near now (for the Sunday check). */
function resolveYear(day: number, month: number, now: Date): Date {
  const y = now.getUTCFullYear()
  const candidates = [y - 1, y, y + 1].map((yy) => new Date(Date.UTC(yy, month, day, 4))) // noon MYT
  return candidates.sort((a, b) => Math.abs(a.getTime() - now.getTime()) - Math.abs(b.getTime() - now.getTime()))[0]
}

const SIGN_OFF_RE = new RegExp(`\\n\\s*${SIGN_OFF.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`)

const PROMISE_RULES: { re: RegExp; allowed: RegExp; label: string }[] = [
  { re: /refund|bayar(an)? balik|pulangan wang|退款|退钱/i, allowed: /refund/i, label: 'a refund' },
  { re: /free pair|free replacement|percuma|免费|complimentary|pair free|ganti percuma/i, allowed: /free|complimentary/i, label: 'free pairs' },
  { re: /pickup|pick up|pick-up|ambil di rumah|上门取件/i, allowed: /pickup/i, label: 'a pickup' },
  { re: /\bcancel|batal|取消/i, allowed: /cancel/i, label: 'cancelling' },
  { re: /voucher|discount code|kod diskaun|baucar|优惠码|折扣码/i, allowed: /code|voucher|discount/i, label: 'a discount code' },
]
const NEGATED = /\b(not|no|cannot|can't|unable|tidak|tak|bukan|belum)\b|不|无法|没有/i

const SENSITIVE = /\b(otp|tac|password|passcode|kata laluan|pin number|\bpin\b|card number|card no|nombor kad|cvv|cvc)\b|验证码|密码|卡号/i
const NEVER = /\b(never|don't|do not|won't|will not|jangan|tidak akan|tak akan|tidak perlu)\b|不会|请勿|切勿|不要/i

const ORDER_ASK = /order (number|no)|nombor pesanan|no\.? pesanan|nombor order|订单号|订单编号/i
const PHONE_RE = /(?<![\d])(?:\+?6?0)1\d[\s-]?\d{3,4}[\s-]?\d{3,4}\b/g
const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi
const BANK_NAMES = /maybank|cimb|public bank|rhb|hong leong|ambank|bank islam|bsn|hsbc|ocbc|uob|alliance bank|affin|bank rakyat|standard chartered/gi

const digits = (s: string | null | undefined) => (s ?? '').replace(/\D/g, '')
const phoneKey = (s: string) => {
  const d = digits(s)
  return d.startsWith('60') ? d.slice(1) : d // 6012… and 012… compare equal
}

function cjkShare(text: string): number {
  const letters = text.replace(/[\s\d\p{P}\p{S}]/gu, '')
  if (!letters.length) return 0
  const cjk = (letters.match(/\p{Script=Han}/gu) ?? []).length
  return cjk / letters.length
}
const MS_WORDS = /\b(yang|dan|untuk|anda|kami|akan|boleh|tidak|ini|itu|dengan|terima kasih|pesanan|sudah|kita|awak|stokin|sila|maaf|hantar|esok|hari)\b/gi
const EN_WORDS = /\b(the|and|you|your|we|will|to|is|for|with|thank|thanks|order|sorry|please|our|be|it|this)\b/gi

/** The language the text is written in, or null when it can't tell. */
export function detectLanguage(text: string): CsLanguage | null {
  if (cjkShare(text) > 0.2) return 'zh'
  const ms = (text.match(MS_WORDS) ?? []).length
  const en = (text.match(EN_WORDS) ?? []).length
  if (ms + en < 4) return null
  if (ms > en * 1.3) return 'ms'
  if (en > ms * 1.3) return 'en'
  return null
}

/** The deterministic checks. Returns the reasons to block (empty = pass). */
export function codeCheck(c: CheckContext): string[] {
  const reasons: string[] = []
  const body = c.body.replace(/\r\n/g, '\n').trim()
  const signedOff = SIGN_OFF_RE.test(`\n${body}`)
  const main = signedOff ? body.replace(SIGN_OFF_RE, '') : body
  if (!signedOff) reasons.push(`Missing the sign-off "${SIGN_OFF}" at the end`)
  if (body.includes(BANK_PLACEHOLDER)) reasons.push('Bank details placeholder was not filled')

  // A carrier's name is fine when the order facts give it with the tracking number.
  const forbiddenText = c.carrier && c.trackingNo ? main.replace(CARRIER_RE, '') : main
  const forbidden = forbiddenText.match(CUSTOMER_FORBIDDEN)
  if (forbidden) reasons.push(`Mentions "${forbidden[0]}" (no warehouse/Flexship/courier/system/staff in replies)`)

  // Wayne's line only while the issue is open; never a promise to improve.
  if (!c.issueOpen && ALWAYS_HERE_RE.test(main)) reasons.push('Says "I\'ll always be here until this is sorted" on a question that is answered (only while the issue is still open)')
  const improve = main.match(IMPROVE_RE)
  if (improve) reasons.push(`Promises to improve ("${improve[0]}"): leave it out`)

  // No stock claims ("in stock", "available", "on the spot", "we have black"…) without a stock check.
  if (!c.stockChecked) {
    for (const hit of [...new Set(stockClaims(main))]) reasons.push(`Says "${hit}": we have no stock check, so never say a colour/size/design is available or swap it on the spot`)
  }
  // Never tell the customer when we'll check their reply.
  const waitLine = main.split(/(?<=[.!?。！？])\s+|\n+/).find(isReplyWaitSentence)
  if (waitLine) reasons.push(`Tells the customer when we'll check their reply ("${waitLine.trim().slice(0, 60)}"): leave it out`)
  // One name only.
  for (const n of c.avoidNames ?? []) {
    if (new RegExp(`(^|[^\\p{L}])${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^\\p{L}])`, 'u').test(main)) {
      reasons.push(`Calls the customer "${n}"${c.greetingName ? ` as well as "${c.greetingName}"` : ''}: use one name only`)
    }
  }

  // Promises.
  const sentences = main.split(/(?<=[.!?。！？])\s+|\n+/)
  for (const rule of PROMISE_RULES) {
    const hit = sentences.find((s) => rule.re.test(s) && !NEGATED.test(s))
    if (hit && !c.allowedPromises.some((p) => rule.allowed.test(p))) reasons.push(`Promises ${rule.label}, which this topic's SOP doesn't allow`)
  }

  // Dates and times.
  const allowedDays = new Set<string>()
  const allowedTimes = new Set<string>()
  for (const d of c.allowedInstants) {
    const k = instantKeys(d)
    allowedDays.add(k.day)
    if (k.time) allowedTimes.add(k.time)
  }
  for (const d of datesIn(c.allowedText)) allowedDays.add(d.key)
  for (const t of timesIn(c.allowedText)) allowedTimes.add(t)
  for (const d of datesIn(main)) {
    if (!allowedDays.has(d.key)) reasons.push(`Gives the date ${d.key.replace(/^(\d+) (\w)/, (_, n, m) => `${n} ${m.toUpperCase()}`)}, which isn't from the order status or a batch`)
    else if (mytDow(resolveYear(d.day, d.month, c.now)) === 0 && resolveYear(d.day, d.month, c.now).getTime() > c.now.getTime()) reasons.push(`Promises a Sunday (${d.key})`)
  }
  for (const t of timesIn(main)) if (!allowedTimes.has(t)) reasons.push(`Gives the time ${t}, which isn't a batch or the update time`)

  // Order number: only the linked order, or numbers the customer gave us. Never a list of guesses.
  const named = [...main.matchAll(/#\s?(\d{4,6})\b/g)].map((m) => `#${m[1]}`)
  const given = new Set([...(c.orderName ? [c.orderName] : []), ...c.customerOrders])
  const strangers = [...new Set(named.filter((x) => !given.has(x)))]
  if (strangers.length) reasons.push(`Names order ${strangers.join(', ')}, which the customer didn't give us`)
  if (c.orderName) {
    const n = c.orderName.replace('#', '')
    if (!new RegExp(`(^|\\D)${n}(\\D|$)`).test(main)) reasons.push(`Doesn't name the order ${c.orderName}`)
  } else if (ORDER_TOPICS.has(c.topic) && !ORDER_ASK.test(main)) {
    reasons.push('Order unknown and the reply doesn\'t ask for the order number')
  }

  // Another customer's details.
  for (const m of main.matchAll(EMAIL_RE)) {
    const e = m[0].toLowerCase()
    if (e !== CS_MAILBOX && e !== (c.customerEmail ?? '').toLowerCase()) reasons.push(`Contains another email address (${e.replace(/^(.).*@/, '$1…@')})`)
  }
  const okPhones = new Set([...c.settings.companyPhones, c.customerPhone ?? ''].filter(Boolean).map(phoneKey))
  // The order's own tracking number is never a phone number.
  const phoneText = c.trackingNo ? main.split(c.trackingNo).join(' ') : main
  for (const m of phoneText.matchAll(PHONE_RE)) {
    if (!okPhones.has(phoneKey(m[0]))) reasons.push('Contains a phone number that isn\'t the customer\'s or the company\'s')
  }

  // OTP / password / card.
  if (sentences.some((s) => SENSITIVE.test(s) && !NEVER.test(s))) reasons.push('Asks for an OTP, password, PIN or card number')

  // Bank details: only the settings account.
  const okNumbers = new Set([digits(c.settings.bank.accountNo), digits(c.trackingNo), ...[...okPhones]].filter(Boolean))
  const phonesInBody = new Set([...main.matchAll(PHONE_RE)].map((m) => digits(m[0])))
  // Spaces, tabs and dashes only, on one line: \s would cross a line break and join
  // "Account no: 8605806682" with the "2." of the next list line (#28148 v2, 24 Dec 2026).
  for (const m of main.matchAll(/\d[\d \t-]{8,22}\d/g)) {
    const d = digits(m[0])
    if (d.length < 10 || d.length > 16 || phonesInBody.has(d) || okNumbers.has(d) || okNumbers.has(d.replace(/^6/, ''))) continue
    reasons.push('Contains a long number that isn\'t the company bank account or the tracking number')
  }
  for (const m of main.matchAll(BANK_NAMES)) {
    if (!c.settings.bank.bankName.toLowerCase().includes(m[0].toLowerCase())) reasons.push(`Names a bank (${m[0]}) that isn't the company's`)
  }
  if (/akaun|account no|account number|账号|户口/i.test(main) && /\d{6,}/.test(main.replace(/[\s-]/g, '')) && !main.replace(/[\s-]/g, '').includes(digits(c.settings.bank.accountNo))) {
    reasons.push('Bank account number doesn\'t match Settings')
  }

  // Language.
  const lang = detectLanguage(main)
  if (lang && lang !== c.language) reasons.push(`Written in ${lang.toUpperCase()}, but the customer wrote in ${c.language.toUpperCase()}`)

  return [...new Set(reasons)]
}

export interface CheckOutcome { ok: boolean; reasons: string[] }

/** Code checks + the AI check. An AI-check failure blocks the draft (never "ready" unchecked). */
export async function runChecker(ai: CsAi, c: CheckContext, conversation: string, allowedDates: string[]): Promise<CheckOutcome> {
  const reasons = codeCheck(c)
  try {
    const r = await ai.check({
      body: c.body, language: c.language, orderName: c.orderName, allowedPromises: c.allowedPromises, allowedDates, conversation,
      allowedFacts: c.allowedFacts ?? [], allowedLines: globalAllowedLines(c.language, c.issueOpen),
    })
    if (!r.ok) reasons.push(...(r.reasons.length ? r.reasons.map((x) => `AI check: ${x}`) : ['AI check: blocked']))
  } catch (e) {
    reasons.push(`AI check couldn't run: ${e instanceof Error ? e.message : String(e)}`)
  }
  return { ok: reasons.length === 0, reasons: [...new Set(reasons)] }
}
