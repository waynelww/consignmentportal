/**
 * POST /api/payments/receipts  (multipart/form-data)
 *
 * Accepts the file directly — the server uploads it to Supabase Storage using
 * the service-role client (no RLS involved) then registers the metadata row.
 * All in one request; no signed-URL dance needed.
 *
 * Who can upload:
 *   - store owners, for their own store's invoices only;
 *   - admins / ops managers, on a store's behalf (e.g. the store sent the slip
 *     on WhatsApp). The store is always taken from the commission period, never
 *     from the request. uploaded_by records who actually uploaded it.
 *
 * FormData fields:
 *   file            — the image/PDF blob
 *   period_id       — UUID of commission_periods row
 *   bank_reference  — optional string
 *   transfer_date   — optional YYYY-MM-DD
 *   notes           — optional string (saved as store_notes)
 */
import { type NextRequest } from 'next/server'
import { createClient, createServiceClient } from '@/lib/supabase/server'
import { queueOneDriveUpload } from '@/lib/drive/queue'
import { uploadDriveAfterResponse } from '@/lib/drive/now'

export const maxDuration = 60 // room for the Google Drive copy after the response

const MAX_BYTES = 4 * 1024 * 1024   // 4 MB — safe within Vercel's 4.5 MB limit
const ALLOWED_TYPES = new Set([
  'image/jpeg', 'image/png', 'image/webp', 'image/heic', 'application/pdf',
])
const EXT_MAP: Record<string, string> = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg',
  png: 'image/png',  webp: 'image/webp',
  heic: 'image/heic', heif: 'image/heic',
  pdf: 'application/pdf',
}

export async function POST(request: NextRequest) {
  const requestStartedAt = Date.now()
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return Response.json({ error: 'Unauthorized' }, { status: 401 })

  const { data: profile } = await supabase
    .from('profiles')
    .select('role, store_id')
    .eq('id', user.id)
    .single()
  if (!profile) return Response.json({ error: 'Profile not found' }, { status: 403 })
  const isAdmin = profile.role === 'super_admin' || profile.role === 'ops_manager'
  const isStoreOwner = profile.role === 'store_owner' && !!profile.store_id
  if (!isAdmin && !isStoreOwner) {
    return Response.json({ error: 'Not allowed' }, { status: 403 })
  }

  // Parse multipart
  let formData: FormData
  try { formData = await request.formData() }
  catch { return Response.json({ error: 'Invalid form data' }, { status: 400 }) }

  const file = formData.get('file') as File | null
  const periodId = formData.get('period_id') as string | null
  const bankReference = (formData.get('bank_reference') as string | null)?.trim().slice(0, 100) || null
  const transferDateRaw = (formData.get('transfer_date') as string | null)?.trim() || null
  const notes = (formData.get('notes') as string | null)?.trim().slice(0, 500) || null
  if (transferDateRaw && (!/^\d{4}-\d{2}-\d{2}$/.test(transferDateRaw) || isNaN(Date.parse(transferDateRaw)))) {
    return Response.json({ error: 'Transfer date must be a valid date' }, { status: 400 })
  }
  const transferDate = transferDateRaw

  if (!file || typeof file === 'string') {
    return Response.json({ error: 'No file uploaded' }, { status: 400 })
  }
  if (!periodId) {
    return Response.json({ error: 'period_id required' }, { status: 400 })
  }
  if (file.size > MAX_BYTES) {
    return Response.json({ error: `File too large — max ${MAX_BYTES / 1024 / 1024} MB` }, { status: 400 })
  }

  // Resolve content-type (extension beats file.type — HEIC often reports empty)
  const ext = (file.name.split('.').pop() ?? '').toLowerCase()
  const contentType = EXT_MAP[ext] ?? (ALLOWED_TYPES.has(file.type) ? file.type : null)
  if (!contentType) {
    return Response.json({ error: 'File type not allowed — use JPG, PNG, WEBP, HEIC, or PDF' }, { status: 400 })
  }

  const svc = await createServiceClient()

  // Verify the period exists and is not already paid. Store owners may only
  // upload for their own store; admins upload for the period's store.
  const { data: period } = await svc
    .from('commission_periods')
    .select('id, store_id, status, period_month, period_year, xocks_revenue')
    .eq('id', periodId)
    .single()
  if (!period) return Response.json({ error: 'Invoice not found' }, { status: 404 })
  if (!isAdmin && period.store_id !== profile.store_id) return Response.json({ error: 'Forbidden' }, { status: 403 })
  const storeId: string = period.store_id
  if (period.status === 'paid') return Response.json({ error: 'Invoice already paid' }, { status: 400 })

  const { data: store } = await svc
    .from('stores')
    .select('store_code, store_name')
    .eq('id', storeId)
    .single()
  if (!store) return Response.json({ error: 'Store not found' }, { status: 404 })

  const safeFilename = file.name.replace(/[^a-zA-Z0-9._-]/g, '_')
  const path = `${store.store_code}/${period.period_year}-${String(period.period_month).padStart(2, '0')}-${user.id.slice(0, 8)}-${Date.now()}.${ext || 'jpg'}`

  // Upload via service role — bypasses all storage RLS
  const bytes = await file.arrayBuffer()
  const { error: uploadErr } = await svc.storage
    .from('payment-receipts')
    .upload(path, bytes, { contentType, upsert: true })
  if (uploadErr) {
    return Response.json({ error: `Upload failed: ${uploadErr.message}` }, { status: 500 })
  }

  // Register metadata row (upsert so re-submission replaces the previous one)
  const now = new Date().toISOString()
  const { data: receipt, error: upsertErr } = await svc
    .from('payment_receipts')
    .upsert(
      {
        commission_period_id: period.id,
        store_id: storeId,
        file_path: path,
        file_name: safeFilename,
        mime_type: contentType,
        file_size: file.size,
        bank_reference: bankReference,
        transfer_date: transferDate,
        store_notes: notes,
        status: 'submitted',
        admin_notes: null,
        reviewed_by: null,
        reviewed_at: null,
        uploaded_by: user.id,
        updated_at: now,
      },
      { onConflict: 'commission_period_id' },
    )
    .select('*')
    .single()

  if (upsertErr || !receipt) {
    return Response.json({ error: 'Failed to save receipt', details: upsertErr?.message }, { status: 500 })
  }

  // Notify admin roles — only when the store uploaded it. An admin uploading on
  // the store's behalf goes straight to the Verify Payment modal instead.
  const periodLabel = `${period.period_month}/${period.period_year}`
  const amountStr = `RM ${Number(period.xocks_revenue).toFixed(2)}`
  if (!isAdmin) await Promise.all(
    (['super_admin', 'ops_manager'] as const).map((role) =>
      svc.from('notifications').insert({
        recipient_role: role,
        recipient_store_id: null,
        type: 'payment_receipt_submitted',
        title: 'Payment Receipt Submitted',
        message: `${store.store_name} (${store.store_code}) submitted a receipt for ${periodLabel} — expected ${amountStr}. Review it in Payments.`,
        reference_id: receipt.id,
        reference_type: 'payment_receipt',
        is_read: false,
      }),
    ),
  )

  // Google Drive copy: queue it, then upload it right after the response.
  // Test and inactive stores are skipped by the queue. The file replaces the
  // same Drive file on every re-upload (same receipt row id).
  await queueOneDriveUpload(svc, 'payment_receipt', receipt.id, storeId)
  uploadDriveAfterResponse('payment_receipt', [receipt.id], requestStartedAt)

  return Response.json({ success: true, receipt })
}
