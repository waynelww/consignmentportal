// myGDEX Prime Open API client (server only). ONLY the operations in GDEX_OPS can be called.
//   - Every call sends ApiToken + Subscription-Key (GDEX's header name, confirmed on their developer
//     portal 28 Dec 2026; NOT Ocp-Apim-Subscription-Key); neither is ever logged or returned.
//   - Every answer is {"s":"success"|"fail","r":<result>,"e":<error text>}: s !== "success" is a
//     failure and GDEX's e is shown (with any secret removed).
//   - 20 s timeout. GET: one retry on a timeout / network error / 5xx. Never a retry for
//     CreateRCShipment (POST) or the PUT cancels: a timeout there is "unclear" and the caller must
//     look the booking up before another try (lib/gdex/pickups.ts), so we never book twice.
//   - Any non-2xx keeps the answer's own message, labelled by who gave it: "401 (APIM): Access denied
//     due to invalid subscription key" (Azure API Management, JSON {statusCode, message}) vs
//     "401 (GDEX): 401 Access Denied" (GDEX itself). Secrets removed, max 300 chars.
//   - Each call is reported to onCall (operation, ok, GDEX's e, CN) for the test report.
import { gdexConfig, redact, type GdexConfig, type GdexEnv } from './env'

export const GDEX_OPS = {
  GetPostCodeLocation: 'GET', // GET {base}/GetPostCodeLocation/{postcode} (postcode in the path)
  GetPickupDateListing: 'GET',
  GetAvailablePickUpTimeSlots: 'GET',
  CreateRCShipment: 'POST',
  GetConsignmentNotePDF: 'GET',
  GetShipmentStatusDetail: 'GET',
  CancelConsignment: 'PUT',
  CancelPickup: 'PUT', // PUT {base}/CancelPickup?pickupNumber=<pickup reference>
} as const
export type GdexOp = keyof typeof GDEX_OPS

/**
 * gdex_calls.operation has a CHECK listing the names the table was built with; two GDEX paths
 * changed name after it (no migration), so they are logged under the old names.
 */
export const GDEX_LOG_NAME = { GetPostCodeLocation: 'GetPostcodeValidity', CancelPickup: 'CancelPickUp' } as const
export type GdexLogOp = Exclude<GdexOp, keyof typeof GDEX_LOG_NAME> | (typeof GDEX_LOG_NAME)[keyof typeof GDEX_LOG_NAME]
export const logName = (op: GdexOp): GdexLogOp => (GDEX_LOG_NAME as Record<string, GdexLogOp>)[op] ?? (op as GdexLogOp)

export const GDEX_TIMEOUT_MS = 20_000

/**
 * 'not_configured' env missing · 'auth' 401 (APIM key or GDEX token) · 'fail' GDEX said s:"fail" or a
 * definite 4xx such as 404 (no such operation path)
 * 'timeout' / 'network' / 'http' (5xx or unreadable answer): for a POST/PUT the outcome is UNCLEAR.
 */
export type GdexFailKind = 'not_configured' | 'auth' | 'fail' | 'timeout' | 'network' | 'http'
export type GdexResult<T> = { ok: true; r: T; status: number } | { ok: false; kind: GdexFailKind; error: string; status: number | null }

/** Did the request possibly reach GDEX and get done? (timeout, network error, 5xx, unreadable answer) */
export const isUnclear = (res: GdexResult<unknown>) => !res.ok && (res.kind === 'timeout' || res.kind === 'network' || res.kind === 'http')

export interface GdexCallLog {
  env: GdexEnv
  /** The name in gdex_calls (see GDEX_LOG_NAME). */
  operation: GdexLogOp
  ok: boolean
  httpStatus: number | null
  /** GDEX's e (or our plain-words reason), secrets removed, max 300 chars. */
  error: string | null
  consignmentNo: string | null
  ms: number
}

export interface GdexClientOptions {
  config?: GdexConfig
  fetchImpl?: typeof fetch
  timeoutMs?: number
  onCall?: (log: GdexCallLog) => void | Promise<void>
}

export interface CreateRcBody {
  shipmentType: 'Parcel'
  totalPiece: number
  shipmentContent: string
  shipmentWeight: number
  isDangerousGoods: false
  IsInsurance: false
  senderName: string
  senderMobile: string
  senderEmail: string
  senderAddress1: string
  senderAddress2: string
  senderAddress3: string
  senderPostcode: string
  senderCity: string
  senderState: string
  senderCountry: 'Malaysia'
  orderID: string
  note1: string
  havePickup: true
  pickupDate: string
  parcelReadyTime: string
  officeCloseTime: string
  transportationId: string
  isTrolley: false
  remarks: string
  consignmentPrintingSize: 'A5'
}
export interface CreateRcResult { ConsignmentNumber: string; pickupReferenceNo: string | null; pickupDate: string | null }
export interface StatusDetail {
  latestConsignmentNoteStatus: string | null
  latestEnumStatus: string | null
  /** A consignment number GDEX returned with the status (used by the lookup after a timeout). */
  consignmentNumber: string | null
  scans: { status: string; at: string | null; detail: string | null }[]
}

const str = (v: unknown): string | null => (v === null || v === undefined || v === '' ? null : String(v))
const pick = (o: Record<string, unknown> | null | undefined, ...keys: string[]): unknown => {
  if (!o || typeof o !== 'object') return undefined
  const lower = new Map(Object.keys(o).map((k) => [k.toLowerCase(), k]))
  for (const k of keys) {
    const real = lower.get(k.toLowerCase())
    if (real !== undefined && o[real] !== undefined && o[real] !== null) return o[real]
  }
  return undefined
}

export class GdexClient {
  readonly config: GdexConfig
  private readonly fetchImpl: typeof fetch
  private readonly timeoutMs: number
  private readonly onCall?: GdexClientOptions['onCall']

  constructor(opts: GdexClientOptions = {}) {
    this.config = opts.config ?? gdexConfig()
    this.fetchImpl = opts.fetchImpl ?? fetch
    this.timeoutMs = opts.timeoutMs ?? GDEX_TIMEOUT_MS
    this.onCall = opts.onCall
  }

  get env(): GdexEnv | null { return this.config.env }

  private clean(text: string): string {
    return redact(text, this.config).replace(/\s+/g, ' ').trim().slice(0, 300)
  }

  /**
   * "<status> (APIM|GDEX): <their message>" for a non-2xx answer. Azure API Management answers
   * {"statusCode":n,"message":"..."}; anything else (GDEX's {s,r,e}, plain text) is GDEX's own.
   */
  httpMessage(status: number, text: string): string {
    let j: Record<string, unknown> | null = null
    try { const v = JSON.parse(text); j = v && typeof v === 'object' && !Array.isArray(v) ? v : null } catch { j = null }
    let source = 'GDEX'
    let msg: string | null = null
    if (j && 'statusCode' in j && typeof j.message === 'string') { source = 'APIM'; msg = j.message }
    else if (j && 's' in j) msg = str(j.e) ?? (typeof j.r === 'string' ? j.r : null)
    else if (j) msg = str(j.message) ?? str(j.Message) ?? str(j.error) ?? str(j.title)
    else msg = text.replace(/<[^>]*>/g, ' ')
    msg = msg && msg.trim() ? msg : 'no message'
    return this.clean(`${status} (${source}): ${msg}`)
  }

  private async log(op: GdexOp, res: GdexResult<unknown>, cn: string | null, started: number) {
    if (!this.onCall || !this.config.env) return
    try {
      await this.onCall({
        env: this.config.env, operation: logName(op), ok: res.ok, httpStatus: res.status,
        error: res.ok ? null : this.clean(res.error), consignmentNo: cn, ms: Date.now() - started,
      })
    } catch { /* the call log never breaks the call */ }
  }

  /** One HTTP attempt. Returns the raw answer or a failure (never throws). */
  private async attempt(op: GdexOp, query: Record<string, string>, body: unknown, binary: boolean, path?: string): Promise<GdexResult<unknown>> {
    const method = GDEX_OPS[op]
    const qs = new URLSearchParams(query).toString()
    const url = `${this.config.baseUrl}/${op}${path ? `/${encodeURIComponent(path)}` : ''}${qs ? `?${qs}` : ''}`
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), this.timeoutMs)
    let res: Response
    try {
      res = await this.fetchImpl(url, {
        method,
        headers: {
          ApiToken: this.config.token,
          'Subscription-Key': this.config.subscriptionKey,
          Accept: binary ? 'application/pdf, application/json' : 'application/json',
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : method === 'PUT' ? '' : undefined,
        signal: ctrl.signal,
        cache: 'no-store',
      })
    } catch (e) {
      clearTimeout(timer)
      const aborted = (e as Error)?.name === 'AbortError' || ctrl.signal.aborted
      return aborted
        ? { ok: false, kind: 'timeout', error: `GDEX did not answer within ${this.timeoutMs >= 1000 ? `${Math.round(this.timeoutMs / 1000)} s` : `${this.timeoutMs} ms`} (timeout)`, status: null }
        : { ok: false, kind: 'network', error: `Could not reach GDEX: ${this.clean((e as Error)?.message ?? String(e))}`, status: null }
    }
    try {
      if (res.status === 401) {
        const text = await res.text().catch(() => '')
        return { ok: false, kind: 'auth', error: this.httpMessage(401, text), status: 401 }
      }
      const type = (res.headers.get('content-type') ?? '').toLowerCase()
      if (binary && res.ok && (type.includes('application/pdf') || type.includes('octet-stream'))) {
        const buf = Buffer.from(await res.arrayBuffer())
        return { ok: true, r: buf, status: res.status }
      }
      const text = await res.text()
      let j: { s?: unknown; r?: unknown; e?: unknown } | null = null
      try { j = JSON.parse(text) } catch { j = null }
      if (j && typeof j === 'object' && 's' in j) {
        if (String(j.s).toLowerCase() === 'success') return { ok: true, r: j.r, status: res.status }
        const e = str(j.e) ?? (typeof j.r === 'string' ? j.r : null) ?? `GDEX answered "${String(j.s)}" without a reason`
        return { ok: false, kind: 'fail', error: res.ok ? this.clean(e) : this.httpMessage(res.status, text), status: res.status }
      }
      if (res.status >= 500) return { ok: false, kind: 'http', error: this.httpMessage(res.status, text), status: res.status }
      if (!res.ok) return { ok: false, kind: 'fail', error: this.httpMessage(res.status, text), status: res.status }
      return { ok: false, kind: 'http', error: 'GDEX gave an answer XCMS cannot read', status: res.status }
    } finally {
      clearTimeout(timer)
    }
  }

  /** Call an allow-listed operation. GETs get one retry on timeout / network / 5xx. */
  async call<T = unknown>(op: GdexOp, query: Record<string, string> = {}, body?: unknown, opts: { binary?: boolean; cn?: string | null; path?: string } = {}): Promise<GdexResult<T>> {
    if (!Object.prototype.hasOwnProperty.call(GDEX_OPS, op)) throw new Error(`GDEX operation not allowed: ${op}`)
    const started = Date.now()
    if (!this.config.env || this.config.missing.length) {
      const res: GdexResult<T> = { ok: false, kind: 'not_configured', error: `GDEX is not set up: missing or wrong ${this.config.missing.join(', ')} in Vercel env`, status: null }
      return res
    }
    let res = await this.attempt(op, query, body, !!opts.binary, opts.path)
    if (GDEX_OPS[op] === 'GET' && isUnclear(res)) res = await this.attempt(op, query, body, !!opts.binary, opts.path)
    const cn = opts.cn ?? (res.ok ? str(pick(res.r as Record<string, unknown>, 'ConsignmentNumber', 'consignmentNumber', 'consignmentNo')) : null)
    await this.log(op, res, cn, started)
    return res as GdexResult<T>
  }

  // ── The allow-list, one method each ───────────────────────────────────────────────────────

  /**
   * Is this postcode served? GET {base}/GetPostCodeLocation/{postcode}.
   *   valid:   {"s":"success","r":{"results":"valid","city":["Kuala Lumpur"],"state":"Kuala Lumpur","message":""}}
   *   invalid: {"s":"fail","r":{"results":"invalid",...},"e":"Invalid Postcode"} → a 'fail' result
   * Anything but GDEX's own answer means "postcode not checked" (see gdexAnswered); GetPickupDateListing,
   * which takes the postcode, is then the check.
   */
  async postcodeValidity(postcode: string): Promise<GdexResult<{ valid: boolean; text: string; city: string | null; state: string | null }>> {
    const res = await this.call('GetPostCodeLocation', {}, undefined, { path: postcode })
    if (!res.ok) return res
    const r = (res.r ?? {}) as Record<string, unknown>
    const results = str(pick(r, 'results', 'result'))
    const cities = pick(r, 'city')
    const city = Array.isArray(cities) ? str(cities.find((c) => str(c))) : str(cities)
    const state = str(pick(r, 'state'))
    const valid = results ? /^valid$/i.test(results.trim()) : !!(city || state)
    const text = str(pick(r, 'message')) ?? (valid ? 'Valid postcode' : 'Invalid Postcode')
    return { ok: true, r: { valid, text: this.clean(text), city: city ? city.slice(0, 80) : null, state: state ? state.slice(0, 80) : null }, status: res.status }
  }

  /** Pickup dates GDEX offers (max 5 days ahead), as YYYY-MM-DD. */
  async pickupDates(accountNo: string, postcode: string): Promise<GdexResult<string[]>> {
    const res = await this.call('GetPickupDateListing', { accountNo, postcode })
    if (!res.ok) return res
    const list = Array.isArray(res.r) ? res.r : []
    const dates = list
      .map((d) => (typeof d === 'string' ? d : str(pick(d as Record<string, unknown>, 'pickupDate', 'date', 'value'))))
      .map((d) => (d ? d.slice(0, 10) : null))
      .filter((d): d is string => !!d && /^\d{4}-\d{2}-\d{2}$/.test(d))
    return { ok: true, r: [...new Set(dates)], status: res.status }
  }

  /** Optional time slots (parameters not confirmed in GDEX's docs; not used by the UI). */
  async timeSlots(query: Record<string, string>): Promise<GdexResult<unknown>> {
    return this.call('GetAvailablePickUpTimeSlots', query)
  }

  /** Book the RC pickup. NEVER retried: on an unclear answer, look the booking up first. */
  async createRcShipment(body: CreateRcBody): Promise<GdexResult<CreateRcResult>> {
    const res = await this.call('CreateRCShipment', {}, body)
    if (!res.ok) return res
    const r = (Array.isArray(res.r) ? res.r[0] : res.r) as Record<string, unknown> | null
    const cn = str(pick(r, 'ConsignmentNumber', 'consignmentNumber', 'consignmentNo'))
    if (!cn) return { ok: false, kind: 'http', error: 'GDEX said success but gave no consignment number', status: res.status }
    return {
      ok: true,
      r: { ConsignmentNumber: cn, pickupReferenceNo: str(pick(r, 'pickupReferenceNo', 'PickupReferenceNo')), pickupDate: str(pick(r, 'pickupDate', 'PickupDate'))?.slice(0, 10) ?? null },
      status: res.status,
    }
  }

  /** The consignment note PDF: a PDF body, or base64 in the JSON r (both handled). */
  async consignmentNotePdf(consignmentNo: string, accountNo: string, paperPrintingSize = 'A5'): Promise<GdexResult<Buffer>> {
    const res = await this.call<unknown>('GetConsignmentNotePDF', { consignmentNo, accountNo, paperPrintingSize }, undefined, { binary: true, cn: consignmentNo })
    if (!res.ok) return res
    if (Buffer.isBuffer(res.r)) return isPdf(res.r) ? { ok: true, r: res.r, status: res.status } : { ok: false, kind: 'http', error: 'GDEX sent a file that is not a PDF', status: res.status }
    const candidates: unknown[] = [res.r]
    if (res.r && typeof res.r === 'object') candidates.push(...Object.values(res.r as Record<string, unknown>))
    if (Array.isArray(res.r)) candidates.push(...res.r)
    for (const c of candidates) {
      if (typeof c !== 'string' || c.length < 40) continue
      const b64 = c.replace(/^data:application\/pdf;base64,/i, '').replace(/\s+/g, '')
      const buf = Buffer.from(b64, 'base64')
      if (isPdf(buf)) return { ok: true, r: buf, status: res.status }
    }
    return { ok: false, kind: 'http', error: 'GDEX did not send a readable consignment note PDF', status: res.status }
  }

  async statusDetail(consignmentNumber: string): Promise<GdexResult<StatusDetail>> {
    const res = await this.call('GetShipmentStatusDetail', { consignmentNumber }, undefined, { cn: consignmentNumber })
    if (!res.ok) return res
    const r = (Array.isArray(res.r) ? res.r[0] : res.r) as Record<string, unknown> | null
    const list = pick(r, 'cnDetailStatusList')
    const scans = (Array.isArray(list) ? list : []).map((x) => {
      const o = x as Record<string, unknown>
      return { status: str(pick(o, 'consignmentNoteStatus', 'status')) ?? '', at: str(pick(o, 'dateScan')), detail: str(pick(o, 'statusDetail')) }
    })
    return {
      ok: true,
      r: {
        latestConsignmentNoteStatus: str(pick(r, 'latestConsignmentNoteStatus')),
        latestEnumStatus: str(pick(r, 'latestEnumStatus')),
        consignmentNumber: str(pick(r, 'consignmentNumber', 'ConsignmentNumber', 'consignmentNo', 'cnNumber')),
        scans,
      },
      status: res.status,
    }
  }

  /** Cancel a consignment (GDEX allows it only while Pending). Never retried. */
  async cancelConsignment(consignmentNumber: string): Promise<GdexResult<unknown>> {
    return this.call('CancelConsignment', { consignmentNumber }, undefined, { cn: consignmentNumber })
  }

  /**
   * Cancel the pickup booking: PUT {base}/CancelPickup?pickupNumber=<pickup reference>. Never retried.
   * GDEX cancels only pickups dated tomorrow or later; same-day it answers s:"fail" with
   * e "Only pick-ups scheduled for tomorrow onward can be cancelled…" (shown as is).
   */
  async cancelPickup(pickupNumber: string, cn: string | null): Promise<GdexResult<unknown>> {
    return this.call('CancelPickup', { pickupNumber }, undefined, { cn })
  }
}

/**
 * CancelPickup's "Pick-up already cancelled." (live sandbox 28 Dec 2026, a 400 from GDEX after
 * CancelConsignment: cancelling the CN also cancels the pickup). The pickup IS cancelled, so this
 * counts as success. Case-insensitive, any spacing, "canceled" too.
 */
export const alreadyCancelled = (r: GdexResult<unknown>): boolean => !r.ok && /already\s*cancell?ed/i.test(r.error)

/**
 * Did GDEX itself answer (success, or its own s:"fail" on a 2xx)? A 404 "Resource not found" from
 * APIM, a 401, a timeout etc. is NOT an answer: the postcode is then "not checked", and a booking
 * look-up must not read it as "GDEX has no shipment".
 */
export const gdexAnswered = (res: GdexResult<unknown>) => res.ok || (res.kind === 'fail' && res.status !== null && res.status >= 200 && res.status < 300)

export const isPdf = (b: Buffer) => b.length > 4 && b.subarray(0, 5).toString('latin1') === '%PDF-'
