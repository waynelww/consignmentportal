// Removes Drive copies that should not exist.
//
// Delivery orders: removes Drive copies of delivery orders that should not have one: any DO that
// is no longer 'acknowledged' (still being prepared, dispatched, delivered,
// cancelled, or deleted). The file is moved to the Drive trash and the queue row
// is deleted. If the trash step fails the row is kept, so the next run retries.
// Runs at the start of every worker run; it is idempotent.

import type { SupabaseClient } from '@supabase/supabase-js'
import { trashDriveFile } from '@/lib/google/drive'
import { acknowledgedDeliveryOrderIds, selectAll } from './queue'

export interface PurgeResult {
  checked: number
  removed: number
  trashed: number
  errors: number
}

export async function purgeUnwantedDeliveryOrderCopies(svc: SupabaseClient): Promise<PurgeResult> {
  const rows = await selectAll<{ id: string; record_id: string; drive_file_id: string | null }>((from, to) =>
    svc
      .from('drive_uploads')
      .select('id, record_id, drive_file_id')
      .eq('kind', 'delivery_order')
      .order('id', { ascending: true })
      .range(from, to),
  )

  const wanted = await acknowledgedDeliveryOrderIds(svc, rows.map((r) => r.record_id))

  let removed = 0
  let trashed = 0
  let errors = 0
  for (const row of rows) {
    if (wanted.has(row.record_id)) continue

    if (row.drive_file_id) {
      try {
        await trashDriveFile(row.drive_file_id)
        trashed++
      } catch (err) {
        errors++
        console.error('[drive-purge] could not trash file for DO', row.record_id, err instanceof Error ? err.message : err)
        continue // keep the row so the next run retries
      }
    }

    const { error } = await svc.from('drive_uploads').delete().eq('id', row.id)
    if (error) {
      errors++
      console.error('[drive-purge] could not delete queue row', row.id, error.message)
      continue
    }
    removed++
  }

  return { checked: rows.length, removed, trashed, errors }
}

// ── Payment receipts ─────────────────────────────────────────────────────────
// A receipt is copied to Drive only once the payment is confirmed. A rejected
// receipt must never stay in Drive: if it already has a copy (made under the old
// "copy on upload" rule), the file is moved to the Drive trash (never deleted
// permanently) and the queue row is marked 'removed' so it is not retried. The
// row is kept as the record; last_error notes the trashed Drive file id.
// Runs right after a rejection (review route) and at the start of every worker
// run, so a failed trash is retried. Idempotent. Needs the migration
// 20261203_drive_uploads_removed_status.sql (adds the 'removed' status).

export interface ReceiptPurgeResult {
  checked: number
  removed: number
  trashed: number
  errors: number
}

export async function removeRejectedReceiptCopies(
  svc: SupabaseClient,
  receiptIds?: string[],
): Promise<ReceiptPurgeResult> {
  const result: ReceiptPurgeResult = { checked: 0, removed: 0, trashed: 0, errors: 0 }
  if (receiptIds && receiptIds.length === 0) return result

  const rows = await selectAll<{ id: string; record_id: string; drive_file_id: string | null }>((from, to) => {
    let q = svc
      .from('drive_uploads')
      .select('id, record_id, drive_file_id')
      .eq('kind', 'payment_receipt')
      .in('status', ['pending', 'done', 'failed'])
    if (receiptIds) q = q.in('record_id', receiptIds)
    return q.order('id', { ascending: true }).range(from, to)
  })
  result.checked = rows.length
  if (rows.length === 0) return result

  // Only rejected receipts are removed. Submitted ones are left as they are.
  const rejected = new Set<string>()
  const recordIds = [...new Set(rows.map((r) => r.record_id))]
  for (let i = 0; i < recordIds.length; i += 200) {
    const { data, error } = await svc
      .from('payment_receipts')
      .select('id, status')
      .in('id', recordIds.slice(i, i + 200))
    if (error) throw new Error(`Could not read payment receipt status: ${error.message}`)
    for (const r of data ?? []) if (r.status === 'rejected') rejected.add(r.id as string)
  }

  for (const row of rows) {
    if (!rejected.has(row.record_id)) continue

    if (row.drive_file_id) {
      try {
        await trashDriveFile(row.drive_file_id)
        result.trashed++
      } catch (err) {
        result.errors++
        console.error('[drive-purge] could not trash rejected receipt', row.record_id, err instanceof Error ? err.message : err)
        continue // keep the row as it is so the next run retries
      }
    }

    const now = new Date().toISOString()
    const { error } = await svc
      .from('drive_uploads')
      .update({
        status: 'removed',
        attempts: 0,
        last_error: row.drive_file_id
          ? `Moved to Drive trash ${now}: receipt rejected (Drive file ${row.drive_file_id})`
          : `Not copied: receipt rejected (${now})`,
        drive_file_id: null,
        drive_url: null,
        updated_at: now,
      })
      .eq('id', row.id)
    if (error) {
      result.errors++
      console.error('[drive-purge] could not mark receipt copy removed', row.id, error.message)
      continue
    }
    result.removed++
  }
  return result
}
