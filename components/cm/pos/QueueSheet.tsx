'use client'

// Everything this phone has not yet got onto the server. Nothing is dropped, and a PT can
// never delete an item (Vaernand): an item its shift can never take (the shift closed or was
// wiped, or the PT / mode no longer fits) is sent to the admin, and leaves this phone only
// once the server confirms it has the copy. Anything else the server refuses stays here as
// "needs attention" with the reason, until it is retried.
import { cn } from '@/lib/utils'
import type { ParkedNote, QueueItem } from '@/lib/cm/client-types'
import { Banner, Sheet, timeLabel } from './ui'

export function QueueSheet({ queue, parked, online, needSignIn, onRetry, onSyncNow, onClose }: {
  queue: QueueItem[]
  parked: ParkedNote[]
  online: boolean
  needSignIn: boolean
  onRetry: (id: string) => void
  onSyncNow: () => void
  onClose: () => void
}) {
  const waiting = queue.filter((q) => q.status === 'pending').length
  const attention = queue.length - waiting
  return (
    <Sheet title="Waiting to sync" onClose={onClose}>
      <div className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <p className="text-sm text-gray-600">
            {queue.length === 0 ? 'Nothing waiting. Everything is on the server.' : `${waiting} waiting · ${attention} need attention`}
          </p>
          <button onClick={onSyncNow} disabled={!online || queue.length === 0}
            className="h-10 px-3 rounded-lg bg-gray-900 text-white text-sm font-semibold disabled:opacity-40">Sync now</button>
        </div>
        {!online && <Banner tone="info">Offline. Items send in order once the connection is back.</Banner>}
        {needSignIn && <Banner tone="warn">Sign in again on this phone to send the waiting items.</Banner>}
        {queue.length > 0 && <p className="text-xs text-gray-400">Sent one at a time, in the order they were made.</p>}

        {queue.map((q) => (
          <div key={q.id} className={cn('rounded-xl border p-3 bg-white', q.status === 'needs_attention' ? 'border-red-300' : 'border-gray-200')}>
            <div className="flex items-baseline justify-between gap-2">
              <span className="text-sm font-semibold text-gray-900">{KIND_LABEL[q.kind]}</span>
              <span className="text-xs text-gray-400 tabular-nums">{timeLabel(q.createdAt)}</span>
            </div>
            <p className="text-sm text-gray-700">{q.summary}</p>
            {q.status === 'needs_attention' ? (
              <>
                <p className="text-sm font-semibold text-red-700 mt-1">Needs attention: {q.message ?? 'The server refused this.'}</p>
                <div className="mt-2 flex gap-2">
                  <button onClick={() => onRetry(q.id)} disabled={!online}
                    className="h-10 px-4 rounded-lg border border-gray-300 text-sm font-semibold disabled:opacity-40">Retry</button>
                </div>
              </>
            ) : (
              <p className="text-xs text-amber-700 mt-1">{q.message ? `Waiting: ${q.message}` : 'Waiting to send'}</p>
            )}
          </div>
        ))}

        {parked.length > 0 && (
          <div className="pt-2 space-y-2">
            <p className="text-sm font-semibold text-gray-900">Sent to the admin</p>
            <p className="text-xs text-gray-500">
              These could not go onto their shift (it had closed, or the PT was no longer on it). They are saved for the admin, who will add them to the right shift or sort them out. Nothing is lost.
            </p>
            {parked.map((n) => (
              <div key={n.id} className="rounded-xl border border-gray-200 bg-gray-50 p-3">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="text-sm font-semibold text-gray-700">{KIND_LABEL[n.kind]}</span>
                  <span className="text-xs text-gray-400 tabular-nums">Made {timeLabel(n.madeAt)}</span>
                </div>
                <p className="text-sm text-gray-600">{n.summary}</p>
                <p className="text-xs text-gray-500 mt-1">With the admin since {timeLabel(n.parkedAt)}</p>
              </div>
            ))}
          </div>
        )}
      </div>
    </Sheet>
  )
}

const KIND_LABEL: Record<QueueItem['kind'], string> = {
  sale: 'Sale',
  void: 'Void',
  refill: 'Refill',
  end_shift: 'End shift',
  writeoff: 'Damaged sock',
  exchange: 'Online exchange',
}
