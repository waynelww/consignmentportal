import { type NextRequest } from 'next/server'
import { createServiceClient } from '@/lib/supabase/server'
import { cmDevicePts } from '@/lib/cm/session'
import { cmBusinessDay } from '@/lib/cm/day'
import { sumRm } from '@/lib/cm/money'

export const dynamic = 'force-dynamic'

// GET — everything the /cm home screen needs: who is signed in, the open shift,
// whether it is the first shift of the day, the last handover count (for the
// "I agree" check) and today's totals. No expected stock figures (blind counts).
export async function GET(req: NextRequest) {
  const db = await createServiceClient()
  const devicePts = await cmDevicePts(req, db)
  if (devicePts.length === 0) return Response.json({ error: 'Sign in with your PIN.' }, { status: 401 })
  const staff = devicePts[0]

  const today = cmBusinessDay()
  const [{ data: settings }, { data: openRows }, { data: lastClosed }, { data: todayShifts }, { data: todaySales }] = await Promise.all([
    db.from('cm_settings').select('baseline_at, default_float').eq('id', 1).single(),
    db.from('cm_shifts').select('id, staff_id, opening_float, started_at, business_day, cm_staff(name)').eq('status', 'open'),
    db.from('cm_shifts').select('id, ended_at, cash_counted').eq('status', 'closed').order('ended_at', { ascending: false }).limit(1),
    db.from('cm_shifts').select('id').eq('business_day', today).limit(1),
    db.from('cm_sales').select('payment_method, total, voided_at, shift_id').eq('business_day', today),
  ])

  const open = (openRows ?? [])[0] as unknown as
    { id: string; staff_id: string; opening_float: number; started_at: string; business_day: string; cm_staff: { name: string } | null } | undefined

  let handover: { shift_id: string; ended_at: string; display: { product_id: string; sku: string; name: string; counted: number }[] } | null = null
  const last = (lastClosed ?? [])[0]
  if (last) {
    const { data: counts } = await db.from('cm_shift_counts')
      .select('product_id, counted, products(sku, name)')
      .eq('shift_id', last.id).eq('zone', 'display')
    handover = {
      shift_id: last.id,
      ended_at: last.ended_at,
      display: ((counts ?? []) as unknown as { product_id: string; counted: number; products: { sku: string; name: string } }[])
        .map((c) => ({ product_id: c.product_id, sku: c.products.sku, name: c.products.name, counted: c.counted }))
        .sort((a, b) => a.sku.localeCompare(b.sku)),
    }
  }

  // Everyone on the open shift: the owner plus any helpers who have not logged out.
  let helpers: { staff_id: string; staff_name: string }[] = []
  if (open) {
    const { data: members } = await db.from('cm_shift_staff')
      .select('staff_id, role, left_at, cm_staff(name)')
      .eq('shift_id', open.id).is('left_at', null).eq('role', 'helper')
    helpers = ((members ?? []) as unknown as { staff_id: string; cm_staff: { name: string } | null }[])
      .map((m) => ({ staff_id: m.staff_id, staff_name: m.cm_staff?.name ?? 'Unknown' }))
  }

  const sales = todaySales ?? []
  const live = sales.filter((s) => s.voided_at === null)
  const sumBy = (m: string) => sumRm(live.filter((s) => s.payment_method === m).map((s) => s.total))
  const voidedSales = sales.filter((s) => s.voided_at !== null)

  return Response.json({
    staff,
    device_pts: devicePts,
    live: Boolean(settings?.baseline_at),
    default_float: Number(settings?.default_float ?? 200),
    first_of_day: (todayShifts ?? []).length === 0,
    open_shift: open
      ? {
          id: open.id,
          staff_id: open.staff_id,
          staff_name: open.cm_staff?.name ?? 'Unknown',
          opening_float: Number(open.opening_float),
          started_at: open.started_at,
          mine: devicePts.some((p) => p.id === open.staff_id),
          helpers,
        }
      : null,
    handover,
    today: {
      business_day: today,
      sales_count: live.length,
      total: sumRm(live.map((s) => s.total)),
      cash: sumBy('cash'),
      card: sumBy('card'),
      qr: sumBy('qr'),
      voided_count: voidedSales.length,
    },
  })
}
