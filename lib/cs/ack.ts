// "Thanks" / "ok noted" / 👍: a customer message that only acknowledges needs no reply.
// Decided in three steps, cheapest first:
//   1. A Gmail emoji reaction, or a body that is only emoji → acknowledgement.
//   2. Rules (no AI): after the quoted history (already cut in mime.ts) and the signature are removed,
//      every word is a thanks/ok word (EN / BM / ZH) or the sender's own name → acknowledgement.
//      A question mark, a "but / still / wrong / torn…" word, an attachment or a long message → NOT.
//   3. Anything else short: the cheap AI (CS_GATE_MODEL), "ack_only" only when the message asks
//      nothing, reports no new problem and needs no action. Unsure or an AI error → NOT.
// Pure except step 3 (injected). Message text is customer data: never logged.
import type { CsAi } from './ai'

export type AckRule = 'ack' | 'not_ack' | 'unsure'
export interface AckInput {
  body: string
  /** The sender's display name: "Thanks, Aina" is still just thanks. */
  fromName?: string | null
  /** A Gmail emoji reaction (ParsedMessage.reaction): non-null = a reaction. */
  reaction?: string | null
  hasAttachments?: boolean
}
export interface AckResult { ack: boolean; how: 'reaction' | 'emoji' | 'rule' | 'ai' | null }

/** Longer than this (after the signature is cut) is never "just thanks": no AI call. */
export const ACK_MAX_CHARS = 280
/** What the AI sees of the message. */
export const ACK_AI_CHARS = 600

// Emoji (pictographs, skin tones, joiners, variation selectors, keycaps, flags).
const EMOJI_ONLY = /^(?:\p{Extended_Pictographic}|\p{Emoji_Modifier}|\p{Regional_Indicator}|\u200d|\ufe0f|\u20e3|\s)+$/u
const EMOJI = /(?:\p{Extended_Pictographic}|\p{Emoji_Modifier}|\p{Regional_Indicator}|\u200d|\ufe0f|\u20e3)/gu

// Where a signature or sign-off starts: that line and everything after it is dropped.
const SIGNATURE_START = [
  /^--\s*$/,
  /^_{3,}\s*$/,
  /^(sent|dihantar|dikirim) (from|dari|via) /i,
  /^get outlook for /i,
  /^(best|kind|warm|warmest)?\s*regards?,?$/i,
  /^(thanks|thank you) (and|&) (best )?regards?,?$/i,
  /^(sincerely|cheers|yours truly|salam|wassalam|sekian),?$/i,
  /^从我的.+发送$/,
]

/** Drop the signature block (from the first sign-off line). The quoted history is already cut. Pure. */
export function stripSignature(text: string): string {
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  const out: string[] = []
  for (const line of lines) {
    const t = line.trim()
    if (out.join('').trim() && SIGNATURE_START.some((re) => re.test(t))) break
    out.push(line)
  }
  return out.join('\n').trim()
}

// Words that only say thanks / ok (lowercase, after punctuation is removed).
const ACK_WORDS = new Set([
  // English
  'thanks', 'thank', 'thankyou', 'thanx', 'thx', 'tq', 'tqvm', 'tqsm', 'ty', 'tysm', 'tyvm', 'tks', 'tnx', 'thnks', 'thnx',
  'you', 'u', 'so', 'very', 'much', 'a', 'lot', 'lots', 'many', 'again', 'indeed', 'too',
  'ok', 'okay', 'okey', 'okie', 'okk', 'okok', 'oki', 'k', 'kk', 'noted', 'note', 'alright', 'allright', 'aight', 'right',
  'great', 'good', 'nice', 'cool', 'awesome', 'perfect', 'wonderful', 'excellent', 'amazing', 'super', 'lovely', 'sweet',
  'received', 'receive', 'got', 'it', 'gotcha', 'understood', 'understand', 'i', 'see', 'will', 'do', 'wait', 'all', 'well',
  'yes', 'yeah', 'yea', 'yep', 'yup', 'ya', 'yaa', 'sure', 'fine', 'sounds', 'appreciate', 'appreciated', 'it\'s', 'its',
  'for', 'the', 'your', 'info', 'information', 'update', 'reply', 'help', 'quick', 'fast', 'prompt', 'response', 'kind', 'assistance', 'with', 'and',
  'have', 'nice', 'day', 'weekend', 'bro', 'sis', 'dear', 'hi', 'hello', 'hey', 'team', 'xocks', 'guys', 'all',
  // Bahasa Melayu
  'terima', 'kasih', 'banyak', 'byk', 'trima', 'tqsm', 'baik', 'baiklah', 'okeh', 'okey', 'okay', 'sama', 'samasama', 'diterima',
  'faham', 'dah', 'sudah', 'terima', 'ya', 'yaa', 'baiknya', 'mantap', 'bagus', 'cantik', 'syukur', 'alhamdulillah', 'puan', 'encik', 'kak', 'akak', 'abang', 'bang', 'adik', 'cik', 'tuan',
  'jazakallah', 'jzk', 'semoga', 'hari', 'yang', 'indah', 'ye', 'yer', 'je', 'jer', 'lah', 'la', 'ah', 'ok2',
])
// At least one of these (or a Chinese phrase) must be there for a message to be "just thanks":
// without one the AI is not asked.
const CORE_ACK = new Set([
  'thanks', 'thank', 'thankyou', 'thanx', 'thx', 'tq', 'tqvm', 'tqsm', 'ty', 'tysm', 'tyvm', 'tks', 'tnx', 'thnks', 'thnx', 'appreciate', 'appreciated',
  'ok', 'okay', 'okey', 'okie', 'okk', 'okok', 'oki', 'kk', 'ok2', 'noted', 'alright', 'allright', 'aight', 'received', 'got', 'gotcha', 'understood',
  'great', 'good', 'nice', 'cool', 'awesome', 'perfect', 'wonderful', 'excellent', 'amazing', 'lovely', 'sure', 'fine',
  'terima', 'trima', 'kasih', 'baik', 'baiklah', 'okeh', 'diterima', 'faham', 'mantap', 'bagus', 'alhamdulillah', 'jazakallah', 'jzk',
])
// Chinese thanks / ok phrases (no spaces between words: removed as phrases, longest first).
const ACK_ZH = ['非常感谢', '谢谢你们', '谢谢你', '谢谢您', '多谢', '谢谢', '感谢', '谢了', '好的', '好滴', '收到了', '收到', '知道了', '明白了', '明白', '了解', '没问题', '辛苦了', '好']
// A word that turns "thanks" into something that needs a reply (no AI needed to say NOT).
const NOT_ACK_WORDS = /\b(but|however|still|yet|not|no|never|haven'?t|hasn'?t|didn'?t|don'?t|doesn'?t|isn'?t|wasn'?t|can'?t|cannot|won'?t|wrong|torn|damaged?|defect(ive)?|broken|missing|late|where|when|why|how|what|which|change|cancel|refund|return|exchange|please|pls|plz|can|could|would|tapi|tetapi|belum|masih|tak|tidak|salah|rosak|koyak|hilang|mana|bila|kenapa|macam ?mana|boleh|tolong|tukar|batal)\b|但是|可是|还没|没有|不|错|破|坏|哪里|什么时候|为什么|怎么|可以|请|能不能/i

const OK_PHRASES = /\b(no (problem|problemo|prob|probs|worries|worry)|never ?mind|nvm|it'?s ok(ay)?|its fine|tak (apa|pe|mengapa)|takpe|takpa|tiada masalah|xpe)\b|没问题|没关系|不客气|不用谢/gi

const normaliseWords = (s: string) =>
  s.toLowerCase().replace(EMOJI, ' ').replace(/[^\p{L}\p{N}'\s]/gu, ' ').replace(/'/g, '').split(/\s+/).filter(Boolean)

/** Rules only (no AI). 'ack' = surely just thanks; 'not_ack' = surely needs a look; 'unsure' = ask the AI. Pure. */
export function ackByRule(p: AckInput): AckRule {
  if (p.reaction !== undefined && p.reaction !== null) return 'ack'
  const text = stripSignature(p.body ?? '')
  if (!text) return p.hasAttachments ? 'not_ack' : 'unsure' // an empty email: let a person see it
  if (EMOJI_ONLY.test(text)) return p.hasAttachments ? 'not_ack' : 'ack'
  if (p.hasAttachments) return 'not_ack'
  if (/[?？]/.test(text)) return 'not_ack'
  if (text.length > ACK_MAX_CHARS) return 'not_ack'
  if (/\d{3,}|@|https?:\/\//i.test(text)) return 'not_ack' // order numbers, addresses, phones, links
  // "no problem" / "tak apa" are thanks too: take them out before the "no / tak" check.
  const okPhrase = new RegExp(OK_PHRASES.source, 'i').test(text)
  let rest = text.replace(OK_PHRASES, ' ')
  if (NOT_ACK_WORDS.test(` ${rest.toLowerCase()} `)) return 'not_ack'
  const zh = ACK_ZH.some((z) => rest.includes(z))
  for (const z of ACK_ZH) rest = rest.split(z).join(' ')
  const names = new Set(normaliseWords(p.fromName ?? ''))
  const words = normaliseWords(rest)
  if (!words.length) return 'ack' // only Chinese thanks / "no problem" / emoji / punctuation
  // No thanks / ok word at all: it can't be "just thanks", so the AI isn't asked.
  if (!zh && !okPhrase && !words.some((w) => CORE_ACK.has(w))) return 'not_ack'
  return words.every((w) => ACK_WORDS.has(w) || names.has(w)) ? 'ack' : 'unsure'
}

/** The whole check: rules, then the cheap AI for what the rules can't tell. Unsure / AI error → not an ack. */
export async function isAcknowledgement(p: AckInput, ai: Pick<CsAi, 'ack'> | null): Promise<AckResult> {
  if (p.reaction !== undefined && p.reaction !== null) return { ack: true, how: 'reaction' }
  const rule = ackByRule(p)
  if (rule === 'ack') return { ack: true, how: EMOJI_ONLY.test(stripSignature(p.body ?? '')) ? 'emoji' : 'rule' }
  if (rule === 'not_ack' || !ai) return { ack: false, how: null }
  const text = stripSignature(p.body ?? '')
  if (!text) return { ack: false, how: null }
  try {
    const r = await ai.ack({ text: text.slice(0, ACK_AI_CHARS) })
    return r.answer === 'ack_only' ? { ack: true, how: 'ai' } : { ack: false, how: null }
  } catch {
    return { ack: false, how: null }
  }
}

export const ACK_CLOSED_EVENT = 'ack_closed'
export const ACK_PENDING_EVENT = 'ack_pending'
export const ACK_CLOSED_TEXT = 'Customer acknowledged — closed, no reply needed'
export const ACK_PENDING_TEXT = 'Customer acknowledged — no reply needed; still pending:'
export const ACK_GATE_NOTE = 'Acknowledgement only'
export const ACK_CLOSED_LINE = 'Closed: customer only acknowledged'
