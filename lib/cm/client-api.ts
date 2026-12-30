// Browser fetch for the kiosk till PT routes (/api/cm/*). Every call names its kiosk in the
// x-cm-kiosk header: the page's kiosk (/cm, /sunway), or opts.kiosk for a queued item.
// Never throws and never trusts
// the body: an empty or non-JSON answer (Vercel timeouts return an empty body)
// is reported as a network-class failure, so the caller queues and retries.
// The client_id idempotency key makes a retry safe.

import { currentKiosk } from './client-kiosk'
import { KIOSK_HEADER } from './kiosks'

export type CmCall<T> =
  | { ok: true; status: number; data: T }
  | { ok: false; status: number; network: boolean; error: string }

export const NET_EVENT = 'cm:net'

/** Tell the app whether the server answered (drives the online badge). */
export function reportNet(up: boolean) {
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(NET_EVENT, { detail: { up } }))
}

export async function cmCall<T>(
  url: string,
  opts: { method?: 'GET' | 'POST' | 'PUT'; body?: unknown; timeoutMs?: number; kiosk?: string } = {},
): Promise<CmCall<T>> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 15000)
  let res: Response
  try {
    res = await fetch(url, {
      method: opts.method ?? 'GET',
      headers: {
        [KIOSK_HEADER]: opts.kiosk ?? currentKiosk(),
        ...(opts.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      cache: 'no-store',
      signal: controller.signal,
    })
  } catch {
    clearTimeout(timer)
    reportNet(false)
    return { ok: false, status: 0, network: true, error: 'No connection. Check the internet and try again.' }
  }
  clearTimeout(timer)
  reportNet(true)

  const text = await res.text().catch(() => '')
  let parsed: unknown = null
  try { parsed = text ? JSON.parse(text) : null } catch { parsed = null }

  if (res.ok && parsed && typeof parsed === 'object') return { ok: true, status: res.status, data: parsed as T }
  if (res.ok) {
    // 2xx with no usable body: the server may or may not have recorded it. Treat as retryable.
    return { ok: false, status: res.status, network: true, error: 'No answer from the server. It will be retried.' }
  }
  const message = parsed && typeof (parsed as { error?: unknown }).error === 'string'
    ? (parsed as { error: string }).error
    : `Server error (${res.status}). Try again.`
  return { ok: false, status: res.status, network: false, error: message }
}
