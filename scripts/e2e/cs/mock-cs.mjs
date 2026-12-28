// Mock services for the customer service E2E (TEST DATA ONLY), one HTTP server on :8601:
//   - Google OAuth:  GET /auth (consent screen → straight back to the app), POST /token
//   - Gmail API:     /gmail/v1/users/me/* (messages, history, threads, labels, drafts, send)
//   - Anthropic:     POST /v1/messages (classify / draft / check by the request's JSON schema)
//   - Resend:        POST /emails (team alert emails are recorded, never sent)
//   - Control:       /ctl/* (deliver an email, "press Send" on a draft, switch failure modes, read state)
// The CS mailbox comes from MOCK_CS_MAILBOX (the app's own CS_MAILBOX constant).
import http from 'node:http'

const MAILBOX = process.env.MOCK_CS_MAILBOX
if (!MAILBOX) { console.error('MOCK_CS_MAILBOX required'); process.exit(1) }
const PORT = Number(process.env.MOCK_CS_PORT ?? 8601)

const SIGN_OFF = '— Xocks Team'
const END = SIGN_OFF
// Wayne's line: only while the issue is still open (holding replies).
const OPEN_END = `I'll always be here until this is sorted.\n\n${SIGN_OFF}`
const BODIES = {
  sizes: `Hi there! Thanks for writing to us 😊\n\nOur socks come in sizes S, M and L, and M fits most feet.\n\n${END}`,
  hold: `Hi there! Thanks for your patience 🙏\n\nA teammate is checking this for you now and will update you soon. Could you share your order number so we can check faster?\n\n${OPEN_END}`,
  // Asks for an OTP: the app's own checker must block it.
  blocked: `Hi there! Thanks for writing to us 😊\n\nPlease send us the OTP from your bank so we can check your payment.\n\n${END}`,
  refund: `Hi there! Sorry the pair didn't feel right 🙏\n\nYou can get a full refund within 7 days of delivery, and we pay the return shipping.\n\n${END}`,
}

const b64 = (s) => Buffer.from(s, 'utf8').toString('base64url')
const fresh = () => ({
  // OAuth: which Google account signs in, and whether the Gmail box was ticked.
  account: MAILBOX, scopeOk: true, invalidGrant: false,
  // Gmail
  seq: 0, hid: 1000, msgs: [], adds: [], labels: [{ id: 'INBOX', name: 'INBOX', type: 'system' }], threadLabels: {},
  drafts: {}, sent: [], failSend: 0, systemLabelTouched: [],
  // AI: while aiDown, every request whose user text holds "[aierror]" answers 500.
  aiDown: false, aiCalls: 0,
  // Resend
  emails: [],
  log: [],
})
let S = fresh()

function deliver({ from, threadId, subject, body, minutesAgo = 5, labels }) {
  const id = `m${++S.seq}`
  const at = Date.now() - minutesAgo * 60_000
  const headers = [
    { name: 'From', value: from }, { name: 'To', value: MAILBOX }, { name: 'Subject', value: subject },
    { name: 'Date', value: new Date(at).toUTCString() }, { name: 'Message-ID', value: `<${id}@mail.example.test>` },
  ]
  S.msgs.push({ id, threadId, labelIds: labels ?? ['INBOX', 'UNREAD'], internalDate: String(at), payload: { mimeType: 'text/plain', headers, body: { data: b64(body) } } })
  S.adds.push({ hid: ++S.hid, id, threadId })
  return id
}

/** A raw RFC 822 message (from a draft or a send) as a Gmail message in the thread, labelled SENT. */
function sentFromRaw(threadId, raw) {
  const text = Buffer.from(raw, 'base64url').toString('utf8')
  const split = text.search(/\r?\n\r?\n/)
  const head = text.slice(0, split).replace(/\r?\n[ \t]+/g, ' ')
  const headers = head.split(/\r?\n/).map((l) => { const i = l.indexOf(':'); return { name: l.slice(0, i), value: l.slice(i + 1).trim() } })
  const id = `m${++S.seq}`
  S.msgs.push({ id, threadId, labelIds: ['SENT'], internalDate: String(Date.now()), payload: { mimeType: 'text/plain', headers, body: { data: b64(text.slice(split).trim()) } } })
  S.adds.push({ hid: ++S.hid, id, threadId })
  return { id, headers }
}

function idToken(email) {
  return `${b64(JSON.stringify({ alg: 'none' }))}.${b64(JSON.stringify({ email, email_verified: true }))}.sig`
}

// ── Anthropic ─────────────────────────────────────────────────────────────────────────────
function aiAnswer(req) {
  const required = req.output_config?.format?.schema?.required ?? []
  const user = String(req.messages?.[0]?.content ?? '')
  const subject = (user.match(/SUBJECT: (.*)/) ?? [])[1] ?? ''
  const tag = (t) => subject.includes(`[${t}]`) || user.includes(`[${t}]`)
  if (required.includes('decision')) {
    // The email gate: [notcs] → skip, [unsure] → unsure, anything else → import.
    if (tag('notcs')) return { decision: 'skip', note: 'Supplier pitch, not a customer question' }
    if (tag('unsure')) return { decision: 'unsure', note: 'Hard to tell' }
    return { decision: 'import', note: 'Customer question' }
  }
  if (required.includes('topic')) {
    const topic = tag('holding') ? 'missing_item' : tag('refund') ? 'return_refund' : 'sizes'
    return { topic, language: 'en', is_angry: false, asks_for_human: tag('human'), confidence: 'high', order_numbers: [], summary: 'Test email', not_customer: tag('report') }
  }
  if (required.includes('body')) {
    const holding = user.includes('TASK: A person must handle this')
    const body = holding ? BODIES.hold : tag('blocked') ? BODIES.blocked : tag('refund') ? BODIES.refund : BODIES.sizes
    const actions = holding && tag('holding') ? [{ key: 'reship_pair', label: 'Reship the missing pair (person)' }] : []
    return { body, facts: [{ label: 'Topic', value: holding ? 'needs a person' : 'from the SOP' }], actions, promised_update_at: null, needs_person: false, needs_person_reason: null, address: null, missing_address_fields: [] }
  }
  // The thanks-only check: [ack] → ack_only, anything else → needs_reply.
  if (required.includes('answer')) return { answer: tag('ack') ? 'ack_only' : 'needs_reply' }
  return { ok: true, reasons: [] }
}

function send(res, status, body, headers = {}) {
  res.writeHead(status, { 'content-type': 'application/json', ...headers })
  res.end(typeof body === 'string' ? body : JSON.stringify(body))
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`)
  const chunks = []
  for await (const c of req) chunks.push(c)
  const raw = Buffer.concat(chunks).toString('utf8')
  const json = () => { try { return JSON.parse(raw || '{}') } catch { return {} } }
  const p = url.pathname
  S.log.push({ method: req.method, path: p })

  // ── Control ──
  if (p === '/ctl/reset') { S = fresh(); return send(res, 200, { ok: true }) }
  if (p === '/ctl/set') { Object.assign(S, json()); return send(res, 200, { ok: true }) }
  if (p === '/ctl/deliver') { return send(res, 200, { id: deliver(json()) }) }
  if (p === '/ctl/send-draft') {
    // The person presses Send in Gmail: the draft becomes a SENT message in its thread.
    const { threadId } = json()
    const [id, d] = Object.entries(S.drafts).find(([, v]) => v.threadId === threadId) ?? []
    if (!id) return send(res, 404, { error: 'no draft in that thread' })
    delete S.drafts[id]
    sentFromRaw(d.threadId, d.raw)
    return send(res, 200, { ok: true })
  }
  if (p === '/ctl/state') {
    // The MIME message, with its base64 body decoded (headers kept as they are).
    const part = (mime) => {
      const cut = mime.indexOf('\r\n\r\n')
      return { head: mime.slice(0, cut), body: mime.slice(cut + 4) }
    }
    const b64 = (s) => Buffer.from(s.replace(/\s+/g, ''), 'base64')
    // multipart/mixed (a reply with attachments): the text part decoded, the files listed (name, type, size).
    const draft = (r) => {
      const mime = Buffer.from(r, 'base64url').toString('utf8')
      const { head, body } = part(mime)
      const boundary = head.match(/boundary="?([^";\r\n]+)"?/i)?.[1]
      if (/multipart\/mixed/i.test(head) && boundary) {
        const parts = body.split(`--${boundary}`).slice(1).filter((x) => !x.startsWith('--')).map((x) => part(x.replace(/^\r\n/, '')))
        const text = parts.find((x) => /text\/plain/i.test(x.head))
        const headers = head.split('\r\n').filter((l) => !/^content-type/i.test(l) && !/^\s/.test(l)).join('\r\n')
        const textBody = text ? (/base64/i.test(text.head) ? b64(text.body).toString('utf8') : text.body) : ''
        return `${headers}\r\n${text?.head ?? ''}\r\n\r\n${textBody}`
      }
      return /base64/i.test(head) ? `${head}\r\n\r\n${b64(body).toString('utf8')}` : mime
    }
    const attachments = (r) => {
      const mime = Buffer.from(r, 'base64url').toString('utf8')
      const { head, body } = part(mime)
      const boundary = head.match(/boundary="?([^";\r\n]+)"?/i)?.[1]
      if (!boundary) return []
      return body.split(`--${boundary}`).slice(1).filter((x) => !x.startsWith('--')).map((x) => part(x.replace(/^\r\n/, '')))
        .filter((x) => /content-disposition:\s*attachment/i.test(x.head))
        .map((x) => ({ filename: x.head.match(/filename="?([^";\r\n]+)"?/i)?.[1] ?? '', mimeType: x.head.match(/content-type:\s*([^;\r\n]+)/i)?.[1]?.trim() ?? '', size: b64(x.body).length, pdf: b64(x.body).subarray(0, 5).toString() === '%PDF-' }))
    }
    return send(res, 200, {
      drafts: Object.entries(S.drafts).map(([id, d]) => ({ id, threadId: d.threadId, text: draft(d.raw), attachments: attachments(d.raw) })),
      sent: S.sent.map((s) => ({ threadId: s.threadId, text: draft(s.raw) })),
      threadLabels: Object.fromEntries(Object.entries(S.threadLabels).map(([k, v]) => [k, v.map((id) => S.labels.find((l) => l.id === id)?.name ?? id)])),
      emails: S.emails, aiCalls: S.aiCalls, systemLabelTouched: S.systemLabelTouched,
      writes: S.log.filter((l) => l.method !== 'GET' && l.path.startsWith('/gmail/')).map((l) => `${l.method} ${l.path}`),
    })
  }

  // ── Google OAuth ──
  if (p === '/auth') {
    const back = new URL(url.searchParams.get('redirect_uri'))
    back.searchParams.set('code', `code-${Date.now()}`)
    back.searchParams.set('state', url.searchParams.get('state') ?? '')
    res.writeHead(302, { location: back.toString() })
    return res.end()
  }
  if (p === '/token') {
    const f = new URLSearchParams(raw)
    if (f.get('grant_type') === 'refresh_token') {
      if (S.invalidGrant) return send(res, 400, { error: 'invalid_grant', error_description: 'Token has been expired or revoked.' })
      return send(res, 200, { access_token: 'mock-access', expires_in: 3600, token_type: 'Bearer' })
    }
    const scope = ['openid', 'email', ...(S.scopeOk ? ['https://www.googleapis.com/auth/gmail.modify'] : [])].join(' ')
    return send(res, 200, { access_token: 'mock-access', refresh_token: 'mock-refresh', expires_in: 3600, scope, id_token: idToken(S.account) })
  }

  // ── Resend ──
  if (p === '/emails' && req.method === 'POST') {
    const b = json()
    S.emails.push({ to: b.to, subject: b.subject })
    return send(res, 200, { id: `em_${S.emails.length}` })
  }

  // ── Anthropic ──
  if (p === '/v1/messages' && req.method === 'POST') {
    S.aiCalls++
    const b = json()
    if (S.aiDown && String(b.messages?.[0]?.content ?? '').includes('[aierror]')) {
      return send(res, 500, { type: 'error', error: { type: 'api_error', message: 'Internal server error (mock)' } })
    }
    return send(res, 200, {
      id: `msg_${S.aiCalls}`, type: 'message', role: 'assistant', model: b.model, stop_reason: 'end_turn', stop_sequence: null,
      content: [{ type: 'text', text: JSON.stringify(aiAnswer(b)) }], usage: { input_tokens: 10, output_tokens: 10 },
    })
  }

  // ── Gmail ──
  const g = p.match(/^\/gmail\/v1\/users\/me\/(.*)$/)
  if (g) {
    if (req.headers.authorization !== 'Bearer mock-access') return send(res, 401, { error: { message: 'bad token' } })
    const path = g[1]
    let m
    if (path === 'profile') return send(res, 200, { emailAddress: MAILBOX, historyId: String(S.hid) })
    if (path === 'messages' && req.method === 'GET') {
      const msgs = [...S.msgs].filter((x) => !x.labelIds.includes('DRAFT')).sort((a, b) => Number(b.internalDate) - Number(a.internalDate))
      return send(res, 200, { messages: msgs.map((x) => ({ id: x.id, threadId: x.threadId })) })
    }
    if (path === 'history') {
      const start = Number(url.searchParams.get('startHistoryId'))
      const adds = S.adds.filter((a) => a.hid > start)
      return send(res, 200, { history: adds.map((a) => ({ id: String(a.hid), messagesAdded: [{ message: { id: a.id, threadId: a.threadId, labelIds: S.msgs.find((x) => x.id === a.id)?.labelIds } }] })), historyId: String(S.hid) })
    }
    if ((m = path.match(/^messages\/([^/]+)$/)) && req.method === 'GET') {
      const x = S.msgs.find((y) => y.id === decodeURIComponent(m[1]))
      return x ? send(res, 200, x) : send(res, 404, { error: { message: 'Not Found' } })
    }
    if ((m = path.match(/^threads\/([^/]+)$/))) {
      const id = decodeURIComponent(m[1])
      return send(res, 200, { id, messages: S.msgs.filter((x) => x.threadId === id) })
    }
    if ((m = path.match(/^threads\/([^/]+)\/modify$/))) {
      const id = decodeURIComponent(m[1])
      const b = json()
      for (const l of [...(b.addLabelIds ?? []), ...(b.removeLabelIds ?? [])]) if (S.labels.find((x) => x.id === l)?.type === 'system' || /^(INBOX|UNREAD|TRASH|SPAM|SENT|DRAFT)$/.test(l)) S.systemLabelTouched.push(l)
      const set = new Set(S.threadLabels[id] ?? [])
      for (const l of b.removeLabelIds ?? []) set.delete(l)
      for (const l of b.addLabelIds ?? []) set.add(l)
      S.threadLabels[id] = [...set]
      return send(res, 200, { id })
    }
    if (path === 'labels' && req.method === 'GET') return send(res, 200, { labels: S.labels })
    if (path === 'labels' && req.method === 'POST') {
      const l = { id: `Label_${S.labels.length}`, name: json().name, type: 'user' }
      S.labels.push(l)
      return send(res, 200, l)
    }
    if (path === 'drafts' && req.method === 'POST') {
      const b = json()
      const id = `r${++S.seq}`
      S.drafts[id] = { threadId: b.message.threadId, raw: b.message.raw }
      return send(res, 200, { id, message: { id: `dm${id}`, threadId: b.message.threadId } })
    }
    if ((m = path.match(/^drafts\/([^/]+)$/))) {
      const id = decodeURIComponent(m[1])
      if (req.method === 'GET') return S.drafts[id] ? send(res, 200, { id }) : send(res, 404, { error: { message: 'Not Found' } })
      if (req.method === 'DELETE') { delete S.drafts[id]; res.writeHead(204); return res.end() }
      if (req.method === 'PUT') {
        if (!S.drafts[id]) return send(res, 404, { error: { message: 'Not Found' } })
        const b = json()
        S.drafts[id] = { threadId: b.message.threadId, raw: b.message.raw }
        return send(res, 200, { id })
      }
    }
    if (path === 'messages/send' && req.method === 'POST') {
      if (S.failSend > 0) { S.failSend--; return send(res, 500, { error: { message: 'Backend Error (mock)' } }) }
      const b = json()
      S.sent.push({ threadId: b.threadId, raw: b.raw })
      const { id } = sentFromRaw(b.threadId, b.raw)
      return send(res, 200, { id, threadId: b.threadId })
    }
    return send(res, 404, { error: { message: `mock: no route ${req.method} ${path}` } })
  }
  send(res, 404, { error: `mock: no route ${req.method} ${p}` })
})
server.listen(PORT, '127.0.0.1', () => console.log(`mock CS services on :${PORT}`))
