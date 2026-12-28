// When does a conversation have a promised update time (cs_conversations.promised_update_at)?
// Only once the customer has actually been TOLD it (#28148, 24 Dec 2026: a v1 draft set 13:00 when
// it was drafted, was never sent, the team replied by hand at 09:55, and at 13:00 a false
// "Promised an update by …" overdue alert went out).
//
//   1. Drafting never writes promised_update_at. The draft keeps the time it means to give as a
//      draft fact (PROMISE_FACT, value = ISO). It is copied to the conversation only when that draft
//      is really sent (sent from the Gmail draft, or auto-sent) AND the sent text names that time.
//   2. Any reply we send (XCMS or typed by hand in Gmail) clears promised_update_at, unless that
//      same reply states a new update time ("I'll update you by Thu 2pm"), which becomes the promise.
//   3. Each change is a cs_events row: promise_set (body carries the promise and when it was set)
//      or promise_cleared (with the old time). overdueReason() counts a promise only when a
//      promise_set row matches it, and only while no reply was sent after it was set.
// Pure functions here; the DB writes are in applyReplyPromise.
import type { SupabaseClient } from '@supabase/supabase-js'
import { getHrSecret, setHrSecret } from '@/lib/hr/secrets'
import { fmtDay, fmtTime, mytDayStart, mytDow } from '@/lib/orders/time'
import { stripQuoted } from './mime'
import { PROMISE_FACT, type CsConversation, type DraftFact } from './types'

export { PROMISE_FACT }
export const PROMISE_SET_EVENT = 'promise_set'
export const PROMISE_CLEARED_EVENT = 'promise_cleared'
/** hr_secrets marker: the one-time clean-up of draft-time promises has run (value = when). */
export const PROMISE_CLEANUP_KEY = 'cs_promise_cleanup_done'

const DAY = 86400_000
const MIN = 60_000
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
export const dayTimeText = (d: Date | string) => `${WEEKDAYS[mytDow(d)]} ${fmtDay(d)}, ${fmtTime(d)}`

// ── Draft fact ────────────────────────────────────────────────────────────────────────────

/** The draft fact that carries the update time this draft means to give (ISO), or none. */
export function promiseFact(at: string | null): DraftFact[] {
  return at ? [{ label: PROMISE_FACT, value: at }] : []
}

/** The update time a draft means to give, from its facts (null = none). */
export function draftPromise(facts: DraftFact[] | null | undefined): Date | null {
  const v = (facts ?? []).find((f) => f.label === PROMISE_FACT)?.value
  const t = v ? Date.parse(v) : NaN
  return Number.isFinite(t) ? new Date(t) : null
}

// ── Reading a time out of a sent reply ────────────────────────────────────────────────────

const TIME_RE = /\b(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm|a\.m\.|p\.m\.|pagi|petang|malam|tengah hari)(?![a-z])/gi
const ZH_TIME_RE = /(上午|下午|晚上|中午)?\s*(\d{1,2})\s*[点點](?:\s*(\d{1,2})\s*分|半)?/g
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
const MONTHS_MS = ['jan', 'feb', 'mac', 'apr', 'mei', 'jun', 'jul', 'ogos', 'sep', 'okt', 'nov', 'dis']
const DATE_RE = /\b(\d{1,2})\s*(?:st|nd|rd|th)?\s+(jan(?:uari|uary)?|feb(?:ruari|ruary)?|mac|mar(?:ch)?|apr(?:il)?|mei|may|jun(?:e)?|jul(?:ai|y)?|ogos|aug(?:ust)?|sep(?:t|tember)?|okt(?:ober)?|oct(?:ober)?|nov(?:ember)?|dis(?:ember)?|dec(?:ember)?)\b/i
const ZH_DATE_RE = /(\d{1,2})\s*月\s*(\d{1,2})\s*[日号號]/
const WEEKDAY_RES: [RegExp, number][] = [
  [/\b(sun(?:day)?|ahad)\b|(?:周|星期|礼拜)[日天]/i, 0],
  [/\b(mon(?:day)?|isnin)\b|(?:周|星期|礼拜)一/i, 1],
  [/\b(tue(?:s|sday)?|selasa)\b|(?:周|星期|礼拜)二/i, 2],
  [/\b(wed(?:nesday)?|rabu)\b|(?:周|星期|礼拜)三/i, 3],
  [/\b(thu(?:r|rs|rsday)?|khamis)\b|(?:周|星期|礼拜)四/i, 4],
  [/\b(fri(?:day)?|jumaat)\b|(?:周|星期|礼拜)五/i, 5],
  [/\b(sat(?:urday)?|sabtu)\b|(?:周|星期|礼拜)六/i, 6],
]
const TODAY_RE = /\b(today|tonight|this (?:afternoon|evening|morning)|hari ini|malam ini|petang ini)\b|今天|今日|今晚/i
const TOMORROW_RE = /\b(tomorrow|tmr|tmrw|esok|besok)\b|明天|明日/i
/** Words that make a time an update promise in a hand-typed reply ("update you by", "get back to you"). */
const UPDATE_CUE_RE = /\b(update|get back|back to you|let you know|inform|reply|respond|revert|contact you|hear from us|follow up|confirm)\w*|maklum|kemas ?kini|hubungi|balas|beritahu|更新|回复|回覆|通知|联系|告诉|答复/i

function monthIndex(word: string): number {
  const w = word.toLowerCase()
  for (const list of [MONTHS, MONTHS_MS]) {
    const i = list.findIndex((m) => w.startsWith(m))
    if (i >= 0) return i
  }
  return -1
}

/** The text we really sent: quoted history cut off, our sign-off kept. */
export function ownText(body: string | null | undefined): string {
  return stripQuoted(body ?? '')
}

interface Stated { at: Date; cue: boolean }

/** MYT midnight (epoch ms) of the day a sentence names, relative to the send time. */
function dayOf(sentence: string, sentAt: Date): { start: number; explicit: boolean } {
  const sentDay = mytDayStart(sentAt)
  const zh = sentence.match(ZH_DATE_RE)
  const en = sentence.match(DATE_RE)
  let month = -1
  let date = 0
  if (en) { month = monthIndex(en[2]); date = Number(en[1]) }
  else if (zh) { month = Number(zh[1]) - 1; date = Number(zh[2]) }
  if (month >= 0 && date >= 1 && date <= 31) {
    const y = new Date(sentAt.getTime() + 8 * 3600_000).getUTCFullYear()
    // The nearest such date to the send time (a reply on 31 Dec naming "2 Jan" means next year).
    const opts = [y - 1, y, y + 1].map((yy) => Date.UTC(yy, month, date) - 8 * 3600_000)
    opts.sort((a, b) => Math.abs(a - sentDay) - Math.abs(b - sentDay))
    return { start: opts[0], explicit: true }
  }
  if (TOMORROW_RE.test(sentence)) return { start: sentDay + DAY, explicit: true }
  if (TODAY_RE.test(sentence)) return { start: sentDay, explicit: true }
  for (const [re, dow] of WEEKDAY_RES) {
    if (re.test(sentence)) {
      const ahead = (dow - mytDow(sentAt) + 7) % 7
      return { start: sentDay + ahead * DAY, explicit: true }
    }
  }
  return { start: sentDay, explicit: false }
}

/** Every day + clock time a text names, as instants (MYT), with whether its sentence is about an update. */
export function statedTimes(text: string, sentAt: Date): Stated[] {
  const out: Stated[] = []
  const sentences = text.replace(/\r\n?/g, '\n').split(/(?<=[.!?。！？])\s+|\n+/)
  for (const s of sentences) {
    const clock: { h: number; m: number }[] = []
    for (const m of s.matchAll(TIME_RE)) {
      let h = Number(m[1])
      const suffix = m[3].toLowerCase().replace(/\./g, '')
      if (h > 12 || h < 1) continue
      const pm = suffix === 'pm' || suffix === 'petang' || suffix === 'malam' || (suffix === 'tengah hari' && h < 12)
      if (pm && h < 12) h += 12
      if (!pm && h === 12) h = 0
      clock.push({ h, m: Number(m[2] ?? 0) })
    }
    for (const m of s.matchAll(ZH_TIME_RE)) {
      if (!m[1] && !/[点點]\s*(?:前|之前|以前)/.test(s)) continue // a bare "2点" needs 上午/下午 or 前
      let h = Number(m[2])
      if (h > 23) continue
      if ((m[1] === '下午' || m[1] === '晚上') && h < 12) h += 12
      const min = m[0].endsWith('半') ? 30 : Number(m[3] ?? 0)
      clock.push({ h, m: min })
    }
    if (!clock.length) continue
    const day = dayOf(s, sentAt)
    const cue = UPDATE_CUE_RE.test(s)
    for (const c of clock) {
      let at = day.start + c.h * 3600_000 + c.m * MIN
      // "by 10am" written at 3pm with no day named means tomorrow.
      if (!day.explicit && at <= sentAt.getTime()) at += DAY
      out.push({ at: new Date(at), cue })
    }
  }
  return out
}

/** Does the sent text name this exact day + time (to the minute)? */
export function textStatesInstant(text: string, at: Date, sentAt: Date): boolean {
  return statedTimes(text, sentAt).some((s) => Math.abs(s.at.getTime() - at.getTime()) < MIN)
}

/** A NEW update time a hand-typed reply promises: a future day + time in a sentence about an update. */
export function statedPromise(text: string, sentAt: Date): Date | null {
  const future = statedTimes(text, sentAt).filter((s) => s.cue && s.at.getTime() > sentAt.getTime())
  if (!future.length) return null
  return future.sort((a, b) => a.at.getTime() - b.at.getTime())[0].at
}

/**
 * The promise after a reply we sent (rules 1 + 2): the draft's own time if the sent text names it,
 * else a new update time the reply states, else none (the old promise is cleared).
 */
export function promiseAfterReply(sentBody: string, sentAt: Date, intended: Date | null): { at: Date | null; how: 'draft' | 'stated' | 'none' } {
  const text = ownText(sentBody)
  if (intended && intended.getTime() > sentAt.getTime() && textStatesInstant(text, intended, sentAt)) return { at: intended, how: 'draft' }
  const stated = statedPromise(text, sentAt)
  return stated ? { at: stated, how: 'stated' } : { at: null, how: 'none' }
}

// ── Events: when a promise was set ────────────────────────────────────────────────────────

const SET_RE = /\[promise=([^\s\]]+) set=([^\s\]]+)\]/

/** Body of a promise_set row. The bracket carries the promise and when it was set (from the send time). */
export function promiseSetBody(at: Date, setAt: Date, how: string): string {
  return `Update promised by ${dayTimeText(at)} (${how}) [promise=${at.toISOString()} set=${setAt.toISOString()}]`
}

export function parsePromiseSet(body: string | null | undefined): { promise: string; setAt: string } | null {
  const m = (body ?? '').match(SET_RE)
  return m ? { promise: m[1], setAt: m[2] } : null
}

const sameInstant = (a: string | null | undefined, b: string | null | undefined) =>
  !!a && !!b && Math.abs(Date.parse(a) - Date.parse(b)) < MIN

/**
 * When each conversation's CURRENT promised_update_at was set by a sent reply (rule 1/2): the
 * newest promise_set row naming that time. A promise with no such row (e.g. one a draft wrote before
 * 28 Dec 2026) is not a real promise: the map has no entry and overdueReason ignores it.
 */
export async function promiseSetTimes(db: SupabaseClient, convs: Pick<CsConversation, 'id' | 'promised_update_at'>[]): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  const withPromise = convs.filter((c) => c.promised_update_at)
  for (let i = 0; i < withPromise.length; i += 100) {
    const chunk = withPromise.slice(i, i + 100)
    const { data } = await db.from('cs_events').select('conversation_id, body').eq('kind', PROMISE_SET_EVENT).in('conversation_id', chunk.map((c) => c.id))
    const byId = new Map(chunk.map((c) => [c.id, c.promised_update_at]))
    for (const e of data ?? []) {
      const p = parsePromiseSet(e.body as string)
      const id = e.conversation_id as string
      if (!p || !sameInstant(p.promise, byId.get(id))) continue
      const prev = out.get(id)
      if (!prev || Date.parse(p.setAt) > Date.parse(prev)) out.set(id, p.setAt)
    }
  }
  return out
}

/**
 * Rules 1 + 2 in the DB, after a reply we sent at `sentAt`: set the new promise (promise_set) or clear
 * the old one (promise_cleared). Returns the fields written to the conversation.
 */
export async function applyReplyPromise(
  db: SupabaseClient,
  conv: Pick<CsConversation, 'id' | 'promised_update_at'>,
  p: { body: string; sentAt: string; intended: Date | null; via: string },
): Promise<{ promised_update_at: string | null }> {
  const sentAt = new Date(p.sentAt)
  const r = promiseAfterReply(p.body, sentAt, p.intended)
  const next = r.at ? r.at.toISOString() : null
  const insert = async (kind: string, body: string) => { await db.from('cs_events').insert({ conversation_id: conv.id, kind, actor: 'system', body }) }
  if (next) {
    await db.from('cs_conversations').update({ promised_update_at: next }).eq('id', conv.id)
    await insert(PROMISE_SET_EVENT, promiseSetBody(r.at!, sentAt, r.how === 'draft' ? `named in the ${p.via}` : `stated in the ${p.via}`))
  } else if (conv.promised_update_at) {
    await db.from('cs_conversations').update({ promised_update_at: null }).eq('id', conv.id)
    await insert(PROMISE_CLEARED_EVENT, `Promise cleared: the ${p.via} gives no update time (was ${dayTimeText(conv.promised_update_at)})`)
  }
  return { promised_update_at: next }
}

// ── One-time clean-up of draft-time promises (first poll after deploy) ────────────────────

export interface PromiseCleanup { checked: number; cleared: number; kept: number; alertsRead: number; clearedIds: string[] }

const CLOSED = ['done', 'not_cs']

/**
 * For every OPEN conversation with a promised_update_at: keep it only if the newest reply we sent
 * names that time (it then gets the promise_set row the overdue rule needs, set at that reply's time);
 * otherwise clear it (promise_cleared with the old time) and mark its overdue in-app alerts read (not
 * deleted). Closed conversations (done, not CS) are not touched. Runs once (PROMISE_CLEANUP_KEY);
 * `dryRun` writes nothing and only counts.
 */
export async function promiseCleanupOnce(
  db: SupabaseClient,
  now: Date,
  opts: { force?: boolean; dryRun?: boolean; getSecret?: (db: SupabaseClient, k: string) => Promise<string | null>; setSecret?: (db: SupabaseClient, k: string, v: string) => Promise<void> } = {},
): Promise<PromiseCleanup | null> {
  const getS = opts.getSecret ?? getHrSecret
  const setS = opts.setSecret ?? setHrSecret
  if (!opts.force && !opts.dryRun && await getS(db, PROMISE_CLEANUP_KEY)) return null
  const out: PromiseCleanup = { checked: 0, cleared: 0, kept: 0, alertsRead: 0, clearedIds: [] }
  const { data, error } = await db.from('cs_conversations').select('id, status, promised_update_at')
    .not('promised_update_at', 'is', null).not('status', 'in', `(${CLOSED.join(',')})`).limit(2000)
  if (error) throw new Error(`promise clean-up: ${error.message}`)
  for (const c of (data ?? []) as Pick<CsConversation, 'id' | 'status' | 'promised_update_at'>[]) {
    out.checked++
    const { data: last } = await db.from('cs_messages').select('sent_at, body_text').eq('conversation_id', c.id).eq('direction', 'out')
      .not('sent_at', 'is', null).order('sent_at', { ascending: false }).limit(1)
    const reply = last?.[0]
    const promise = new Date(c.promised_update_at!)
    const told = !!reply && textStatesInstant(ownText(reply.body_text as string), promise, new Date(reply.sent_at as string))
    if (told) {
      out.kept++
      if (opts.dryRun) continue
      await db.from('cs_events').insert({ conversation_id: c.id, kind: PROMISE_SET_EVENT, actor: 'system',
        body: promiseSetBody(promise, new Date(reply!.sent_at as string), 'named in our newest sent reply; kept by the one-time clean-up') })
      continue
    }
    out.cleared++
    out.clearedIds.push(c.id)
    if (opts.dryRun) continue
    const { data: upd } = await db.from('cs_conversations').update({ promised_update_at: null }).eq('id', c.id).eq('promised_update_at', c.promised_update_at!).select('id')
    if (!upd?.length) { out.cleared--; out.clearedIds.pop(); continue }
    await db.from('cs_events').insert({ conversation_id: c.id, kind: PROMISE_CLEARED_EVENT, actor: 'system',
      body: `Promise cleared by the one-time clean-up: our newest sent reply doesn't give that time (was ${dayTimeText(promise)}, ${promise.toISOString()})` })
  }
  if (out.clearedIds.length) {
    for (let i = 0; i < out.clearedIds.length; i += 100) {
      const q = db.from('notifications').select('id').eq('reference_type', 'cs_conversation').in('reference_id', out.clearedIds.slice(i, i + 100))
        .like('title', 'Customer service overdue:%').eq('is_read', false)
      const { data: n } = await q
      out.alertsRead += (n ?? []).length
      if (!opts.dryRun && (n ?? []).length) {
        await db.from('notifications').update({ is_read: true }).in('id', (n ?? []).map((r) => r.id as string))
      }
    }
  }
  if (!opts.dryRun) {
    await setS(db, PROMISE_CLEANUP_KEY, now.toISOString())
    await db.from('cs_events').insert({ conversation_id: null, kind: 'promise_cleanup', actor: 'system',
      body: `One-time promise clean-up: ${out.checked} open conversation(s) with a promise, ${out.cleared} cleared, ${out.kept} kept, ${out.alertsRead} overdue alert(s) marked read` })
  }
  return out
}
