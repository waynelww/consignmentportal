// Error → response for the CM PT pay API. Messages are plain; bank numbers never appear in them.
import { apiError, dbError } from './admin-http'
import { PtSalesError } from './pt-pay-shopify'
import { SheetLayoutError } from './pt-pay-sheet'
import { SheetsError } from '@/lib/google/sheets'

export function ptPayError(e: unknown, where: string): Response {
  if (e instanceof SheetsError) {
    return Response.json({ error: e.message, no_access: e.noAccess, client_email: e.clientEmail }, { status: e.status, headers: { 'Cache-Control': 'no-store' } })
  }
  if (e instanceof SheetLayoutError) return apiError(e.message, 409)
  if (e instanceof PtSalesError) return apiError(e.message, 502)
  const err = e as { message?: string; status?: number; code?: string }
  if (typeof err?.message === 'string' && /CM:[A-Z_]+:/.test(err.message)) return dbError({ message: err.message })
  if (typeof err?.status === 'number' && err.status >= 400 && err.status < 600 && err.message) return apiError(err.message, err.status)
  console.error(`[cm pt-pay ${where}]`, String(err?.message ?? e).slice(0, 200))
  return apiError(err?.message ? `Something went wrong: ${String(err.message).slice(0, 200)}` : 'Something went wrong', 500)
}
