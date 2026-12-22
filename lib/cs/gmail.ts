// Gmail for customer service (info@xocks.co). OAuth like the HR Drive copy (lib/hr/drive.ts):
// GOOGLE_GMAIL_CLIENT_ID / GOOGLE_GMAIL_CLIENT_SECRET in Vercel, the refresh token in hr_secrets
// (server-only; never sent to a browser, never logged). Scope gmail.modify.
//
// What XCMS does in the mailbox (hard rules, enforced here too):
//   - reads messages and threads (reading through the API does not mark anything read);
//   - adds/removes its own XCMS/* labels only (modifyThread refuses Gmail's system labels);
//   - creates/updates/deletes drafts it made itself (ids kept in cs_drafts);
//   - sends a reply only through sendReply(), which callers use only in auto mode.
// It never deletes, archives, trashes or marks read a customer email.
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import { deleteHrSecrets, getHrSecret, setHrSecret } from '@/lib/hr/secrets'
import { notifyTeamInApp } from '@/lib/notify'
import { CS_LABELS, CS_MAILBOX, type CsLabelKey } from './types'
import type { GmailMessage } from './mime'

export const GMAIL_SCOPE = 'https://www.googleapis.com/auth/gmail.modify'
const SCOPES = `openid email ${GMAIL_SCOPE}`

export const GMAIL_SECRET_KEYS = {
  refreshToken: 'google_gmail_refresh_token',
  account: 'google_gmail_account',
  connectedAt: 'google_gmail_connected_at',
  status: 'google_gmail_status', // 'connected' | 'disconnected'
  historyId: 'cs_gmail_history_id',
  lastPollAt: 'cs_gmail_last_poll_at',
  /** JSON BackfillCheckpoint while a 7-day backfill is in progress (message ids only, no content). */
  backfill: 'cs_gmail_backfill',
  /** JSON LastPollResult: counts and a plain-words result of the last poll (no customer data). */
  lastPollResult: 'cs_gmail_last_poll_result',
} as const

/** A 7-day backfill that is still being read: the next run continues it instead of starting over. */
export interface BackfillCheckpoint {
  /** The mailbox historyId taken when the backfill started: saved (history mode) once pending is empty. */
  historyId: string
  /** Gmail message ids listed but not stored yet. */
  pending: string[]
  total: number
  startedAt: string
}
export interface LastPollResult {
  at: string
  ok: boolean
  /** Plain words, e.g. "Read 25 new emails" or "Gmail rate limit — continues next run". */
  text: string
  fetched: number
  left: number
}

export async function getBackfill(db: SupabaseClient): Promise<BackfillCheckpoint | null> {
  const v = await getHrSecret(db, GMAIL_SECRET_KEYS.backfill)
  if (!v) return null
  try {
    const c = JSON.parse(v) as BackfillCheckpoint
    return c && typeof c.historyId === 'string' && Array.isArray(c.pending) ? c : null
  } catch {
    return null
  }
}

const appUrl = () => (process.env.NEXT_PUBLIC_APP_URL || 'https://consignmentportal.vercel.app').replace(/\/+$/, '')
export const gmailRedirectUri = () => `${appUrl()}/api/cs/gmail/callback`
const authBase = () => process.env.GOOGLE_OAUTH_AUTH_URL || 'https://accounts.google.com/o/oauth2/v2/auth'
const tokenUrl = () => process.env.GOOGLE_OAUTH_TOKEN_URL || 'https://oauth2.googleapis.com/token'
const apiBase = () => (process.env.GMAIL_API_BASE || 'https://gmail.googleapis.com').replace(/\/+$/, '')

/** Env vars that are missing (named on the settings page). */
export function missingGmailEnv(): string[] {
  return ['GOOGLE_GMAIL_CLIENT_ID', 'GOOGLE_GMAIL_CLIENT_SECRET'].filter((k) => !process.env[k])
}

export class GmailDisconnected extends Error {
  constructor(msg = 'Gmail is disconnected: reconnect on Customer service → Settings') {
    super(msg)
  }
}
export class GmailScopeMissing extends Error {
  constructor() {
    super('The Gmail tickbox was not ticked on Google\'s Allow screen')
  }
}
export class GmailWrongAccount extends Error {
  constructor(public account: string) {
    super(`Connected the wrong account — sign in as ${CS_MAILBOX}`)
  }
}
export class GmailError extends Error {
  constructor(public status: number, msg: string) {
    super(msg)
  }
}
/** Gmail's per-user quota / rate limit (429, or 403 rateLimitExceeded / userRateLimitExceeded / "Quota exceeded"). Not a failure: wait and continue next run. */
export class GmailRateLimited extends GmailError {
  constructor(msg = 'Gmail rate limit') {
    super(429, msg)
  }
}

/** Is this Gmail error response a rate limit (vs. a real refusal such as insufficient permission)? */
export function isGmailRateLimit(status: number, body: unknown): boolean {
  if (status === 429) return true
  if (status !== 403) return false
  const e = (body as { error?: { message?: string; status?: string; errors?: { reason?: string }[]; details?: { reason?: string }[] } } | null)?.error
  const reasons = [...(e?.errors ?? []), ...(e?.details ?? [])].map((x) => String(x?.reason ?? ''))
  if (reasons.some((r) => /^(rateLimitExceeded|userRateLimitExceeded|RATE_LIMIT_EXCEEDED|quotaExceeded)$/i.test(r))) return true
  return /quota exceeded|rate limit exceeded|user-rate limit/i.test(String(e?.message ?? ''))
}

// ── Signed OAuth state ────────────────────────────────────────────────────────────────────
function stateSecret(): string {
  const s = process.env.CS_OAUTH_STATE_SECRET || process.env.CRON_SECRET || process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!s) throw new Error('No server secret to sign the Gmail connect (set CRON_SECRET)')
  return s
}
export function signState(nonce = randomBytes(18).toString('base64url')): string {
  const mac = createHmac('sha256', stateSecret()).update(`cs-gmail:${nonce}`).digest('base64url')
  return `${nonce}.${mac}`
}
export function verifyState(state: string | null, cookie: string | null | undefined): boolean {
  if (!state || !cookie || state !== cookie) return false
  const [nonce, mac] = state.split('.')
  if (!nonce || !mac) return false
  const want = createHmac('sha256', stateSecret()).update(`cs-gmail:${nonce}`).digest('base64url')
  const a = Buffer.from(mac)
  const b = Buffer.from(want)
  return a.length === b.length && timingSafeEqual(a, b)
}

export function gmailAuthUrl(state: string): string {
  const qs = new URLSearchParams({
    client_id: process.env.GOOGLE_GMAIL_CLIENT_ID!,
    redirect_uri: gmailRedirectUri(),
    response_type: 'code',
    scope: SCOPES,
    access_type: 'offline',
    prompt: 'consent',
    login_hint: CS_MAILBOX,
    state,
  })
  return `${authBase()}?${qs}`
}

async function tokenRequest(params: Record<string, string>): Promise<Record<string, string>> {
  const res = await fetch(tokenUrl(), {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: process.env.GOOGLE_GMAIL_CLIENT_ID ?? '',
      client_secret: process.env.GOOGLE_GMAIL_CLIENT_SECRET ?? '',
      ...params,
    }),
    cache: 'no-store',
  })
  const body = (await res.json().catch(() => ({}))) as Record<string, string>
  if (!res.ok) {
    if (body.error === 'invalid_grant') throw new GmailDisconnected()
    throw new Error(`Google token error: ${body.error_description ?? body.error ?? res.status}`)
  }
  return body
}

function idTokenEmail(idToken: string | undefined): string | null {
  try {
    const payload = JSON.parse(Buffer.from(String(idToken).split('.')[1], 'base64url').toString())
    return typeof payload.email === 'string' ? payload.email.toLowerCase() : null
  } catch {
    return null
  }
}

/** Finish Connect: refuses a missing Gmail tickbox or any account other than info@xocks.co. */
export async function connectGmail(db: SupabaseClient, code: string): Promise<string> {
  const t = await tokenRequest({ code, redirect_uri: gmailRedirectUri(), grant_type: 'authorization_code' })
  if (!t.scope?.split(' ').includes(GMAIL_SCOPE)) throw new GmailScopeMissing()
  const account = idTokenEmail(t.id_token)
  if (account !== CS_MAILBOX) throw new GmailWrongAccount(account ?? 'unknown')
  if (!t.refresh_token) throw new Error('Google did not return a refresh token. Remove the app at myaccount.google.com/permissions and connect again.')
  await setHrSecret(db, GMAIL_SECRET_KEYS.refreshToken, t.refresh_token)
  await setHrSecret(db, GMAIL_SECRET_KEYS.account, account)
  await setHrSecret(db, GMAIL_SECRET_KEYS.connectedAt, new Date().toISOString())
  await setHrSecret(db, GMAIL_SECRET_KEYS.status, 'connected')
  return account
}

/** Forget the token (the history id is kept so the next connect resumes where it stopped). */
export async function disconnectGmail(db: SupabaseClient): Promise<void> {
  await deleteHrSecrets(db, [GMAIL_SECRET_KEYS.refreshToken, GMAIL_SECRET_KEYS.account, GMAIL_SECRET_KEYS.connectedAt])
  await setHrSecret(db, GMAIL_SECRET_KEYS.status, 'disconnected')
}

export interface GmailStatus {
  connected: boolean
  account: string | null
  connectedAt: string | null
  /** 'disconnected' after Google refused the token (invalid_grant): reconnect. */
  status: 'connected' | 'disconnected' | 'never'
  lastPollAt: string | null
  /** The last poll's result in plain words (counts only). */
  lastPoll: LastPollResult | null
  /** Emails still to read while the 7-day catch-up is in progress; null when none is running. */
  backfillLeft: number | null
  missingEnv: string[]
  redirectUri: string
}

export async function gmailStatus(db: SupabaseClient): Promise<GmailStatus> {
  const [token, account, connectedAt, status, lastPollAt, lastResult, backfill] = await Promise.all([
    getHrSecret(db, GMAIL_SECRET_KEYS.refreshToken),
    getHrSecret(db, GMAIL_SECRET_KEYS.account),
    getHrSecret(db, GMAIL_SECRET_KEYS.connectedAt),
    getHrSecret(db, GMAIL_SECRET_KEYS.status),
    getHrSecret(db, GMAIL_SECRET_KEYS.lastPollAt),
    getHrSecret(db, GMAIL_SECRET_KEYS.lastPollResult),
    getBackfill(db),
  ])
  const st = status === 'disconnected' ? 'disconnected' : token ? 'connected' : 'never'
  let lastPoll: LastPollResult | null = null
  try { lastPoll = lastResult ? (JSON.parse(lastResult) as LastPollResult) : null } catch { lastPoll = null }
  return {
    connected: !!token && st === 'connected', account, connectedAt, status: st, lastPollAt, lastPoll,
    backfillLeft: backfill ? backfill.pending.length : null,
    missingEnv: missingGmailEnv(), redirectUri: gmailRedirectUri(),
  }
}

/** Google refused the token: mark it, alert admins once, keep the poll stopped until reconnect. */
export async function markGmailDisconnected(db: SupabaseClient): Promise<void> {
  const before = await getHrSecret(db, GMAIL_SECRET_KEYS.status)
  await setHrSecret(db, GMAIL_SECRET_KEYS.status, 'disconnected')
  await deleteHrSecrets(db, [GMAIL_SECRET_KEYS.refreshToken])
  if (before !== 'disconnected') {
    await notifyTeamInApp(db, {
      title: 'Customer service: Gmail disconnected',
      message: `Google refused the saved sign-in for ${CS_MAILBOX}. Open Customer service → Settings and press Connect Gmail.`,
      reference_id: null,
      reference_type: 'cs_settings',
    })
    await db.from('cs_events').insert({ conversation_id: null, kind: 'gmail_disconnected', actor: 'system', body: 'Google refused the token (invalid_grant)' })
  }
}

// ── API ───────────────────────────────────────────────────────────────────────────────────
export interface GmailLabel { id: string; name: string }
export interface GmailHistory {
  history: { messagesAdded?: { message: { id: string; threadId: string; labelIds?: string[] } }[] }[]
  historyId: string
  nextPageToken?: string
}
export class HistoryExpired extends Error {
  constructor() {
    super('Gmail history id too old')
  }
}

export interface GmailApi {
  profile(): Promise<{ emailAddress: string; historyId: string }>
  listMessages(q: string, pageToken?: string): Promise<{ messages: { id: string; threadId: string }[]; nextPageToken?: string }>
  history(startHistoryId: string, pageToken?: string): Promise<GmailHistory>
  getMessage(id: string): Promise<GmailMessage>
  getThread(id: string): Promise<{ id: string; messages: GmailMessage[] }>
  listLabels(): Promise<GmailLabel[]>
  createLabel(name: string): Promise<GmailLabel>
  modifyThread(threadId: string, add: string[], remove: string[]): Promise<void>
  createDraft(threadId: string, raw: string): Promise<{ id: string }>
  updateDraft(draftId: string, threadId: string, raw: string): Promise<{ id: string }>
  /** null when the draft is gone (sent or deleted in Gmail). */
  getDraft(draftId: string): Promise<{ id: string } | null>
  deleteDraft(draftId: string): Promise<void>
  send(threadId: string, raw: string): Promise<{ id: string; threadId: string }>
}

// Gmail's own labels: XCMS never adds or removes these (no archive, no mark-read, no trash).
const SYSTEM_LABEL = /^(INBOX|UNREAD|TRASH|SPAM|STARRED|IMPORTANT|SENT|DRAFT|CHAT|CATEGORY_\w+)$/

export interface HttpGmailOptions {
  /** Waits before retry 1, 2, 3 after a rate limit (default 1 s, 4 s, 10 s; plus up to 25% jitter). */
  retryDelaysMs?: number[]
  /** Minimum gap between Gmail calls (default 200 ms ≈ 5 calls a second). */
  minGapMs?: number
  sleep?: (ms: number) => Promise<void>
  /** Tests only: a fixed access token (skips the token refresh). */
  accessToken?: () => Promise<string>
}

export function httpGmail(db: SupabaseClient, o: HttpGmailOptions = {}): GmailApi {
  const delays = o.retryDelaysMs ?? [1000, 4000, 10_000]
  const minGap = o.minGapMs ?? Number(process.env.CS_GMAIL_MIN_GAP_MS ?? 200)
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  let nextSlot = 0
  /** Simple spacing: one call every minGap ms at most (calls are sequential in practice). */
  const pace = async () => {
    const now = Date.now()
    const at = Math.max(now, nextSlot)
    nextSlot = at + minGap
    if (at > now) await sleep(at - now)
  }
  let token: { value: string; until: number } | null = null
  const access = async () => {
    if (o.accessToken) return o.accessToken()
    if (token && token.until > Date.now() + 30_000) return token.value
    const refresh = await getHrSecret(db, GMAIL_SECRET_KEYS.refreshToken)
    if (!refresh) throw new GmailDisconnected('Gmail is not connected: Customer service → Settings → Connect Gmail')
    try {
      const t = await tokenRequest({ refresh_token: refresh, grant_type: 'refresh_token' })
      token = { value: t.access_token, until: Date.now() + Number(t.expires_in ?? 3000) * 1000 }
      return token.value
    } catch (e) {
      if (e instanceof GmailDisconnected) await markGmailDisconnected(db)
      throw e
    }
  }
  const call = async <T>(method: string, path: string, body?: unknown, opts: { allow404?: boolean } = {}): Promise<T | null> => {
    for (let attempt = 0; ; attempt++) {
      await pace()
      const res = await fetch(`${apiBase()}/gmail/v1/users/me/${path}`, {
        method,
        headers: { Authorization: `Bearer ${await access()}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        cache: 'no-store',
        signal: AbortSignal.timeout(20_000),
      })
      if (res.status === 404 && opts.allow404) return null
      if (res.status === 401) {
        token = null
        throw new GmailError(401, 'Gmail refused the access token')
      }
      if (!res.ok) {
        // Only Google's short error message: never a message body.
        const j = (await res.json().catch(() => ({}))) as { error?: { message?: string } }
        const short = String(j.error?.message ?? res.statusText).slice(0, 160)
        if (isGmailRateLimit(res.status, j)) {
          // A rate-limited request was not carried out, so trying it again is safe (even a send).
          if (attempt < delays.length) {
            const retryAfter = Number(res.headers.get('retry-after'))
            const wait = Math.max(delays[attempt] * (1 + Math.random() * 0.25), Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(retryAfter, 15) * 1000 : 0)
            await sleep(wait)
            continue
          }
          throw new GmailRateLimited(`Gmail rate limit (${res.status}): ${short}`)
        }
        throw new GmailError(res.status, `Gmail ${res.status}: ${short}`)
      }
      if (res.status === 204) return {} as T
      const text = await res.text()
      return (text ? JSON.parse(text) : {}) as T
    }
  }
  const must = async <T>(p: Promise<T | null>) => (await p) as T
  return {
    profile: () => must(call('GET', 'profile')),
    listMessages: async (q, pageToken) => {
      const qs = new URLSearchParams({ q, maxResults: '100', ...(pageToken ? { pageToken } : {}) })
      const r = await must(call<{ messages?: { id: string; threadId: string }[]; nextPageToken?: string }>('GET', `messages?${qs}`))
      return { messages: r.messages ?? [], nextPageToken: r.nextPageToken }
    },
    history: async (start, pageToken) => {
      const qs = new URLSearchParams({ startHistoryId: start, historyTypes: 'messageAdded', maxResults: '200', ...(pageToken ? { pageToken } : {}) })
      const r = await call<GmailHistory>('GET', `history?${qs}`, undefined, { allow404: true })
      if (!r) throw new HistoryExpired()
      return { history: r.history ?? [], historyId: r.historyId, nextPageToken: r.nextPageToken }
    },
    getMessage: (id) => must(call('GET', `messages/${encodeURIComponent(id)}?format=full`)),
    getThread: (id) => must(call('GET', `threads/${encodeURIComponent(id)}?format=metadata&metadataHeaders=From&metadataHeaders=Message-ID`)),
    listLabels: async () => ((await must(call<{ labels?: GmailLabel[] }>('GET', 'labels'))).labels ?? []),
    createLabel: (name) => must(call('POST', 'labels', { name, labelListVisibility: 'labelShow', messageListVisibility: 'show' })),
    modifyThread: async (threadId, add, remove) => {
      if ([...add, ...remove].some((l) => SYSTEM_LABEL.test(l))) throw new Error('refused: XCMS only changes its own XCMS/* labels')
      if (!add.length && !remove.length) return
      await call('POST', `threads/${encodeURIComponent(threadId)}/modify`, { addLabelIds: add, removeLabelIds: remove })
    },
    createDraft: (threadId, raw) => must(call('POST', 'drafts', { message: { raw, threadId } })),
    updateDraft: (draftId, threadId, raw) => must(call('PUT', `drafts/${encodeURIComponent(draftId)}`, { id: draftId, message: { raw, threadId } })),
    getDraft: (draftId) => call('GET', `drafts/${encodeURIComponent(draftId)}?format=minimal`, undefined, { allow404: true }),
    deleteDraft: async (draftId) => {
      await call('DELETE', `drafts/${encodeURIComponent(draftId)}`, undefined, { allow404: true })
    },
    send: (threadId, raw) => must(call('POST', 'messages/send', { raw, threadId })),
  }
}

// ── Labels ────────────────────────────────────────────────────────────────────────────────
/** The XCMS label ids, creating any that are missing. */
export async function ensureLabels(api: GmailApi): Promise<Record<CsLabelKey, string>> {
  const have = new Map((await api.listLabels()).map((l) => [l.name, l.id]))
  const out = {} as Record<CsLabelKey, string>
  for (const [key, name] of Object.entries(CS_LABELS) as [CsLabelKey, string][]) {
    out[key] = have.get(name) ?? (await api.createLabel(name)).id
  }
  return out
}

/** Set the thread's XCMS label to exactly `key` (other XCMS labels removed; nothing else touched). */
export async function setThreadLabel(api: GmailApi, labels: Record<CsLabelKey, string>, threadId: string, key: CsLabelKey | null): Promise<void> {
  const add = key ? [labels[key]] : []
  const remove = (Object.keys(labels) as CsLabelKey[]).filter((k) => k !== key).map((k) => labels[k])
  await api.modifyThread(threadId, add, remove)
}

export const gmailThreadLink = (threadId: string) => `https://mail.google.com/mail/u/0/#all/${encodeURIComponent(threadId)}`
