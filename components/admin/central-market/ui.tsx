'use client'

// Shared pieces for the kiosk admin pages (Central Market at /admin/central-market, Sunway
// Pyramid at /admin/sunway, same pages). The URL decides the kiosk: every /api/admin/cm/* call
// made from a kiosk page gets ?kiosk=<code> (none for Central Market, the default).
import { useEffect, useState, type ComponentProps, type ReactNode } from 'react'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { cn } from '@/lib/utils'
import { formatRm } from '@/lib/cm/money'
import { DEFAULT_KIOSK, adminBase, kioskFromAdminPath, kioskName, kioskShort, withKiosk } from '@/lib/cm/kiosks'

const CM_BASE = '/admin/central-market'

/** The kiosk of the admin page on show, from its URL. */
export function useAdminKiosk(): { code: string; name: string; short: string; base: string; href: (cmPath: string) => string; api: (url: string) => string } {
  const path = usePathname() ?? ''
  const code = kioskFromAdminPath(path) ?? DEFAULT_KIOSK
  return {
    code,
    name: kioskName(code),
    short: kioskShort(code),
    base: adminBase(code),
    href: (cmPath: string) => kioskHref(cmPath, code),
    api: (url: string) => kioskApi(url, code),
  }
}

/** A Central Market admin path (/admin/central-market/...) for the given kiosk. */
export function kioskHref(cmPath: string, code: string): string {
  return cmPath.startsWith(CM_BASE) ? adminBase(code) + cmPath.slice(CM_BASE.length) : cmPath
}

/** An admin API URL for the given kiosk: /api/admin/cm/* gets ?kiosk=<code> (cm: unchanged). */
export function kioskApi(url: string, code: string | null | undefined): string {
  return url.startsWith('/api/admin/cm/') ? withKiosk(url, code) : url
}

/** A Link to a Central Market admin path that goes to the same page of the kiosk on show. */
export function KLink({ href, ...rest }: Omit<ComponentProps<typeof Link>, 'href'> & { href: string }) {
  const kiosk = useAdminKiosk()
  return <Link {...rest} href={kiosk.href(href)} />
}

/** The kiosk of the page this runs on (browser only; Central Market elsewhere). */
function pageKiosk(): string {
  if (typeof window === 'undefined') return DEFAULT_KIOSK
  return kioskFromAdminPath(window.location.pathname) ?? DEFAULT_KIOSK
}

/** fetch + JSON that never throws on an empty body, and turns an API error into a message. */
export async function cmFetch<T = unknown>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(kioskApi(url, pageKiosk()), {
    ...init,
    cache: 'no-store',
    headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
  })
  const body = await res.json().catch(() => null) as { error?: string } | null
  if (!res.ok) throw new Error(body?.error ?? `Request failed (${res.status})`)
  return body as T
}

export function useCmData<T>(url: string | null) {
  const [data, setData] = useState<T | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [tick, setTick] = useState(0)

  useEffect(() => {
    if (!url) return
    let alive = true
    setLoading(true)
    setError(null)
    cmFetch<T>(url)
      .then((d) => { if (alive) setData(d) })
      .catch((e: Error) => { if (alive) setError(e.message) })
      .finally(() => { if (alive) setLoading(false) })
    return () => { alive = false }
  }, [url, tick])

  return { data, error, loading, reload: () => setTick((t) => t + 1) }
}

const TABS = [
  { label: 'Overview', href: CM_BASE },
  { label: 'Shifts', href: '/admin/central-market/shifts' },
  { label: 'Variance', href: '/admin/central-market/variance' },
  { label: 'Stock', href: '/admin/central-market/stock' },
  { label: 'Write-offs', href: '/admin/central-market/writeoffs' },
  { label: 'Exchanges', href: '/admin/central-market/exchanges' },
  { label: 'Restock counts', href: '/admin/central-market/restock' },
  { label: 'Parked sync', href: '/admin/central-market/parked' },
  { label: 'PT pay', href: '/admin/central-market/pt-pay' },
  { label: 'Settings', href: '/admin/central-market/settings' },
  { label: 'Test activity', href: '/admin/central-market/test-activity' },
]

export function CmNav() {
  const path = usePathname()
  const kiosk = useAdminKiosk()
  return (
    <nav className="flex gap-2 flex-wrap">
      {TABS.map((t) => {
        const href = kiosk.href(t.href)
        const active = t.href === CM_BASE ? path === href : path.startsWith(href)
        return (
          <Link key={t.href} href={href}
            className={cn(
              'px-3 py-1.5 rounded-lg text-xs font-medium transition-colors',
              active ? 'bg-[#0A0A0A] text-white' : 'bg-gray-100 text-gray-600 hover:bg-gray-200',
            )}>
            {t.label}
          </Link>
        )
      })}
    </nav>
  )
}

export function Card({ title, action, children, className }: { title?: string; action?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={cn('bg-white rounded-xl shadow-sm border border-gray-100 p-5', className)}>
      {(title || action) && (
        <div className="flex items-center justify-between gap-3 mb-4">
          {title && <h2 className="text-sm font-semibold text-gray-900">{title}</h2>}
          {action}
        </div>
      )}
      {children}
    </section>
  )
}

export function Stat({ label, value, sub, tone }: { label: string; value: ReactNode; sub?: ReactNode; tone?: 'good' | 'bad' }) {
  return (
    <div className="bg-white rounded-xl shadow-sm border border-gray-100 p-4">
      <p className="text-xs text-gray-500">{label}</p>
      <p className={cn('text-xl font-semibold mt-1 tabular-nums',
        tone === 'bad' && 'text-red-600', tone === 'good' && 'text-emerald-600')}>{value}</p>
      {sub && <p className="text-xs text-gray-500 mt-1">{sub}</p>}
    </div>
  )
}

export function ErrorBanner({ message }: { message: string | null | undefined }) {
  if (!message) return null
  return (
    <div role="alert" className="rounded-lg border border-red-200 bg-red-50 text-red-700 text-sm px-4 py-3">
      {message}
    </div>
  )
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="text-sm text-gray-400 py-6 text-center">{children}</p>
}

export function CsvLink({ href, label = 'Download CSV', className }: { href: string; label?: string; className?: string }) {
  const kiosk = useAdminKiosk()
  return (
    <a href={kiosk.api(href)} className={cn('inline-flex items-center px-3 py-1.5 border border-gray-200 rounded-lg text-xs font-medium text-gray-700 hover:bg-gray-50 transition-colors whitespace-nowrap', className)}>
      {label}
    </a>
  )
}

export const BTN = 'px-3 py-1.5 rounded-lg text-xs font-medium transition-colors disabled:opacity-40 disabled:cursor-not-allowed'
export const BTN_DARK = `${BTN} bg-[#0A0A0A] text-white hover:bg-gray-800`
export const BTN_LINE = `${BTN} border border-gray-200 text-gray-700 hover:bg-gray-50`
export const INPUT = 'border border-gray-200 rounded-lg px-2.5 py-1.5 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-gray-300'
export const TH = 'text-left text-xs font-medium text-gray-500 px-3 py-2 whitespace-nowrap'
export const TD = 'px-3 py-2 text-sm text-gray-800 whitespace-nowrap'
export const TABLE_WRAP = 'overflow-x-auto rounded-lg border border-gray-100'

/** RM figure, or a dash when there is none. */
export const rm = (n: number | null | undefined) => (n == null ? '—' : formatRm(n))

/** Signed unit or RM figure, e.g. +2 or −1.00. */
export function signed(n: number | null | undefined, money = false): string {
  if (n == null) return '—'
  const body = money ? formatRm(Math.abs(n)).replace(/^RM/, '') : String(Math.abs(n))
  const prefix = n > 0 ? '+' : n < 0 ? '−' : ''
  return money ? `${prefix}RM${body}` : `${prefix}${body}`
}

const KL = { timeZone: 'Asia/Kuala_Lumpur' } as const

/** Date and time in Kuala Lumpur, e.g. 7 Dec, 2:05 pm. */
export function fmtTime(iso: string | null | undefined): string {
  if (!iso) return '—'
  return new Date(iso).toLocaleString('en-GB', { ...KL, day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true })
}

/** Date in Kuala Lumpur, e.g. 7 Dec 2026. */
export function fmtDay(ymd: string | null | undefined): string {
  if (!ymd) return '—'
  return new Date(`${ymd}T12:00:00+08:00`).toLocaleDateString('en-GB', { ...KL, day: 'numeric', month: 'short', year: 'numeric' })
}

export function DateRange({ from, to, onChange }: { from: string; to: string; onChange: (r: { from: string; to: string }) => void }) {
  return (
    <div className="flex items-end gap-2 flex-wrap">
      <label className="text-xs text-gray-500">From
        <input type="date" value={from} onChange={(e) => onChange({ from: e.target.value, to })} className={cn(INPUT, 'block mt-1')} />
      </label>
      <label className="text-xs text-gray-500">To
        <input type="date" value={to} onChange={(e) => onChange({ from, to: e.target.value })} className={cn(INPUT, 'block mt-1')} />
      </label>
    </div>
  )
}

export function Badge({ tone, children }: { tone: 'ok' | 'warn' | 'bad' | 'neutral'; children: ReactNode }) {
  return (
    <span className={cn('inline-flex px-2 py-0.5 rounded-full text-[11px] font-medium',
      tone === 'ok' && 'bg-emerald-50 text-emerald-700',
      tone === 'warn' && 'bg-amber-50 text-amber-700',
      tone === 'bad' && 'bg-red-50 text-red-700',
      tone === 'neutral' && 'bg-gray-100 text-gray-600')}>
      {children}
    </span>
  )
}

/** Query string from an object, skipping empty values. */
export function qs(params: Record<string, string | undefined>): string {
  const sp = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) if (v) sp.set(k, v)
  const s = sp.toString()
  return s ? `?${s}` : ''
}
