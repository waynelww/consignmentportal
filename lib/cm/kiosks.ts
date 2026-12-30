// The kiosks that run the XCMS till (Central Market, Sunway Pyramid, ...). Client-safe:
// no server imports. The cm_kiosks table holds each kiosk's data (location, float, par,
// go-live count, till start); this list holds only what the routes and the sidebar need.
//
// Adding a kiosk = one cm_kiosks row (with its stock location and zones) + one entry here.
// The entry is all the code needs: the till at /<till> (app/[till]), the admin pages at
// /admin/<admin>/... (app/(admin)/admin/[kiosk]), the sidebar section and the public path in
// proxy.ts all come from this list, served by the same code as Central Market. 'cm' is the default everywhere a kiosk is not given
// (old till links, old offline items, admin URLs without ?kiosk=).

export interface KioskConfig {
  /** cm_kiosks.code */
  code: string
  /** Full name, shown on the till and in admin titles. */
  name: string
  /** Short label used on PT pay lines and in the sheet. */
  short: string
  /** Till route segment: /cm, /sunway. */
  till: string
  /** Admin route segment: /admin/central-market, /admin/sunway. */
  admin: string
}

export const DEFAULT_KIOSK = 'cm'

export const KIOSKS: readonly KioskConfig[] = [
  { code: 'cm', name: 'Central Market', short: 'CM', till: 'cm', admin: 'central-market' },
  { code: 'sunway', name: 'Sunway Pyramid', short: 'Sunway', till: 'sunway', admin: 'sunway' },
]

const CODE_RE = /^[a-z][a-z0-9_]{1,30}$/

export function kioskByCode(code: string | null | undefined): KioskConfig | null {
  if (!code) return null
  return KIOSKS.find((k) => k.code === code) ?? null
}

/** The kiosk for a code, or Central Market when the code is missing (never for an unknown code). */
export function kioskOrDefault(code: string | null | undefined): KioskConfig | null {
  if (code == null || code === '') return kioskByCode(DEFAULT_KIOSK)
  return CODE_RE.test(code) ? kioskByCode(code) : null
}

export const kioskName = (code: string | null | undefined) => kioskByCode(code ?? DEFAULT_KIOSK)?.name ?? 'Kiosk'
export const kioskShort = (code: string | null | undefined) => kioskByCode(code ?? DEFAULT_KIOSK)?.short ?? (code ?? '')

/** The till path of a kiosk: /cm, /sunway. */
export const tillPath = (code: string) => `/${kioskByCode(code)?.till ?? 'cm'}`
/** The admin base path of a kiosk: /admin/central-market, /admin/sunway. */
export const adminBase = (code: string) => `/admin/${kioskByCode(code)?.admin ?? 'central-market'}`

/** Which kiosk a till page belongs to, from its path (/sunway/handover/x -> sunway). Default cm. */
export function kioskFromTillPath(path: string): string {
  const seg = path.split('/').filter(Boolean)[0] ?? ''
  return KIOSKS.find((k) => k.till === seg)?.code ?? DEFAULT_KIOSK
}

/** True for a kiosk till page (/cm, /sunway/handover/x): public, PIN login is the gate (proxy.ts). */
export function isTillPath(path: string): boolean {
  const seg = path.split('/').filter(Boolean)[0] ?? ''
  return KIOSKS.some((k) => k.till === seg)
}

/** The kiosk served by the shared dynamic routes (app/[till], app/(admin)/admin/[kiosk]): any
 *  kiosk except Central Market, which keeps its own /cm and /admin/central-market routes. */
export const routedKioskByTill = (seg: string) => KIOSKS.find((k) => k.code !== DEFAULT_KIOSK && k.till === seg) ?? null
export const routedKioskByAdmin = (seg: string) => KIOSKS.find((k) => k.code !== DEFAULT_KIOSK && k.admin === seg) ?? null

/** Which kiosk an admin page belongs to, from its path (/admin/sunway/shifts -> sunway). Null if none. */
export function kioskFromAdminPath(path: string): string | null {
  const parts = path.split('/').filter(Boolean)
  if (parts[0] !== 'admin') return null
  return KIOSKS.find((k) => k.admin === parts[1])?.code ?? null
}

/** Adds ?kiosk=<code> to a URL unless the kiosk is the default (keeps CM URLs as they were). */
export function withKiosk(url: string, code: string | null | undefined): string {
  if (!code || code === DEFAULT_KIOSK) return url
  if (/[?&]kiosk=/.test(url)) return url
  return `${url}${url.includes('?') ? '&' : '?'}kiosk=${encodeURIComponent(code)}`
}

/** The header the till sends with every /api/cm/* call. */
export const KIOSK_HEADER = 'x-cm-kiosk'
