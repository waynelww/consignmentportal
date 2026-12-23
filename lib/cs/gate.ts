// The email gate: XCMS judges each email of a thread it doesn't have yet BEFORE storing anything,
// and imports only customer-service enquiries that still need our reply. In order:
//   a. Sender (no AI): our own address, no-reply, marketplace, mailing list / bulk, auto-reply → skip.
//   b. Already answered: the newest message in the Gmail thread is ours → skip ("already replied").
//   b2. Only an acknowledgement ("thanks", "ok noted", 👍; lib/cs/ack.ts) → skip ("not CS", "Acknowledgement only").
//   c. Relevance (cheap AI, subject + first ~1,500 chars of the newest customer message):
//      skip → skip ("not CS"); import, unsure or an AI error → import (a person can mark it Not CS).
// Threads XCMS already has keep getting their messages as before (lib/cs/poll.ts ingest).
// A skipped message gets one cs_skipped row (no body) and is never fetched or judged again.
import { ACK_GATE_NOTE, isAcknowledgement } from './ack'
import { GATE_TEXT_CHARS, type CsAi } from './ai'
import { senderKind } from './filter'
import { header, parseAddress, type GmailMessage, type ParsedMessage } from './mime'
import { CS_MAILBOX } from './types'

export type SkipReason = 'sender' | 'already_replied' | 'not_cs'
export type GateResult = { import: true; note: string | null } | { import: false; reason: SkipReason; note: string }

/** Our own domain: the CS mailbox and the team (internal mail is not a customer enquiry). */
export const OUR_DOMAIN = 'xocks.co'

const AUTO_REPLY_SUBJECT = /^\s*(auto(matic)?[\s_-]*(reply|response)|autoreply|out of (the )?office|away from (the )?office|on (annual |medical )?leave|i am (currently )?(away|out of office)|vacation reply|balasan automatik|自动回复)\b/i
const NOT_CHECKED = new Set(['DRAFT', 'SPAM', 'TRASH', 'CHAT'])

export function isOurs(p: { fromEmail: string; labelIds: string[] }): boolean {
  const email = p.fromEmail.toLowerCase()
  return email === CS_MAILBOX || p.labelIds.includes('SENT') || email.endsWith(`@${OUR_DOMAIN}`)
}

/** Step a. Why the sender alone says skip, or null. Pure. */
export function senderSkip(p: Pick<ParsedMessage, 'fromEmail' | 'labelIds' | 'bulk' | 'subject'> & { autoReply?: boolean }): string | null {
  if (isOurs(p)) return 'Our own address'
  const kind = senderKind({ fromEmail: p.fromEmail, bulk: p.bulk })
  if (kind === 'no_reply') return 'No-reply sender'
  if (kind === 'marketplace') return 'Marketplace notification'
  if (p.autoReply || AUTO_REPLY_SUBJECT.test(p.subject)) return 'Automatic reply'
  if (kind === 'bulk') return 'Mailing list / bulk mail'
  return null
}

/** Step b. Is the newest real message of the thread (metadata) ours? Drafts, spam and trash don't count. Pure. */
export function newestIsOurs(thread: { messages: GmailMessage[] }): boolean {
  const real = (thread.messages ?? []).filter((m) => !(m.labelIds ?? []).some((l) => NOT_CHECKED.has(l)))
  if (!real.length) return false
  const newest = real.reduce((a, b) => (Number(b.internalDate ?? 0) >= Number(a.internalDate ?? 0) ? b : a))
  const from = parseAddress(header(newest.payload, 'From')).email
  return isOurs({ fromEmail: from, labelIds: newest.labelIds ?? [] })
}

/** The AI note, kept short and never carrying the email's own words. Pure. */
export function safeNote(note: string | null | undefined, emailText: string, fallback: string): string {
  const n = (note ?? '').replace(/\s+/g, ' ').trim().slice(0, 140)
  if (!n) return fallback
  const hay = emailText.replace(/\s+/g, ' ').toLowerCase()
  const low = n.toLowerCase()
  for (let i = 0; i + 25 <= low.length; i++) if (hay.includes(low.slice(i, i + 25))) return fallback
  if (/[\w.+-]+@[\w-]+\.[\w.]+/.test(n) || /\+?\d[\d\s-]{7,}\d/.test(n)) return fallback
  return n
}

/**
 * Judge one message of a thread XCMS doesn't have yet. `threadNewestIsOurs` is asked only when the
 * sender check passes (one Gmail call per new thread, cached by the caller).
 */
export async function gateMessage(
  p: ParsedMessage,
  ctx: { ai: Pick<CsAi, 'relevance'> & Partial<Pick<CsAi, 'ack'>>; threadNewestIsOurs: () => Promise<boolean> },
): Promise<GateResult> {
  const why = senderSkip(p)
  if (why) return { import: false, reason: 'sender', note: why }
  if (await ctx.threadNewestIsOurs()) return { import: false, reason: 'already_replied', note: 'We already replied in this thread' }
  // Only "thanks" / "ok noted" / 👍 and nothing else: nothing to answer.
  const ack = await isAcknowledgement({ body: p.body, fromName: p.fromName, reaction: p.reaction ?? null, hasAttachments: p.hasAttachments }, ctx.ai.ack ? { ack: ctx.ai.ack } : null)
  if (ack.ack) return { import: false, reason: 'not_cs', note: ACK_GATE_NOTE }
  const text = p.body.slice(0, GATE_TEXT_CHARS)
  try {
    const r = await ctx.ai.relevance({ subject: p.subject, text })
    if (r.decision === 'skip') return { import: false, reason: 'not_cs', note: safeNote(r.note, `${p.subject}\n${text}`, 'Not a customer-service enquiry') }
    return { import: true, note: r.decision === 'unsure' ? 'AI unsure: imported for a person to check' : null }
  } catch {
    return { import: true, note: 'AI check failed: imported for a person to check' }
  }
}
