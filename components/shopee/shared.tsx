'use client'

// Shared bits for the /admin/shopee screens.
import Link from 'next/link'
import { toast } from 'sonner'
import { AlertTriangle, FlaskConical } from 'lucide-react'
import { cn } from '@/lib/utils'
import { statusChipClass, statusLabel } from '@/lib/shopee/status'
import { btnDark, btnLight } from '@/components/cs/shared'

export { api, btn, btnDark, btnLight, btnRed, input } from '@/components/cs/shared'

export function TestBanner({ env }: { env: string | null | undefined }) {
  if (env !== 'test') return null
  return (
    <div data-testid="shopee-test-banner" className="flex items-center gap-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
      <FlaskConical className="h-4 w-4 shrink-0" /> Showing Shopee&apos;s test shop, not real orders.
    </div>
  )
}

export function StatusChip({ status }: { status: string }) {
  return <span data-testid="shopee-status" className={cn('inline-flex items-center rounded-full px-2 py-0.5 text-xs font-semibold whitespace-nowrap', statusChipClass(status))}>{statusLabel(status)}</span>
}

export interface ApiError { error?: string; action?: 'retry' | 'reconnect' | 'settings'; kind?: string }

/** A Shopee error in plain words with its one way out. Never a blank page. */
export function ErrorBox({ err, onRetry }: { err: ApiError; onRetry: () => void }) {
  return (
    <div data-testid="shopee-error" className="flex flex-wrap items-center gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">
      <AlertTriangle className="h-4 w-4 shrink-0" />
      <span className="flex-1 min-w-0" data-testid="shopee-error-text">{err.error ?? 'Something went wrong reading Shopee.'}</span>
      {err.action === 'reconnect' ? (
        <a data-testid="shopee-error-reconnect" href="/api/shopee/connect" className={btnDark}>Reconnect</a>
      ) : err.action === 'settings' ? (
        <Link data-testid="shopee-error-settings" href="/admin/shopee/settings" className={btnDark}>Go to Settings</Link>
      ) : (
        <button data-testid="shopee-error-retry" className={btnLight} onClick={onRetry}>Retry</button>
      )}
    </div>
  )
}

/** Copy text (clipboard API, with a fallback for older browsers) and say so. */
export async function copyText(text: string, what: string) {
  let done = false
  try {
    await navigator.clipboard.writeText(text)
    done = true
  } catch {
    try {
      const t = document.createElement('textarea')
      t.value = text
      t.setAttribute('readonly', '')
      t.style.position = 'fixed'
      t.style.opacity = '0'
      document.body.appendChild(t)
      t.select()
      done = document.execCommand('copy')
      t.remove()
    } catch { done = false }
  }
  if (done) toast.success(`${what} copied`)
  else toast.error(`Could not copy — ${what}: ${text}`)
}

export const sellerCentreLink = (sellerUrl: string, sn: string) => `${sellerUrl}/portal/sale/order?search=${encodeURIComponent(sn)}`
