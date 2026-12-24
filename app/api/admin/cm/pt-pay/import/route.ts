import { type NextRequest } from 'next/server'
import { z } from 'zod'
import { requireCmAdmin } from '@/lib/cm/auth'
import { json, readBody } from '@/lib/cm/admin-http'
import { maskAccount } from '@/lib/cm/pt-pay'
import { importConfirm, importPreview } from '@/lib/cm/pt-pay-db'
import { ptPayError } from '@/lib/cm/pt-pay-http'

export const maxDuration = 60

/** Preview of PT names in the CM PT tab (read-only). Nothing is saved. IC numbers are never read. */
export async function GET() {
  const auth = await requireCmAdmin()
  if ('error' in auth) return auth.error
  try {
    const rows = await importPreview(auth.db)
    return json({
      rows: rows.map((r) => ({
        key: r.key, name: r.name, phone: r.phone, bank_name: r.bank_name, bank_account: maskAccount(r.bank_account_no),
        shifts: r.shifts, recent: r.recent, existing: Boolean(r.existing_id), fills: r.fills,
      })),
    })
  } catch (e) {
    return ptPayError(e, 'import preview')
  }
}

const Confirm = z.object({ keys: z.array(z.string().min(1).max(80)).min(1, 'Tick at least one name').max(500) })

/** Save the ticked names (re-reads the sheet; existing PTs only get empty fields filled). */
export async function POST(request: NextRequest) {
  const auth = await requireCmAdmin()
  if ('error' in auth) return auth.error
  const body = await readBody(request, Confirm)
  if ('error' in body) return body.error
  try {
    return json(await importConfirm(auth.db, body.data.keys))
  } catch (e) {
    return ptPayError(e, 'import confirm')
  }
}
