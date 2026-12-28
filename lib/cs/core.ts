// Shared plumbing for the customer service pipeline: deps, events, labels, loading a
// conversation, and putting a reply into Gmail (draft or send).
import { randomUUID } from 'node:crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { Targets } from '@/lib/orders/types'
import type { CsAi } from './ai'
import type { AddressDeps } from './address'
import { ensureLabels, setThreadLabel, type GmailApi, GmailError } from './gmail'
import type { ShopifyOrdersByEmail, ShopifyOrdersByName } from './link'
import { buildReplyRaw, parseGmailMessage, type MailAttachment } from './mime'
import { CS_MAILBOX, type CsConversation, type CsDraft, type CsLabelKey, type CsMessage, type CsSettings, type CsSop } from './types'

export interface CsDeps {
  db: SupabaseClient
  ai: CsAi
  /** null when Gmail isn't connected: drafts are kept in XCMS only. */
  gmail: GmailApi | null
  now: Date
  settings: CsSettings
  targets: Targets
  shopifyByEmail?: ShopifyOrdersByEmail | null
  /** Read-only Shopify lookup by the customer's name (the NAME step of the order link). */
  shopifyByName?: ShopifyOrdersByName | null
  address?: AddressDeps | null
  sendEmail?: (p: { to: string[]; subject: string; bodyHtml: string }) => Promise<{ ok: boolean; error?: string }>
  labels?: Record<CsLabelKey, string> | null
}

export async function logEvent(db: SupabaseClient, conversationId: string | null, kind: string, body: string | null, actor = 'system'): Promise<void> {
  await db.from('cs_events').insert({ conversation_id: conversationId, kind, actor, body })
}

/** Set the thread's XCMS label. A Gmail problem here is logged, never fatal. */
export async function label(deps: CsDeps, conv: Pick<CsConversation, 'id' | 'gmail_thread_id'>, key: CsLabelKey | null): Promise<void> {
  if (!deps.gmail) return
  try {
    deps.labels ??= await ensureLabels(deps.gmail)
    await setThreadLabel(deps.gmail, deps.labels, conv.gmail_thread_id, key)
  } catch (e) {
    await logEvent(deps.db, conv.id, 'gmail_error', `Label not set: ${(e as Error).message.slice(0, 160)}`)
  }
}

export const STATUS_LABEL: Record<string, CsLabelKey | null> = {
  new: 'new', draft_ready: 'draftReady', needs_person: 'needsPerson', approved_draft_in_gmail: 'draftReady',
  replied: 'done', done: 'done', not_cs: 'notCs',
}

export async function updateConversation(db: SupabaseClient, id: string, patch: Partial<CsConversation>): Promise<CsConversation> {
  const { data, error } = await db.from('cs_conversations').update({ ...patch, updated_at: new Date().toISOString() }).eq('id', id).select('*')
  if (error) throw new Error(error.message)
  if (!data?.length) throw new Error('conversation not saved')
  return data[0] as CsConversation
}

export interface Loaded {
  conv: CsConversation
  messages: CsMessage[]
  drafts: CsDraft[]
}

export async function loadConversation(db: SupabaseClient, id: string): Promise<Loaded | null> {
  const [{ data: conv }, { data: messages }, { data: drafts }] = await Promise.all([
    db.from('cs_conversations').select('*').eq('id', id).maybeSingle(),
    db.from('cs_messages').select('*').eq('conversation_id', id).order('sent_at', { ascending: true }),
    db.from('cs_drafts').select('*').eq('conversation_id', id).order('version', { ascending: true }),
  ])
  if (!conv) return null
  return { conv: conv as CsConversation, messages: (messages ?? []) as CsMessage[], drafts: (drafts ?? []) as CsDraft[] }
}

export async function loadSops(db: SupabaseClient): Promise<CsSop[]> {
  const { data } = await db.from('cs_sops').select('*').order('sort', { ascending: true })
  return (data ?? []) as CsSop[]
}

/** The latest draft that is still in play (ready or blocked), if any. */
export function currentDraft(drafts: CsDraft[]): CsDraft | null {
  const live = drafts.filter((d) => d.status === 'ready' || d.status === 'blocked')
  return live.length ? live[live.length - 1] : null
}

function replyRaw(conv: CsConversation, messages: CsMessage[], body: string, messageId: string | null = null, attachments: MailAttachment[] = []): string {
  const lastIn = [...messages].reverse().find((m) => m.direction === 'in' && m.rfc_message_id)
  const refs = messages.map((m) => m.rfc_message_id).filter(Boolean).slice(-10).join(' ')
  return buildReplyRaw({
    from: CS_MAILBOX,
    to: conv.customer_email ?? '',
    subject: conv.subject ?? '',
    inReplyTo: lastIn?.rfc_message_id ?? null,
    references: refs || null,
    body,
    messageId,
    attachments,
  })
}

/** Create or update the XCMS Gmail draft in the thread. Returns the draft id. */
export async function putGmailDraft(gmail: GmailApi, conv: CsConversation, messages: CsMessage[], body: string, existingId: string | null, attachments: MailAttachment[] = []): Promise<string> {
  const raw = replyRaw(conv, messages, body, null, attachments)
  if (existingId) {
    try {
      return (await gmail.updateDraft(existingId, conv.gmail_thread_id, raw)).id
    } catch (e) {
      if (!(e instanceof GmailError && e.status === 404)) throw e
      // The old draft is gone (deleted in Gmail): make a new one.
    }
  }
  return (await gmail.createDraft(conv.gmail_thread_id, raw)).id
}

/**
 * How a failed send attempt is handled:
 *  - 'retry': Gmail clearly refused the request, so nothing was sent (401 token, 429 rate limit).
 *  - 'check': unclear (timeout, network error, 5xx): the message may have been sent. Look in the thread first.
 *  - 'stop':  any other refusal (400/403/404…): sending the same request again won't help.
 */
export function sendFailureKind(e: unknown): 'retry' | 'check' | 'stop' {
  if (e instanceof GmailError) {
    if (e.status === 401 || e.status === 429) return 'retry'
    if (e.status >= 500) return 'check'
    return 'stop'
  }
  return 'check'
}

const normBody = (t: string) => t.replace(/\r\n/g, '\n').replace(/[ \t]+\n/g, '\n').trim()

/**
 * Was our reply sent after all? A SENT message in the thread that XCMS doesn't know yet, with our
 * Message-ID, or (if Gmail replaced the Message-ID) our exact body and sent after `since`.
 */
export async function findOurSent(gmail: GmailApi, threadId: string, known: Set<string>, messageId: string, body: string, since: number): Promise<{ id: string } | null> {
  const t = await gmail.getThread(threadId)
  const fresh = (t.messages ?? []).filter((m) => !known.has(m.id) && (m.labelIds ?? []).includes('SENT'))
  for (const m of fresh) {
    const mid = (m.payload?.headers ?? []).find((h) => h.name.toLowerCase() === 'message-id')?.value?.trim()
    if (mid && mid === messageId) return { id: m.id }
  }
  const want = normBody(body)
  for (const m of fresh) {
    if (m.internalDate && Number(m.internalDate) < since - 120_000) continue
    const p = parseGmailMessage(await gmail.getMessage(m.id))
    if (normBody(p.body) === want) return { id: m.id }
  }
  return null
}

/**
 * Send a reply in the thread (auto mode only). Returns the sent message id.
 * Never sends twice: a clear refusal (401/429) is retried once; an unclear failure (timeout, network,
 * 5xx) first looks in the thread for our message (Message-ID, else the same body) and counts it as sent
 * if found, else retries once. If the thread can't be read, it stops (it can't tell if it was sent).
 */
export async function sendReply(gmail: GmailApi, conv: CsConversation, messages: CsMessage[], body: string, now: () => number = Date.now): Promise<{ id: string }> {
  const messageId = `<xcms-${randomUUID()}@${CS_MAILBOX.split('@')[1] ?? 'xcms.local'}>`
  const raw = replyRaw(conv, messages, body, messageId)
  const since = now()
  try {
    return await gmail.send(conv.gmail_thread_id, raw)
  } catch (e) {
    const kind = sendFailureKind(e)
    if (kind === 'stop') throw e
    if (kind === 'check') {
      let found: { id: string } | null
      try {
        found = await findOurSent(gmail, conv.gmail_thread_id, new Set(messages.map((m) => m.gmail_message_id)), messageId, body, since)
      } catch (checkErr) {
        throw new Error(`send failed (${(e as Error).message.slice(0, 80)}) and the thread could not be checked (${(checkErr as Error).message.slice(0, 80)}): not resent, it may have been sent — check Gmail`)
      }
      if (found) return found
    }
    return await gmail.send(conv.gmail_thread_id, raw)
  }
}

/** The customer-facing conversation text for the AI (no other customer's data). */
export function conversationText(messages: CsMessage[], max = 8): { direction: 'in' | 'out'; at: string; text: string }[] {
  return messages.slice(-max).map((m) => ({
    direction: m.direction,
    at: m.sent_at ?? '',
    text: `${m.body_text ?? ''}${m.has_attachments ? `\n[attachments: ${m.attachment_names.join(', ') || 'yes'}]` : ''}`.slice(0, 6000),
  }))
}
