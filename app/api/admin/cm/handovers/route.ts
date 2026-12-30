import { type NextRequest } from 'next/server'
import { requireCmAdminKiosk } from '@/lib/cm/auth'
import { dbError, json } from '@/lib/cm/admin-http'
import { cmScope } from '@/lib/cm/scope'
import { breakdownSen } from '@/lib/cm/handover-rules'

// Admin only. Every QR + spot-check handover: who handed over and who received, the SKUs
// picked for each round, both PTs' counts, cash rounds, and whether a recount happened.
// ?shift_id=<uuid> returns the handovers that touched one shift (the shift detail page).
// Otherwise ?scope=real|test lists the most recent 100 for that scope (Test activity).

type Name = { name: string } | { name: string }[] | null
const nameOf = (n: Name) => (Array.isArray(n) ? n[0]?.name ?? '' : n?.name ?? '')

type Counts = { product_id: string; counted: number }[] | null
type Cash = { total_sen?: number; breakdown?: Record<string, number> } | null

const countMap = (c: Counts) => new Map((c ?? []).map((x) => [x.product_id, x.counted]))
const cashSen = (c: Cash): number | null => {
  if (!c) return null
  if (typeof c.total_sen === 'number') return c.total_sen
  if (c.breakdown) return breakdownSen(c.breakdown)
  return null
}

export async function GET(request: NextRequest) {
  const auth = await requireCmAdminKiosk(request)
  if ('error' in auth) return auth.error
  const { db, kiosk } = auth

  const sp = request.nextUrl.searchParams
  const shiftId = sp.get('shift_id')
  const test = cmScope(sp)
  if (shiftId !== null && !/^[0-9a-f-]{36}$/i.test(shiftId)) return json({ error: 'Bad shift id.' }, 400)

  let q = db.from('cm_handover_tokens')
    .select('id, shift_id, new_shift_id, outgoing_staff_id, incoming_staff_id, created_at, expires_at, used_at, cancelled_at, is_test, outgoing:cm_staff!outgoing_staff_id(name), incoming:cm_staff!incoming_staff_id(name)')
    .eq('kiosk_id', kiosk.id)
    .order('created_at', { ascending: false })
    .limit(100)
  q = shiftId ? q.eq('shift_id', shiftId) : q.eq('is_test', test)

  const { data: tokens, error: tErr } = await q
  if (tErr) return dbError(tErr)
  const ids = (tokens ?? []).map((t) => t.id as string)
  if (ids.length === 0) return json({ scope: shiftId ? 'shift' : test ? 'test' : 'real', handovers: [] })

  const { data: checks, error: cErr } = await db.from('cm_handover_checks')
    .select('handover_id, round, kind, picked_skus, cash_recount, incoming_counts, incoming_cash, incoming_at, outgoing_counts, outgoing_cash, outgoing_at, result, decided_at')
    .in('handover_id', ids)
    .order('round')
  if (cErr) return dbError(cErr)

  const pickedIds = [...new Set((checks ?? []).flatMap((c) => (c.picked_skus as string[]) ?? []))]
  const { data: products, error: pErr } = pickedIds.length
    ? await db.from('products').select('id, sku, name').in('id', pickedIds)
    : { data: [], error: null }
  if (pErr) return dbError(pErr)
  const product = new Map((products ?? []).map((p) => [p.id as string, { sku: p.sku as string, name: p.name as string }]))

  const now = Date.now()
  const handovers = (tokens ?? []).map((t) => {
    const mine = (checks ?? []).filter((c) => c.handover_id === t.id)
    const status = t.used_at ? 'completed' : t.cancelled_at ? 'cancelled' : new Date(t.expires_at as string).getTime() < now ? 'expired' : 'open'
    return {
      id: t.id as string,
      shift_id: t.shift_id as string,
      new_shift_id: (t.new_shift_id as string | null) ?? null,
      is_test: Boolean(t.is_test),
      status,
      outgoing_name: nameOf(t.outgoing as unknown as Name),
      incoming_name: nameOf(t.incoming as unknown as Name) || null,
      created_at: t.created_at as string,
      used_at: (t.used_at as string | null) ?? null,
      /** True when the counts did not match at the spot check and a recount round was opened. */
      recounted: mine.some((c) => c.kind === 'recount'),
      rounds: mine.map((c) => {
        const inc = countMap(c.incoming_counts as Counts)
        const out = countMap(c.outgoing_counts as Counts)
        const ids2 = (c.picked_skus as string[]) ?? []
        return {
          round: c.round as number,
          kind: c.kind as 'spot' | 'recount',
          result: c.result as 'open' | 'match' | 'mismatch',
          cash_recount: Boolean(c.cash_recount),
          decided_at: (c.decided_at as string | null) ?? null,
          lines: ids2.map((pid) => ({
            product_id: pid,
            sku: product.get(pid)?.sku ?? '',
            name: product.get(pid)?.name ?? '',
            incoming: inc.get(pid) ?? null,
            outgoing: out.get(pid) ?? null,
          })),
          incoming_cash_sen: cashSen(c.incoming_cash as Cash),
          outgoing_cash_sen: cashSen(c.outgoing_cash as Cash),
        }
      }),
    }
  })

  return json({ scope: shiftId ? 'shift' : test ? 'test' : 'real', handovers })
}
