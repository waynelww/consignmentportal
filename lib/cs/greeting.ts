// Who we greet, and lines a reply must not have (first real draft, #28148, 23 Dec 2026).
//   • Greeting name: the name the customer SIGNS the email with ("Regards, Ms Loh" → "Ms Loh",
//     their form kept); else the From display name if it looks like a person; else the order's
//     first name; else "Hi there". One name only: the reply never uses another of their names.
//   • No stock claims: nothing says a colour / size / design is available or in stock, or that we
//     swap "on the spot", unless the facts include a real stock check (none exist yet).
//   • No "We'll check your reply by <time>": a time is given only for an update on something WE do.
// Pure: no database, no AI. Customer text is never logged.
import { looksLikeNonPerson } from './link'
import type { CsLanguage } from './types'

// ── Greeting name ────────────────────────────────────────────────────────────────────────

/** Titles kept as part of the name ("Ms Loh"), never a name on their own. */
const TITLE_WORDS = new Set([
  'mr', 'mrs', 'ms', 'miss', 'mdm', 'madam', 'dr', 'prof', 'encik', 'en', 'puan', 'pn', 'cik', 'tuan', 'dato', 'datin', 'datuk', "dato'", 'kak', 'akak',
])
/** Words that are never part of a signed name ("Thanks for your help", "Regards team"). */
const NOT_NAME = new Set([
  'for', 'you', 'your', 'u', 'the', 'a', 'an', 'and', 'so', 'much', 'very', 'again', 'all', 'in', 'advance', 'team', 'xocks', 'lot', 'lots',
  'regards', 'thanks', 'thank', 'best', 'kind', 'warm', 'sincerely', 'cheers', 'banyak', 'kasih', 'terima', 'sent', 'from', 'my', 'iphone',
  'android', 'please', 'pls', 'help', 'reply', 'soon', 'asap', 'waiting', 'tq', 'thx', 'ok', 'okay', 'noted', 'is', 'are', 'to', 'of', 'me',
  'we', 'our', 'this', 'that', 'it', 'order', 'socks', 'hi', 'hello', 'dear',
])

// The sign-off phrase, then (optionally) the name on the same line.
const CLOSING = String.raw`(?:(?:best|kind|warm|warmest|with)\s+regards|regards|rgds|br|thanks\s+(?:and|&)\s+regards|many\s+thanks|thanks(?:\s+(?:a\s+lot|so\s+much|again|in\s+advance))?|thank\s+you(?:\s+(?:so\s+much|very\s+much|again))?|thx|tq(?:vm|sm)?|ty|cheers|sincerely|yours\s+(?:sincerely|truly|faithfully)|best\s+wishes|best|warmly|terima\s+kasih(?:\s+banyak)?|salam(?:\s+hormat)?|wassalam|sekian|daripada|yang\s+benar|谢谢|謝謝|多谢|多謝|感谢|感謝|此致敬礼|此致|敬上|祝好)`
const CLOSING_LINE = new RegExp(`^${CLOSING}(?<sep>\\s*[,，.!！:;~-]+\\s*|\\s+)?(?<rest>.*)$`, 'iu')
/** Trailing lines that are not the customer's own (device footers). */
const FOOTER = /^(?:--\s*|_{3,}|(?:sent|dihantar|dikirim) (?:from|dari|via) .*|get outlook for .*|从我的.+发送|發自我的.+)$/i
const CJK = /\p{Script=Han}/u

/** A name the customer signed with: 1–4 words (or a short CJK name), no digits / @ / links. Returns it cleaned, or null. */
export function cleanSignedName(raw: string): string | null {
  let s = raw.trim().replace(/^[-–—~*]+\s*/, '').replace(/[\s,，.!！:;~]+$/u, '').trim()
  if (!s || s.length > 40 || /[\d@/\\:]|https?|www\./i.test(s)) return null
  if (CJK.test(s)) {
    s = s.replace(/\s+/g, '')
    return /^[\p{Script=Han}·]{1,4}$/u.test(s) ? s : null
  }
  const words = s.split(/\s+/)
  if (words.length > 4) return null
  let named = 0
  const out: string[] = []
  for (const w of words) {
    const bare = w.replace(/[.'’]+$/g, '').toLowerCase()
    if (!/^[\p{L}][\p{L}'’.-]*$/u.test(w)) return null
    if (TITLE_WORDS.has(bare) || TITLE_WORDS.has(bare.replace(/\.$/, ''))) { out.push(w); continue }
    if (NOT_NAME.has(bare)) return null
    named++
    // "aina" → "Aina" (casual lower case); "McKenzie" / "Ms Loh" keep their form.
    out.push(w === w.toLowerCase() ? w[0].toUpperCase() + w.slice(1) : w)
  }
  return named ? out.join(' ') : null
}

/**
 * The name the customer signs the email with, or null. Looks at the last lines (device footers
 * dropped) for a sign-off: "Regards, Ms Loh", "Thanks, Aina", "Terima kasih, Siti", "谢谢, 王", or
 * the phrase on one line and the name on the next ("Regards,\nMs Loh"), or "- Aina" on the last line.
 */
export function signOffName(body: string | null | undefined): string | null {
  const lines = (body ?? '').replace(/\r\n?/g, '\n').split('\n').map((l) => l.trim()).filter(Boolean)
  while (lines.length && FOOTER.test(lines[lines.length - 1])) lines.pop()
  const n = lines.length
  if (!n) return null
  for (let i = n - 1; i >= Math.max(0, n - 4); i--) {
    const m = CLOSING_LINE.exec(lines[i])
    if (!m) continue
    const rest = (m.groups?.rest ?? '').trim()
    const sep = m.groups?.sep ?? ''
    if (rest) {
      // "Thanks Aina" (space only) counts; "Best colour…" does not (cleanSignedName refuses most words,
      // and a space-only "best"/"br"/"ty" needs a comma).
      if (!/[,，.!！:;~-]/.test(sep) && /^(best|br|ty|daripada)$/i.test(lines[i].split(/\s+/)[0])) continue
      const name = cleanSignedName(rest)
      if (name) return name
      continue
    }
    // The phrase alone on its line: the name is the next line (the last lines only).
    if (i + 1 < n && i + 1 >= n - 2) {
      const name = cleanSignedName(lines[i + 1])
      if (name) return name
    }
  }
  const last = lines[n - 1]
  if (/^[-–—~]\s*\S/.test(last)) return cleanSignedName(last)
  return null
}

/** First name of a full name, with a leading title kept ("Ms Tan Mei" → "Ms Tan"; "Aina Rahman" → "Aina"). */
export function firstNameOf(full: string | null | undefined): string | null {
  const s = (full ?? '').trim().replace(/\s+/g, ' ')
  if (!s) return null
  if (CJK.test(s) && !/\s/.test(s)) return cleanSignedName(s)
  const words = s.split(' ')
  const out: string[] = []
  for (const w of words) {
    out.push(w)
    if (!TITLE_WORDS.has(w.replace(/\.$/, '').toLowerCase())) break
  }
  return cleanSignedName(out.join(' '))
}

export type GreetingSource = 'sign_off' | 'from_name' | 'order_name' | 'none'
export interface GreetingPick { name: string | null; source: GreetingSource }

/**
 * Who the reply greets. Customer messages newest first: the first sign-off name wins. Else the From
 * display name if it looks like a person. Else the order's first name. Else none ("Hi there").
 */
export function pickGreetingName(p: { inboundBodies: string[]; fromName: string | null; orderCustomerName: string | null }): GreetingPick {
  for (const b of [...p.inboundBodies].reverse()) {
    const n = signOffName(b)
    if (n) return { name: n, source: 'sign_off' }
  }
  if (p.fromName && !looksLikeNonPerson(p.fromName)) {
    const n = firstNameOf(p.fromName)
    if (n) return { name: n, source: 'from_name' }
  }
  const o = firstNameOf(p.orderCustomerName)
  if (o) return { name: o, source: 'order_name' }
  return { name: null, source: 'none' }
}

/** The greeting line for a name (or none), in the customer's language. */
export function greetingLine(name: string | null, language: CsLanguage): string {
  if (language === 'zh') return name ? `${name}，您好！` : '您好！'
  if (language === 'ms') return name ? `Hai ${name},` : 'Hai,'
  return name ? `Hi ${name},` : 'Hi there,'
}

const GREETING_START = /^\s*(?:(?:hi|hello|hey|dear|hai|helo|salam|assalamualaikum)\b[^\n]{0,60}|[^\n]{0,20}(?:您好|你好)[^\n]{0,10})\s*$/i

/** Make the reply's first line the greeting for `name` (replaces the AI's greeting, or adds one). */
export function ensureGreeting(body: string, name: string | null, language: CsLanguage): string {
  const want = greetingLine(name, language)
  const text = body.replace(/\r\n?/g, '\n').replace(/^\s+/, '')
  const nl = text.indexOf('\n')
  const first = nl >= 0 ? text.slice(0, nl) : text
  // "Hi Yen, thanks for…" on one line: replace just the greeting part.
  const inline = /^(?:hi|hello|hey|dear|hai|helo)\s+[^,!\n]{1,40}[,!]\s*(?=\S)/i.exec(first)
  if (inline) {
    // "Hi Yen! 😊" → "Hi Ms Loh, 😊" (an emoji alone keeps its place on the greeting line).
    const rest = text.slice(inline[0].length)
    const tail = /^[\p{Extended_Pictographic}\u200d\ufe0f ]+(?=\n|$)/u.exec(rest)
    if (tail) return `${want} ${tail[0].trim()}${rest.slice(tail[0].length)}`
    return `${want}\n\n${rest}`
  }
  if (GREETING_START.test(first)) return `${want}${nl >= 0 ? text.slice(nl) : ''}`
  return `${want}\n\n${text}`
}

/**
 * Other names of the customer the reply must NOT use (never mix names): words of the From name and
 * the order name that are not part of the greeting name. Titles and very short words are left out.
 * Returned capitalised; the checker matches them case-sensitively (so "will" is not "Will").
 */
export function namesToAvoid(greeting: string | null, others: (string | null | undefined)[]): string[] {
  const keep = new Set((greeting ?? '').toLowerCase().split(/\s+/).filter(Boolean))
  const out = new Set<string>()
  for (const o of others) {
    for (const w of (o ?? '').trim().split(/\s+/)) {
      const bare = w.replace(/[^\p{L}'’-]/gu, '')
      const low = bare.toLowerCase()
      if (bare.length < 3 || TITLE_WORDS.has(low) || NOT_NAME.has(low) || keep.has(low) || CJK.test(bare)) continue
      if (greeting && greeting.toLowerCase().includes(low)) continue
      out.add(bare[0].toUpperCase() + bare.slice(1))
    }
  }
  return [...out]
}

// ── No stock claims ──────────────────────────────────────────────────────────────────────

const COLOUR = String.raw`black|white|grey|gray|navy|blue|red|green|pink|yellow|beige|brown|purple|orange|cream|maroon|hitam|putih|kelabu|biru|merah|hijau|kuning|coklat|ungu|oren`
/** Claims that something is in stock / available / swapped on the spot (EN / BM / ZH). */
export const STOCK_CLAIM_RE = new RegExp([
  String.raw`\bin[\s-]stock\b`,
  String.raw`\bon the spot\b`,
  String.raw`\b(?:right away|straight away|immediately)\b[^.!?\n]{0,30}\b(?:swap|exchange|replace|change)`,
  String.raw`\b(?:swap|exchange|replace|change)\w*\b[^.!?\n]{0,40}\b(?:right away|straight away|immediately|instantly)\b`,
  String.raw`\bavailable\b`,
  String.raw`\bwe(?:'ve| have| do have| still have| got)\s+(?:(?:the|it|them|that|this|those|these|one|some|a pair|pairs)\s+)?(?:in\s+)?(?:${COLOUR}|size|saiz|stock|plenty)\b`,
  String.raw`\b(?:${COLOUR})\s+(?:is|are)\s+(?:still\s+)?(?:ready|there)\b`,
  String.raw`\b(?:ada|masih ada)\s+stok\b|\bstok\s+(?:ada|masih ada|mencukupi)\b|\btersedia\b|\bdi tempat\b|\bserta[- ]merta\b|\bkami ada\s+(?:warna|saiz|${COLOUR})`,
  String.raw`有货|有現貨|有现货|有库存|有庫存|现货|現貨|当场|當場|马上换|馬上換|立即更换|立即更換|我们有(?:黑色|白色|灰色|尺码|这个尺码|这款|颜色)`,
].join('|'), 'i')
/** Phrases with "no"/"not"/不 that do not negate the claim. */
const NOT_A_NEGATION = /\bno (?:problem|worries|issue)s?\b|\bnot a problem\b|\btiada masalah\b|\btak apa\b|没问题|沒問題|不好意思|不用担心|不用擔心/gi
const STOCK_NEGATED = /\b(?:not|no|cannot|can't|can’t|unable|don't|doesn't|isn't|aren't|tidak|tak|bukan|belum)\b|不|无法|沒有|没有/i

/** Sentences that claim stock / availability / an on-the-spot swap (negated ones are fine). */
export function stockClaims(text: string): string[] {
  const out: string[] = []
  for (const s of text.split(/(?<=[.!?。！？])\s+|\n+/)) {
    const m = STOCK_CLAIM_RE.exec(s)
    if (!m) continue
    // Negated only by a word before the claim: "No problem, we'll swap them on the spot" is a claim (#28148).
    const before = s.slice(0, m.index + m[0].length).replace(NOT_A_NEGATION, ' ')
    if (STOCK_NEGATED.test(before)) continue
    // "available" about tracking or reaching us is not a stock claim.
    if (/^available$/i.test(m[0].trim()) && /tracking|whatsapp|reach us|contact us|\bhours\b|we(?:'re| are) available/i.test(s)) continue
    out.push(m[0].trim())
  }
  return out
}

// ── No "we'll check your reply by <time>" ────────────────────────────────────────────────

/** A sentence about the customer's reply ("check your reply", "once you reply", "balasan anda", "您的回复"). */
const REPLY_REF = /\b(?:your|ur)\s+(?:reply|response|answer|confirmation)\b|\bonce (?:you|u)\s+(?:reply|respond|confirm|get back)|\b(?:when|after|as soon as) (?:you|u)\s+(?:reply|respond|get back)|\bhear (?:back )?from you\b|\bbalasan (?:anda|awak|puan|encik)\b|\bjawapan (?:anda|awak)\b|(?:您|你)的(?:回复|回覆|答复)|(?:您|你)回复(?:后|之后)?/i
/** …with a time or a "by" (a deadline we give ourselves for reading it). */
const DEADLINE = /\b(?:by|before|on|within)\s+(?:mon|tue|wed|thu|fri|sat|sun|today|tomorrow|tonight|\d)|\b\d{1,2}(?::\d{2})?\s*(?:am|pm)\b|\b(?:sebelum|menjelang|pada)\s+(?:isnin|selasa|rabu|khamis|jumaat|sabtu|ahad|esok|hari ini|\d)|(?:前|之前|点|點)/i

/** Is this a "we'll check your reply by <time>" sentence? */
export function isReplyWaitSentence(s: string): boolean {
  return REPLY_REF.test(s) && DEADLINE.test(s)
}

/** Remove "We'll check your reply by Thu 24 Dec, 1pm."-type sentences (EN / BM / ZH). Lines left empty go. */
export function stripReplyWait(body: string): string {
  const lines = body.replace(/\r\n?/g, '\n').split('\n')
  const out: string[] = []
  for (const line of lines) {
    if (!line.trim()) { out.push(line); continue }
    const parts = line.split(/(?<=[.!?。！？])\s*/)
    const kept = parts.filter((p) => !isReplyWaitSentence(p))
    if (kept.length === parts.length) { out.push(line); continue }
    const joined = kept.join(' ').replace(/\s{2,}/g, ' ').trimEnd()
    if (joined.trim()) out.push(joined)
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim()
}
