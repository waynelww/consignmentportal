'use client'

// Everything this phone has not yet got onto the server. Nothing is dropped: an item the
// server refuses stays here as "needs attention" with the reason, until it is retried.
import { cn } from '@/lib/utils'
import type { CmStaff, QueueItem } from '@/lib/cm/client-types'
import { isNotOnShiftRefusal } from '@/lib/cm/errors'
import { notOnShiftNotice, queuedStaffId } from '@/lib/cm/shift-role'
import { Banner, Sheet, timeLabel } from './ui'

export function QueueSheet({ queue, staff, online, needSignIn, onRetry, onRemove, onSyncNow, onClose }: {
  queue: QueueItem[]
  staff: CmStaff[]
  online: boolean
  needSignIn: boolean
  onRetry: (id: string) => void
  onRemove: (id: string) => void
  onSyncNow: () => void
  onClose: () => void
}) {
  const waiting = queue.filter((q) => q.status === 'pending').length
  const attention = queue.length - waiting
  const ptName = (q: QueueItem) => {
    const id = queuedStaffId(q)
    return staff.find((s) => s.id === id)?.name ?? 'a PT'
  }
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
                <p className="text-sm font-semibold text-red-700 mt-1">
                  Needs attention: {isNotOnShiftRefusal(q.message) ? notOnShiftNotice(ptName(q)) : (q.message ?? 'The server refused this.')}
                </p>
                <div className="mt-2 flex gap-2">
                  <button onClick={() => onRetry(q.id)} disabled={!online}
                    className="h-10 px-4 rounded-lg border border-gray-300 text-sm font-semibold disabled:opacity-40">Retry</button>
                  {isNotOnShiftRefusal(q.message) && (
                    <button onClick={() => onRemove(q.id)}
                      className="h-10 px-4 rounded-lg border border-red-300 text-red-700 text-sm font-semibold">Remove</button>
                  )}
                </div>
              </>
            ) : (
              <p className="text-xs text-amber-700 mt-1">{q.message ? `Waiting: ${q.message}` : 'Waiting to send'}</p>
            )}
          </div>
        ))}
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
