// Gmail message parsing (format=full payloads) and building the raw MIME for drafts / sends.
// Pure: no network, no logging (message text is customer data and is never logged).
import { quotedConfirmationOrder } from './confirmation'
import { randomBytes } from 'node:crypto'

export interface GmailHeader { name: string; value: string }
export interface GmailPart {
  partId?: string
  mimeType?: string
  filename?: string
  headers?: GmailHeader[]
  body?: { size?: number; data?: string; attachmentId?: string }
  parts?: GmailPart[]
}
export interface GmailMessage {
  id: string
  threadId: string
  labelIds?: string[]
  internalDate?: string
  snippet?: string
  payload?: GmailPart
}

export interface ParsedMessage {
  gmailId: string
  threadId: string
  labelIds: string[]
  fromEmail: string
  fromName: string
  to: string
  subject: string
  sentAt: string
  rfcMessageId: string | null
  references: string | null
  /** Text with quoted history stripped. */
  body: string
  hasAttachments: boolean
  attachmentNames: string[]
  /** Bulk / list / auto-generated mail (List-Unsubscribe, Precedence bulk, Auto-Submitted). */
  bulk: boolean
  /** An automatic reply (Auto-Submitted, X-Autoreply/X-Autorespond, Precedence auto_reply). Optional for older callers. */
  autoReply?: boolean
  /** A Gmail emoji reaction (MIME part text/vnd.google.email-reaction+json): the emoji, or '' if unreadable. null = not a reaction. */
  reaction?: string | null
  /** The order number of OUR order confirmation quoted in this message (found before the quote is cut; the quote itself is never kept). */
  quotedOrder?: string | null
}

/** The MIME type Gmail uses for an emoji reaction to an email. */
export const GMAIL_REACTION_MIME = 'text/vnd.google.email-reaction+json'

export function b64urlDecode(data: string): string {
  return Buffer.from(data.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8')
}
export function b64urlEncode(text: string | Buffer): string {
  return Buffer.from(text).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export function header(part: GmailPart | undefined, name: string): string {
  const h = part?.headers?.find((x) => x.name.toLowerCase() === name.toLowerCase())
  return h?.value ?? ''
}

/** "Ali Bin Abu <ali@x.com>" → { name, email } (email lower-case). */
export function parseAddress(raw: string): { name: string; email: string } {
  const m = raw.match(/^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/)
  if (m) return { name: m[1].trim(), email: m[2].trim().toLowerCase() }
  const e = raw.match(/[^\s<>"]+@[^\s<>"]+/)
  return { name: '', email: (e?.[0] ?? raw).trim().toLowerCase() }
}

export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, '')
    .replace(/<blockquote[\s\S]*?<\/blockquote>/gi, '\n')
    .replace(/<div class="?gmail_quote[\s\S]*$/i, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h\d)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
}

const QUOTE_START = [
  /^On .{3,200}wrote:\s*$/i,
  /^Pada .{3,200}menulis:\s*$/i,
  /^在.{2,200}(写道|寫道)[:：]\s*$/,
  /^-{2,}\s*Original Message\s*-{2,}/i,
  /^-{2,}\s*Forwarded message\s*-{2,}/i,
  /^From:\s.+$/i,
  /^_{10,}$/,
]

/** Cut quoted history: the first "On … wrote:" style line and everything after; drop "> " lines. */
export function stripQuoted(text: string): string {
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  const out: string[] = []
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const t = line.trim()
    // Gmail wraps "On … wrote:" over two lines sometimes.
    const joined = i + 1 < lines.length ? `${t} ${lines[i + 1].trim()}` : t
    if (QUOTE_START.some((re) => re.test(t)) || (/^On .{3,200}$/i.test(t) && /wrote:\s*$/i.test(joined))) break
    if (/^>/.test(t)) continue
    out.push(line)
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim()
}

function walk(part: GmailPart | undefined, visit: (p: GmailPart) => void) {
  if (!part) return
  visit(part)
  for (const p of part.parts ?? []) walk(p, visit)
}

export function parseGmailMessage(m: GmailMessage): ParsedMessage {
  const p = m.payload
  let plain = ''
  let html = ''
  let reaction: string | null = null
  const attachments: string[] = []
  walk(p, (part) => {
    if (part.mimeType?.toLowerCase() === GMAIL_REACTION_MIME) {
      reaction = ''
      try {
        const j = JSON.parse(part.body?.data ? b64urlDecode(part.body.data) : '{}') as { emoji?: unknown }
        if (typeof j.emoji === 'string') reaction = j.emoji.slice(0, 16)
      } catch { /* a reaction all the same */ }
      return
    }
    if (part.filename) {
      attachments.push(part.filename)
      return
    }
    const data = part.body?.data
    if (!data) return
    if (part.mimeType === 'text/plain' && !plain) plain = b64urlDecode(data)
    else if (part.mimeType === 'text/html' && !html) html = b64urlDecode(data)
  })
  const from = parseAddress(header(p, 'From'))
  const dateHeader = header(p, 'Date')
  const sentAt = m.internalDate ? new Date(Number(m.internalDate)).toISOString()
    : dateHeader && !Number.isNaN(Date.parse(dateHeader)) ? new Date(dateHeader).toISOString() : new Date().toISOString()
  const precedence = header(p, 'Precedence').toLowerCase()
  const autoSubmitted = header(p, 'Auto-Submitted').toLowerCase()
  return {
    gmailId: m.id,
    threadId: m.threadId,
    labelIds: m.labelIds ?? [],
    fromEmail: from.email,
    fromName: from.name,
    to: header(p, 'To'),
    subject: header(p, 'Subject'),
    sentAt,
    rfcMessageId: header(p, 'Message-ID') || header(p, 'Message-Id') || null,
    references: header(p, 'References') || null,
    body: stripQuoted(plain || htmlToText(html)).slice(0, 20_000),
    quotedOrder: quotedConfirmationOrder(`${plain}\n${html.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&#35;|&num;/g, '#')}`),
    hasAttachments: attachments.length > 0,
    attachmentNames: attachments.slice(0, 20),
    bulk: !!header(p, 'List-Unsubscribe') || ['bulk', 'list', 'junk'].includes(precedence) || (!!autoSubmitted && autoSubmitted !== 'no'),
    autoReply: (!!autoSubmitted && autoSubmitted !== 'no') || precedence === 'auto_reply' || !!header(p, 'X-Autoreply') || !!header(p, 'X-Autorespond'),
    reaction,
  }
}

function encodeHeader(v: string): string {
  // eslint-disable-next-line no-control-regex
  return /^[\x00-\x7F]*$/.test(v) ? v : `=?UTF-8?B?${Buffer.from(v).toString('base64')}?=`
}

export function replySubject(subject: string): string {
  const s = subject.trim() || 'Your Xocks order'
  return /^re:/i.test(s) ? s : `Re: ${s}`
}

/** A file attached to a reply (e.g. the GDEX consignment note PDF). */
export interface MailAttachment { filename: string; mimeType: string; data: Buffer }

const b64lines = (b: Buffer) => b.toString('base64').replace(/.{76}/g, '$&\r\n')

/**
 * A reply in the customer's thread (In-Reply-To / References), from info@xocks.co. base64url.
 * With attachments: multipart/mixed (the text part first, then each file).
 */
export function buildReplyRaw(p: { from: string; to: string; subject: string; inReplyTo: string | null; references: string | null; body: string; messageId?: string | null; attachments?: MailAttachment[] }): string {
  const refs = [p.references, p.inReplyTo].filter(Boolean).join(' ').trim()
  const head = [
    ...(p.messageId ? [`Message-ID: ${p.messageId}`] : []),
    `From: Xocks <${p.from}>`,
    `To: ${p.to}`,
    `Subject: ${encodeHeader(replySubject(p.subject))}`,
    ...(p.inReplyTo ? [`In-Reply-To: ${p.inReplyTo}`] : []),
    ...(refs ? [`References: ${refs}`] : []),
    'MIME-Version: 1.0',
  ]
  const text = Buffer.from(p.body.replace(/\r?\n/g, '\r\n'))
  const files = p.attachments ?? []
  if (!files.length) {
    return b64urlEncode([...head, 'Content-Type: text/plain; charset="UTF-8"', 'Content-Transfer-Encoding: base64', '', b64lines(text)].join('\r\n'))
  }
  const boundary = `xcms-${randomBytes(12).toString('hex')}`
  const safeName = (n: string) => n.replace(/[^\w.\- ]/g, '_').slice(0, 100) || 'attachment'
  const lines = [
    ...head,
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
    '',
    b64lines(text),
    ...files.flatMap((f) => [
      `--${boundary}`,
      `Content-Type: ${f.mimeType}; name="${safeName(f.filename)}"`,
      `Content-Disposition: attachment; filename="${safeName(f.filename)}"`,
      'Content-Transfer-Encoding: base64',
      '',
      b64lines(f.data),
    ]),
    `--${boundary}--`,
    '',
  ]
  return b64urlEncode(lines.join('\r\n'))
}

/** Read a raw MIME back (tests and the mock): headers + decoded text body (+ attachment names). */
export function decodeRaw(raw: string): { headers: Record<string, string>; body: string; attachments: { filename: string; mimeType: string; size: number }[] } {
  const text = Buffer.from(raw.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('latin1')
  const split = (t: string) => {
    const cut = t.indexOf('\r\n\r\n')
    const head = cut >= 0 ? t.slice(0, cut) : t
    const headers: Record<string, string> = {}
    for (const l of head.replace(/\r\n[ \t]+/g, ' ').split('\r\n')) {
      const i = l.indexOf(':')
      if (i > 0) headers[l.slice(0, i).toLowerCase()] = l.slice(i + 1).trim()
    }
    return { headers, body: cut >= 0 ? t.slice(cut + 4) : '' }
  }
  const decode = (h: Record<string, string>, b: string) =>
    /base64/i.test(h['content-transfer-encoding'] ?? '') ? Buffer.from(b.replace(/\s+/g, ''), 'base64') : Buffer.from(b, 'latin1')
  const top = split(text)
  const boundary = /multipart\/[^;]+;\s*boundary="?([^";]+)"?/i.exec(top.headers['content-type'] ?? '')?.[1]
  if (!boundary) return { headers: top.headers, body: decode(top.headers, top.body).toString('utf8').replace(/\r\n/g, '\n'), attachments: [] }
  let body = ''
  const attachments: { filename: string; mimeType: string; size: number }[] = []
  for (const chunk of top.body.split(`--${boundary}`).slice(1)) {
    if (chunk.startsWith('--')) break
    const part = split(chunk.replace(/^\r\n/, ''))
    const type = (part.headers['content-type'] ?? 'text/plain').split(';')[0].trim()
    const name = /filename="?([^";]+)"?/i.exec(part.headers['content-disposition'] ?? '')?.[1]
    const data = decode(part.headers, part.body.replace(/\r\n$/, ''))
    if (name) attachments.push({ filename: name, mimeType: type, size: data.length })
    else if (type === 'text/plain' && !body) body = data.toString('utf8')
  }
  return { headers: top.headers, body: body.replace(/\r\n/g, '\n'), attachments }
}
