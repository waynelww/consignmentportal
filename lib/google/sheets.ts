// Google Sheets over the same service account as lib/google/drive.ts
// (GOOGLE_SERVICE_ACCOUNT_JSON; no extra npm package).
//
// Only three calls: read values, batch-write values, and (for errors) the
// service account's client_email so an admin knows who to share the sheet with.
//
// Test overrides (E2E mock): GOOGLE_SHEETS_API_BASE and GOOGLE_OAUTH_TOKEN_URL.
// https only; http only for localhost / 127.0.0.1.
//
// Errors thrown here never include the key, the token or the raw env value.

import { createSign } from 'node:crypto'

const SCOPE = 'https://www.googleapis.com/auth/spreadsheets'
const DEFAULT_TOKEN_URL = 'https://oauth2.googleapis.com/token'
const DEFAULT_API = 'https://sheets.googleapis.com/v4'

type ServiceAccount = { client_email: string; private_key: string }

export class SheetsError extends Error {
  constructor(message: string, readonly status: number, readonly noAccess = false, readonly clientEmail: string | null = null) {
    super(message)
  }
}

function safeBase(value: string | undefined, fallback: string, name: string): string {
  if (!value) return fallback
  let u: URL
  try { u = new URL(value) } catch { throw new SheetsError(`${name} is not a valid URL`, 500) }
  const local = u.hostname === 'localhost' || u.hostname === '127.0.0.1'
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) throw new SheetsError(`${name} must be https`, 500)
  return value.replace(/\/+$/, '')
}
const apiBase = () => safeBase(process.env.GOOGLE_SHEETS_API_BASE, DEFAULT_API, 'GOOGLE_SHEETS_API_BASE')
const tokenUrl = () => safeBase(process.env.GOOGLE_OAUTH_TOKEN_URL, DEFAULT_TOKEN_URL, 'GOOGLE_OAUTH_TOKEN_URL')

function loadServiceAccount(): ServiceAccount {
  const raw = process.env.GOOGLE_SERVICE_ACCOUNT_JSON
  if (!raw) throw new SheetsError('GOOGLE_SERVICE_ACCOUNT_JSON is not set', 500)
  let parsed: Partial<ServiceAccount>
  try { parsed = JSON.parse(raw) } catch { throw new SheetsError('GOOGLE_SERVICE_ACCOUNT_JSON is not valid JSON', 500) }
  if (!parsed.client_email || !parsed.private_key) throw new SheetsError('GOOGLE_SERVICE_ACCOUNT_JSON is missing client_email or private_key', 500)
  return { client_email: parsed.client_email, private_key: parsed.private_key.replace(/\\n/g, '\n') }
}

/** The address an admin shares the sheet with (Editor). Not a secret. */
export function serviceAccountEmail(): string | null {
  try { return loadServiceAccount().client_email } catch { return null }
}

const b64url = (input: string | Buffer) => Buffer.from(input).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_')

let cached: { token: string; expiresAt: number; url: string } | null = null

async function accessToken(): Promise<string> {
  const now = Math.floor(Date.now() / 1000)
  const url = tokenUrl()
  if (cached && cached.url === url && cached.expiresAt - 60 > now) return cached.token
  const sa = loadServiceAccount()
  const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))
  const claims = b64url(JSON.stringify({ iss: sa.client_email, scope: SCOPE, aud: DEFAULT_TOKEN_URL, iat: now, exp: now + 3600 }))
  const signer = createSign('RSA-SHA256')
  signer.update(`${header}.${claims}`)
  let signature: string
  try { signature = b64url(signer.sign(sa.private_key)) } catch { throw new SheetsError('GOOGLE_SERVICE_ACCOUNT_JSON private_key could not sign', 500) }
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${header}.${claims}.${signature}` }),
  })
  const body = (await res.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; error?: string }
  if (!res.ok || !body.access_token) throw new SheetsError(`Google sign-in failed (${String(body.error ?? res.status).slice(0, 80)})`, 502)
  cached = { token: body.access_token, expiresAt: now + (body.expires_in ?? 3600), url }
  return body.access_token
}

async function sheetsFetch(path: string, init?: RequestInit): Promise<unknown> {
  const token = await accessToken()
  const res = await fetch(`${apiBase()}${path}`, { ...init, headers: { ...(init?.headers ?? {}), Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' } })
  const body = (await res.json().catch(() => ({}))) as { error?: { message?: string; status?: string } }
  if (!res.ok) {
    const msg = String(body.error?.message ?? res.statusText ?? 'unknown error').slice(0, 300)
    if (res.status === 403 || res.status === 404) {
      const email = serviceAccountEmail()
      throw new SheetsError(
        `Google Sheets: no access (HTTP ${res.status}: ${msg}). Share the sheet with ${email ?? 'the XCMS service account'} as Editor.`,
        res.status, true, email,
      )
    }
    throw new SheetsError(`Google Sheets failed (HTTP ${res.status}): ${msg}`, 502)
  }
  return body
}

const enc = (s: string) => encodeURIComponent(s)

export type CellValue = string | number | boolean | null

export async function getValues(spreadsheetId: string, range: string, render: 'FORMATTED_VALUE' | 'UNFORMATTED_VALUE' | 'FORMULA' = 'FORMATTED_VALUE'): Promise<CellValue[][]> {
  const body = (await sheetsFetch(`/spreadsheets/${enc(spreadsheetId)}/values/${enc(range)}?valueRenderOption=${render}&majorDimension=ROWS`)) as { values?: CellValue[][] }
  return body.values ?? []
}

export async function batchGetValues(spreadsheetId: string, ranges: string[], render: 'FORMATTED_VALUE' | 'UNFORMATTED_VALUE' | 'FORMULA'): Promise<CellValue[][][]> {
  const qs = ranges.map((r) => `ranges=${enc(r)}`).join('&')
  const body = (await sheetsFetch(`/spreadsheets/${enc(spreadsheetId)}/values:batchGet?${qs}&valueRenderOption=${render}&majorDimension=ROWS`)) as { valueRanges?: { values?: CellValue[][] }[] }
  return ranges.map((_, i) => body.valueRanges?.[i]?.values ?? [])
}

export async function batchUpdateValues(spreadsheetId: string, data: { range: string; values: CellValue[][] }[]): Promise<number> {
  const body = (await sheetsFetch(`/spreadsheets/${enc(spreadsheetId)}/values:batchUpdate`, {
    method: 'POST',
    body: JSON.stringify({ valueInputOption: 'USER_ENTERED', data }),
  })) as { totalUpdatedCells?: number }
  return body.totalUpdatedCells ?? 0
}
