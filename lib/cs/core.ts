// Shared plumbing for the customer service pipeline: deps, events, labels, loading a
// conversation, and putting a reply into Gmail (draft or send).
import type { SupabaseClient } from '@supabase/supabase-js'
import type { Targets } from '@/lib/orders/types'
import type { CsAi } from './ai'
import type { AddressDeps } from './address'
import { ensureLabels, setThreadLabel, type GmailApi, GmailError } from './gmail'
import type { ShopifyOrdersByEmail } from './link'
import { buildReplyRaw } from './mime'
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

function replyRaw(conv: CsConversation, messages: CsMessage[], body: string): string {
  const lastIn = [...messages].reverse().find((m) => m.direction === 'in' && m.rfc_message_id)
  const refs = messages.map((m) => m.rfc_message_id).filter(Boolean).slice(-10).join(' ')
  return buildReplyRaw({
    from: CS_MAILBOX,
    to: conv.customer_email ?? '',
    subject: conv.subject ?? '',
    inReplyTo: lastIn?.rfc_message_id ?? null,
    references: refs || null,
    body,
  })
}

/** Create or update the XCMS Gmail draft in the thread. Returns the draft id. */
export async function putGmailDraft(gmail: GmailApi, conv: CsConversation, messages: CsMessage[], body: string, existingId: string | null): Promise<string> {
  const raw = replyRaw(conv, messages, body)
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

/** Send a reply in the thread (auto mode only). One retry. Returns the sent message id. */
export async function sendReply(gmail: GmailApi, conv: CsConversation, messages: CsMessage[], body: string): Promise<{ id: string }> {
  const raw = replyRaw(conv, messages, body)
  try {
    return await gmail.send(conv.gmail_thread_id, raw)
  } catch {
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
