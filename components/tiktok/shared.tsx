'use client'

// Shared bits for the /admin/tiktok screens.
import Link from 'next/link'
import { AlertTriangle } from 'lucide-react'
import { cn } from '@/lib/utils'
import { statusChipClass, statusLabel } from '@/lib/tiktok/status'
import { btnDark, btnLight } from '@/components/cs/shared'

export { api, btn, btnDark, btnLight, btnRed, input } from '@/components/cs/shared'
export { copyText } from '@/components/shopee/shared'

export function StatusChip({ status }: { status: string }) {
  return <span data-testid="tiktok-status" className={cn('inline-flex items-center rounded-full px-2 py-0.5 text-xs font-semibold whitespace-nowrap', statusChipClass(status))}>{statusLabel(status)}</span>
}

export interface ApiError { error?: string; action?: 'retry' | 'reconnect' | 'settings'; kind?: string }

/** A TikTok error in plain words with its one way out. Never a blank page. */
export function ErrorBox({ err, onRetry }: { err: ApiError; onRetry: () => void }) {
  return (
    <div data-testid="tiktok-error" className="flex flex-wrap items-center gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">
      <AlertTriangle className="h-4 w-4 shrink-0" />
      <span className="flex-1 min-w-0" data-testid="tiktok-error-text">{err.error ?? 'Something went wrong reading TikTok.'}</span>
      {err.action === 'reconnect' ? (
        <a data-testid="tiktok-error-reconnect" href="/api/tiktok/connect" className={btnDark}>Reconnect</a>
      ) : err.action === 'settings' ? (
        <Link data-testid="tiktok-error-settings" href="/admin/tiktok/settings" className={btnDark}>Go to Settings</Link>
      ) : (
        <button data-testid="tiktok-error-retry" className={btnLight} onClick={onRetry}>Retry</button>
      )}
    </div>
  )
}

export const sellerCenterLink = (sellerUrl: string, id: string) => `${sellerUrl}/order/detail?order_no=${encodeURIComponent(id)}`
