'use client'

// Shared bits for the /admin/cs screens: buttons, badges, a JSON fetch helper.
import Link from 'next/link'
import { AlertTriangle } from 'lucide-react'
import { cn } from '@/lib/utils'

export const btn = 'inline-flex items-center justify-center gap-2 min-h-10 px-3 py-2 rounded-lg text-sm font-medium transition-colors disabled:opacity-50'
export const btnDark = `${btn} bg-[#0A0A0A] text-[#FFD700] hover:bg-black`
export const btnLight = `${btn} border border-gray-300 bg-white text-gray-800 hover:bg-gray-50`
export const btnRed = `${btn} border border-red-300 bg-white text-red-700 hover:bg-red-50`
export const input = 'w-full min-h-10 rounded-lg border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#FFD700]'

export async function api<T>(url: string, init?: RequestInit): Promise<{ ok: boolean; status: number; data: T & { error?: string } }> {
  try {
    const r = await fetch(url, { ...init, headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) } })
    const data = (await r.json().catch(() => ({ error: `HTTP ${r.status}` }))) as T & { error?: string }
    return { ok: r.ok, status: r.status, data }
  } catch (e) {
    return { ok: false, status: 0, data: { error: `Network error: ${(e as Error).message}` } as T & { error?: string } }
  }
}

const BADGE: Record<string, string> = {
  Overdue: 'bg-red-100 text-red-800',
  Blocked: 'bg-orange-100 text-orange-800',
  Error: 'bg-red-600 text-white',
  Flexship: 'bg-purple-100 text-purple-800',
}
export function Badge({ name }: { name: string }) {
  return <span className={cn('inline-flex items-center rounded-full px-2 py-0.5 text-xs font-semibold', BADGE[name] ?? 'bg-gray-100 text-gray-700')}>{name}</span>
}

export const LANG: Record<string, string> = { en: 'EN', ms: 'BM', zh: '中文' }
export const topicLabel = (t: string | null | undefined) => (t ?? 'other').replace(/_/g, ' ')

export interface Banner {
  noEscalationEmails: boolean
  gmail: string | null
  gmailMissingEnv: string[]
  lastPollAt: string | null
  /** Emails left while the 7-day catch-up runs; null when none is running. */
  backfillLeft: number | null
  sendMode: 'gmail_draft' | 'send'
  paused: boolean
  enabled: boolean
}

/** Red/amber strips at the top of every CS page: each says what to do. */
export function Banners({ b }: { b: Banner | null }) {
  if (!b) return null
  const rows: { tone: 'red' | 'amber' | 'blue'; text: string; href?: string; cta?: string; id: string }[] = []
  if (b.gmailMissingEnv.length) rows.push({ id: 'env', tone: 'red', text: `Gmail can't connect: ${b.gmailMissingEnv.join(', ')} not set in Vercel.`, href: '/admin/cs/settings', cta: 'Settings' })
  else if (b.gmail !== 'connected') rows.push({ id: 'gmail', tone: 'red', text: b.gmail === 'disconnected' ? 'Gmail disconnected — reconnect. Nothing is read or drafted until then.' : 'Gmail is not connected yet.', href: '/admin/cs/settings', cta: b.gmail === 'disconnected' ? 'Reconnect' : 'Connect Gmail' })
  if (b.noEscalationEmails) rows.push({ id: 'esc', tone: 'red', text: 'No escalation emails set: problems only show in-app.', href: '/admin/cs/settings', cta: 'Add emails' })
  if (!b.enabled) rows.push({ id: 'off', tone: 'amber', text: 'Customer service is switched off (cs_enabled): the inbox is not read.', href: '/admin/cs/settings', cta: 'Settings' })
  if (b.sendMode === 'send' && b.paused) rows.push({ id: 'paused', tone: 'amber', text: 'Auto mode is PAUSED: every reply goes to Gmail drafts.', href: '/admin/cs/settings', cta: 'Settings' })
  else if (b.sendMode === 'send') rows.push({ id: 'auto', tone: 'blue', text: 'Auto mode: topics switched to Auto are sent without a person.', href: '/admin/cs/settings', cta: 'Settings' })
  if (!rows.length) return null
  return (
    <div className="space-y-2">
      {rows.map((r) => (
        <div key={r.id} data-testid={`cs-banner-${r.id}`} className={cn('flex flex-wrap items-center gap-2 rounded-lg px-3 py-2 text-sm', r.tone === 'red' ? 'bg-red-50 text-red-800 border border-red-200' : r.tone === 'amber' ? 'bg-amber-50 text-amber-900 border border-amber-200' : 'bg-blue-50 text-blue-900 border border-blue-200')}>
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span className="flex-1 min-w-0">{r.text}</span>
          {r.href && <Link href={r.href} className="inline-flex min-h-10 items-center font-semibold underline">{r.cta}</Link>}
        </div>
      ))}
    </div>
  )
}

export function ago(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return '—'
  const m = Math.max(0, Math.round((now - new Date(iso).getTime()) / 60000))
  if (m < 60) return `${m}m`
  const h = Math.round(m / 60)
  if (h < 48) return `${h}h`
  return `${Math.round(h / 24)}d`
}
