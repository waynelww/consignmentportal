'use client'

// Shared bits for the GDEX screens (CS card, /admin/gdex, test report).
import { AlertTriangle, FlaskConical } from 'lucide-react'
import { cn } from '@/lib/utils'

export { api, btn, btnDark, btnLight, btnRed, input } from '@/components/cs/shared'
export { copyText } from '@/components/shopee/shared'

/** "GDEX TEST — sandbox, nothing is real" (amber) or "Live — real pickups, GDEX charges apply" (red). */
export function GdexBanner({ env, banner, missing }: { env: string | null; banner: string | null; missing?: string[] }) {
  if (!env) {
    return (
      <div data-testid="gdex-not-configured" className="flex items-start gap-2 rounded-lg border border-gray-300 bg-gray-50 p-3 text-sm text-gray-800">
        <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
        <span>GDEX is not set up{missing?.length ? `: missing ${missing.join(', ')}` : ''}. Nothing can be booked.</span>
      </div>
    )
  }
  return (
    <div data-testid={env === 'test' ? 'gdex-test-banner' : 'gdex-live-banner'}
      className={cn('flex items-center gap-2 rounded-lg border p-3 text-sm font-medium',
        env === 'test' ? 'border-amber-300 bg-amber-50 text-amber-900' : 'border-red-300 bg-red-50 text-red-800')}>
      {env === 'test' ? <FlaskConical className="h-4 w-4 shrink-0" /> : <AlertTriangle className="h-4 w-4 shrink-0" />}
      {banner}
    </div>
  )
}

const CHIP: Record<string, string> = {
  draft: 'bg-gray-100 text-gray-700',
  failed: 'bg-red-100 text-red-800',
  booked: 'bg-blue-100 text-blue-800',
  picked_up: 'bg-indigo-100 text-indigo-800',
  in_transit: 'bg-purple-100 text-purple-800',
  delivered: 'bg-green-100 text-green-800',
  cancelled: 'bg-gray-200 text-gray-600',
}
export function PickupChip({ status, label }: { status: string; label: string }) {
  return <span data-testid="gdex-status" data-status={status} className={cn('inline-flex items-center rounded-full px-2 py-0.5 text-xs font-semibold whitespace-nowrap', CHIP[status] ?? CHIP.draft)}>{label}</span>
}

/** "2026-12-30" → "Wed, 30 Dec 2026" (dates are Malaysia calendar dates). */
export function dayLabel(d: string | null | undefined): string {
  if (!d) return '—'
  const t = new Date(`${d}T00:00:00Z`)
  if (Number.isNaN(t.getTime())) return d
  return t.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
}
