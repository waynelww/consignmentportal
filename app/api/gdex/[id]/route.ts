// /admin/gdex row actions (admin + ops): Refresh status, Cancel (reason required), Look up, Get PDF.
import { json, requireOrdersAdmin } from '@/lib/orders/admin'
import { redact } from '@/lib/gdex/env'
import { cancelPickup, fetchPdf, lookupBooking, realGdexDeps, refreshStatus } from '@/lib/gdex/pickups'

export const preferredRegion = 'sin1'
export const maxDuration = 300

const UUID = /^[0-9a-f-]{36}$/i

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireOrdersAdmin()
  if ('error' in auth) return auth.error
  const { id } = await params
  if (!UUID.test(id)) return json({ error: 'Not found' }, 404)
  const body = (await request.json().catch(() => null)) as { op?: string; reason?: string } | null
  const deps = realGdexDeps(auth.db)
  try {
    let r
    switch (body?.op) {
      case 'refresh': r = await refreshStatus(deps, id, auth.name); break
      case 'cancel': r = await cancelPickup(deps, id, auth.name, String(body.reason ?? '')); break
      case 'lookup': r = await lookupBooking(deps, id, auth.name); break
      case 'pdf': r = await fetchPdf(deps, id, auth.name); break
      default: return json({ error: 'Bad request' }, 400)
    }
    return json(r.ok ? { ok: true, message: r.message } : { ok: false, error: r.error }, r.ok ? 200 : 422)
  } catch (e) {
    return json({ ok: false, error: `${body?.op} failed: ${redact((e as Error).message).slice(0, 200)}` }, 500)
  }
}
