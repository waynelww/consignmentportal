// LOCAL TEST ONLY: a tiny stand-in for the Supabase API gateway, so the app can run against a
// local Postgres + PostgREST with invented test data (no Docker needed).
//   /rest/v1/*          -> PostgREST (PGRST_PORT)
//   /auth/v1/token      -> password / refresh_token grants for the local test users (users.json)
//   /auth/v1/user       -> the user in the Bearer token
//   /auth/v1/logout     -> 204
// Everything else answers 404. Refuses to start unless every address is local.
import http from 'node:http'
import crypto from 'node:crypto'
import { readFileSync } from 'node:fs'

const PORT = Number(process.env.GATEWAY_PORT ?? 54321)
const PGRST = `http://127.0.0.1:${process.env.PGRST_PORT ?? 54330}`
const SECRET = process.env.LOCAL_JWT_SECRET
const USERS_FILE = process.env.LOCAL_USERS_FILE
if (!SECRET || !USERS_FILE) { console.error('LOCAL_JWT_SECRET and LOCAL_USERS_FILE are required'); process.exit(1) }

const b64u = (buf) => Buffer.from(buf).toString('base64url')
export function signJwt(payload, secret = SECRET) {
  const head = b64u(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))
  const body = b64u(JSON.stringify(payload))
  const sig = crypto.createHmac('sha256', secret).update(`${head}.${body}`).digest('base64url')
  return `${head}.${body}.${sig}`
}
function verifyJwt(token) {
  const [h, b, s] = String(token ?? '').split('.')
  if (!s) return null
  const want = crypto.createHmac('sha256', SECRET).update(`${h}.${b}`).digest('base64url')
  if (want !== s) return null
  const claims = JSON.parse(Buffer.from(b, 'base64url').toString())
  if (claims.exp && claims.exp < Date.now() / 1000) return null
  return claims
}
const users = () => JSON.parse(readFileSync(USERS_FILE, 'utf8'))
const userJson = (u) => ({
  id: u.id, aud: 'authenticated', role: 'authenticated', email: u.email,
  app_metadata: { provider: 'email' }, user_metadata: {}, created_at: '2026-01-01T00:00:00Z',
})
function session(u) {
  const now = Math.floor(Date.now() / 1000)
  const access = signJwt({ sub: u.id, email: u.email, role: 'authenticated', aud: 'authenticated', iat: now, exp: now + 3600 })
  return { access_token: access, token_type: 'bearer', expires_in: 3600, expires_at: now + 3600, refresh_token: `r.${u.id}`, user: userJson(u) }
}
const send = (res, status, body) => {
  res.writeHead(status, { 'content-type': 'application/json', 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' })
  res.end(body === undefined ? '' : JSON.stringify(body))
}
const readBody = (req) => new Promise((r) => { let d = ''; req.on('data', (c) => (d += c)); req.on('end', () => r(d)) })

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x')
  if (req.method === 'OPTIONS') return send(res, 204)
  if (url.pathname.startsWith('/rest/v1')) {
    const target = PGRST + url.pathname.slice('/rest/v1'.length) + url.search
    const headers = { ...req.headers }
    delete headers.host
    // PostgREST reads the role from the Bearer JWT; the apikey alone means anon (as Supabase does).
    if (!headers.authorization && headers.apikey) headers.authorization = `Bearer ${headers.apikey}`
    const body = ['GET', 'HEAD'].includes(req.method) ? undefined : await readBody(req)
    try {
      const r = await fetch(target, { method: req.method, headers, body })
      const out = Buffer.from(await r.arrayBuffer())
      const h = {}
      r.headers.forEach((v, k) => { if (!['content-encoding', 'transfer-encoding', 'content-length'].includes(k)) h[k] = v })
      h['access-control-allow-origin'] = '*'
      res.writeHead(r.status, h)
      return res.end(out)
    } catch (e) { return send(res, 502, { message: String(e) }) }
  }
  if (url.pathname === '/auth/v1/token' && req.method === 'POST') {
    const body = JSON.parse((await readBody(req)) || '{}')
    const list = users()
    let u
    if (url.searchParams.get('grant_type') === 'password') u = list.find((x) => x.email === body.email && x.password === body.password)
    else if (url.searchParams.get('grant_type') === 'refresh_token') u = list.find((x) => `r.${x.id}` === body.refresh_token)
    if (!u) return send(res, 400, { error: 'invalid_grant', error_description: 'Invalid login credentials', code: 'invalid_credentials' })
    return send(res, 200, session(u))
  }
  if (url.pathname === '/auth/v1/user') {
    const claims = verifyJwt((req.headers.authorization ?? '').replace(/^Bearer /, ''))
    const u = claims && users().find((x) => x.id === claims.sub)
    if (!u) return send(res, 401, { code: 401, msg: 'invalid JWT' })
    return send(res, 200, userJson(u))
  }
  if (url.pathname === '/auth/v1/logout') return send(res, 204)
  send(res, 404, { message: 'not available in the local test gateway' })
}).listen(PORT, '127.0.0.1', () => console.log(`local gateway on ${PORT} -> ${PGRST}`))
